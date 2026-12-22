/**
 * Reports to the owner (issue #96). Anyone signed in can send one; only the
 * person named in FAMILY_HUB_REPORTS_TO sees them, is told about them and
 * turns them into GitHub issues. Unset, or matching no active account, the
 * feature is off and these routes answer "not found".
 *
 * GitHub issues are public. Nothing is sent until the owner has saved the
 * text, confirmed anything that looks private, and pressed the button.
 *
 * Kept apart so it can be removed: see "Report button" in docs/ROADMAP.md.
 */
import { randomBytes } from 'node:crypto'
import type { Api, AuthedCtx, Services } from '../app.ts'
import { GitHubProblem } from '../github.ts'
import { HttpError, optStr, readJson, str } from '../http.ts'
import { RateLimiter } from '../limits.ts'
import { getSettings, sendTo, subscriptionsOf } from '../notifications.ts'
import { cleanDetails, MAX_DETAILS_BYTES, type Details } from '../report-details.ts'
import { findPrivate, firstDraft, quiet, type Draft } from '../report-issue.ts'

const MAX_REPORTS = 1000
const PER_HOUR = 10
export const KEEP_DONE_MS = 90 * 24 * 60 * 60_000

interface Sealed {
  kind: 'broken' | 'change'
  text: string
  expected: string
  role: 'admin' | 'member'
  serverVersion: string
  details: Details | null
  draft: Draft | null
  /** Hidden in the issue, so one that was created is found again if GitHub's answer was lost. */
  marker: string
  /** When creating the issue was last tried without a clear answer. */
  triedAt: number | null
  closedAs: string
}

interface Row {
  id: string
  user_id: string
  state: 'new' | 'sent' | 'closed'
  sealed: string
  version: number
  issue_number: number | null
  created_at: number
  done_at: number | null
}

const newMarker = () => `hub-report-${randomBytes(12).toString('hex')}`

/** The account that receives reports, or null when the feature is off. */
export function reportsOwner(s: Services): string | null {
  if (!s.config.reportsTo) return null
  const row = s.db.prepare('SELECT id FROM users WHERE username = ? AND disabled = 0').get(s.config.reportsTo) as { id: string } | undefined
  return row?.id ?? null
}

/** Deletes reports 90 days after they were sent or closed. */
export function pruneReports(s: Services): void {
  s.db.prepare("DELETE FROM reports WHERE state != 'new' AND done_at < ?").run(s.now() - KEEP_DONE_MS)
}

/** Tells the owner, on their devices only, unless they turned it off. */
async function tellOwner(s: Services, owner: string, id: string): Promise<void> {
  const settings = getSettings(s, owner)
  if (!settings.enabled || !settings.reports) return
  for (const route of subscriptionsOf(s, owner)) {
    await sendTo(s, route, { title: 'Family Hub', body: 'Someone sent a report. Tap to see.', tag: `report-${id}`, url: '/reports' }).catch(() => undefined)
  }
}

