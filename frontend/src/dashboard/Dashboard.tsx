/** Present dashboard data as summary cards and operational views. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { LayoutDashboard, Plus, ClipboardList, Wallet, Users, Shirt, UserCog, Receipt, ChartNoAxesCombined, Settings,
  LoaderCircle, PackageCheck, TriangleAlert, LogOut, MoreHorizontal, TrendingUp, TrendingDown, Minus } from 'lucide-react'
import { AppShell, AppHeader, type NavigationSection } from '@prototype/components/laundrix/app-shell'
import { Card } from '@prototype/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@prototype/components/ui/table'
import { Button } from '@prototype/components/ui/button'
import { TooltipProvider } from '@prototype/components/ui/tooltip'
import { useSidebar } from '@prototype/components/ui/sidebar'
import { parseDashboard, type DashboardData, type DashboardIcon } from './data'
import { DateFilter } from './DateFilter'

const icons = { dashboard: LayoutDashboard, plus: Plus, orders: ClipboardList, wallet: Wallet, users: Users,
  services: Shirt, staff: UserCog, receipt: Receipt, chart: ChartNoAxesCombined, settings: Settings,
  processing: LoaderCircle, ready: PackageCheck, alert: TriangleAlert, audit: ClipboardList } satisfies Record<DashboardIcon, React.ComponentType<{ size?: number; 'aria-hidden'?: boolean }>>

function Account({ data }: { data: DashboardData }) {
  return <div className="dashboard-account"><div className="dashboard-user">
    {data.user.picture ? <img src={data.user.picture} alt="" width={36} height={36} referrerPolicy="no-referrer" /> : <span className="dashboard-avatar" aria-hidden="true">{data.user.initials}</span>}
    <div><strong>{data.user.name}</strong><span>{data.user.label}</span></div>
    <a className="lx-personal-settings-link" href={data.urls.settings} title="Personal Settings" aria-label="Personal Settings" data-personal-settings-link><Settings size={18} aria-hidden="true" /></a>
  </div><form method="post" action={data.urls.logout}><input type="hidden" name="csrf_token" value={data.csrf} />
    <Button type="submit" variant="outline" className="dashboard-logout"><LogOut aria-hidden="true" />Logout</Button>
  </form></div>
}
function BottomNavigation({ data }: { data: DashboardData }) {
  const { setOpenMobile } = useSidebar()
  return <nav className="dashboard-bottom-nav" aria-label="Primary mobile navigation">
    <a href={data.urls.home} aria-current="page"><LayoutDashboard aria-hidden="true" /><span>Dashboard</span></a>
    <a href={data.urls.orders}><ClipboardList aria-hidden="true" /><span>Orders</span></a>
    <a href={data.urls.newOrder}><Plus aria-hidden="true" /><span>New Order</span></a>
    <a href={data.urls.customers}>{data.role === 'admin' ? <Users aria-hidden="true" /> : <Wallet aria-hidden="true" />}<span>{data.role === 'admin' ? 'Customers' : 'Balances'}</span></a>
    <button type="button" onClick={() => setOpenMobile(true)}><MoreHorizontal aria-hidden="true" /><span>More</span></button>
  </nav>
}
// DASHBOARD: Show recent orders from dashboard data
function RecentOrders({ data }: { data: DashboardData }) {
  const status = (row: DashboardData['recent'][number]) => <span className="dashboard-status" data-tone={row.tone} data-laundry-status={row.value}>{row.status}</span>
  return <Card className="dashboard-card dashboard-panel" aria-label="Recent Orders"><div className="dashboard-panel-heading"><h2>Recent Orders</h2><a href={data.urls.orders}>View All</a></div>
    {data.recent.length ? <><div className="dashboard-recent-desktop"><Table className="dashboard-table"><caption className="sr-only">Recent Orders</caption>
      <TableHeader><TableRow><TableHead scope="col">Order Reference</TableHead><TableHead scope="col">Customer</TableHead><TableHead scope="col" className="dashboard-currency">Total</TableHead><TableHead scope="col">Status</TableHead></TableRow></TableHeader>
      <TableBody>{data.recent.map(row => <TableRow key={row.reference}><TableCell><a className="dashboard-reference" href={row.url}>{row.reference}</a></TableCell><TableCell>{row.customer}</TableCell><TableCell className="dashboard-currency">{row.total}</TableCell><TableCell>{status(row)}</TableCell></TableRow>)}</TableBody>
    </Table></div><div className="dashboard-recent-mobile">{data.recent.map(row => <article key={row.reference}><a className="dashboard-reference" href={row.url}>{row.reference}</a><p>{row.customer}</p><p>Total <strong>{row.total}</strong></p>{status(row)}</article>)}</div></> :
      <div className="dashboard-empty"><strong>{data.filter ? 'No orders in this period' : 'No orders yet'}</strong>{!data.filter && <p>Create the first order to see activity here.</p>}</div>}
  </Card>
}
function WorkQueues({ data }: { data: DashboardData }) {
  return <div className="dashboard-queues">{data.queues.map(queue => {
    const status = (row: typeof queue.rows[number]) => <span className="dashboard-status" data-tone={row.tone} data-laundry-status={row.value}>{row.status}</span>
    const balance = (row: typeof queue.rows[number]) => <span className="dashboard-balance" data-owing={row.owing || undefined}>{row.balance}</span>
    const emptyCopy = queue.key === 'receipt' ? 'No orders need confirmation.' : queue.key === 'ready' ? 'No orders are waiting for pickup.' : 'No orders are waiting to be processed.'
    return <Card className="dashboard-card dashboard-panel dashboard-panel-activity" key={queue.key} data-queue={queue.key} aria-label={queue.title}>
      <div className="dashboard-panel-heading"><div><h2>{queue.title}<span className="dashboard-count">{queue.total}</span></h2><p className="dashboard-queue-hint">{queue.key === 'receipt' ? 'Confirm received orders first' : queue.key === 'ready' ? 'Release completed orders to customers' : 'Oldest orders are listed first'}</p></div><a href={queue.href}>View All</a></div>
      {queue.rows.length ? <><div className="dashboard-recent-desktop"><Table className="dashboard-table dashboard-queue-table"><caption className="sr-only">{queue.title}</caption>
        <TableHeader><TableRow><TableHead scope="col">Order</TableHead><TableHead scope="col">Customer</TableHead>{queue.show_status && <TableHead scope="col">Status</TableHead>}<TableHead scope="col" className="dashboard-currency">Balance</TableHead><TableHead scope="col" className="dashboard-currency">Waiting</TableHead></TableRow></TableHeader>
        <TableBody>{queue.rows.map(row => <TableRow key={row.reference}><TableCell><a className="dashboard-reference" href={row.url}>{row.reference}</a></TableCell>
          <TableCell><span className="dashboard-customer">{row.customer}</span><span className="dashboard-contact">{row.contact}</span></TableCell>
          {queue.show_status && <TableCell>{status(row)}</TableCell>}<TableCell className="dashboard-currency">{balance(row)}</TableCell><TableCell className="dashboard-currency">{row.waiting}</TableCell></TableRow>)}</TableBody>
      </Table></div><div className="dashboard-recent-mobile">{queue.rows.map(row => <article key={row.reference}><a className="dashboard-reference" href={row.url}>{row.reference}</a>
        <p>{row.customer}<span className="dashboard-contact">{row.contact}</span></p><p>{balance(row)}<span className="dashboard-contact">{row.waiting}</span></p>{queue.show_status && status(row)}</article>)}</div></> :
        <div className="dashboard-empty dashboard-queue-empty"><strong>All caught up</strong><p>{emptyCopy}</p></div>}
    </Card>
  })}</div>
}
// NAVBAR: Render dashboard navigation, metrics, and activity
export function Dashboard({ data: initial, onReady }: { data: DashboardData; onReady: () => void }) {
  const [data, setData] = useState(initial)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pending = useRef<AbortController | undefined>(undefined)
  const periodSearch = useRef(location.search)
  const api = initial.refresh_url

  const changePeriod = useCallback(async (params: URLSearchParams, updateUrl = true, background = false) => {
    if (background && (document.hidden || pending.current)) return
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    if (!background) {
      setLoading(true)
      setError(null)
    }
    try {
      const response = await fetch(`${api}?${params}`, { signal: controller.signal, headers: { Accept: 'application/json' } })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not update the dashboard. Try again.')
      const updated = parseDashboard(result.dashboard)
      if (!controller.signal.aborted) {
        setData(updated)
        if (updated.filter) document.dispatchEvent(new CustomEvent('dashboard:period', { detail: {
          charts: result.charts, filter: updated.filter, waiting: result.waiting,
          waitingSummary: result.waiting_summary, disposals: result.disposals,
          metrics: Object.fromEntries(updated.metrics.map(metric => [metric.key, metric.value])),
        } }))
        if (updateUrl) {
          const next = new URL(location.href)
          for (const key of ['days', 'start', 'end']) next.searchParams.delete(key)
          const range = updated.filter?.params
          if (range) {
            for (const [key, value] of Object.entries(range)) next.searchParams.set(key, value)
          } else {
            params.forEach((value, key) => next.searchParams.set(key, value))
          }
          if (next.href !== location.href) history.pushState(null, '', next)
          periodSearch.current = next.search
        }
      }
    } catch (failure) {
      if (!controller.signal.aborted && !background) {
        setError(failure instanceof Error && failure.message.startsWith('Choose an ordered date range')
          ? failure.message : 'Could not update the dashboard. Try again.')
      }
    } finally {
      if (pending.current === controller) {
        pending.current = undefined
        if (!background) setLoading(false)
      }
    }
  }, [api])

  useEffect(() => {
    const restorePeriod = () => {
      if (periodSearch.current === location.search) return
      periodSearch.current = location.search
      void changePeriod(new URLSearchParams(location.search), false)
    }
    const refresh = () => { void changePeriod(new URLSearchParams(location.search), false, true) }
    const timer = window.setInterval(refresh, 30_000)
    window.addEventListener('popstate', restorePeriod)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('popstate', restorePeriod)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
      pending.current?.abort()
    }
  }, [changePeriod])
  useEffect(() => {
    if (initial.role !== 'admin') return
    const selectPreset = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      if (!(event.target instanceof Element)) return
      const link = event.target.closest<HTMLAnchorElement>('#dashboard-charts-slot a[data-dashboard-preset]')
      if (!link?.dataset.dashboardPreset) return
      event.preventDefault()
      void changePeriod(new URLSearchParams({ days: link.dataset.dashboardPreset }))
    }
    document.addEventListener('click', selectPreset)
    return () => document.removeEventListener('click', selectPreset)
  }, [changePeriod, initial.role])
  useLayoutEffect(onReady, [onReady])
  const navigation: NavigationSection[] = data.navigation.map(section => ({ label: section.label,
    items: section.items.map(item => ({ label: item.label, href: item.url,
      icon: icons[item.icon], active: item.active, roles: [data.role] })) }))
  const groups = [...new Set(data.metrics.map(metric => metric.group))]
  const renderGroup = (group: string) => {
    const groupMetrics = data.metrics.filter(metric => metric.group === group)
    if (!groupMetrics.length) return null
    const details = data.group_details?.[group]
    const GroupIcon = details && icons[details.icon]
    const first = group === groups[0]
    const groupClass = `dashboard-group${first ? ' dashboard-group-key' : ' dashboard-group-supporting'}`
    const metricsClass = `dashboard-metrics${first ? ' dashboard-metrics-priority' : data.role === 'staff' ? ' dashboard-metrics-two' : ''}${group === 'Order Overview' ? ' dashboard-metrics-overview' : ''}`
    return <section className={groupClass} key={group} aria-label={group}>
      {details && GroupIcon ? <header className="dashboard-group-heading">
        <span className="dashboard-group-icon" data-icon={details.icon}><GroupIcon size={18} aria-hidden={true} /></span>
        <div><h2>{group}</h2>{details.description && <p>{details.description}</p>}</div>
      </header> : <h2>{group}</h2>}
      <div className={metricsClass}>
        {groupMetrics.map(metric => {
          const Icon = icons[metric.icon]
          const TrendIcon = metric.trend?.direction === 'up' ? TrendingUp : metric.trend?.direction === 'down' ? TrendingDown : metric.trend?.direction === 'flat' ? Minus : null
          const content = <><div><p className="dashboard-metric-label">{metric.label}</p><p className="dashboard-metric-value">{metric.value}</p>
            {metric.trend && <div className="dashboard-metric-trend" data-tone={metric.trend.tone} title={metric.trend.detail || undefined}>
              {TrendIcon && <TrendIcon size={14} aria-hidden={true} />}<span>{metric.trend.label}</span>
              <span className="dashboard-metric-trend-caption">{metric.trend.caption}</span>
            </div>}
            {metric.scope && <p className="dashboard-metric-scope">{metric.scope}</p>}{data.role === 'staff' && metric.key === 'awaiting_receipt' && Number(metric.value) > 0 && <span className="dashboard-metric-action">Needs attention</span>}</div><span className="dashboard-metric-icon"><Icon size={18} aria-hidden={true} /></span></>
          return metric.href
            ? <a data-slot="card" className="dashboard-card dashboard-metric" key={metric.key} data-metric={metric.key} href={metric.href}>{content}</a>
            : <Card className="dashboard-card dashboard-metric" key={metric.key} data-metric={metric.key}>{content}</Card>
        })}
      </div>
    </section>
  }
  return <TooltipProvider><AppShell role={data.role} sections={navigation} account={<Account data={data} />}
    brand={<a className="dashboard-brand" href={data.urls.home}><img src={data.urls.brand} alt="Laundrix" width={34} height={40} /><strong>Laundrix</strong></a>}
    header={<AppHeader section="Overview" title={data.title} />}>
    <div className="dashboard-content">
      <div className="dashboard-heading"><div><h1>{data.title}</h1>{data.description && <p>{data.description}</p>}</div>
        <Button className="dashboard-primary" nativeButton={false} render={<a href={data.urls.newOrder} />}><Plus aria-hidden="true" />New Order</Button>
      </div>
      {data.filter && <DateFilter filter={data.filter} loading={loading} error={error} changePeriod={changePeriod} onExport={data.role === 'admin' ? () => {
        const button = document.querySelector<HTMLButtonElement>('.dashboard-export-trigger')
        const dropdown = document.getElementById('dashboard-export-dropdown')
        const panel = document.querySelector<HTMLDetailsElement>('.dashboard-export')
        if (!button || !dropdown || !panel) return
        if (panel.parentElement !== dropdown) dropdown.appendChild(panel)
        dropdown.hidden = !dropdown.hidden
        button.setAttribute('aria-expanded', String(!dropdown.hidden))
        if (!dropdown.hidden) panel.open = true
      } : undefined} />}
      <div className="dashboard-data" aria-busy={loading || undefined}>
      {data.role === 'admin' ? <>{renderGroup('Key Metrics')}{renderGroup('Operational Status')}</> : groups.map(renderGroup)}
      {data.role === 'admin' ? <div className="dashboard-panels dashboard-panels-single"><RecentOrders data={data} /></div> : <WorkQueues data={data} />}
      {data.filter && <div data-dashboard-charts-target />}
      {data.filter && <div data-dashboard-analytics-target />}
      </div>
    </div><BottomNavigation data={data} />
  </AppShell></TooltipProvider>
}
