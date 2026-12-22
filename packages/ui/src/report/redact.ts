/**
 * What keeps family data out of a report's technical details (issue #96).
 * The server applies the same rules again (apps/server/src/report-details.ts);
 * packages/ui/test/report.test.ts checks that the two agree.
 */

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

/** Where in the code it happened: "fn index-abc.js:1:234" from Chrome's and Firefox's stacks, nothing else from them. */
export function stackFrames(stack: string): string[] {
  const out: string[] = []
  for (const line of stack.split('\n')) {
    const m = /^\s*at (?:async )?(?:([\w$.]{1,60}) \()?\S*?([\w.-]{1,80}\.[mc]?[jt]sx?)(?:\?[^:)]*)?:(\d{1,7}):(\d{1,7})\)?$/.exec(line) ?? /^([\w$.]{0,60})@\S*?([\w.-]{1,80}\.[mc]?[jt]sx?)(?:\?[^:]*)?:(\d{1,7}):(\d{1,7})$/.exec(line)
    if (m) out.push(`${m[1] || 'anonymous'} ${m[2]}:${m[3]}:${m[4]}`)
    if (out.length === 5) break
  }
  return out
}

export interface AppError {
  name: string
  message: string
  frames: string[]
  at: number
}

export function describeError(e: unknown, at: number): AppError {
  if (!(e instanceof Error)) return { name: 'Error', message: '', frames: [], at }
  return { name: /^[A-Z][A-Za-z]{0,40}$/.test(e.name) ? e.name : 'Error', message: safeMessage(e.message), frames: stackFrames(e.stack ?? ''), at }
}
