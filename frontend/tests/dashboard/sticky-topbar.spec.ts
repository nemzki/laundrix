import { expect, test, type Page } from '@playwright/test'

const headerSelector = '.admin-topbar, [data-slot=sidebar-inset] > header, .dashboard-static-header'

async function scrollWorkspace(page: Page, route: string) {
  const header = page.locator(headerSelector)
  await expect(header, route).toHaveCount(1)
  await expect(header, route).toBeVisible()
  await expect(header.getByRole('navigation', { name: 'Breadcrumb' }), route).toBeVisible()
  const before = (await header.boundingBox())!
  expect(before.y, route).toBeCloseTo(0, 0)
  expect(before.height, route).toBeCloseTo(56, 0)

  const geometry = await header.evaluate(bar => {
    const scrollableAncestors = []
    for (let element = bar.parentElement; element && element !== document.body; element = element.parentElement) {
      if (/^(auto|scroll|hidden|overlay)$/.test(getComputedStyle(element).overflowY)) scrollableAncestors.push(element.className)
    }
    const scroller = document.scrollingElement!
    if (scroller.scrollHeight - innerHeight < 160) {
      // Short settings and form pages have the same scroll contract once they contain enough content.
      const content = bar.parentElement!.querySelector<HTMLElement>('main')!
      content.style.minHeight = 'calc(100vh + 240px)'
    }
    window.scrollTo({ top: 160, behavior: 'instant' })
    const { x, y, width, height } = bar.getBoundingClientRect()
    const style = getComputedStyle(bar)
    return {
      scrollableAncestors, scrollY, y, width, position: style.position,
      background: style.backgroundColor,
      onTop: bar.contains(document.elementFromPoint(x + width / 2, height / 2)),
    }
  })
  expect(geometry.scrollableAncestors, route).toEqual([])
  expect(geometry.scrollY, route).toBeGreaterThan(0)
  expect(geometry.position, route).toBe('sticky')
  expect(geometry.y, route).toBeCloseTo(0, 0)
  expect(geometry.width, route).toBeCloseTo(before.width, 0)
  expect(geometry.background, route).not.toMatch(/^(transparent|rgba\(|color\(.+ \/ 0\.)/)
  expect(geometry.onTop, route).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), route).toBe(true)
  return header
}

