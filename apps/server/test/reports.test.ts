import { createECDH } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createGitHub, githubConfigFromEnv, GitHubProblem, type GitHub, type NewIssue } from '../src/github.ts'
import { cleanDetails } from '../src/report-details.ts'
import { agentInPublic, findPrivate, firstDraft, quiet } from '../src/report-issue.ts'
import { KEEP_DONE_MS, pruneReports } from '../src/routes/reports.ts'
import { Client, enrollTotp, nextStep, PASSWORD, setUpAdmin, startServer, type TestServer } from './helpers.ts'

let server: TestServer
afterEach(async () => server?.close())

const TOKEN = 'github_pat_SECRETsecret123'
const ID = 'AAAAAAAAAAAAAAAA'
const details = {
  page: '/health/episodes/x9Kd02mmPqz81LsA',
  pages: [{ page: '/files/9sKK2?name=Sam passport.pdf', at: 1 }],
  app: 'android',
  version: '1.2.3',
  agent: 'Mozilla/5.0 (Linux; Android 16; Pixel 9 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7444.12 Mobile Safari/537.36',
  screen: { width: 390, height: 844, ratio: 2.625 },
  theme: 'dark',
  language: 'en-ZA',
  timeZone: 'Africa/Johannesburg',
  vaultOpen: true,
  requests: [{ method: 'GET', path: '/api/files/9sKK2/content?x=Sam', status: 500, code: 'internal', message: 'Sam passport.pdf is damaged', at: 2 }],
  errors: [{ name: 'SyntaxError', message: 'Unexpected token S, "Sam Tester 9001015800087" is not valid JSON', frames: ['aB index-Bx1.js:1:200', 'Sam Tester said so'], at: 3 }],
  secret: 'Sam Tester',
}
const report = (over = {}) => ({ id: ID, kind: 'broken', text: 'The timeline is empty for Sammy', expected: 'Entries', details, ...over })

interface Full {
  report: { id: string; version: number; state: string; issue: number | null; draft: { title: string; body: string; label: string }; details: Record<string, unknown> }
  private: { what: string; match: string }[]
}

/** Stands in for GitHub: keeps the issues, and can lose an answer or refuse. */
function fakeGitHub() {
  const issues: NewIssue[] = []
  const state = { next: '' as '' | 'lose' | 'refuse', finds: 0 }
  const github: GitHub = {
    repo: 'someone/hub',
    configured: true,
    async create(issue) {
      const mode = state.next
      state.next = ''
      if (mode === 'refuse') throw new GitHubProblem('refused', 'GitHub refused the token.')
      issues.push(issue)
      if (mode === 'lose') throw new GitHubProblem('unreachable', 'GitHub could not be reached.', true)
      return { number: issues.length, labels: issue.labels }
    },
    async find(marker) {
      state.finds++
      const i = issues.findIndex((x) => x.body.includes(marker))
      return i < 0 ? null : i + 1
    },
  }
  return { issues, state, github }
}

async function family(options: Parameters<typeof startServer>[1] = {}, reportsTo = 'parent') {
  server = await startServer({ reportsTo }, options)
  const { client: owner } = await setUpAdmin(server)
  const join = async (name: string) => {
    const invite = await owner.post<{ token: string }>('/api/invites', { displayName: name })
    const c = new Client(server.url)
    await c.post(`/api/invites/redeem/${invite.body.token}`, { username: name.toLowerCase(), displayName: name, password: PASSWORD })
    nextStep(server)
    await enrollTotp(server, c)
    return c
  }
  const other = await join('Robin')
  const { id } = server.services.db.prepare("SELECT id FROM users WHERE username = 'robin'").get() as { id: string }
  expect((await owner.patch(`/api/members/${id}`, { role: 'admin' })).status).toBe(204)
  return { owner, other, kid: await join('Sammy') }
}

const draftOf = (over = {}) => ({ version: 1, title: 'Timeline is empty', body: 'It shows nothing.', label: 'bug', needsDecision: true, ...over })

