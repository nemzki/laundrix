// DASHBOARD: Check data before rendering the dashboard
import { z } from 'zod'
// Keep data validation compatible with Flask's existing script-src 'self'.
z.config({ jitless: true })
const url = z.string().refine(value => {
  try { const parsed = new URL(value, location.href); return parsed.origin === location.origin && ['http:', 'https:'].includes(parsed.protocol) } catch { return false }
}, 'Expected existing same-origin destination')
const icon = z.enum(['dashboard', 'plus', 'orders', 'wallet', 'users', 'services', 'staff', 'receipt', 'chart', 'settings', 'processing', 'ready', 'alert', 'audit'])
const schema = z.object({
  role: z.enum(['admin', 'staff']), title: z.string(), description: z.string(), csrf: z.string().min(1), refresh_url: url,
  user: z.object({ name: z.string(), initials: z.string(), picture: z.string(), label: z.string() }),
  metrics: z.array(z.object({ key: z.string(), label: z.string(), value: z.string(), group: z.string(), icon, href: url.optional(), scope: z.string().optional() })),
  group_details: z.record(z.string(), z.object({ icon, description: z.string() })).optional(),
  recent: z.array(z.object({ reference: z.string(), customer: z.string(), total: z.string(), status: z.string(), value: z.string(), tone: z.enum(['info', 'warn', 'progress', 'ready', 'neutral', 'success']), url })),
  popular: z.array(z.object({ name: z.string(), count: z.number().int().nonnegative(), href: url.optional() })),
  navigation: z.array(z.object({ label: z.string(), items: z.array(z.object({ label: z.string(), url, icon, active: z.boolean() })) })),
  urls: z.object({ home: url, newOrder: url, orders: url, customers: url, logout: url, fallback: url, brand: url, settings: url }),
  filter: z.object({
    params: z.object({ days: z.enum(['1', '7', '30', '90', 'custom']), start: z.string().optional(), end: z.string().optional() }),
    start: z.string(), end: z.string(), today: z.string(), error: z.string().nullable(),
    orders: url,
  }).optional(),
})
export type DashboardData = z.infer<typeof schema>
export type DashboardIcon = z.infer<typeof icon>

export function parseDashboard(value: unknown): DashboardData {
  const data = schema.parse(value)
  const keys = data.role === 'admin'
    ? ['total_orders', 'period_orders', ...(data.filter?.params.days === '1' ? [] : ['today']), 'customers', 'avg_order', 'processing', 'ready', 'awaiting_receipt', 'waiting', 'owing_count', 'owing_total', 'collected_today', 'revenue']
    : ['today', 'pending', 'processing', 'ready', 'awaiting_receipt', 'owing_count', 'owing_total']
  if (data.metrics.length !== keys.length || new Set(data.metrics.map(metric => metric.key)).size !== keys.length ||
    !keys.every(key => data.metrics.some(metric => metric.key === key)) ||
    (data.role === 'admin' ? !data.filter : data.filter || data.popular.length)) {
    throw new Error('Incomplete or incompatible dashboard context')
  }
  return data
}
