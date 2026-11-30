import { expect, test, type Page } from '@playwright/test'

async function login(page: Page, role: 'admin' | 'staff') {
  await page.goto('/auth/login')
  await page.locator(`#identifier`).fill(role === 'admin' ? 'browseradmin' : 'staff@example.test')
  await page.locator(`#password`).fill('Browser-Test-Password!42')
  await page.locator(`form[data-auth-form] button[type=submit]`).click()
  await expect(page).toHaveURL(/\/dashboard\//)
}

for (const width of [320, 390, 768, 1024, 1440]) {
  test(`Staff operational workspace matches Admin chrome at ${width}px`, async ({ page, context, browser }, testInfo) => {
    test.setTimeout(90000)
    const viewport = { width, height: 900 }
    await page.setViewportSize(viewport)
    await login(page, 'staff')
    const payload = JSON.parse((await page.locator('#laundrix-dashboard-data').textContent())!)
    const order = (payload.recent[0] ?? payload.queues.flatMap((q: { rows: { url: string }[] }) => q.rows)[0])?.url
    expect(order).toBeTruthy()
    const adminContext = await browser.newContext({ viewport, baseURL: testInfo.project.use.baseURL })
    try {
      const admin = await adminContext.newPage()
      await login(admin, 'admin')
      const chrome = (view: Page) => view.locator('.admin-topbar, main.content').evaluateAll(nodes => nodes.map(node => {
        const { x, width, height } = node.getBoundingClientRect()
        const { fontFamily, paddingLeft, paddingRight, backgroundColor } = getComputedStyle(node)
        return { x, width, height: node.tagName === 'HEADER' ? height : null, fontFamily, paddingLeft, paddingRight, backgroundColor }
      }))
      for (const [label, path] of Object.entries({
        orders: '/orders/', new: '/orders/new', balances: '/payments/outstanding',
        settings: payload.urls.settings, detail: order,
      })) {
        await Promise.all([page.goto(path), admin.goto(path)])
        await Promise.all([page.evaluate(() => document.fonts.ready), admin.evaluate(() => document.fonts.ready)])
        await expect(page.locator('.admin-topbar')).toBeVisible()
        await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toHaveText((await admin.getByRole('navigation', { name: 'Breadcrumb' }).textContent())!)
        expect(await chrome(page)).toEqual(await chrome(admin))
        await expect(page.locator('.app-topbar--mobile')).toHaveCount(0)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        if (label === 'orders' || label === 'detail') {
          await page.screenshot({ path: testInfo.outputPath(`staff-${label}.png`) })
          await admin.screenshot({ path: testInfo.outputPath(`admin-${label}.png`) })
        }
      }
      const toggle = page.getByRole('button', { name: 'Toggle sidebar' })
      await toggle.click()
      if (width < 768) {
        const drawer = page.getByRole('dialog', { name: 'Menu' })
        await expect(drawer).toBeVisible()
        await expect(drawer.getByRole('link', { name: 'Outstanding Balances' })).toBeVisible()
        await expect(drawer.getByRole('link', { name: /Customers|Staff Management|Payment Records/ })).toHaveCount(0)
        await page.keyboard.press('Escape')
        await expect(drawer).toBeHidden()
        await expect(page.getByRole('navigation', { name: 'Primary mobile navigation' })).toBeVisible()
      } else {
        await expect(page.locator('#app-sidebar')).toBeHidden()
        await toggle.click()
        await expect(page.locator('#app-sidebar')).toBeVisible()
        await expect(page.locator('#app-sidebar')).toHaveCSS('width', '256px')
      }
      await expect(page.locator('.order-detail__layout .card')).toHaveCount(4)
      const qr = page.locator('[data-tracking-image]')
      await expect(qr).toBeVisible()
      expect(await qr.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
      await expect(qr).toHaveCSS('width', width < 768 ? '132px' : '156px')
      const history = page.getByRole('button', { name: 'History', exact: true })
      await history.click()
      const sheet = page.getByRole('dialog', { name: 'Order History' })
      await expect(sheet).toBeVisible()
      await expect.poll(async () => {
        const box = (await sheet.boundingBox())!
        return Math.round(box.x + box.width)
      }).toBe(width)
      await page.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
      await expect(history).toBeFocused()
      await page.getByRole('button', { name: 'Record Payment', exact: true }).click()
      const payment = page.getByRole('dialog', { name: 'Record Payment', exact: true })
      await expect(payment).toBeVisible()
      await payment.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(payment).toBeHidden()
      await expect(page.locator('#reversePaymentModal')).toHaveCount(0)
      expect((await context.request.get('/admin/analytics/')).status()).toBe(403)
    } finally {
      await adminContext.close()
    }
  })
}

async function assertDataParity(page: Page) {
  const legacy = await page.request.get('/dashboard/?ui=jinja')
  expect(legacy.status()).toBe(200)
  const original = await page.evaluate(html => {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const rows = [...doc.querySelectorAll('.lx-dash__kpi')]
    return { metrics: rows.map(row => ({
      label: row.querySelector('.lx-dash__kpi-label')!.textContent!.trim(),
      value: row.querySelector('.lx-dash__kpi-value')!.textContent!.trim(),
    })), links: [...doc.querySelectorAll('#app-sidebar .lx-nav__link')].map(link => ({ label: link.textContent!.trim(), href: link.getAttribute('href')! })) }
  }, await legacy.text())
  const payload = JSON.parse((await page.locator('#laundrix-dashboard-data').textContent())!)
  expect(payload.metrics.map((metric: { label: string; value: string }) => ({ label: metric.label, value: metric.value })).sort((a, b) => a.label.localeCompare(b.label)))
    .toEqual(original.metrics.sort((a, b) => a.label.localeCompare(b.label)))
  expect(payload.navigation.flatMap((group: { items: { label: string; url: string }[] }) => group.items.map(item => ({ label: item.label, href: item.url })))).toEqual(original.links)
  for (const metric of payload.metrics) {
    const card = page.locator(`[data-metric=${metric.key}]`)
    await expect(card.locator('.dashboard-metric-label')).toHaveText(metric.label)
    await expect(card.locator('.dashboard-metric-value')).toHaveText(metric.value)
  }
  for (const row of payload.recent) {
    const recent = page.locator('.dashboard-panels')
    await expect(recent.getByRole('link', { name: row.reference, exact: true }).filter({ visible: true })).toHaveAttribute('href', row.url)
    await expect(recent.getByText(row.status, { exact: true }).filter({ visible: true }).first()).toBeVisible()
  }
  for (const group of payload.navigation) for (const item of group.items) {
    const response = await page.request.get(item.url)
    expect(response.status(), item.label).toBe(200)
  }
  return payload
}

for (const width of [320, 1440]) test(`Shared Admin topbar and working toggle on every destination at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 1000 })
  await login(page, 'admin')
  await expect(page.locator('#laundrix-dashboard')).toHaveAttribute('data-renderer', 'react')
  const data = JSON.parse(await page.locator('#laundrix-dashboard-data').textContent() || '{}')
  await expect(page.getByRole('navigation', { name: 'Breadcrumb', exact: true })).toContainText('Admin Dashboard')
  const dashboardToggle = page.getByRole('button', { name: 'Toggle navigation', exact: true })
  await dashboardToggle.click()
  if (width < 768) {
    await expect(page.getByRole('dialog', { name: 'Sidebar', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
  } else {
    await expect(page.locator('[data-slot="sidebar"]')).toHaveAttribute('data-state', 'collapsed')
    await dashboardToggle.click()
    await expect(page.locator('[data-slot="sidebar"]')).toHaveAttribute('data-state', 'expanded')
  }
  for (const group of data.navigation) for (const item of group.items) {
    if (item.label === 'Dashboard') continue
    await page.goto(item.url)
    const header = page.getByRole('banner', { name: 'Admin page header' })
    await expect(header).toBeVisible()
    await expect(header.getByRole('navigation', { name: 'Breadcrumb' })).toHaveText(`${group.label}/${item.label}`)
    expect(await header.evaluate(element => element.getBoundingClientRect().height)).toBe(56)
    expect(await header.evaluate(element => getComputedStyle(element).fontFamily)).toContain('Geist Sans')
    const toggle = header.getByRole('button', { name: 'Toggle sidebar' })
    if (width < 768) {
      await toggle.click()
      await expect(page.locator('#appNavDrawer')).toHaveClass(/show/)
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
      await page.keyboard.press('Escape')
      await expect(page.locator('#appNavDrawer')).not.toHaveClass(/show/)
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    } else {
      expect((await header.boundingBox())!.x).toBe(256)
      await toggle.click()
      await expect(page.locator('#app-sidebar')).toBeHidden()
      expect((await header.boundingBox())!.x).toBe(0)
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await toggle.click()
      await expect(page.locator('#app-sidebar')).toBeVisible()
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    }
    expect(await header.evaluate(element => element.getBoundingClientRect().right <= innerWidth)).toBe(true)
    await expect(toggle.locator('svg[data-icon="panel-left"]')).toHaveAttribute('stroke-width', '1.75')
  }
})

for (const width of [768, 1440]) test(`Admin sidebar matches dashboard on original Flask pages at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 1000 })
  await login(page, 'admin')
  await expect(page.locator('#laundrix-dashboard')).toHaveAttribute('data-renderer', 'react')
  const dashboard = page.locator('[data-slot="sidebar-container"]')
  await expect(dashboard).toBeVisible()
  const links = await dashboard.locator('nav a').evaluateAll(elements => elements.map(element => ({ text: element.textContent?.trim(), href: element.getAttribute('href') })))
  const dashboardWidth = (await dashboard.boundingBox())!.width
  const linkStyle = await dashboard.locator('nav a').first().evaluate(element => {
    const style = getComputedStyle(element)
    return { height: element.getBoundingClientRect().height, fontSize: style.fontSize, fontFamily: style.fontFamily }
  })
  for (const label of ['New Order', 'Customers', 'Payment Records']) {
    await page.goto(links.find(link => link.text === label)!.href!)
    const sidebar = page.locator('#app-sidebar')
    await expect(sidebar).toBeVisible()
    expect((await sidebar.boundingBox())!.width).toBe(dashboardWidth)
    expect(await sidebar.locator('nav a').evaluateAll(elements => elements.map(element => ({ text: element.textContent?.trim(), href: element.getAttribute('href') })))).toEqual(links)
    expect(await sidebar.locator('nav a').first().evaluate(element => {
      const style = getComputedStyle(element)
      return { height: element.getBoundingClientRect().height, fontSize: style.fontSize, fontFamily: style.fontFamily }
    })).toEqual(linkStyle)
    await expect(sidebar.locator('[aria-current="page"]')).toHaveCount(1)
    expect(await sidebar.locator('.lx-sidebar__brand').evaluate(element => element.getBoundingClientRect().height)).toBe(56)
    expect(await sidebar.locator('.lx-sidebar__avatar').evaluate(element => getComputedStyle(element).borderRadius)).toBe('8px')
    expect(await sidebar.locator('form').getAttribute('method')).toBe('post')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
})