describe('who can report, and who receives', () => {
  it('lets everyone report and only the named person see, handle or be told', async () => {
    const pushed: string[] = []
    const { owner, other, kid } = await family({ pushFetch: async (url) => (pushed.push(url), { status: 201 }) })
    for (const [c, name] of [[owner, 'owner'], [other, 'other'], [kid, 'kid']] as const) {
      const ecdh = createECDH('prime256v1')
      ecdh.generateKeys()
      const r = await c.post('/api/notifications/subscriptions', { kind: 'webpush', endpoint: `https://push.example.com/${name}`, keys: { p256dh: ecdh.getPublicKey('base64url'), auth: Buffer.alloc(16, 3).toString('base64url') }, label: 'x' })
      expect(r.status).toBe(200)
    }
    expect((await owner.get('/api/reports/status')).body).toEqual({ on: true, owner: true, waiting: 0 })
    expect((await other.get('/api/reports/status')).body).toEqual({ on: true, owner: false, waiting: 0 })

    expect((await kid.post('/api/reports', report())).status).toBe(200)
    await vi.waitFor(() => expect(pushed).toEqual(['https://push.example.com/owner']))
    expect((await other.post('/api/reports', report({ id: 'BBBBBBBBBBBBBBBB', kind: 'change', details: null }))).status).toBe(200)
    await vi.waitFor(() => expect(pushed).toHaveLength(2))
    // The owner's own reports, or with the switch off: no notification.
    await owner.post('/api/reports', report({ id: 'CCCCCCCCCCCCCCCC' }))
    await owner.call('PUT', '/api/notifications/settings', { reports: false })
    await kid.post('/api/reports', report({ id: 'DDDDDDDDDDDDDDDD' }))
    await new Promise((r) => setTimeout(r, 50))
    expect(new Set(pushed)).toEqual(new Set(['https://push.example.com/owner']))
    expect(pushed).toHaveLength(2)

    for (const c of [other, kid]) {
      expect((await c.get('/api/reports/status')).body).toMatchObject({ waiting: 0 })
      for (const [method, path] of [['GET', ''], ['GET', `/${ID}`], ['PUT', `/${ID}/draft`], ['POST', `/${ID}/send`], ['POST', `/${ID}/state`], ['DELETE', `/${ID}`]] as const) {
        expect((await c.call(method, `/api/reports${path}`, method === 'GET' ? undefined : {})).status, `${method} ${path}`).toBe(403)
      }
    }
    expect((await owner.get<{ reports: unknown[] }>('/api/reports')).body.reports).toHaveLength(4)
    expect((await new Client(server.url).post('/api/reports', report())).status).toBe(401)
  })

  it.each([[''], ['nobody']])('is off with FAMILY_HUB_REPORTS_TO=%j', async (to) => {
    const { owner, kid } = await family({}, to)
    expect((await kid.get('/api/reports/status')).body).toEqual({ on: false, owner: false, waiting: 0 })
    expect((await kid.post('/api/reports', report())).status).toBe(404)
    expect((await owner.get('/api/reports')).status).toBe(404)
    expect((await owner.call('DELETE', `/api/reports/${ID}`)).status).toBe(404)
  })

  it('adds a report once however often it is sent, and limits how many', async () => {
    const { owner, kid, other } = await family()
    for (let i = 0; i < 3; i++) expect((await kid.post('/api/reports', report())).status).toBe(200)
    expect((await owner.get<{ reports: unknown[] }>('/api/reports')).body.reports).toHaveLength(1)
    expect((await other.post('/api/reports', report())).status).toBe(409)
    for (let i = 1; i < 10; i++) expect((await kid.post('/api/reports', report({ id: `report-number-000${i}` }))).status).toBe(200)
    expect((await kid.post('/api/reports', report({ id: 'report-number-0010' }))).status).toBe(429)
    expect((await other.post('/api/reports', report({ id: 'short' }))).status).toBe(400)
    expect((await other.post('/api/reports', report({ id: 'EEEEEEEEEEEEEEEE', text: 'x'.repeat(4001) }))).status).toBe(400)
    expect((await other.post('/api/reports', report({ id: 'EEEEEEEEEEEEEEEE', details: { x: 'y'.repeat(17_000) } }))).status).toBe(400)
  })
})

