/** A report's technical details in words: all of them, for the person sending and the owner reading (issue #96). */
import { clock, formatDateTime } from '../format.ts'
import type { Details } from './store.ts'

const yes = (v: boolean) => (v ? 'Yes' : 'No')

export function DetailsList({ details: d, serverVersion }: { details: Details; serverVersion?: string }) {
  const at = (ms: number) => clock(new Date(ms))
  return (
    <dl className="facts report-details">
      <dt>Page</dt>
      <dd>{d.page}</dd>
      <dt>Pages before</dt>
      <dd>{d.pages.map((p, i) => <div key={i}>{`${at(p.at)} ${p.page}`}</div>)}</dd>
      <dt>App</dt>
      <dd>{`${d.app === 'android' ? 'Android' : 'Web'} ${d.version}${serverVersion ? `, server ${serverVersion}` : ''}${d.updateWaiting ? ', update waiting' : ''}`}</dd>
      <dt>Browser and device</dt>
      <dd>{d.agent}</dd>
      <dt>Screen</dt>
      <dd>{`${d.screen.width} × ${d.screen.height}, density ${d.screen.ratio}, ${d.theme}`}</dd>
      <dt>Language, time zone</dt>
      <dd>{`${d.language}, ${d.timeZone}`}</dd>
      <dt>Online</dt>
      <dd>{yes(d.online)}</dd>
      <dt>Family vault open</dt>
      <dd>{yes(d.vaultOpen)}</dd>
      <dt>Dialog open</dt>
      <dd>{yes(d.dialogOpen)}</dd>
      <dt>Failed requests</dt>
      <dd>{d.requests.length === 0 ? 'None' : d.requests.map((r, i) => <div key={i}>{`${at(r.at)} ${r.method} ${r.path}: ${r.status || 'no answer'}${r.code ? ` (${r.code})` : ''}`}</div>)}</dd>
      <dt>Errors</dt>
      <dd>
        {d.errors.length === 0
          ? 'None'
          : d.errors.map((e, i) => (
              <div key={i} title={formatDateTime(e.at)}>
                {`${at(e.at)} ${e.name}${e.message ? `: ${e.message}` : ''}`}
                {e.frames.map((f, j) => <div key={j} className="muted">{f}</div>)}
              </div>
            ))}
      </dd>
    </dl>
  )
}