for (const role of ['admin', 'staff'] as const) for (const width of role === 'staff' ? [320, 390, 768, 1024, 1440, 1920] : [320, 768, 1440]) {
  test(`${role} dashboard parity, permissions, navigation and CSP at ${width}px`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      Object.assign(window, { dashboardCsp: [] as string[] })
      document.addEventListener('securitypolicyviolation', event => (window as unknown as { dashboardCsp: string[] }).dashboardCsp.push(`${event.effectiveDirective}: ${event.blockedURI}`))
    })
    await page.setViewportSize({ width, height: 1000 })
    await login(page, role)
    await expect(page.locator('#laundrix-dashboard')).toHaveAttribute('data-renderer', 'react')
    await page.evaluate(() => document.fonts.ready)
    const data = await assertDataParity(page)
    expect(data.metrics).toHaveLength(role === 'admin' ? 8 : 6)
    if (role === 'staff') {
      await expect(page.getByRole('heading', { name: 'Staff Dashboard', exact: true })).toBeVisible()
      await expect(page.locator('.dashboard-heading p')).toHaveCount(0)
      await expect(page.locator('.dashboard-group-heading p')).toHaveCount(0)
      await expect(page.getByRole('heading', { name: 'Popular Services' })).toHaveCount(0)
      await expect(page.getByRole('heading', { name: 'Recent Orders' })).toHaveCount(0)
      await expect(page.locator('.dashboard-group').first()).toHaveCSS('row-gap', '16px')
      const titleBox = (await page.getByRole('heading', { name: 'Order Queue', exact: true }).boundingBox())!
      const iconBox = (await page.getByRole('region', { name: 'Order Queue' }).locator('.dashboard-group-icon').boundingBox())!
      expect(Math.abs((titleBox.y + titleBox.height / 2) - (iconBox.y + iconBox.height / 2))).toBeLessThanOrEqual(1)
      const heading = page.locator('.dashboard-heading')
      const newOrder = heading.getByRole('button', { name: 'New Order' })
      await expect(newOrder).toHaveAttribute('href', data.urls.newOrder)
      await expect(newOrder).toHaveCSS('height', '36px')
      expect(data.queues.map((queue: { key: string }) => queue.key)).toEqual(['ready', 'process', 'receipt'])
      for (const queue of data.queues) {
        const panel = page.locator(`[data-queue=${queue.key}]`)
        await expect(panel.getByRole('link', { name: 'View All' })).toHaveAttribute('href', queue.href)
        await expect(panel.locator('.dashboard-count')).toHaveText(String(queue.total))
        for (const row of queue.rows) await expect(panel.getByRole('link', { name: row.reference, exact: true }).filter({ visible: true })).toHaveAttribute('href', row.url)
      }
      await expect(page.locator('[data-queue=ready] th', { hasText: 'Status' })).toHaveCount(0)
      await expect(page.locator('.dashboard-content')).toHaveCSS('padding-left', width < 768 ? '16px' : width < 1024 ? '24px' : '32px')
      await expect(heading).toHaveCSS('font-family', /Geist Sans/)
      await expect(page.locator('[data-metric]').first()).toHaveCSS('border-radius', '14px')
      await expect(page.locator('.dashboard-group-key')).toHaveCount(1)
      await expect(page.locator('.dashboard-group-key [data-metric]')).toHaveCount(4)
      await expect(page.locator('.dashboard-metric-value').first()).toHaveCSS('font-size', '30px')
      const grid = page.locator('.dashboard-metrics').first()
      expect(await grid.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(width < 768 ? 1 : width < 1024 ? 2 : 4)
      if (width >= 1024) {
        const widths = await page.locator('.dashboard-group-key .dashboard-metric').evaluateAll(cards => cards.map(card => card.getBoundingClientRect().width))
        expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1)
      }
      expect(data.popular).toEqual([])
    expect(data.metrics.map((metric: { key: string }) => metric.key)).not.toContain('revenue')
    expect(data.metrics.map((metric: { key: string }) => metric.key)).not.toContain('owing_total')
      for (const path of ['/dashboard/admin', '/orders/customers', '/admin/services/', '/admin/staff/', '/payments/', '/payments/summary', '/payments/settings']) {
        expect((await page.request.get(path)).status(), path).toBe(403)
      }
    } else {
      await expect(page.getByRole('heading', { name: 'Popular Services' })).toHaveCount(0)
      await expect(page.getByRole('heading', { name: 'Most used services' })).toBeVisible()
      await expect(page.locator('[data-metric]').first()).toHaveCSS('border-radius', '12px')
      await expect(page.locator('.dashboard-metric-value').first()).toHaveCSS('font-size', '26px')
      await expect(page.locator('.dashboard-heading .dashboard-primary')).toHaveCSS('height', '36px')
      await expect(page.locator('.dashboard-currency').first()).toHaveCSS('text-align', 'right')
      for (const item of data.popular) await expect(page.locator('.dashboard-popular')).toContainText(item.name)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (width < 768) {
      const trigger = page.getByRole('button', { name: 'Toggle navigation' })
      await trigger.click()
      await expect(page.getByRole('dialog', { name: 'Sidebar', exact: true })).toBeVisible()
      await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role=dialog]')))).toBe(true)
      await page.keyboard.press('Tab')
      await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role=dialog]')))).toBe(true)
      await expect(page.getByRole('dialog').getByRole('link', { name: 'Dashboard', exact: true })).toHaveAttribute('aria-current', 'page')
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(trigger).toBeFocused()
      await page.getByRole('button', { name: 'More', exact: true }).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
      await expect(page.getByRole('dialog')).toHaveCount(0)
    } else {
      await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Dashboard', exact: true })).toHaveAttribute('aria-current', 'page')
      const toggle = page.getByRole('button', { name: 'Toggle navigation' })
      await toggle.click()
      await expect(page.locator('[data-slot=sidebar][data-collapsible=offcanvas]')).toHaveCount(1)
      await toggle.click()
      await expect.poll(() => page.locator('[data-slot=sidebar-gap]').evaluate(element => element.getBoundingClientRect().width)).toBe(256)
      await expect.poll(() => page.locator('[data-slot=sidebar-container]').evaluate(element => element.getBoundingClientRect().left)).toBe(0)
    }
    expect(await page.evaluate(() => (window as unknown as { dashboardCsp: string[] }).dashboardCsp)).toEqual([])
    expect(errors).toEqual([])
    await page.evaluate(() => { (document.activeElement as HTMLElement)?.blur(); window.scrollTo(0, 0) })
    await page.screenshot({ path: `test-results/dashboard/${role}-${width}.png` })
  })
}

