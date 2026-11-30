// DASHBOARD: Check data before rendering the dashboard
import { z } from 'zod'
// Keep data validation compatible with Flask's existing script-src 'self'.
z.config({ jitless: true })
const url = z.string().refine(value => {
  try { const parsed = new URL(value, location.href); return parsed.origin === location.origin && ['http:', 'https:'].includes(parsed.protocol) } catch { return false }
}, 'Expected existing same-origin destination')
const icon = z.enum(['dashboard', 'plus', 'orders', 'wallet', 'users', 'services', 'staff', 'receipt', 'chart', 'settings', 'processing', 'ready', 'alert', 'audit'])
const trend = z.object({ direction: z.enum(['up', 'down', 'flat', 'none']), tone: z.enum(['positive', 'negative', 'neutral']),
  label: z.string(), caption: z.string(), detail: z.string() })
const schema = z.object({
  role: z.enum(['admin', 'staff']), title: z.string(), description: z.string(), csrf: z.string().min(1), refresh_url: url,
  user: z.object({ name: z.string(), initials: z.string(), picture: z.string(), label: z.string() }),
  metrics: z.array(z.object({ key: z.string(), label: z.string(), value: z.string(), group: z.string(), icon, href: url.optional(), scope: z.string().nullable().optional(), trend: trend.optional() })),
  group_details: z.record(z.string(), z.object({ icon, description: z.string().optional() })).optional(),
  recent: z.array(z.object({ reference: z.string(), customer: z.string(), total: z.string(), status: z.string(), value: z.string(), tone: z.enum(['info', 'warn', 'progress', 'ready', 'neutral', 'success']), url })),
  queues: z.array(z.object({ key: z.enum(['ready', 'process', 'receipt']), title: z.string(), total: z.number().int().nonnegative(), href: url, show_status: z.boolean(),
    rows: z.array(z.object({ reference: z.string(), customer: z.string(), contact: z.string(), status: z.string(), value: z.string(), tone: z.enum(['info', 'warn', 'progress', 'ready', 'neutral', 'success']),
      url, balance: z.string(), owing: z.boolean(), waiting: z.string() })) })),
  popular: z.array(z.object({ name: z.string(), count: z.number().int().nonnegative(), href: url.optional() })),
  navigation: z.array(z.object({ label: z.string(), items: z.array(z.object({ label: z.string(), url, icon, active: z.boolean() })) })),
  urls: z.object({ home: url, newOrder: url, orders: url, customers: url, logout: url, fallback: url, brand: url, settings: url }),
  filter: z.object({
    params: z.object({ days: z.enum(['1', '7', '30', '90', 'custom', 'overall']), start: z.string().optional(), end: z.string().optional() }),
    start: z.string(), end: z.string(), today: z.string(), error: z.string().nullable(),
    orders: url,
  }).optional(),
})
export type DashboardData = z.infer<typeof schema>
export type DashboardIcon = z.infer<typeof icon>

export function parseDashboard(value: unknown): DashboardData {
  const data = schema.parse(value)
  const keys = data.role === 'admin'
    ? ['period_orders', 'new_customers', 'revenue', 'owing_total', 'pending', 'processing', 'ready', 'owing_count']
    : ['awaiting_receipt', 'pending', 'processing', 'ready', 'today', 'owing_count']
  if (data.metrics.length !== keys.length || new Set(data.metrics.map(metric => metric.key)).size !== keys.length ||
    !keys.every(key => data.metrics.some(metric => metric.key === key)) ||
    (data.role === 'admin' ? !data.filter || data.queues.length : data.filter || data.popular.length || data.queues.length !== 3)) {
    throw new Error('Incomplete or incompatible dashboard context')
  }
  return data
}
