/**
 * One look for "are you sure?": a dialog that says what will happen, with the
 * action named on its button. `await confirmAction(…)` in place of the
 * browser's own confirm box; `<ConfirmHost />` (in the shell) shows it.
 */
import { useEffect, useState } from 'react'
import { Button, Dialog } from './ui.tsx'

export interface Question {
  title: string
  /** What happens next, and what is kept. */
  text?: string
  /** The buttons that do something, strongest last. Cancel is always there. */
  choices: { id: string; label: string; danger?: boolean }[]
}

let show: ((q: Question, answer: (id: string | null) => void) => void) | null = null

/** Asks, and resolves with the chosen button's id, or null when cancelled. */
export function choose(q: Question): Promise<string | null> {
  return new Promise((resolve) => {
    if (show) show(q, resolve)
    else resolve(null)
  })
}

/** Asks for one action. `label` names it ("Delete", "Sign out"); red unless `danger` is false. */
export const confirmAction = async (title: string, text: string, label = 'Delete', danger = true): Promise<boolean> =>
  (await choose({ title, text, choices: [{ id: 'yes', label, danger }] })) === 'yes'

export function ConfirmHost() {
  const [asking, setAsking] = useState<{ q: Question; answer: (id: string | null) => void; from: Element | null } | null>(null)
  useEffect(() => {
    show = (q, answer) =>
      setAsking((before) => {
        before?.answer(null)
        return { q, answer, from: document.activeElement }
      })
    return () => {
      show = null
    }
  }, [])
  if (!asking) return null
  const done = (id: string | null) => {
    setAsking(null)
    asking.answer(id)
    // The button that asked was disabled meanwhile, so the browser could not give it focus back.
    setTimeout(() => {
      if (document.activeElement === document.body && asking.from instanceof HTMLElement && asking.from.isConnected) asking.from.focus()
    }, 50)
  }
  return (
    <Dialog open title={asking.q.title} onClose={() => done(null)} className="dialog-confirm">
      <div className="stack">
        {asking.q.text && <p>{asking.q.text}</p>}
        <div className="row dialog-choices">
          <Button type="button" variant="secondary" autoFocus onClick={() => done(null)}>
            Cancel
          </Button>
          {asking.q.choices.map((c) => (
            <Button key={c.id} type="button" variant={c.danger ? 'danger' : 'primary'} onClick={() => done(c.id)}>
              {c.label}
            </Button>
          ))}
        </div>
      </div>
    </Dialog>
  )
}
