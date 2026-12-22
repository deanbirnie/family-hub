/**
 * What is open on top of the page (dialogs, menus, the phone's "More" sheet,
 * the emergency card), newest last. Android's Back button closes the top one
 * before it goes back a page.
 */
import { useEffect, useRef } from 'react'

const open: { close: () => void }[] = []

/** Registers something open on top; returns the function that takes it off again. */
export function pushOverlay(close: () => void): () => void {
  const entry = { close }
  open.push(entry)
  return () => {
    const i = open.indexOf(entry)
    if (i >= 0) open.splice(i, 1)
  }
}

/** Closes the newest thing open on top. False when there is nothing to close. */
export function closeTopOverlay(): boolean {
  const top = open.at(-1)
  if (!top) return false
  top.close()
  return true
}

/** While `active`, Back closes this first. */
export function useOverlay(active: boolean, close: () => void): void {
  const latest = useRef(close)
  latest.current = close
  useEffect(() => (active ? pushOverlay(() => latest.current()) : undefined), [active])
}

/**
 * The phone's Back button, in order: close what is open on top, go back a
 * page, and on Home leave the app (it goes to the background).
 */
export function goBack(at: { path: string; canGoBack: boolean; back: () => void; home: () => void; leave: () => void }): void {
  if (closeTopOverlay()) return
  if (at.path === '/') at.leave()
  else if (at.canGoBack) at.back()
  else at.home()
}