test('server rendering stays usable without JavaScript and explicit rollback retains original page', async ({ page, browser }) => {
  await login(page, 'admin')
  const state = await page.context().storageState()
  const context = await browser.newContext({ javaScriptEnabled: false, storageState: state, viewport: { width: 320, height: 900 } })
  const serverPage = await context.newPage()
  await serverPage.goto('/dashboard/')
  await expect(serverPage.locator('#laundrix-dashboard')).toHaveAttribute('data-renderer', 'server')
  await expect(serverPage.locator('[data-metric]')).toHaveCount(8)
  await serverPage.getByRole('link', { name: 'Today', exact: true }).click()
  await expect(serverPage).toHaveURL(/days=1$/)
  await expect(serverPage.locator('[data-metric="today"]')).toHaveCount(0)
  await serverPage.locator('summary[aria-label="Open navigation"]').click()
  await expect(serverPage.locator('.dashboard-native-menu').getByRole('link', { name: 'Staff Management', exact: true })).toBeVisible()
  await serverPage.goto('/dashboard/?ui=jinja')
  await expect(serverPage.locator('.lx-dash')).toBeVisible()
  await expect(serverPage.locator('#laundrix-dashboard')).toHaveCount(0)
  await context.close()
})

test('failed stylesheet returns to Jinja; blocked script retains complete server page', async ({ page }) => {
  await login(page, 'admin')
  await page.route('**/react-dashboard/dashboard.css', route => route.abort())
  await page.goto('/dashboard/')
  await expect(page).toHaveURL(/ui=jinja/)
  await expect(page.locator('.lx-dash')).toBeVisible()
  await page.unroute('**/react-dashboard/dashboard.css')
  await page.route('**/react-dashboard/dashboard.js', route => route.abort())
  await page.goto('/dashboard/')
  await expect(page.locator('#laundrix-dashboard')).toHaveAttribute('data-renderer', 'server')
  await expect(page.locator('[data-metric]')).toHaveCount(8)
})

