/** Small pieces shared by the Money, Budget and Home & car forms. */
import type { ReactNode } from 'react'
import { ApiError } from '../api.ts'

export function Labelled({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <div className="field-hint">{hint}</div>}
    </div>
  )
}

export { Actions } from '../ui.tsx'

export const conflict = (e: unknown) => {
  if (e instanceof ApiError && e.code === 'edit_conflict') throw new Error(`${e.message} Your changes were not saved.`)
  throw e
}

