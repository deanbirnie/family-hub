/** The floating Report button and its form (issue #96). */
import { MessageSquareWarning } from 'lucide-react'
import { useState } from 'react'
import type { Api } from '../api.ts'
import { Banner, Button, Dialog, useAction } from '../ui.tsx'
import { DetailsList } from './DetailsList.tsx'
import { closeReport, editReport, openReport, sentReport, triedReport, useReport } from './store.ts'

export function Report({ api }: { api: Api }) {
  const { on, open, unsent } = useReport()
  const [sent, setSent] = useState(false)
  const send = useAction(async () => {
    if (!unsent) return
    triedReport()
    await api.post('/api/reports', { id: unsent.id, kind: unsent.kind, text: unsent.text, expected: unsent.kind === 'broken' ? unsent.expected : '', details: unsent.withDetails ? unsent.details : null })
    sentReport()
    setSent(true)
  })
  if (!on) return null
  const close = () => {
    closeReport()
    setSent(false)
    send.setError('')
  }
  return (
    <>
      <button type="button" className="report-button" onClick={openReport} aria-label="Report a problem" title="Report a problem">
        <MessageSquareWarning size={20} aria-hidden />
        <span className="wide-only">Report</span>
      </button>
      {open && (
        <Dialog open noReport title={sent ? 'Report sent' : 'Report a problem'} onClose={close}>
          {sent || !unsent ? (
            <div className="stack">
              <p>Thank you. Your report has been sent.</p>
              <div>
                <Button autoFocus onClick={close}>
                  Done
                </Button>
              </div>
            </div>
          ) : (
            <form className="stack" onSubmit={(e) => (e.preventDefault(), void send.run())}>
              <div className="row chips" role="group" aria-label="What is it?">
                {(['broken', 'change'] as const).map((k) => (
                  <button key={k} type="button" className={`chip ${unsent.kind === k ? 'chip-on' : ''}`} aria-pressed={unsent.kind === k} onClick={() => editReport({ kind: k })}>
                    {k === 'broken' ? 'Something is broken' : 'Something should change'}
                  </button>
                ))}
              </div>
              <div className="field">
                <label htmlFor="report-text">{unsent.kind === 'broken' ? 'What happened?' : 'What would you like?'}</label>
                <textarea id="report-text" className="textarea" rows={5} maxLength={4000} required autoFocus value={unsent.text} onChange={(e) => editReport({ text: e.target.value })} aria-describedby="report-hint" />
                <div id="report-hint" className="field-hint">
                  Please leave out ID numbers, passwords and medical details.
                </div>
              </div>
              {unsent.kind === 'broken' && (
                <div className="field">
                  <label htmlFor="report-expected">What did you expect? (optional)</label>
                  <textarea id="report-expected" className="textarea" rows={2} maxLength={2000} value={unsent.expected} onChange={(e) => editReport({ expected: e.target.value })} />
                </div>
              )}
              <label className="check">
                <input type="checkbox" checked={unsent.withDetails} onChange={(e) => editReport({ withDetails: e.target.checked })} />
                <span>Send technical details, to help find the cause</span>
              </label>
              {unsent.withDetails && (
                <details>
                  <summary>What is sent with this</summary>
                  <p className="muted small">Your name, the time and your role are always sent. Nothing from the page itself, and nothing from the family vault, is included.</p>
                  <DetailsList details={unsent.details} />
                </details>
              )}
              {send.error && <Banner kind="error">{send.error} Your text is still here.</Banner>}
              <div className="row dialog-actions">
                <Button type="submit" busy={send.busy} disabled={!unsent.text.trim()}>
                  Send
                </Button>
                <Button type="button" variant="ghost" onClick={close}>
                  Close
                </Button>
              </div>
            </form>
          )}
        </Dialog>
      )}
    </>
  )
}
