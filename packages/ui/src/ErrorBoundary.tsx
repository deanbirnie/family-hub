/**
 * Catches an error while drawing a page, so the menu keeps working instead of
 * the whole app going blank. Going to another page (`at`)
 * clears it, without disturbing pages that work.
 */
import { Component, type ReactNode } from 'react'
import { Button } from './ui.tsx'

export class ErrorBoundary extends Component<{ at: string; children: ReactNode; onError?: (e: unknown) => void; extra?: ReactNode }, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override componentDidUpdate(before: { at: string }) {
    if (this.state.failed && before.at !== this.props.at) this.setState({ failed: false })
  }

  override componentDidCatch(e: unknown) {
    this.props.onError?.(e)
  }

  override render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="empty" role="alert">
        <h1>This page hit a problem</h1>
        <p className="muted">Your saved information is safe. Try the page again, or go to another one.</p>
        <div className="row">
          <Button onClick={() => this.setState({ failed: false })}>Try again</Button>
          <Button variant="secondary" onClick={() => window.location.reload()}>
            Reload
          </Button>
          {this.props.extra}
        </div>
      </div>
    )
  }
}
