/**
 * Dates and other things shown to people.
 *
 * One style everywhere, whatever the browser's or phone's language: "22 Dec
 * 2026" and 24-hour time. The year is left out only when it is this year.
 * (Date pickers are the browser's own and follow its language.)
 */

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const two = (n: number) => String(n).padStart(2, '0')

export interface DateStyle {
  /** 'auto' (the default) leaves out this year; 'always' for birthdays, expiry dates and records. */
  year?: 'auto' | 'always' | 'never'
  /** "Tue 22 Dec" or "Tuesday 22 December". */
  weekday?: 'short' | 'long'
  month?: 'short' | 'long'
  /** "22 Dec 14:30", when the value has a time. */
  time?: boolean
  /** The day it is now, for 'auto' (tests, and the server's own "today"). */
  now?: Date | string
}

/** Milliseconds, a Date, "2026-12-22" or "2026-12-22T14:30" (both on the wall clock, no time zone). */
export type DateValue = number | Date | string | null | undefined

function read(value: DateValue): Date | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string') {
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? null : d
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(value)
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0)) : null
}

/** A date as people read it. Text that is not a date comes back as it is. */
export function dateText(value: DateValue, { year = 'auto', weekday, month = 'short', time = false, now = new Date() }: DateStyle = {}): string {
  const d = read(value)
  if (!d) return typeof value === 'string' ? value : ''
  const thisYear = typeof now === 'string' ? Number(now.slice(0, 4)) : now.getFullYear()
  const name = MONTH_NAMES[d.getMonth()]!
  const day = DAY_NAMES[d.getDay()]!
  return [
    weekday && (weekday === 'long' ? day : day.slice(0, 3)),
    d.getDate(),
    month === 'long' ? name : name.slice(0, 3),
    (year === 'always' || (year === 'auto' && d.getFullYear() !== thisYear)) && d.getFullYear(),
    time && (typeof value !== 'string' || value.length > 10) && clock(d),
  ]
    .filter((x) => x !== false && x !== undefined)
    .join(' ')
}

/** "14:30". */
export const clock = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}`

/** "Tue". */
export const weekdayShort = (d: Date) => DAY_NAMES[d.getDay()]!.slice(0, 3)

/** "December 2026", from any day in it. */
export const monthText = (day: string) => `${MONTH_NAMES[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`

export const formatDate = (ms: number) => dateText(ms)
export const formatDateTime = (ms: number) => dateText(ms, { time: true })

export function timeAgo(ms: number, now = Date.now()): string {
  const s = Math.round((now - ms) / 1000)
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  if (d < 30) return `${d} day${d === 1 ? '' : 's'} ago`
  return formatDate(ms)
}

/** "Chrome on Windows" from a user-agent string; good enough for a sessions list. */
export function describeAgent(ua: string): string {
  if (!ua) return 'Unknown browser'
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser'
  const os = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad/.test(ua)
      ? 'iOS'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : ''
  return os ? `${browser} on ${os}` : browser
}

/** Morning, afternoon or evening. */
export function greeting(date = new Date()): string {
  const h = date.getHours()
  if (h < 12) return 'Good morning'
  if (h < 18) return 'Good afternoon'
  return 'Good evening'
}

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('') || '?'

/** Plain-language names for the security events in the activity list. */
export const EVENT_NAMES: Record<string, string> = {
  setup: 'Family Hub set up',
  'login.success': 'Signed in',
  'login.password_failed': 'Wrong password entered',
  'login.code_failed': 'Wrong code entered',
  'login.code_reused': 'A used code was tried again',
  'login.recovery_failed': 'Wrong recovery code entered',
  'login.recovery_code_used': 'Signed in with a recovery code',
  'login.locked': 'Sign-in locked after too many tries',
  logout: 'Signed out',
  'two_factor.enabled': 'Two-factor sign-in set up',
  'two_factor.setup_failed': 'Wrong code during two-factor set-up',
  'two_factor.reset_by_admin': 'Two-factor sign-in reset by a parent',
  'recovery_codes.replaced': 'New recovery codes made',
  'password.changed': 'Password changed',
  'password.change_failed': 'Wrong current password when changing it',
  'device.added': 'Phone registered',
  'device.removed': 'Phone removed',
  'device.unlocked': 'Phone unlocked',
  'device.unlock_failed': 'Phone unlock refused',
  'session.ended': 'A session was signed out',
  'member.invited': 'Invited someone',
  'member.invite_cancelled': 'Cancelled an invite',
  'member.joined': 'Joined the family',
  'member.updated': 'Changed a member',
  'member.two_factor_reset': 'Reset a member’s two-factor sign-in',
  'family.renamed': 'Renamed the family',
  'server_key.revealed': 'Showed the server key',
  'server_key.reveal_failed': 'Wrong code when showing the server key',
  'server_key.saved': 'Confirmed the server key is saved',
  'report.added': 'Sent a report',
  'report.sent': 'Turned a report into an issue',
  'report.closed': 'Closed a report',
  'report.reopened': 'Reopened a report',
  'report.deleted': 'Deleted a report',
  'vault.created': 'Set up the family vault',
  'vault.unlocked': 'Opened the family vault',
  'vault.method_added': 'Added a way to open the family vault',
  'vault.method_removed': 'Removed a way to open the family vault',
  'vault.recovery_used': 'Opened the family vault with the recovery key',
  'vault.recovery_failed': 'Wrong code when using the recovery key',
  'vault.pairing_requested': 'Asked for vault access on a new device',
  'vault.pairing_approved': 'Gave a new device access to the family vault',
  'vault.pairing_approved_for_you': 'Your new device was given access to the family vault',
}
