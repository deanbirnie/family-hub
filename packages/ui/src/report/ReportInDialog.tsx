/** The way to report from inside a dialog, which blocks the floating button behind it (issue #96). */
import { MessageSquareWarning } from 'lucide-react'
import { openReport, useReport } from './store.ts'

export function ReportInDialog() {
  const { on } = useReport()
  if (!on) return null
  return (
    <button type="button" className="icon-btn" onClick={openReport} aria-label="Report a problem" title="Report a problem">
      <MessageSquareWarning size={18} aria-hidden />
    </button>
  )
}