describe('what is kept', () => {
  it('keeps only known details, with nothing personal in them', async () => {
    const { owner, kid } = await family()
    await kid.post('/api/reports', report())
    const got = (await owner.get<Full>(`/api/reports/${ID}`)).body.report
    expect(JSON.stringify(got.details)).not.toMatch(/Sam|9001015|x9Kd|9sKK|secret/)
    expect(got.details).toMatchObject({
      page: '/health/episodes/:id',
      pages: [{ page: '/files/:id' }],
      requests: [{ method: 'GET', path: '/api/files/:id/content', status: 500, code: 'internal' }],
      errors: [{ name: 'SyntaxError', message: '', frames: ['aB index-Bx1.js:1:200'] }],
    })
    expect(cleanDetails('x')).toBeNull()
    expect(cleanDetails({ requests: 5, errors: [null, { name: 7 }], screen: 'x' })).toMatchObject({ page: '/', requests: [], errors: [{ name: 'Error' }] })
  })

  it('reveals nothing in a copy of the database, nor in the audit log', async () => {
    const { owner, kid } = await family()
    await kid.post('/api/reports', report())
    await owner.call('PUT', `/api/reports/${ID}/draft`, draftOf())
    const raw = JSON.stringify([server.services.db.prepare('SELECT * FROM reports').all(), server.services.db.prepare("SELECT * FROM audit_log WHERE event LIKE 'report%'").all()])
    for (const word of ['timeline', 'Timeline', 'Entries', 'episodes', 'Pixel', 'broken', 'It shows']) expect(raw).not.toContain(word)
  })

  it('deletes reports 90 days after they were dealt with, never new ones', async () => {
    const { owner, kid } = await family()
    await kid.post('/api/reports', report())
    await kid.post('/api/reports', report({ id: 'BBBBBBBBBBBBBBBB' }))
    await owner.post(`/api/reports/${ID}/state`, { version: 1, state: 'closed', as: 'done' })
    const count = () => (server.services.db.prepare('SELECT COUNT(*) AS n FROM reports').get() as { n: number }).n
    server.clock.now += KEEP_DONE_MS - 1000
    pruneReports(server.services)
    expect(count()).toBe(2)
    server.clock.now += 2000
    pruneReports(server.services)
    expect(count()).toBe(1)
    expect(server.services.db.prepare('SELECT id FROM reports').get()).toMatchObject({ id: 'BBBBBBBBBBBBBBBB' })
  })
})

describe('the draft issue', () => {
  it('starts from the report with only what may be public', () => {
    const d = firstDraft({ kind: 'broken', text: 'Tap does nothing\nask @someone', expected: 'It opens' }, cleanDetails(details), '1.2.3')
    expect(d).toMatchObject({ title: 'Tap does nothing', label: 'bug' })
    for (const part of ['## Goal', '## Current behaviour', '## Expected', '## Acceptance tests', '## Data protection', '`/health/episodes/:id`', 'Chrome 142, Android 16', '390 × 844', '`GET /api/files/:id/content`: 500 (internal)', '`@someone`']) expect(d.body).toContain(part)
    expect(d.body).not.toMatch(/Pixel|en-ZA|Johannesburg|vault/i)
    expect(firstDraft({ kind: 'change', text: 'x'.repeat(200), expected: '' }, null, '1').title).toHaveLength(78)
    expect(quiet('mail a@b.com and `@me` (@you)')).toBe('mail a@b.com and `@me` (`@you`)')
    expect(agentInPublic('Mozilla/5.0 (Macintosh) AppleWebKit/605 Version/19.1 Safari/605')).toBe('Safari 19')
  })

  it('finds names, the hub’s address, numbers and codes', async () => {
    await family()
    const find = (body: string) => findPrivate(server.services, { title: '', body }).map((p) => p.match)
    expect(find('sammy asked on hub.example.com')).toEqual(['sammy', 'hub.example.com'])
    expect(find('Mail jo@example.org or 082 555 1234, ID 900101 5800 087')).toEqual(['jo@example.org', '900101 5800 087', '082 555 1234'])
    expect(find('At -33.92491 with x9Kd02mmPqz81LsAx9Kd02mm')).toEqual(['-33.92491', 'x9Kd02mmPqz81LsAx9Kd02mm'])
    expect(find('`GET /api/files/:id`: 500 at `aB index-Bx1kd93jdk20dkd.js:1:200`, Chrome 142, 390 × 844, robins')).toEqual([])
  })
})

