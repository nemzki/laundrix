import { useEffect, useState, type FormEvent } from 'react'
import { CalendarDays, RotateCcw, Download } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@prototype/components/ui/popover'
import { dashboardPortal } from './portal'
import type { DashboardData } from './data'

type Filter = NonNullable<DashboardData['filter']>
type ChangePeriod = (params: URLSearchParams) => void
const presets = [['1', 'Today'], ['7', 'Last 7 Days'], ['30', 'Last 30 Days'], ['90', 'Last 90 Days'], ['overall', 'Overall']]

export function DateFilter({ filter, loading, error, changePeriod, onExport }: {
  filter: Filter; loading: boolean; error: string | null; changePeriod: ChangePeriod; onExport?: () => void
}) {
  const [customOpen, setCustomOpen] = useState(false)
  const [start, setStart] = useState(filter.start)
  const [end, setEnd] = useState(filter.end)
  const [selected, setSelected] = useState<string>(filter.params.days)

  useEffect(() => {
    setStart(filter.start)
    setEnd(filter.end)
    setSelected(filter.params.days)
  }, [filter.params.days, filter.start, filter.end])

  useEffect(() => {
    if (error) setSelected(filter.params.days)
  }, [error, filter.params.days])

  function selectPreset(days = '1') {
    setCustomOpen(false)
    setSelected(days)
    changePeriod(new URLSearchParams(days ? { days } : {}))
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSelected('custom')
    changePeriod(new URLSearchParams({ days: 'custom', start, end }))
  }

  return <section className="dashboard-filter" aria-label="Dashboard date filter">
    <div className="dashboard-periods" role="group" aria-label="Date range presets">
      {presets.map(([days, label]) => <button className="analytics-period" type="button" key={days}
        aria-pressed={selected === days} onClick={() => selectPreset(days)}>{label}</button>)}
    </div>
    {onExport && <button className="analytics-period dashboard-filter-action dashboard-export-trigger" type="button" onClick={onExport} aria-expanded="false" aria-controls="dashboard-export-dropdown">
      <Download size={16} aria-hidden="true" />Export Data
    </button>}{onExport && <div className="dashboard-export-dropdown" id="dashboard-export-dropdown" hidden />}
    <Popover open={customOpen} onOpenChange={setCustomOpen}>
      <PopoverTrigger type="button" className="analytics-period dashboard-filter-action" aria-pressed={selected === 'custom'}>
        <CalendarDays size={16} aria-hidden="true" />Custom Date Range
      </PopoverTrigger>
      <PopoverContent container={dashboardPortal()} align="start" sideOffset={8} aria-label="Custom Date Range">
      <form className="dashboard-date-form" onSubmit={submit}>
        <label>From <input name="start" type="date" value={start} onChange={event => setStart(event.target.value)} max={filter.today} required /></label>
        <label>To <input name="end" type="date" value={end} onChange={event => setEnd(event.target.value)} max={filter.today} required /></label>
        <button type="submit" className="analytics-btn">Apply</button>
      </form>
      {(error || filter.error) && <p className="analytics-notice" data-tone="warn" role="alert">{error || filter.error}</p>}
      </PopoverContent>
    </Popover>
    <p className="dashboard-filter-context" role="status">
      {loading ? 'Updating dashboard…' : `${filter.start} – ${filter.end} · Philippine time`}
    </p>
    {selected !== '1' && <button className="analytics-period dashboard-filter-action" type="button" onClick={() => selectPreset('1')}>
      <RotateCcw size={16} aria-hidden="true" />Reset
    </button>}
    {!customOpen && (error || filter.error) && <p className="analytics-notice" data-tone="warn" role="alert">{error || filter.error}</p>}
  </section>
}
