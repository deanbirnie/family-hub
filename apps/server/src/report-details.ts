/**
 * The technical details sent with a report (issue #96): only known fields,
 * and nothing that can hold family data. The app applies the same rules
 * before sending (packages/ui/src/report/redact.ts); the server does not
 * trust it to, so both are here and tested against the same cases.
 */

export interface FailedRequest {
  method: string
  /** "/api/files/:id/content": never an ID, a name or a query string. */
  path: string
  /** 0 when the hub could not be reached. */
  status: number
  code: string
  at: number
}

export interface AppError {
  name: string
  /** Only one of the messages known to hold nothing personal; else empty. */
  message: string
  /** "fn index-abc.js:1:234". */
  frames: string[]
  at: number
}

export interface Details {
  page: string
  pages: { page: string; at: number }[]
  app: 'web' | 'android'
  version: string
  updateWaiting: boolean
  agent: string
  screen: { width: number; height: number; ratio: number }
  theme: 'light' | 'dark'
  language: string
  timeZone: string
  online: boolean
  vaultOpen: boolean
  dialogOpen: boolean
  requests: FailedRequest[]
  errors: AppError[]
}

export const MAX_DETAILS_BYTES = 16 * 1024

/** An address as a pattern: anything that is not a plain lower-case word becomes ":id", and the query string goes. */
export function pathPattern(path: string): string {
  const parts = path.split(/[?#]/)[0]!.split('/').filter(Boolean).slice(0, 8)
  return `/${parts.map((p) => (/^[a-z][a-z-]{0,31}$/.test(p) ? p : ':id')).join('/')}`
}

/**
 * An error's message, if it is one that says nothing about the data. Others
 * can quote it (a failed JSON parse shows the text it was reading, and
 * "reading 'x'" can name a key), so they are dropped.
 */
export function safeMessage(message: string): string {
  const nothing = /^Cannot (read|set) properties of (undefined|null)/.exec(message)
  if (nothing) return nothing[0]
  const react = /^Minified React error #\d{1,4}/.exec(message)
  if (react) return react[0]
  const code = /^[\w$.]{1,60} is not (a function|defined|iterable|a constructor)$/.exec(message)
  if (code) return code[0]
  if (message.startsWith('Maximum call stack size exceeded')) return 'Maximum call stack size exceeded'
  if (message.startsWith('Failed to fetch dynamically imported module')) return 'Failed to fetch dynamically imported module'
  return ''
}

const FRAME = /^[\w$.]{1,60} [\w.-]{1,80}\.[mc]?[jt]sx?:\d{1,7}:\d{1,7}$/

const list = (v: unknown, max: number): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object').slice(-max) : [])
const text = (v: unknown, pattern: RegExp) => (typeof v === 'string' && pattern.test(v) ? v : '')
const whole = (v: unknown, max: number) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : 0)
const time = (v: unknown) => whole(v, 1e14)

/** Rebuilds the details from the fields known here; anything else sent is dropped. Null when there are none. */
export function cleanDetails(raw: unknown): Details | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const d = raw as Record<string, unknown>
  const screen = (d.screen && typeof d.screen === 'object' ? d.screen : {}) as Record<string, unknown>
  const page = (v: unknown) => (typeof v === 'string' ? pathPattern(v.slice(0, 500)) : '/')
  return {
    page: page(d.page),
    pages: list(d.pages, 10).map((p) => ({ page: page(p.page), at: time(p.at) })),
    app: d.app === 'android' ? 'android' : 'web',
    version: text(d.version, /^[\w.+-]{1,40}$/),
    updateWaiting: d.updateWaiting === true,
    agent: text(d.agent, /^[\x20-\x7e]{1,300}$/),
    screen: {
      width: whole(screen.width, 20_000),
      height: whole(screen.height, 20_000),
      ratio: typeof screen.ratio === 'number' && screen.ratio > 0 && screen.ratio < 20 ? Math.round(screen.ratio * 100) / 100 : 1,
    },
    theme: d.theme === 'dark' ? 'dark' : 'light',
    language: text(d.language, /^[A-Za-z0-9-]{2,20}$/),
    timeZone: text(d.timeZone, /^[A-Za-z0-9_+/-]{1,50}$/),
    online: d.online !== false,
    vaultOpen: d.vaultOpen === true,
    dialogOpen: d.dialogOpen === true,
    requests: list(d.requests, 20).map((r) => ({
      method: text(r.method, /^(GET|POST|PUT|PATCH|DELETE)$/),
      path: page(r.path),
      status: whole(r.status, 599),
      code: text(r.code, /^[a-z0-9_]{1,40}$/),
      at: time(r.at),
    })),
    errors: list(d.errors, 10).map((e) => ({
      name: text(e.name, /^[A-Z][A-Za-z]{0,40}$/) || 'Error',
      message: typeof e.message === 'string' ? safeMessage(e.message) : '',
      frames: (Array.isArray(e.frames) ? e.frames : []).filter((f): f is string => typeof f === 'string' && FRAME.test(f)).slice(0, 8),
      at: time(e.at),
    })),
  }
}