describe('sending to GitHub', () => {
  it('sends exactly the saved text, and only once private-looking parts are confirmed', async () => {
    const gh = fakeGitHub()
    const { owner, kid } = await family({ github: gh.github })
    await kid.post('/api/reports', report())
    expect((await owner.post(`/api/reports/${ID}/send`, { version: 1 })).status).toBe(400) // nothing checked yet
    const saved = await owner.call<Full>('PUT', `/api/reports/${ID}/draft`, draftOf({ body: 'Sammy saw nothing. @octocat' }))
    expect(saved.body.private).toEqual([{ what: 'A name from the hub', match: 'Sammy' }])
    expect(saved.body.report.draft.body).toBe('Sammy saw nothing. `@octocat`')
    expect((await owner.call('PUT', `/api/reports/${ID}/draft`, draftOf())).status).toBe(409) // an older window
    expect((await owner.post(`/api/reports/${ID}/send`, { version: 1, confirmed: ['Sammy'] })).status).toBe(409)
    expect((await owner.post(`/api/reports/${ID}/send`, { version: 2 })).body).toMatchObject({ error: 'private' })
    expect(gh.issues).toHaveLength(0)
    const sent = await owner.post<Full>(`/api/reports/${ID}/send`, { version: 2, confirmed: ['Sammy'] })
    expect(sent.body).toMatchObject({ report: { state: 'sent', issue: 1 }, missingLabels: [] })
    expect(gh.issues[0]).toMatchObject({ title: 'Timeline is empty', labels: ['bug', 'needs-decision'] })
    expect(gh.issues[0]!.body).toMatch(/^Sammy saw nothing\. `@octocat`\n\n<!-- hub-report-[0-9a-f]{24} -->$/)
    expect((await owner.post(`/api/reports/${ID}/send`, { version: 3, confirmed: ['Sammy'] })).status).toBe(400)
    expect(gh.issues).toHaveLength(1)
  })

  it('creates one issue when GitHub’s answer was lost, and keeps the draft when refused', async () => {
    const gh = fakeGitHub()
    const { owner, kid } = await family({ github: gh.github })
    await kid.post('/api/reports', report())
    await owner.call('PUT', `/api/reports/${ID}/draft`, draftOf())
    gh.state.next = 'refuse'
    expect(await owner.post(`/api/reports/${ID}/send`, { version: 2 })).toMatchObject({ status: 502, body: { error: 'github_refused' } })
    gh.state.next = 'lose'
    expect(await owner.post(`/api/reports/${ID}/send`, { version: 2 })).toMatchObject({ status: 502, body: { error: 'github_unreachable' } })
    expect(gh.state.finds).toBe(0) // a clear refusal made nothing, so there was nothing to look for
    expect((await owner.get<Full>(`/api/reports/${ID}`)).body.report).toMatchObject({ state: 'new', draft: { title: 'Timeline is empty' } })
    const again = await owner.post(`/api/reports/${ID}/send`, { version: 2 })
    expect(again.body).toMatchObject({ report: { state: 'sent', issue: 1 }, alreadyMade: true })
    expect(gh.issues).toHaveLength(1)
  })

  it('does not send the same report twice at once', async () => {
    const gh = fakeGitHub()
    const create = gh.github.create
    gh.github.create = async (i) => (await new Promise((r) => setTimeout(r, 50)), create(i))
    const { owner, kid } = await family({ github: gh.github })
    await kid.post('/api/reports', report())
    await owner.call('PUT', `/api/reports/${ID}/draft`, draftOf())
    const two = await Promise.all([owner.post(`/api/reports/${ID}/send`, { version: 2 }), owner.post(`/api/reports/${ID}/send`, { version: 2 })])
    expect(two.map((r) => r.status).sort()).toEqual([200, 409])
    expect(gh.issues).toHaveLength(1)
  })

  it('works by hand without a token, and can close, reopen and delete', async () => {
    const { owner, kid } = await family()
    await kid.post('/api/reports', report())
    expect((await owner.get('/api/reports')).body).toMatchObject({ github: { repo: 'deanbirnie/family-hub', direct: false } })
    expect((await owner.post(`/api/reports/${ID}/send`, { version: 1 })).body).toMatchObject({ error: 'no_token' })
    expect((await owner.post(`/api/reports/${ID}/state`, { version: 1, state: 'sent', issue: 'x' })).status).toBe(400)
    expect((await owner.post(`/api/reports/${ID}/state`, { version: 1, state: 'sent', issue: 12 })).body).toMatchObject({ report: { state: 'sent', issue: 12 } })
    expect((await owner.post(`/api/reports/${ID}/state`, { version: 2, state: 'new' })).body).toMatchObject({ report: { state: 'new', issue: null } })
    expect((await owner.post(`/api/reports/${ID}/state`, { version: 3, state: 'closed', as: 'duplicate' })).body).toMatchObject({ report: { state: 'closed', closedAs: 'duplicate' } })
    expect((await owner.del(`/api/reports/${ID}`)).status).toBe(204)
    expect((await owner.get(`/api/reports/${ID}`)).status).toBe(404)
  })
})

