import { describe, expect, it } from 'vitest'
import * as server from '../../../apps/server/src/report-details.ts'
import { describeError, pathPattern, safeMessage, stackFrames } from '../src/report/redact.ts'
import { newIssueLink } from '../src/report/ReportsPage.tsx'

describe('what a report may say', () => {
  const paths: [string, string][] = [
    ['/', '/'],
    ['/health/episodes/x9Kd02mmPqz81LsA', '/health/episodes/:id'],
    ['/api/files/abc_DEF/content?name=Sam passport.pdf', '/api/files/:id/content'],
    ['/api/budget/2026-12#x', '/api/budget/:id'],
    ['/files/Sam', '/files/:id'],
  ]
  it.each(paths)('%s becomes %s, in the app and on the server', (path, pattern) => {
    expect(pathPattern(path)).toBe(pattern)
    expect(server.pathPattern(path)).toBe(pattern)
  })

  const messages: [string, string][] = [
    ["Cannot read properties of undefined (reading 'Sam')", 'Cannot read properties of undefined'],
    ['a.map is not a function', 'a.map is not a function'],
    ['Sam Tester is not defined', ''],
    ['Minified React error #310; visit https://react.dev/x?args=Sam', 'Minified React error #310'],
    ['Unexpected token S, "Sam Tester" is not valid JSON', ''],
    ["Cannot create property 'x' on string 'Sam'", ''],
    ['Sam’s passport could not be saved', ''],
  ]
  it.each(messages)('"%s" is kept as "%s", in the app and on the server', (message, kept) => {
    expect(safeMessage(message)).toBe(kept)
    expect(server.safeMessage(message)).toBe(kept)
  })

  it('keeps only code locations from a stack, which the server accepts', () => {
    const chrome = 'SyntaxError: "Sam Tester" is not valid JSON\n    at JSON.parse (<anonymous>)\n    at aB (https://hub.example.com/assets/index-Bx1.js:1:200)\n    at async https://hub.example.com/assets/index-Bx1.js:2:3\n    at Sam Tester (evil)'
    const frames = ['aB index-Bx1.js:1:200', 'anonymous index-Bx1.js:2:3']
    expect(stackFrames(chrome)).toEqual(frames)
    expect(stackFrames('aB@https://hub.example.com/assets/index-Bx1.js:1:200\n@https://hub.example.com/assets/index-Bx1.js:2:3')).toEqual(frames)
    expect(server.cleanDetails({ errors: [{ name: 'SyntaxError', message: '', frames, at: 1 }] })?.errors[0]?.frames).toEqual(frames)
    expect(describeError('Sam', 1)).toEqual({ name: 'Error', message: '', frames: [], at: 1 })
  })
})

it('fills in GitHub’s new-issue page, unless the text is too long for a link', () => {
  const draft = { title: 'A & B', body: 'Line 1\nLine 2', label: 'bug' as const, needsDecision: true }
  const short = newIssueLink('a/b', draft)
  expect(short.whole).toBe(true)
  expect(Object.fromEntries(new URL(short.url).searchParams)).toEqual({ title: 'A & B', labels: 'bug,needs-decision', body: 'Line 1\nLine 2' })
  const long = newIssueLink('a/b', { ...draft, body: 'x'.repeat(8000) })
  expect(long.whole).toBe(false)
  expect(new URL(long.url).searchParams.has('body')).toBe(false)
})
