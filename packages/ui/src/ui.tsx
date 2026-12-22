/** Small building blocks the screens are made of. */
import { AlertCircle, CheckCircle2, Info, Loader2, MoreHorizontal, Trash2, X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react'
import { ApiError } from './api.ts'
import { ReportInDialog } from './report/ReportInDialog.tsx'
import { useOverlay } from './overlay.ts'

export function Button({
  variant = 'primary',
  busy = false,
  icon,
  children,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; busy?: boolean; icon?: ReactNode }) {
  return (
    <button {...rest} className={`btn btn-${variant} ${children ? '' : 'btn-icon'} ${className}`} disabled={rest.disabled || busy} aria-busy={busy || undefined}>
      {busy ? <Loader2 className="spin" size={16} aria-hidden /> : icon}
      {children && <span>{children}</span>}
    </button>
  )
}

export function Field({ label, hint, error, ...input }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode; error?: string }) {
  const id = useId()
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} aria-invalid={error ? true : undefined} aria-describedby={hint || error ? `${id}-hint` : undefined} {...input} />
      {(hint || error) && (
        <div id={`${id}-hint`} className={error ? 'field-error' : 'field-hint'}>
          {error ?? hint}
        </div>
      )}
    </div>
  )
}

export function Banner({ kind = 'info', children, onClose }: { kind?: 'info' | 'error' | 'success' | 'warning'; children: ReactNode; onClose?: () => void }) {
  const Icon = kind === 'error' || kind === 'warning' ? AlertCircle : kind === 'success' ? CheckCircle2 : Info
  return (
    <div className={`banner banner-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <Icon size={18} aria-hidden />
      <div className="banner-body">{children}</div>
      {onClose && (
        <button className="icon-btn" onClick={onClose} aria-label="Dismiss">
          <X size={16} />
        </button>
      )}
    </div>
  )
}

export function Card({ title, actions, children, className = '' }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <header className="card-head">
          {title && <h2>{title}</h2>}
          {actions && <div className="card-actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  )
}

export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="spinner" role="status">
      <Loader2 className="spin" size={22} aria-hidden />
      <span>{label}</span>
    </div>
  )
}

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'accent' | 'success' | 'warning' }) {
  return <span className={`badge badge-${tone}`}>{children}</span>
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  )
}

/** A modal dialog on the native <dialog> element (focus trap and Escape for free). */
export function Dialog({ open, title, onClose, children, className = '', noReport = false }: { open: boolean; title: string; onClose: () => void; children: ReactNode; className?: string; noReport?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useOverlay(open, onClose)
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])
  return (
    <dialog ref={ref} className={`dialog ${className}`} aria-labelledby={id} onClose={onClose} onCancel={onClose}>
      <header className="dialog-head">
        <h2 id={id}>{title}</h2>
        <div className="dialog-tools">
          {!noReport && <ReportInDialog />}
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
      </header>
      {open && <div className="dialog-body">{children}</div>}
    </dialog>
  )
}

/**
 * The end of a form in a dialog: Save and Cancel stay in view at the bottom
 * however long the form is; Delete sits apart, at the end of the form itself.
 */
export function Actions({
  busy,
  onCancel,
  onDelete,
  deleting,
  submit = 'Save',
  extra,
}: {
  busy: boolean
  onCancel: () => void
  onDelete?: () => void
  deleting?: boolean
  submit?: string
  /** Another button beside Delete, e.g. Export. */
  extra?: ReactNode
}) {
  return (
    <>
      {(onDelete || extra) && (
        <div className="row dialog-more">
          {extra}
          {onDelete && (
            <Button type="button" variant="danger" icon={<Trash2 size={16} aria-hidden />} busy={deleting} onClick={onDelete}>
              Delete
            </Button>
          )}
        </div>
      )}
      <div className="row dialog-actions">
        <Button type="submit" busy={busy}>
          {submit}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </>
  )
}

export interface MenuItem {
  label: string
  icon?: ReactNode
  onSelect: () => void
  danger?: boolean
  disabled?: boolean
}

/**
 * A "⋯" button that opens a short menu. Arrow keys, Home and End move,
 * Escape, Back or a click elsewhere closes it, and focus goes back to the button.
 */
export function Menu({ label, items, className = '' }: { label: string; items: (MenuItem | false | null | undefined)[]; className?: string }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const shown = items.filter((i): i is MenuItem => !!i)
  const close = (focus = true) => {
    setOpen(false)
    if (focus) button.current?.focus()
  }
  useOverlay(open, () => close())
  const entries = () => [...(list.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)') ?? [])]
  useEffect(() => {
    if (!open) return
    entries()[0]?.focus()
    // Near the bottom of the screen (behind the phone's bottom bar) it opens upwards.
    const box = list.current?.getBoundingClientRect()
    const limit = window.innerHeight - (window.matchMedia('(max-width: 820px)').matches ? 76 : 8)
    if (box && list.current && box.bottom > limit && box.height < (button.current?.getBoundingClientRect().top ?? 0)) list.current.classList.add('menu-up')
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  if (shown.length === 0) return null
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = entries()
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'Escape') {
      // Only the menu, not a dialog around it.
      e.preventDefault()
      e.stopPropagation()
      close()
      return
    }
    if (e.key === 'Tab') return close(false)
    const to = e.key === 'ArrowDown' ? (at + 1) % all.length : e.key === 'ArrowUp' ? (at - 1 + all.length) % all.length : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : -1
    if (to < 0) return
    e.preventDefault()
    all[to]?.focus()
  }
  return (
    <div className={`menu ${className}`} ref={root}>
      <button ref={button} type="button" className="icon-btn menu-button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => (open ? close() : setOpen(true))}>
        <MoreHorizontal size={20} aria-hidden />
      </button>
      {open && (
        <div ref={list} id={id} className="menu-list" role="menu" aria-label={label} onKeyDown={move}>
          {shown.map((i) => (
            <button
              key={i.label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={`menu-item ${i.danger ? 'menu-item-danger' : ''}`}
              disabled={i.disabled}
              onClick={() => {
                close()
                i.onSelect()
              }}
            >
              {i.icon}
              {i.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export interface PageAction extends MenuItem {
  variant?: 'secondary' | 'ghost'
  /** Something is waiting here: stays in view on a phone too. */
  waiting?: boolean
}

/** A page's header buttons: all of them on a wide screen; on a phone the main one, with the rest behind "⋯". */
export function PageActions({ main, more }: { main?: ReactNode; more: (PageAction | false | null)[] }) {
  const items = more.filter((i): i is PageAction => !!i)
  return (
    <>
      {main}
      {items.map((i) => (
        <Button key={i.label} className={i.waiting ? '' : 'wide-only'} variant={i.waiting ? 'primary' : (i.variant ?? 'ghost')} icon={i.icon} disabled={i.disabled} onClick={i.onSelect}>
          {i.label}
        </Button>
      ))}
      <Menu label="More actions" className="phone-only" items={items.filter((i) => !i.waiting)} />
    </>
  )
}

/** A page's own section tabs (Money, School, Health): one choice, shown as chips. */
export function Tabs<T extends string>({ label, tabs, value, onChange }: { label: string; tabs: [T, string][]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="row chips" role="tablist" aria-label={label}>
      {tabs.map(([id, name]) => (
        <button key={id} role="tab" className={`chip ${value === id ? 'chip-on' : ''}`} aria-selected={value === id} onClick={() => onChange(id)}>
          {name}
        </button>
      ))}
    </div>
  )
}

/** A readable message for anything a request can throw. */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.message
  if (e instanceof Error) return e.message
  return 'Something went wrong.'
}

/** Runs an async action with busy and error state, for forms and buttons. */
export function useAction<A extends unknown[]>(fn: (...args: A) => Promise<void>) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (...args: A) => {
    setBusy(true)
    setError('')
    try {
      await fn(...args)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return { run, busy, error, setError }
}

/** Loads data once (and again on `reload`). */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let live = true
    setError('')
    fn().then(
      (d) => live && setData(d),
      (e: unknown) => live && setError(errorText(e)),
    )
    return () => {
      live = false
    }
  }, [...deps, tick])
  return { data, error, reload: () => setTick((t) => t + 1) }
}