describe('talking to GitHub', () => {
  let github: Server | undefined
  afterEach(() => void github?.close())
  const at = async (answer: (req: { method: string; url: string; auth: string; body: string }) => { status: number; body?: unknown; headers?: Record<string, string>; drop?: boolean }) => {
    const seen: { method: string; url: string; auth: string; agent: string; body: string }[] = []
    github = createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        const r = { method: req.method!, url: req.url!, auth: req.headers.authorization ?? '', agent: req.headers['user-agent'] ?? '', body }
        seen.push(r)
        const a = answer(r)
        if (a.drop) return void req.socket.destroy()
        res.writeHead(a.status, a.headers).end(JSON.stringify(a.body ?? {}))
      })
    })
    await new Promise<void>((r) => github!.listen(0, '127.0.0.1', r))
    return { seen, client: createGitHub(githubConfigFromEnv({ FAMILY_HUB_GITHUB_TOKEN: TOKEN, FAMILY_HUB_GITHUB_API: `http://127.0.0.1:${(github.address() as AddressInfo).port}` })) }
  }
  const issue = { title: 't', body: 'b', labels: ['bug'] }

  it('creates and finds issues in the one repository', async () => {
    const { seen, client } = await at((r) => (r.method === 'POST' ? { status: 201, body: { number: 7, labels: [{ name: 'bug' }] } } : { status: 200, body: [{ number: 9, body: null }, { number: 7, body: 'x hub-report-1 y' }] }))
    expect(await client.create(issue)).toEqual({ number: 7, labels: ['bug'] })
    expect(await client.find('hub-report-1', 0)).toBe(7)
    expect(await client.find('hub-report-2', 0)).toBeNull()
    expect(seen[0]).toMatchObject({ url: '/repos/deanbirnie/family-hub/issues', auth: `Bearer ${TOKEN}`, agent: 'family-hub' })
    expect(JSON.parse(seen[0]!.body)).toEqual(issue)
  })

  it.each([
    [401, {}, 'refused', false],
    [403, {}, 'refused', false],
    [403, { 'x-ratelimit-remaining': '0' }, 'limited', false],
    [404, {}, 'refused', false],
    [302, { location: 'https://example.com' }, 'rejected', false],
    [422, {}, 'rejected', false],
    [503, {}, 'unreachable', true],
  ])('explains a %i', async (status, headers, code, unknown) => {
    const { client, seen } = await at(() => ({ status, headers }))
    const e = await client.create(issue).catch((x: unknown) => x)
    expect(e).toMatchObject({ code, unknown })
    expect(String(e)).not.toContain(TOKEN)
    expect(seen).toHaveLength(1)
  })

  it('says it does not know when the answer is lost', async () => {
    const { client } = await at(() => ({ status: 0, drop: true }))
    await expect(client.create(issue)).rejects.toMatchObject({ code: 'unreachable', unknown: true })
    await expect(client.find('x', 0)).rejects.toMatchObject({ code: 'unreachable', unknown: false })
  })

  it('refuses settings that cannot work, without quoting the token', () => {
    expect(githubConfigFromEnv({})).toEqual({ repo: 'deanbirnie/family-hub', token: '', api: 'https://api.github.com' })
    expect(() => githubConfigFromEnv({ FAMILY_HUB_GITHUB_REPO: 'https://github.com/a/b' })).toThrow('owner/name')
    expect(() => githubConfigFromEnv({ FAMILY_HUB_GITHUB_API: 'https://example.com' })).toThrow('this machine')
    let message = ''
    try {
      githubConfigFromEnv({ FAMILY_HUB_GITHUB_TOKEN: 'ghp_oops oops' })
    } catch (e) {
      message = String(e)
    }
    expect(message).toMatch(/not a GitHub token/)
    expect(message).not.toContain('oops')
  })
})
