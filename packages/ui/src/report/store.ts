/**
 * The Report form's state and what the app remembers for it (issue #96):
 * recent pages, failed requests and errors, in memory only. The text of a
 * report not sent yet survives closing the form and the app locking, and is
 * forgotten on sign-out or when someone else signs in.
 */
import { useSyncExternalStore } from 'react'
import type { Failure } from '../api.ts'
import { currentPath } from '../router.ts'
import { vault } from '../vault/store.ts'
import { describeError, pathPattern, type AppError } from './redact.ts'

/** What is sent with a report; the server keeps exactly these fields. */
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
  requests: { method: string; path: string; status: number; code: string; at: number }[]
  errors: AppError[]
}

export interface Unsent {
  id: string
  kind: 'broken' | 'change'
  text: string
  expected: string
  withDetails: boolean
  details: Details
  /** Sending it was tried: a changed text is then a new report. */
  tried: boolean
}

interface State {
  /** Whether the button shows: the feature is on and someone is signed in. */
  on: boolean
  open: boolean
  unsent: Unsent | null
}

let state: State = { on: false, open: false, unsent: null }
let about: Pick<Details, 'app' | 'version'> & { updateWaiting: () => boolean } = { app: 'web', version: '', updateWaiting: () => false }
let who = ''
let pages: Details['pages'] = []
let requests: Details['requests'] = []
let errors: AppError[] = []
const listeners = new Set<() => void>()

const set = (next: Partial<State>) => {
  state = { ...state, ...next }
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
export const useReport = () => useSyncExternalStore(subscribe, () => state)

export const notePage = (path: string) => {
  pages = [...pages, { page: pathPattern(path), at: Date.now() }].slice(-10)
}
export const noteFailure = (f: Failure) => {
  requests = [...requests, { method: f.method, path: pathPattern(f.path), status: f.status, code: /^[a-z0-9_]{1,40}$/.test(f.code) ? f.code : '', at: Date.now() }].slice(-20)
}
export const noteError = (e: unknown) => {
  errors = [...errors, describeError(e, Date.now())].slice(-10)
}

/** Forgets everything, on sign-out. */
export function forgetReports(): void {
  pages = []
  requests = []
  errors = []
  who = ''
  set({ open: false, unsent: null })
}

/** Turns the button on for the person signed in; returns how to turn it off again. */
export function startReports(userId: string, platform: typeof about): () => void {
  // A first page that crashes does so before this runs: keep what was noted then.
  if (who && who !== userId) forgetReports()
  who = userId
  about = platform
  const failed = (e: ErrorEvent) => noteError(e.error)
  const rejected = (e: PromiseRejectionEvent) => noteError(e.reason)
  window.addEventListener('error', failed)
  window.addEventListener('unhandledrejection', rejected)
  set({ on: true })
  return () => {
    window.removeEventListener('error', failed)
    window.removeEventListener('unhandledrejection', rejected)
    set({ on: false, open: false })
  }
}

function details(): Details {
  return {
    page: pathPattern(currentPath()),
    pages,
    app: about.app,
    version: about.version,
    updateWaiting: about.updateWaiting(),
    agent: navigator.userAgent.slice(0, 300),
    screen: { width: window.innerWidth, height: window.innerHeight, ratio: Math.round(window.devicePixelRatio * 100) / 100 },
    theme: window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    language: navigator.language,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    online: navigator.onLine,
    vaultOpen: vault.unlocked,
    dialogOpen: document.querySelector('dialog[open]') !== null,
    requests,
    errors,
  }
}

const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')

/** Opens the form, with the details as they are now; text not sent yet is still there. */
export function openReport(): void {
  const before = state.unsent
  // After a try the details stay as sent, so trying again sends the same report.
  const unsent = before?.tried ? before : { id: before?.id ?? newId(), kind: before?.kind ?? 'broken', text: before?.text ?? '', expected: before?.expected ?? '', withDetails: before?.withDetails ?? true, details: details(), tried: false } as Unsent
  set({ open: true, unsent })
}
export const closeReport = () => set({ open: false })
export function editReport(change: Partial<Pick<Unsent, 'kind' | 'text' | 'expected' | 'withDetails'>>): void {
  if (!state.unsent) return
  const fresh = state.unsent.tried ? { id: newId(), tried: false } : {}
  set({ unsent: { ...state.unsent, ...fresh, ...change } })
}
export function triedReport(): void {
  if (state.unsent) set({ unsent: { ...state.unsent, tried: true } })
}
export const sentReport = () => set({ unsent: null })
