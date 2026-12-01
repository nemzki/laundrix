// REACT: Mount the dashboard with Flask data
/** Start the dashboard React interface using its page mount point. */
import { Component, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { parseDashboard } from './data'
import { Dashboard } from './Dashboard'
import '@prototype/styles.css'
import './styles.css'
import './admin-polish.css'

const host = document.getElementById('laundrix-dashboard')
const payload = document.getElementById('laundrix-dashboard-data')
let root: Root | null = null
const initial = host?.cloneNode(true) as HTMLElement | undefined
const analytics = document.getElementById('dashboard-analytics-slot')
const charts = document.getElementById('dashboard-charts-slot')
function restore() {
  root?.unmount(); root = null
  if (host && initial) {
    host.replaceChildren(...Array.from(initial.cloneNode(true).childNodes))
    if (analytics) host.querySelector('#dashboard-analytics-slot')?.replaceWith(analytics)
    if (charts) host.querySelector('#dashboard-charts-slot')?.replaceWith(charts)
    host.dataset.renderer = 'server'
    delete host.dataset.ready
  }
}
class ServerFallback extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch() { queueMicrotask(restore) }
  render() { return this.state.failed ? null : this.props.children }
}
try {
  if (host && payload) {
    const data = parseDashboard(JSON.parse(payload.textContent ?? 'null'))
    if (getComputedStyle(host).getPropertyValue('--lx-dashboard-ready').trim() !== '1') {
      const fallback = new URL(data.urls.fallback, location.href)
      fallback.hash = location.hash
      location.replace(fallback)
    } else {
      root = createRoot(host)
      flushSync(() => root!.render(<ServerFallback><Dashboard data={data}
        onReady={() => {
          if (analytics) host.querySelector('[data-dashboard-analytics-target]')?.append(analytics)
          if (charts) host.querySelector('[data-dashboard-charts-target]')?.append(charts)
          const exportPanel = host.querySelector('.dashboard-export')
          const exportDropdown = host.querySelector('#dashboard-export-dropdown')
          if (exportPanel && exportDropdown) exportDropdown.append(exportPanel)
          host.dataset.renderer = 'react'
          host.dataset.ready = 'true'
          const target = location.hash.slice(1)
          if (['business-analytics', 'waiting-for-pickup', 'dashboard-disposals', 'export-heading'].includes(target)) {
            requestAnimationFrame(() => document.getElementById(target)?.scrollIntoView())
          }
        }} /></ServerFallback>))
    }
  }
} catch { restore() }
