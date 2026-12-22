import { describe, expect, it, vi } from 'vitest'
import { goBack, pushOverlay } from '../src/overlay.ts'

const page = (path: string, canGoBack = true) => ({ path, canGoBack, back: vi.fn(), home: vi.fn(), leave: vi.fn() })

describe('the phone’s Back button', () => {
  it('closes what is open on top, newest first, before it leaves the page', () => {
    const closed: string[] = []
    const offDialog = pushOverlay(() => (closed.push('dialog'), offDialog()))
    const offMenu = pushOverlay(() => (closed.push('menu'), offMenu()))
    const at = page('/contacts')
    goBack(at)
    goBack(at)
    expect(closed).toEqual(['menu', 'dialog'])
    expect(at.back).not.toHaveBeenCalled()
    goBack(at)
    expect(at.back).toHaveBeenCalledOnce()
  })
  it('goes Home when there is no page to go back to, and leaves the app from Home', () => {
    const deep = page('/files', false)
    goBack(deep)
    expect(deep.home).toHaveBeenCalledOnce()
    const home = page('/')
    goBack(home)
    expect(home.leave).toHaveBeenCalledOnce()
    expect(home.back).not.toHaveBeenCalled()
  })
})
