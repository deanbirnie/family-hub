/**
 * The owner's reports (issue #96), on the web: read them, turn one into a
 * GitHub issue, or close it. GitHub is public, so an issue goes in two steps:
 * edit the draft, then see exactly what will be public and confirm it.
 */
import { ArrowLeft, Copy, ExternalLink, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { confirmAction } from '../confirm.tsx'
import { formatDateTime } from '../format.ts'
import type { HubContext } from '../Shell.tsx'
import { Badge, Banner, Button, Card, Field, PageHeader, Spinner, Tabs, useAction, useLoad } from '../ui.tsx'
import { DetailsList } from './DetailsList.tsx'
import type { Details } from './store.ts'

type ReportState = 'new' | 'sent' | 'closed'
interface Summary {
  id: string
  state: ReportState
  kind: 'broken' | 'change'
  text: string
  from: string
  at: number
  issue: number | null
  closedAs: string
}
interface Draft {
  title: string
  body: string
  label: 'bug' | 'enhancement'
  needsDecision: boolean
}
interface Full extends Summary {
  version: number
  expected: string
  role: 'admin' | 'member'
  serverVersion: string
  details: Details | null
  draft: Draft
}
interface GitHubInfo {
  repo: string
  /** The hub has a token, so it creates issues itself. */
  direct: boolean
}
interface Private {
  what: string
  match: string
}

const KIND = { broken: 'Broken', change: 'Change' }
const labelsOf = (d: Draft) => [d.label, ...(d.needsDecision ? ['needs-decision'] : [])]

/** GitHub's new-issue page, filled in; without the text when that would make the link too long for GitHub. */
export function newIssueLink(repo: string, d: Draft): { url: string; whole: boolean } {
  const link = (body: string) => `https://github.com/${repo}/issues/new?${new URLSearchParams({ title: d.title, labels: labelsOf(d).join(','), ...(body ? { body } : {}) })}`
  const url = link(d.body)
  return url.length <= 7000 ? { url, whole: true } : { url: link(''), whole: false }
}

export function ReportsPage({ ctx }: { ctx: HubContext }) {
  const { api } = ctx.platform
  const [tab, setTab] = useState<ReportState>('new')
  const [openId, setOpenId] = useState<string | null>(null)
  const { data, error, reload } = useLoad(() => api.get<{ reports: Summary[]; github: GitHubInfo }>('/api/reports'))
  const changed = () => {
    reload()
    ctx.reports.reload()
  }
  if (openId && data) return <OneReport key={openId} ctx={ctx} id={openId} github={data.github} onBack={() => setOpenId(null)} onChanged={changed} />
  const count = (s: ReportState) => data?.reports.filter((r) => r.state === s).length ?? 0
  const shown = data?.reports.filter((r) => r.state === tab) ?? []
  return (
    <div className="page">
      <PageHeader title="Reports" subtitle="What the family has reported. Only you see this page. Sent and closed reports are deleted after 90 days." />
      {error && <Banner kind="error">{error}</Banner>}
      {!data && !error && <Spinner />}
      {data && (
        <>
          <Tabs
            label="Reports"
            tabs={[
              ['new', `New (${count('new')})`],
              ['sent', `Sent (${count('sent')})`],
              ['closed', `Closed (${count('closed')})`],
            ]}
            value={tab}
            onChange={setTab}
          />
          <Card>
            {shown.length === 0 && <p className="muted">{tab === 'new' ? 'No new reports.' : 'Nothing here.'}</p>}
            <ul className="item-list">
              {shown.map((r) => (
                <li key={r.id}>
                  <button className="item-main link-row" onClick={() => setOpenId(r.id)}>
                    <div>
                      <Badge tone={r.kind === 'broken' ? 'warning' : 'accent'}>{KIND[r.kind]}</Badge> <span className="report-line">{r.text}</span>
                    </div>
                    <div className="muted small">
                      {r.from}, {formatDateTime(r.at)}
                      {r.issue && `, issue ${r.issue}`}
                      {r.closedAs && `, ${r.closedAs}`}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </div>
  )
}

function OneReport({ ctx, id, github, onBack, onChanged }: { ctx: HubContext; id: string; github: GitHubInfo; onBack: () => void; onChanged: () => void }) {
  const { api } = ctx.platform
  const path = `/api/reports/${encodeURIComponent(id)}`
  const [report, setReport] = useState<Full | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [note, setNote] = useState('')
  const { error } = useLoad(async () => setReport((await api.get<{ report: Full }>(path)).report))
  const update = (r: Full, text = '') => {
    setReport(r)
    setNote(text)
    onChanged()
  }
  const state = useAction(async (body: object) => {
    update((await api.post<{ report: Full }>(`${path}/state`, { version: report!.version, ...body })).report)
    setPreparing(false)
  })
  const remove = useAction(async () => {
    if (!(await confirmAction('Delete this report?', 'It is removed from the hub. An issue already on GitHub stays.'))) return
    await api.del(path)
    onChanged()
    onBack()
  })
  return (
    <div className="page">
      <button className="link report-back" onClick={onBack}>
        <ArrowLeft size={16} aria-hidden /> Reports
      </button>
      {error && <Banner kind="error">{error}</Banner>}
      {!report && !error && <Spinner />}
      {report && (
        <>
          <PageHeader title={report.kind === 'broken' ? 'Something is broken' : 'Something should change'} subtitle={`${report.from} (${report.role === 'admin' ? 'parent' : 'member'}), ${formatDateTime(report.at)}`} />
          {note && <Banner kind="warning">{note}</Banner>}
          <Card title={report.kind === 'broken' ? 'What happened' : 'What they would like'}>
            <p className="report-text">{report.text}</p>
            {report.expected && (
              <>
                <h3>What they expected</h3>
                <p className="report-text">{report.expected}</p>
              </>
            )}
            {report.details ? (
              <details>
                <summary>Technical details</summary>
                <DetailsList details={report.details} serverVersion={report.serverVersion} />
              </details>
            ) : (
              <p className="muted small">Sent without technical details.</p>
            )}
          </Card>
          {report.state === 'new' && preparing ? (
            <PrepareIssue api={api} path={path} report={report} github={github} onSaved={setReport} onDone={update} onMade={(issue) => state.run({ state: 'sent', issue })} onCancel={() => setPreparing(false)} />
          ) : (
            <Card title={report.state === 'new' ? 'What next?' : report.state === 'sent' ? 'Sent to GitHub' : `Closed: ${report.closedAs}`}>
              {report.issue && (
                <p>
                  <a href={`https://github.com/${github.repo}/issues/${report.issue}`} target="_blank" rel="noopener noreferrer">
                    Issue {report.issue} on GitHub <ExternalLink size={14} aria-hidden />
                  </a>
                </p>
              )}
              <div className="row">
                {report.state === 'new' ? (
                  <>
                    <Button onClick={() => setPreparing(true)}>Prepare issue</Button>
                    {(['done', 'duplicate', 'not needed'] as const).map((as) => (
                      <Button key={as} variant="secondary" busy={state.busy} onClick={() => void state.run({ state: 'closed', as })}>
                        Close: {as}
                      </Button>
                    ))}
                  </>
                ) : (
                  <Button variant="secondary" busy={state.busy} onClick={() => void state.run({ state: 'new' })}>
                    Reopen
                  </Button>
                )}
                <Button variant="danger" icon={<Trash2 size={16} aria-hidden />} busy={remove.busy} onClick={() => void remove.run()}>
                  Delete
                </Button>
              </div>
            </Card>
          )}
          {(state.error || remove.error) && <Banner kind="error">{state.error || remove.error}</Banner>}
        </>
      )}
    </div>
  )
}

function PrepareIssue({
  api,
  path,
  report,
  github,
  onSaved,
  onDone,
  onMade,
  onCancel,
}: {
  api: HubContext['platform']['api']
  path: string
  report: Full
  github: GitHubInfo
  onSaved: (r: Full) => void
  onDone: (r: Full, note: string) => void
  onMade: (issue: number) => Promise<void>
  onCancel: () => void
}) {
  const [draft, setDraft] = useState(report.draft)
  /** Set once checked: what looks private in the saved draft. */
  const [found, setFound] = useState<Private[] | null>(null)
  const [confirmed, setConfirmed] = useState<string[]>([])
  const [number, setNumber] = useState('')
  const [copied, setCopied] = useState(false)
  const change = (d: Partial<Draft>) => setDraft({ ...draft, ...d })
  const check = useAction(async () => {
    const r = await api.request<{ report: Full; private: Private[] }>('PUT', `${path}/draft`, { version: report.version, ...draft })
    onSaved(r.report)
    setDraft(r.report.draft)
    setConfirmed([])
    setFound(r.private)
  })
  const send = useAction(async () => {
    const r = await api.post<{ report: Full; missingLabels: string[]; alreadyMade: boolean }>(`${path}/send`, { version: report.version, confirmed })
    onDone(
      r.report,
      r.alreadyMade
        ? 'An earlier try had already created this issue, so no second one was made. Later changes to the draft are not in it.'
        : r.missingLabels.length
          ? `GitHub did not add the label ${r.missingLabels.join(', ')}. Add it on the issue.`
          : '',
    )
  })
  const made = useAction(async () => onMade(Number(number)))

  if (!found) {
    return (
      <Card title="Prepare the issue">
        <form className="stack" onSubmit={(e) => (e.preventDefault(), void check.run())}>
          <Banner kind="info">GitHub issues are public. Take out names and anything private; who reported it is already left out.</Banner>
          <Field label="Title" value={draft.title} maxLength={200} required onChange={(e) => change({ title: e.target.value })} />
          <div className="field">
            <label htmlFor="issue-label">Label</label>
            <select id="issue-label" className="select" value={draft.label} onChange={(e) => change({ label: e.target.value as Draft['label'] })}>
              <option value="bug">bug</option>
              <option value="enhancement">enhancement</option>
            </select>
          </div>
          <label className="check">
            <input type="checkbox" checked={draft.needsDecision} onChange={(e) => change({ needsDecision: e.target.checked })} />
            <span>Needs a decision from me first (needs-decision)</span>
          </label>
          <div className="field">
            <label htmlFor="issue-body">Text</label>
            <textarea id="issue-body" className="textarea report-body" rows={18} maxLength={20_000} required value={draft.body} onChange={(e) => change({ body: e.target.value })} />
          </div>
          {check.error && <Banner kind="error">{check.error}</Banner>}
          <div className="row">
            <Button type="submit" busy={check.busy}>
              Save and check
            </Button>
            <Button type="button" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </form>
      </Card>
    )
  }

  const ready = found.every((p) => confirmed.includes(p.match))
  const link = newIssueLink(github.repo, draft)
  const copy = () => void navigator.clipboard?.writeText(draft.body).then(() => setCopied(true))
  return (
    <Card title="This will be public">
      <div className="stack">
        <p>
          Anyone can read issues in <strong>{github.repo}</strong>, and copies can outlive a deletion. This is exactly what will be there
          {github.direct && ', with a hidden random reference that stops it being created twice'}:
        </p>
        <div className="report-preview">
          <h3>{draft.title}</h3>
          <p className="muted small">Labels: {labelsOf(draft).join(', ')}</p>
          <pre>{draft.body}</pre>
        </div>
        {found.length > 0 && (
          <fieldset className="report-private">
            <legend>These look private. Go back and change them, or tick each one that may be public.</legend>
            {found.map((p) => (
              <label key={p.match} className="check">
                <input type="checkbox" checked={confirmed.includes(p.match)} onChange={(e) => setConfirmed(e.target.checked ? [...confirmed, p.match] : confirmed.filter((m) => m !== p.match))} />
                <span>
                  {p.what}: <strong>{p.match}</strong>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {send.error && <Banner kind="error">{send.error}</Banner>}
        <div className="row">
          {github.direct && (
            <Button disabled={!ready} busy={send.busy} onClick={() => void send.run()}>
              Create issue
            </Button>
          )}
          <Button variant="secondary" disabled={send.busy} onClick={() => setFound(null)}>
            Back to editing
          </Button>
        </div>
        {(!github.direct || send.error) && ready && (
          <div className="stack report-by-hand">
            <h3>{github.direct ? 'Or create it on GitHub yourself' : 'Create it on GitHub'}</h3>
            {!link.whole && <p>The text is too long for a link: copy it, then paste it into the issue.</p>}
            <div className="row">
              <a className="btn btn-secondary" href={link.url} target="_blank" rel="noopener noreferrer">
                <ExternalLink size={16} aria-hidden />
                <span>Open GitHub’s page</span>
              </a>
              <Button variant="ghost" icon={<Copy size={16} aria-hidden />} onClick={copy}>
                {copied ? 'Copied' : 'Copy the text'}
              </Button>
            </div>
            <form className="row report-number" onSubmit={(e) => (e.preventDefault(), void made.run())}>
              <Field label="Then enter the issue’s number" inputMode="numeric" pattern="[0-9]+" required value={number} onChange={(e) => setNumber(e.target.value)} />
              <Button type="submit" variant="secondary" busy={made.busy}>
                Mark as sent
              </Button>
            </form>
          </div>
        )}
      </div>
    </Card>
  )
}
