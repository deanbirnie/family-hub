/**
 * From a report to a GitHub issue (issue #96): the first draft, with only
 * what may be public, and a check for private details left in it. The
 * repository is public, so the owner reads and confirms every issue.
 */
import type { Services } from './app.ts'
import { hubAddress } from './notifications.ts'
import type { Details } from './report-details.ts'

export interface Draft {
  title: string
  body: string
  label: 'bug' | 'enhancement'
  needsDecision: boolean
}

export interface ReportText {
  kind: 'broken' | 'change'
  text: string
  expected: string
}

/** Puts "@name" in code marks, so nobody on GitHub is notified by it. */
export const quiet = (text: string) => text.replace(/(^|[^\w`@/.])@([A-Za-z0-9][A-Za-z0-9-]*)/g, '$1`@$2`')

/** The browser or Android version, without the phone's model or a full version number. */
export function agentInPublic(agent: string): string {
  const android = /Android (\d+)/.exec(agent)
  const browser = [/(Edg)\/(\d+)/, /(OPR)\/(\d+)/, /(Firefox)\/(\d+)/, /(Chrome)\/(\d+)/, /Version\/(\d+).*(Safari)/].map((r) => r.exec(agent)).find(Boolean)
  const name = browser && (browser[2] === 'Safari' ? `Safari ${browser[1]}` : `${{ Edg: 'Edge', OPR: 'Opera' }[browser[1]!] ?? browser[1]} ${browser[2]}`)
  return [name, android && `Android ${android[1]}`].filter(Boolean).join(', ') || 'not known'
}

function publicDetails(d: Details, serverVersion: string): string {
  const lines = [
    `- Page: \`${d.page}\``,
    `- App: ${d.app === 'android' ? 'Android' : 'web'} ${d.version || 'unknown'}, server ${serverVersion}`,
    `- Browser: ${agentInPublic(d.agent)}`,
    `- Screen: ${d.screen.width} × ${d.screen.height}, ${d.theme}`,
  ]
  if (d.dialogOpen) lines.push('- Reported from inside a dialog')
  const requests = [...new Set(d.requests.map((r) => `\`${r.method} ${r.path}\`: ${r.status || 'no answer'}${r.code ? ` (${r.code})` : ''}`))]
  if (requests.length) lines.push('- Failed requests just before:', ...requests.map((r) => `  - ${r}`))
  if (d.errors.length) {
    lines.push('- Errors just before:')
    for (const e of d.errors) lines.push(`  - ${e.name}${e.message ? `: ${e.message}` : ''}${e.frames.length ? ` at \`${e.frames.slice(0, 4).join('`, `')}\`` : ''}`)
  }
  return lines.join('\n')
}

/** The first draft, laid out as docs/WORKFLOW.md asks. Leaves out who reported it, when, and everything else about them. */
export function firstDraft(r: ReportText, details: Details | null, serverVersion: string): Draft {
  const broken = r.kind === 'broken'
  const line = r.text.split('\n').find((l) => l.trim())?.trim() ?? ''
  const title = line.length > 80 ? `${line.slice(0, 77).trimEnd()}…` : line
  const body = [
    '## Goal\n',
    broken ? 'Fix the problem described below.' : 'Make the change described below.',
    `\n## ${broken ? 'Current behaviour' : 'What should change'}\n`,
    r.text.trim(),
    ...(broken && r.expected.trim() ? ['\n## Expected\n', r.expected.trim()] : []),
    '\n## Scope and exclusions\n',
    'To settle.',
    '\n## Acceptance tests\n',
    broken ? '- [ ] The problem no longer happens, with a test that covers it.' : '- [ ] The change works on the web and in the Android app.',
    '\n## Dependencies\n',
    'None known.',
    '\n## Data protection\n',
    'No new stored data expected.',
    ...(details ? ['\n## Technical details\n', publicDetails(details, serverVersion)] : []),
  ].join('\n')
  return { title: quiet(title), body: quiet(body), label: broken ? 'bug' : 'enhancement', needsDecision: false }
}

export interface PrivateMatch {
  /** What it looks like: "A family name", "An email address"… */
  what: string
  match: string
}

const PATTERNS: [string, RegExp][] = [
  ['An email address', /[^\s@<>()[\]`"',;:]+@[^\s@<>()[\]`"',;:]+\.[A-Za-z]{2,}/g],
  ['An ID number', /(?<!\d)\d{6}[ -]?\d{4}[ -]?\d{3}(?!\d)/g],
  ['A phone number', /(?<![\w.])(?:\+\d{1,3}[ -]?|0)\d{2}[ -]?\d{3}[ -]?\d{4}(?!\d)/g],
  ['A location', /-?\d{1,3}\.\d{4,}/g],
  ['A long code', /(?<![\w-])(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{20,}(?![\w-]|\.m?js)/g],
]
/** Words in names that are ordinary words here. */
const COMMON = new Set(['the', 'and', 'family', 'hub', 'home', 'parent', 'member', 'child', 'test', 'user', 'admin', 'van', 'der', 'den'])
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Likely private details in an issue: names from the hub, its address, and things shaped like numbers and codes. An aid, not a guarantee. */
export function findPrivate(s: Services, draft: Pick<Draft, 'title' | 'body'>): PrivateMatch[] {
  const text = `${draft.title}\n${draft.body}`
  const names = new Set<string>()
  const add = (name: string) => {
    if (name.trim().length >= 2) names.add(name.trim())
    for (const word of name.split(/[\s-]+/)) if (word.length >= 3 && !COMMON.has(word.toLowerCase())) names.add(word)
  }
  for (const u of s.db.prepare('SELECT username, display_name FROM users').all() as { username: string; display_name: string }[]) {
    add(u.username)
    add(u.display_name)
  }
  for (const p of s.db.prepare('SELECT display_name FROM family_profiles').all() as { display_name: string }[]) add(p.display_name)
  add((s.db.prepare("SELECT value FROM settings WHERE key = 'family_name'").get() as { value: string } | undefined)?.value ?? '')
  const out: PrivateMatch[] = []
  const found = (what: string, match: string) => {
    if (!out.some((m) => m.match.toLowerCase() === match.toLowerCase())) out.push({ what, match })
  }
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    const hit = new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, 'iu').exec(text)
    if (hit) found('A name from the hub', hit[0])
  }
  const host = hubAddress(s) && new URL(hubAddress(s)).host
  if (host && text.toLowerCase().includes(host.toLowerCase())) found('The hub’s address', host)
  for (const [what, pattern] of PATTERNS) for (const hit of text.matchAll(pattern)) found(what, hit[0])
  return out
}