for (const role of ['admin', 'staff'] as const) for (const width of [320, 390, 768, 1024, 1440, 1920]) {
  test(`${role} workspace topbars stay visible at ${width}px`, async ({ page }) => {
    test.setTimeout(120000)
    await page.setViewportSize({ width, height: 800 })
    await page.emulateMedia({ colorScheme: width === 390 || width === 1440 ? 'dark' : 'light' })
    await page.goto('/auth/login', { waitUntil: 'domcontentloaded' })
    await page.locator('#identifier').fill(role === 'admin' ? 'browseradmin' : 'staff@example.test')
    await page.locator('#password').fill('Browser-Test-Password!42')
    await page.locator('form[data-auth-form] button[type=submit]').click()
    await expect(page.locator('#laundrix-dashboard')).toHaveAttribute('data-renderer', 'react')
    const dashboard = JSON.parse((await page.locator('#laundrix-dashboard-data').textContent())!)
    const detail: string = (dashboard.recent[0] ?? dashboard.queues.flatMap((q: { rows: { url: string }[] }) => q.rows)[0]).url
    const destinations = dashboard.navigation.flatMap((group: { items: { url: string }[] }) => group.items.map(item => item.url))
    const adminForms: string[] = []
    if (role === 'admin') {
      const sources = await Promise.all([page.request.get('/admin/services/'), page.request.get('/admin/staff/')])
      const [catalogHTML, staffHTML] = await Promise.all(sources.map(response => response.text()))
      const related = await page.evaluate(([catalog, staff]) => {
        const read = (html: string, id: string) => JSON.parse(new DOMParser().parseFromString(html, 'text/html').getElementById(id)!.textContent!)
        const services = read(catalog, 'laundrix-catalog-data')
        const team = read(staff, 'laundrix-staff-data')
        return [team.rows[0].detail, ...Object.values<string>(services.create),
          ...['services', 'packages', 'addons'].map(kind => services.rows.find((row: { kind: string }) => row.kind === kind).edit)]
      }, [catalogHTML, staffHTML])
      adminForms.push('/admin/staff/new', ...related)
    }
    const routes = [...new Set<string>([
      ...destinations, dashboard.urls.settings, detail, detail + '/confirmation',
      '/dashboard/?ui=jinja', ...(role === 'admin' ? adminForms : []),
    ])]

    for (const route of routes) {
      await test.step(route, async () => {
        expect((await page.goto(route, { waitUntil: 'domcontentloaded' }))?.status()).toBe(200)
        if (route === dashboard.urls.home) await expect(page.locator('#laundrix-dashboard')).toHaveAttribute('data-renderer', 'react')
        const header = await scrollWorkspace(page, route)
        const toggle = header.getByRole('button', { name: /Toggle (sidebar|navigation)/ })
        if (width < 768) {
          await expect(page.getByRole('navigation', { name: 'Primary mobile navigation' })).toBeVisible()
          if (route === detail) {
            await toggle.click()
            await expect(page.getByRole('dialog', { name: 'Menu' })).toBeVisible()
            await page.keyboard.press('Escape')
            await expect(toggle).toBeFocused()
            const more = page.getByRole('navigation', { name: 'Primary mobile navigation' }).getByRole('button', { name: 'More' })
            await more.click()
            await expect(page.getByRole('dialog', { name: 'Menu' })).toBeVisible()
            await page.keyboard.press('Escape')
          }
        } else {
          await toggle.click()
          await expect.poll(async () => Math.round((await header.boundingBox())!.x), { message: route }).toBe(0)
          expect((await header.boundingBox())!.y).toBeCloseTo(0, 0)
          await toggle.click()
          await expect.poll(async () => Math.round((await header.boundingBox())!.x), { message: route }).toBe(256)
        }
        if (route === detail) {
          const history = page.getByRole('button', { name: 'History', exact: true })
          await history.click()
          await expect(page.getByRole('dialog', { name: 'Order History' })).toBeVisible()
          await page.keyboard.press('Escape')
          await expect(history).toBeFocused()
          await page.getByRole('button', { name: 'Items', exact: true }).click()
          const items = page.getByRole('dialog', { name: 'Order Items', exact: true })
          await expect(items).toBeVisible()
          await items.getByRole('button', { name: 'Close', exact: true }).click()
          await expect(items).toBeHidden()
          await page.evaluate(() => window.laundrixToast?.('info', 'Sticky workspace check'))
          await page.locator('#laundrix-toasts').getByRole('button', { name: 'Dismiss notification' }).click()
        }
      })
    }

    await page.route('**/react-dashboard/dashboard.js', route => route.abort())
    await page.goto(dashboard.urls.home, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('#laundrix-dashboard')).toHaveAttribute('data-renderer', 'server')
    await scrollWorkspace(page, 'dashboard server fallback')
    if (role === 'staff') for (const route of ['/admin/staff/', '/admin/services/', '/admin/analytics/', '/payments/', '/orders/customers']) {
      expect((await page.request.get(route)).status(), route).toBe(403)
    }
  })
}

test('one-time enrollment result uses the same sticky Admin header', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await page.goto('/auth/login', { waitUntil: 'domcontentloaded' })
  await page.locator('#identifier').fill('browseradmin')
  await page.locator('#password').fill('Browser-Test-Password!42')
  await page.locator('form[data-auth-form] button[type=submit]').click()
  await expect(page).toHaveURL(/dashboard/)
  await page.goto('/admin/staff/new', { waitUntil: 'domcontentloaded' })
  await page.locator('[name=full_name]').fill('Sticky Header Test')
  await page.locator('[name=email]').fill('sticky-header-test@example.test')
  await page.locator('main.content form button[type=submit]').click()
  await expect(page.locator('#enroll-url')).toBeVisible()
  const header = await scrollWorkspace(page, 'enrollment link result')
  const toggle = header.getByRole('button', { name: 'Toggle sidebar' })
  await expect(toggle).toHaveAttribute('aria-controls', 'appNavDrawer')
  await toggle.click()
  await expect(page.getByRole('dialog', { name: 'Menu' })).toBeVisible()
})
