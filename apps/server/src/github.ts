/**
 * Creating issues on GitHub (issue #96), with no dependencies. It happens only
 * when the owner presses the button on a report, for the one repository in the
 * settings. The token is fine-grained, for that repository's issues
 * alone; it is never stored, logged or sent anywhere but GitHub.
 */
import { readFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

export interface GitHubConfig {
  /** "owner/name". */
  repo: string
  /** Empty: issues are made by hand on GitHub's own page, filled in. */
  token: string
  /** https://api.github.com, except in tests (this machine only). */
  api: string
}

export interface NewIssue {
  title: string
  body: string
  labels: string[]
}

export interface GitHub {
  readonly repo: string
  /** Whether there is a token, so the hub can create issues itself. */
  readonly configured: boolean
  /** Creates an issue; answers its number and the labels GitHub kept. */
  create(issue: NewIssue): Promise<{ number: number; labels: string[] }>
  /** An issue made since `since` (ms) whose text holds `marker`, or null. */
  find(marker: string, since: number): Promise<number | null>
}

/** What went wrong, in words for the owner. `unknown`: the issue may have been created all the same. */
export class GitHubProblem extends Error {
  code: 'refused' | 'limited' | 'rejected' | 'unreachable'
  unknown: boolean
  constructor(code: GitHubProblem['code'], message: string, unknown = false) {
    super(message)
    this.code = code
    this.unknown = unknown
  }
}

export const DEFAULT_REPO = 'deanbirnie/family-hub'
const MAX_ANSWER = 8 * 1024 * 1024
const TIMEOUT_MS = 20_000

/** Reads the settings from the environment. Throws on ones that cannot work. */
export function githubConfigFromEnv(env: NodeJS.ProcessEnv = process.env): GitHubConfig {
  const repo = env.FAMILY_HUB_GITHUB_REPO?.trim() || DEFAULT_REPO
  if (!/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(repo)) throw new Error('FAMILY_HUB_GITHUB_REPO must look like owner/name.')
  let token = env.FAMILY_HUB_GITHUB_TOKEN?.trim() ?? ''
  if (env.FAMILY_HUB_GITHUB_TOKEN_FILE) token = readFileSync(env.FAMILY_HUB_GITHUB_TOKEN_FILE, 'utf8').trim()
  // Never quote the token in the message.
  if (token && !/^[A-Za-z0-9_]{10,255}$/.test(token)) throw new Error('FAMILY_HUB_GITHUB_TOKEN is not a GitHub token (check for spaces or missing characters).')
  const api = env.FAMILY_HUB_GITHUB_API?.trim() || 'https://api.github.com'
  if (api !== 'https://api.github.com' && !/^http:\/\/127\.0\.0\.1:\d+$/.test(api)) throw new Error('FAMILY_HUB_GITHUB_API is for tests, and only for this machine (http://127.0.0.1:port).')
  return { repo, token, api }
}

interface Answer {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: unknown
}

function call(config: GitHubConfig, method: string, path: string, body?: unknown): Promise<Answer> {
  // Once a request to create may have reached GitHub, a lost answer leaves it unknown.
  const lost = (message: string) => new GitHubProblem('unreachable', message, method === 'POST')
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    const url = new URL(config.api + path)
    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        method,
        timeout: TIMEOUT_MS,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${config.token}`,
          'User-Agent': 'family-hub',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (c: Buffer) => {
          size += c.length
          if (size > MAX_ANSWER) req.destroy(new Error('too big'))
          else chunks.push(c)
        })
        res.on('end', () => {
          let parsed: unknown = null
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          } catch {
            // not JSON: the status says enough
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: parsed })
        })
        res.on('error', () => reject(lost('GitHub’s answer was cut off.')))
      },
    )
    const overall = setTimeout(() => req.destroy(new Error('timeout')), TIMEOUT_MS + 10_000)
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', () => reject(lost('GitHub could not be reached.')))
    req.on('close', () => clearTimeout(overall))
    req.end(data)
  })
}

/** Turns anything but success into a problem to show. Redirects are not followed. */
function check(a: Answer): void {
  if (a.status === 200 || a.status === 201) return
  if (a.status === 429 || (a.status === 403 && (a.headers['retry-after'] !== undefined || a.headers['x-ratelimit-remaining'] === '0'))) {
    throw new GitHubProblem('limited', 'GitHub asks to wait before trying again. Try in a few minutes.')
  }
  if (a.status === 401) throw new GitHubProblem('refused', 'GitHub refused the token: it has expired or been removed. Make a new one (docs/OWNER-STEPS.md).')
  if (a.status === 403 || a.status === 404 || a.status === 410) throw new GitHubProblem('refused', 'The token may not create issues in this repository. Check its repository and its Issues permission (docs/OWNER-STEPS.md).')
  if (a.status >= 500) throw new GitHubProblem('unreachable', 'GitHub is having trouble. Try again later.', true)
  throw new GitHubProblem('rejected', `GitHub did not accept the issue (${a.status}).`)
}

export function createGitHub(config: GitHubConfig): GitHub {
  const base = `/repos/${config.repo}/issues`
  return {
    repo: config.repo,
    configured: config.token !== '',
    async create(issue) {
      const a = await call(config, 'POST', base, issue)
      check(a)
      const made = (a.body ?? {}) as { number?: unknown; labels?: unknown }
      if (typeof made.number !== 'number') throw new GitHubProblem('unreachable', 'GitHub’s answer could not be read.', true)
      const labels = Array.isArray(made.labels) ? made.labels.map((l) => (typeof l === 'string' ? l : String((l as { name?: unknown } | null)?.name ?? ''))) : []
      return { number: made.number, labels }
    },
    async find(marker, since) {
      // Lists rather than searches: GitHub's search takes a while to notice a new issue.
      const a = await call(config, 'GET', `${base}?state=all&sort=created&direction=desc&per_page=100&since=${new Date(since).toISOString()}`)
      check(a)
      if (!Array.isArray(a.body)) throw new GitHubProblem('unreachable', 'GitHub’s answer could not be read.')
      const found = (a.body as { number?: unknown; body?: unknown }[]).find((i) => typeof i.body === 'string' && i.body.includes(marker))
      return typeof found?.number === 'number' ? found.number : null
    },
  }
}