for (const role of ['admin', 'staff'] as const) for (const width of [320, 768, 1440]) test(`${role} first server paint and React retain geometry at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 1000 })
  await login(page, role)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route('**/react-dashboard/dashboard.js', async route => { await gate; await route.continue() })
  await page.goto('/dashboard/', { waitUntil: 'commit' })
  await expect(page.locator('[data-metric]')).toHaveCount(role === 'admin' ? 8 : 6)
  await page.waitForFunction(() => Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel=stylesheet]')).every(link => Boolean(link.sheet)))
  await page.evaluate(() => document.fonts.ready)
  const before = await page.locator('.dashboard-heading, [data-metric], .dashboard-panels').evaluateAll(elements => elements.map(element => {
    const rect = element.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  }))
  const beforeRows = await page.locator('.dashboard-table tr').evaluateAll(rows => rows.slice(0, 2).map(row => [...row.children].map(cell => ({ height: cell.getBoundingClientRect().height, width: cell.getBoundingClientRect().width, padding: getComputedStyle(cell).padding, line: getComputedStyle(cell).lineHeight, font: getComputedStyle(cell).fontSize, text: cell.textContent }))))
  release()
  await expect(page.locator('#laundrix-dashboard')).toHaveAttribute('data-renderer', 'react')
  const after = await page.locator('.dashboard-heading, [data-metric], .dashboard-panels').evaluateAll(elements => elements.map(element => {
    const rect = element.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  }))
  const afterRows = await page.locator('.dashboard-table tr').evaluateAll(rows => rows.slice(0, 2).map(row => [...row.children].map(cell => ({ height: cell.getBoundingClientRect().height, width: cell.getBoundingClientRect().width, padding: getComputedStyle(cell).padding, line: getComputedStyle(cell).lineHeight, font: getComputedStyle(cell).fontSize, text: cell.textContent }))))
  expect(afterRows).toEqual(beforeRows)
  expect(after).toEqual(before)
})

test('logout uses the real CSRF POST and ends the existing session', async ({ page }) => {
  await login(page, 'admin')
  const form = page.locator(`form[action='/auth/logout']`).filter({ visible: true })
  await expect(form).toHaveAttribute('method', 'post')
  const response = page.waitForResponse(response => response.url().endsWith('/auth/logout') && response.request().method() === 'POST')
  await form.getByRole('button', { name: 'Logout', exact: true }).click()
  expect((await response).status()).toBe(302)
  const dashboard = await page.request.get('/dashboard/', { maxRedirects: 0 })
  expect(dashboard.status()).toBe(302)
  expect(dashboard.headers().location).toContain('/auth/login')
})