export function reportRoutes(api: Api, s: Services): void {
  const { db } = s
  const perPerson = new RateLimiter(PER_HOUR, 60 * 60_000)
  /** Reports being sent to GitHub now: nothing else may change them meanwhile. */
  const sending = new Set<string>()

  const seal = (id: string, value: Sealed) => s.serverKey.seal(JSON.stringify(value), 'report', id)
  const open = (row: Row) => JSON.parse(s.serverKey.open(row.sealed, 'report', row.id)) as Sealed
  const get = (id: string) => {
    const row = db.prepare('SELECT * FROM reports WHERE id = ?').get(id) as unknown as Row | undefined
    if (!row) throw new HttpError(404, 'That report has been deleted.', 'not_found')
    return row
  }
  const idle = (row: Row) => {
    if (sending.has(row.id)) throw new HttpError(409, 'This report is being sent to GitHub. Wait a moment.', 'busy')
    return row
  }
  const at = (row: Row, version: unknown) => {
    if (version !== row.version) throw new HttpError(409, 'This report was changed in another window. Open it again.', 'edit_conflict')
    return row
  }
  const nameOf = (id: string) => (db.prepare('SELECT display_name FROM users WHERE id = ?').get(id) as { display_name: string } | undefined)?.display_name ?? ''
  const waiting = () => (db.prepare("SELECT COUNT(*) AS n FROM reports WHERE state = 'new'").get() as { n: number }).n

  /** A route for the owner alone. */
  const owner = (method: string, path: string, handler: (ctx: AuthedCtx) => unknown) =>
    api.authed(method, path, {}, (ctx) => {
      const id = reportsOwner(s)
      if (!id) throw new HttpError(404, 'Not found.', 'not_found')
      if (ctx.user.id !== id) throw new HttpError(403, 'Only the person who receives reports can do that.', 'forbidden')
      return handler(ctx)
    })

  const summary = (row: Row, v: Sealed) => ({
    id: row.id,
    state: row.state,
    kind: v.kind,
    text: v.text,
    from: nameOf(row.user_id),
    at: row.created_at,
    issue: row.issue_number,
    closedAs: v.closedAs,
  })
  const full = (row: Row) => {
    const v = open(row)
    return {
      ...summary(row, v),
      version: row.version,
      expected: v.expected,
      role: v.role,
      serverVersion: v.serverVersion,
      details: v.details,
      draft: v.draft ?? firstDraft(v, v.details, v.serverVersion),
    }
  }
  /** Saves a change; the state's own columns follow from it. */
  const save = (row: Row, v: Sealed, state: Row['state'] = row.state, issue: number | null = row.issue_number) => {
    const done = state === 'new' ? null : state === row.state ? row.done_at : s.now()
    db.prepare('UPDATE reports SET sealed = ?, state = ?, issue_number = ?, done_at = ?, updated_at = ?, version = version + 1 WHERE id = ?').run(seal(row.id, v), state, issue, done, s.now(), row.id)
    return get(row.id)
  }
  /** Notes when an issue was tried. Not a change the owner made, so the version stays. */
  const noteTried = (row: Row, v: Sealed, triedAt: number | null) => {
    db.prepare('UPDATE reports SET sealed = ? WHERE id = ?').run(seal(row.id, { ...v, triedAt }), row.id)
  }

  /** What the app needs to know: whether to show the button, and to whom the reports page. */
  api.authed('GET', '/api/reports/status', {}, (ctx) => {
    const id = reportsOwner(s)
    const mine = id !== null && id === ctx.user.id
    return { on: id !== null, owner: mine, waiting: mine ? waiting() : 0 }
  })

  api.authed('POST', '/api/reports', {}, async (ctx) => {
    const to = reportsOwner(s)
    if (!to) throw new HttpError(404, 'Not found.', 'not_found')
    const body = await readJson(ctx.req)
    // The app chooses the ID, so sending again after a lost answer adds nothing.
    const id = str(body, 'id', { max: 64 })
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) throw new HttpError(400, 'That report has no proper ID.', 'invalid')
    if (body.kind !== 'broken' && body.kind !== 'change') throw new HttpError(400, 'Say whether something is broken or should change.', 'invalid')
    const text = str(body, 'text', { max: 4000 })
    const expected = optStr(body, 'expected', 2000) ?? ''
    if (body.details && JSON.stringify(body.details).length > MAX_DETAILS_BYTES) throw new HttpError(400, 'The technical details are too long.', 'invalid')
    const existing = db.prepare('SELECT user_id FROM reports WHERE id = ?').get(id) as { user_id: string } | undefined
    if (existing) {
      if (existing.user_id !== ctx.user.id) throw new HttpError(409, 'Send the report again.', 'conflict')
      return { id }
    }
    if (!perPerson.hit(ctx.user.id, s.now())) throw new HttpError(429, 'That is a lot of reports in an hour. Try again later.', 'too_many')
    if ((db.prepare('SELECT COUNT(*) AS n FROM reports').get() as { n: number }).n >= MAX_REPORTS) throw new HttpError(400, 'There are too many reports waiting. Ask for some to be cleared.', 'full')
    const v: Sealed = {
      kind: body.kind,
      text,
      expected: body.kind === 'broken' ? expected : '',
      role: ctx.user.role,
      serverVersion: s.config.version,
      details: cleanDetails(body.details),
      draft: null,
      marker: newMarker(),
      triedAt: null,
      closedAs: '',
    }
    const now = s.now()
    db.prepare("INSERT INTO reports (id, user_id, state, sealed, created_at, updated_at) VALUES (?, ?, 'new', ?, ?, ?)").run(id, ctx.user.id, seal(id, v), now, now)
    s.audit('report.added', ctx, ctx.user.id)
    // Not waited for: a slow push service must not hold up the person reporting.
    if (to !== ctx.user.id) void tellOwner(s, to, id).catch((e) => console.error('Telling the owner about a report failed', e))
    return { id }
  })

  owner('GET', '/api/reports', () => ({
    reports: (db.prepare('SELECT * FROM reports ORDER BY created_at DESC, id').all() as unknown as Row[]).map((row) => summary(row, open(row))),
    github: { repo: s.github.repo, direct: s.github.configured },
  }))

  owner('GET', '/api/reports/:id', (ctx) => ({ report: full(get(ctx.params.id!)) }))

  /** Saves the draft issue and answers what in it looks private. "@name" comes back in code marks. */
  owner('PUT', '/api/reports/:id/draft', async (ctx) => {
    const body = await readJson(ctx.req)
    const row = at(idle(get(ctx.params.id!)), body.version)
    if (row.state !== 'new') throw new HttpError(400, 'This report has been dealt with. Reopen it first.', 'invalid')
    if (body.label !== 'bug' && body.label !== 'enhancement') throw new HttpError(400, 'Choose a label.', 'invalid')
    const draft: Draft = {
      title: quiet(str(body, 'title', { max: 200 }).replace(/\s+/g, ' ')),
      body: quiet(str(body, 'body', { max: 20_000 })),
      label: body.label,
      needsDecision: body.needsDecision === true,
    }
    const saved = save(row, { ...open(row), draft })
    return { report: full(saved), private: findPrivate(s, draft) }
  })

  /** Creates the issue: the draft exactly as saved, and only once everything that looks private is confirmed. */
  owner('POST', '/api/reports/:id/send', async (ctx) => {
    const body = await readJson(ctx.req)
    const row = at(idle(get(ctx.params.id!)), body.version)
    if (row.state !== 'new') throw new HttpError(400, 'This report has already been dealt with.', 'invalid')
    if (!s.github.configured) throw new HttpError(400, 'The hub has no GitHub token. Use GitHub’s own page instead.', 'no_token')
    const v = open(row)
    const draft = v.draft
    if (!draft) throw new HttpError(400, 'Check the issue first.', 'invalid')
    const confirmed = Array.isArray(body.confirmed) ? body.confirmed : []
    if (findPrivate(s, draft).some((p) => !confirmed.includes(p.match))) throw new HttpError(400, 'Something in the issue looks private. Change it, or confirm it may be public.', 'private')

    const labels = [draft.label, ...(draft.needsDecision ? ['needs-decision'] : [])]
    sending.add(row.id)
    try {
      // An earlier try whose answer was lost may have worked.
      let number = v.triedAt === null ? null : await s.github.find(v.marker, v.triedAt - 10 * 60_000)
      const found = number !== null
      let missing: string[] = []
      if (number === null) {
        // Recorded first, so even a crash of the hub here cannot lead to a second issue.
        noteTried(row, v, v.triedAt ?? s.now())
        const made = await s.github.create({ title: draft.title, body: `${draft.body}\n\n<!-- ${v.marker} -->`, labels })
        number = made.number
        missing = labels.filter((l) => !made.labels.includes(l))
      }
      const saved = save(row, { ...v, triedAt: null }, 'sent', number)
      s.audit('report.sent', ctx, ctx.user.id, `issue ${number}`)
      return { report: full(saved), missingLabels: missing, alreadyMade: found }
    } catch (e) {
      if (!(e instanceof GitHubProblem)) throw e
      // A clear refusal of a first try created nothing. Anything else is looked up next time.
      if (!e.unknown && v.triedAt === null) noteTried(row, v, null)
      throw new HttpError(502, `${e.message} The draft is kept.`, `github_${e.code}`)
    } finally {
      sending.delete(row.id)
    }
  })

  /** Close, reopen, or record an issue the owner made on GitHub's own page. */
  owner('POST', '/api/reports/:id/state', async (ctx) => {
    const body = await readJson(ctx.req)
    const row = at(idle(get(ctx.params.id!)), body.version)
    const v = open(row)
    if (body.state === 'closed') {
      if (body.as !== 'done' && body.as !== 'duplicate' && body.as !== 'not needed') throw new HttpError(400, 'Say why it is closed.', 'invalid')
      const saved = save(row, { ...v, closedAs: body.as }, 'closed')
      s.audit('report.closed', ctx, ctx.user.id, body.as)
      return { report: full(saved) }
    }
    if (body.state === 'new') {
      const saved = save(row, { ...v, closedAs: '', marker: newMarker(), triedAt: null }, 'new', null)
      s.audit('report.reopened', ctx, ctx.user.id)
      return { report: full(saved) }
    }
    if (body.state === 'sent') {
      const n = body.issue
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 1e9) throw new HttpError(400, 'Enter the issue’s number.', 'invalid')
      const saved = save(row, { ...v, closedAs: '', triedAt: null }, 'sent', n)
      s.audit('report.sent', ctx, ctx.user.id, `issue ${n}, by hand`)
      return { report: full(saved) }
    }
    throw new HttpError(400, 'Unknown state.', 'invalid')
  })

  owner('DELETE', '/api/reports/:id', (ctx) => {
    const row = idle(get(ctx.params.id!))
    db.prepare('DELETE FROM reports WHERE id = ?').run(row.id)
    s.audit('report.deleted', ctx, ctx.user.id)
    return undefined
  })
}
