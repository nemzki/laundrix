import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'

const values = ['order_received', 'pending_processing', 'processing', 'ready_for_pickup', 'picked_up', 'completed']
const labels = ['Order Received', 'Pending Processing', 'Processing', 'Ready for Pickup', 'Picked Up / Released', 'Completed']
const money = (amount: number) => `₱${amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

async function login(page: Page, role: 'admin' | 'staff') {
  await page.goto('/auth/login')
  await page.locator(`#identifier`).fill(role === 'admin' ? 'browseradmin' : 'staff@example.test')
  await page.locator(`#password`).fill('Browser-Test-Password!42')
  await page.locator(`form[data-auth-form] button[type=submit]`).click()
  await expect(page).toHaveURL(/dashboard/)
}

async function create(page: Page, longNotes?: string, useMultipleServices = false) {
  await page.goto('/orders/new')
  const csrf = await page.locator('#wizard').getAttribute('data-csrf') || ''
  const token = await page.locator('#wizard').getAttribute('data-token')
  const spin = await page.locator('input[data-code=spin]').getAttribute('data-id')
  const wash = useMultipleServices ? await page.locator('input[data-code=wash]').getAttribute('data-id') : null
  const pkg = page.locator('input[data-kind=package]').first()
  const packageId = await pkg.getAttribute('data-id')
  const measurement = await pkg.getAttribute('data-min')
  const extras = await page.locator('[data-extra]').evaluateAll(items => items.filter(item => (item as HTMLElement).dataset.chargeable === '1' && (item as HTMLElement).dataset.supplied === '1').map(item => ({ id: (item as HTMLElement).dataset.id })))
  const customer = (await (await page.request.get('/orders/customers/search?q=Customer%2000')).json()).results[0]
  const payload = {
    submission_token: token, require_customer: true, customer: { id: customer.id }, sms_consent: true,
    items: [{ kind: 'service', id: spin, quantity: '1', instructions: 'Historical service instructions' },
      useMultipleServices ? { kind: 'service', id: wash, quantity: '2' } : { kind: 'package', id: packageId, quantity: '1', measurement }],
    extras: extras.map((extra, index) => ({ id: extra.id, mode: index === 0 ? 'paid' : 'customer_supplied', quantity: index === 0 ? '2' : '1' })),
    notes: longNotes ?? 'Preserve order handling instructions',
    payment: { arrangement: 'partial', entries: [{ method: 'cash', amount: '30', notes: 'Cash collection note' }, { method: 'gcash', amount: '10', reference: 'DetailsReference123', notes: 'GCash collection note' }] },
  }
  const quote = await (await page.request.post('/orders/new/quote', { headers: { 'X-CSRFToken': csrf }, data: payload })).json()
  expect(quote.ok).toBe(true)
  const saved = await (await page.request.post('/orders/new/confirm', { headers: { 'X-CSRFToken': csrf }, data: payload })).json()
  expect(saved.ok).toBe(true)
  const detailURL = saved.redirect.replace(/\/confirmation$/, '')
  await page.goto(detailURL)
  return { csrf, quote, detailURL }
}

async function checkQR(page: Page) {
  const qr = page.locator('[data-tracking-image]')
  await expect(qr).toBeVisible()
  const original = await page.request.get(await page.locator('[data-order-tracking]').getAttribute('data-stub-url') || '')
  const html = await original.text()
  const source = html.match(/<img src="(data:image\/png;base64,[^"]+)" alt="QR code for tracking order/)?.[1]
  expect(source).toBeTruthy()
  await expect(qr).toHaveAttribute('src', source || '')
  expect(await qr.evaluate(img => getComputedStyle(img).objectFit)).toBe('contain')
  const link = await page.locator('#order-tracking-link').inputValue()
  const publicPage = await page.request.get(new URL(link).pathname)
  expect(publicPage.status()).toBe(200)
  expect(await publicPage.text()).toContain(await page.locator('.order-detail').getAttribute('data-ref'))
  return link
}

async function submitForm(page: Page, selector: string, endpoint: string) {
  const response = page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === 'POST')
  // Payment saves use fetch followed by a reload; waiting on the old document's load state races that reload.
  const navigation = page.waitForEvent('framenavigated', frame => frame === page.mainFrame())
  await page.locator(selector).locator('button[type=submit]').click()
  expect((await response).status()).toBe(endpoint.endsWith('/payments') ? 200 : 302)
  await navigation
  await page.waitForLoadState('domcontentloaded')
}

async function status(page: Page, value: string, note?: string) {
  await page.locator(`[data-status-update][data-status="${value}"]`).click()
  await expect(page.locator('#statusUpdateModal')).toBeVisible()
  if (note) await page.locator('#statusUpdateNote').fill(note)
  const action = await page.locator('#statusUpdateForm').getAttribute('action') || ''
  await submitForm(page, '#statusUpdateForm', action)
  await expect(page.locator('#statusUpdateModal')).toBeHidden()
  await expect(page.locator('.order-tracker__step[aria-current=step]')).toHaveAttribute('data-workflow-status', value)
}

for (const role of ['admin', 'staff'] as const) for (const width of [320, 390, 768, 1024, 1440, 1920]) {
  test(`${role} Order Details layout/data/QR parity at ${width}px`, async ({ page, context }) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.setViewportSize({ width, height: 1000 })
    const theme = [390, 1024, 1920].includes(width) ? 'dark' : 'light'
    await page.emulateMedia({ colorScheme: theme })
    await login(page, role)
    const { quote, detailURL } = await create(page)
    const reference = detailURL.split('/').at(-1)!
    await page.goto(`/orders/?q=${encodeURIComponent(reference)}`, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('[data-manage-orders]')).toHaveAttribute('data-state', 'ready')
    await page.getByRole('link', { name: `View order ${reference}` }).click()
    const summary = page.locator('#orderSummaryModal')
    await expect(summary.locator('[data-field=ref]')).toHaveText(reference)
    await summary.getByRole('link', { name: 'Open Full Order' }).click()
    await expect(page).toHaveURL(new RegExp(`${detailURL}$`))
    await page.waitForFunction(() => 'laundrixDialog' in window)
    await expect(page.locator('.order-tracker__label')).toHaveText(labels)
    expect(await page.locator('[data-workflow-status]').evaluateAll(items => items.map(item => item.getAttribute('data-workflow-status')))).toEqual(values)
    await expect(page.locator('.order-tracker__step[aria-current=step]')).toHaveAttribute('data-workflow-status', 'order_received')
    await expect(page.locator('html')).toHaveAttribute('data-lx-theme', theme)
    const cards = page.locator('.order-detail__layout > .card')
    await expect(cards.getByRole('heading', { level: 2 })).toHaveText(['Laundry Status', 'Order Information', 'QR Tracking', 'SMS Notification'])
    await expect(cards.first().locator('[data-laundry-status]')).toHaveCount(0)
    await expect(page.locator('.order-detail__title-row [data-laundry-status]')).toHaveCount(1)
    await expect(page.locator('.order-detail .card')).toHaveCount(4)
    await expect(page.locator('.order-detail').getByRole('heading', { name: /Laundry Services|Customer Information|Payment Information|Order Activity/ })).toHaveCount(0)
    const information = cards.nth(1)
    await expect(information.locator('dt')).toHaveText(['Customer', 'Contact', 'Received date', 'Received by', 'Balance due'])
    await expect(information).not.toContainText('Preserve order handling instructions')
    const header = page.locator('.order-detail-head-actions__btns')
    await expect(header.locator('.btn')).toHaveText(['History', 'Print Stub', 'Record Payment'])
    const historyTrigger = header.getByRole('button', { name: 'History', exact: true })
    const history = page.getByRole('dialog', { name: 'Order History' })
    for (const dismiss of [
      () => page.keyboard.press('Escape'),
      () => history.getByRole('button', { name: 'Close order history' }).click(),
      () => page.mouse.click(2, 100),
    ]) {
      await historyTrigger.click()
      await expect(history).toBeVisible()
      await expect(history.locator('.order-detail__timeline li').first()).toBeVisible()
      await expect(history.locator('#orderHistoryReference')).toHaveText(await page.locator('.order-detail').getAttribute('data-ref') ?? '')
      await expect.poll(async () => Math.round(await history.evaluate(el => el.getBoundingClientRect().right))).toBe(width)
      await expect(history).toHaveCSS('width', Math.min(460, width - 12) + 'px')
      await page.keyboard.press('Tab')
      expect(await history.evaluate(el => el.contains(document.activeElement))).toBe(true)
      await dismiss()
      await expect(history).toBeHidden()
      await expect(historyTrigger).toBeFocused()
    }
    const itemsTrigger = information.getByRole('button', { name: 'Items', exact: true })
    const paymentTrigger = information.getByRole('button', { name: 'Payment Details', exact: true })
    const [itemsAction, paymentAction] = await Promise.all([itemsTrigger.boundingBox(), paymentTrigger.boundingBox()])
    expect(itemsAction!.height).toBe(paymentAction!.height)
    expect(itemsAction!.width).toBeCloseTo(paymentAction!.width, 0)
    await itemsTrigger.click()
    const items = page.getByRole('dialog', { name: 'Order Items', exact: true })
    await expect(items).toBeVisible()
    const itemsBox = (await items.locator('.modal-content').boundingBox())!
    expect(itemsBox.x + itemsBox.width / 2).toBeCloseTo(width / 2, 0)
    expect(itemsBox.y + itemsBox.height / 2).toBeCloseTo(500, 0)
    for (const line of quote.lines) await expect(items).toContainText(line.name)
    await expect(items).toContainText('Historical service instructions')
    await expect(items.locator('.order-items-notes-section')).toContainText('Preserve order handling instructions')
    await items.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(items).toBeHidden()
    await expect(itemsTrigger).toBeFocused()
    await paymentTrigger.click()
    const paymentDetails = page.getByRole('dialog', { name: 'Payment Details', exact: true })
    await expect(paymentDetails).toBeVisible()
    await expect(paymentDetails.locator('.modal-header .status')).toHaveText('Partially Paid')
    await expect(paymentDetails.locator('#orderPaymentDetailsSubtitle')).toHaveText(`${reference} · Customer 00`)
    await expect(paymentDetails.locator('.order-detail__finance dt')).toHaveText(['Total', 'Paid', 'Balance'])
    const summaryBoxes = await paymentDetails.locator('.order-detail__finance > div').evaluateAll(cells =>
      cells.map(cell => ({ width: cell.getBoundingClientRect().width, top: cell.getBoundingClientRect().top })))
    expect(Math.max(...summaryBoxes.map(cell => cell.width)) - Math.min(...summaryBoxes.map(cell => cell.width))).toBeLessThan(1)
    expect(new Set(summaryBoxes.map(cell => cell.top)).size).toBe(1)
    const paymentSurface = (await paymentDetails.locator('.modal-content').boundingBox())!
    expect(paymentSurface.width).toBeLessThanOrEqual(680)
    expect(paymentSurface.x + paymentSurface.width / 2).toBeCloseTo(width / 2, 0)
    await expect(page.locator('#payment .order-detail__finance dd')).toHaveText([quote.total, quote.payment.received, quote.payment.balance])
    await expect(paymentDetails.locator('.order-detail__finance dd').last()).toHaveClass('is-unpaid')
    await expect(paymentDetails.locator('.order-detail__pay-summary dd')).toHaveText('Partial Payment')
    await expect(page.locator('.pay-txn')).toHaveCount(2)
    await expect(paymentDetails.locator('.pay-txn__heading .pill')).toHaveText(['Cash', 'GCash'])
    await expect(paymentDetails.locator('.pay-txn__amount')).toHaveText([money(30), money(10)])
    const transaction = paymentDetails.locator('.pay-txn').first()
    await expect(transaction.locator('time[datetime]')).toBeVisible()
    await expect(transaction.locator('.lucide-calendar')).toBeVisible()
    await expect(transaction.locator('.lucide-user')).toBeVisible()
    await expect(transaction.locator('.pay-txn__amount')).toHaveCSS('text-align', 'right')
    expect(await transaction.evaluate(card => card.scrollWidth <= card.clientWidth)).toBe(true)
    const action = transaction.locator('.pay-txn__action')
    if (role === 'admin') {
      await expect(action).toHaveCSS('border-top-width', '1px')
      await expect(action.getByRole('button', { name: 'Reverse Payment', exact: true }).locator('.lucide-rotate-ccw')).toBeVisible()
    } else await expect(action).toHaveCount(0)
    await expect(page.locator('#payment')).toContainText('DetailsReference123')
    await expect(page.locator('#payment')).toContainText('GCash collection note')
    await page.keyboard.press('Escape')
    await expect(paymentDetails).toBeHidden()
    await expect(paymentTrigger).toBeFocused()
    await expect(page.locator('[data-confirm-received]')).toHaveCount(1)
    await expect(page.locator('[data-status-update]')).toHaveCount(0)
    await expect(page.locator('#sms')).toContainText('Yes')
    await expect(page.locator('[data-reverse-payment]')).toHaveCount(role === 'admin' ? 2 : 0)
    await expect(page.locator('iframe')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Printable Order Stub', exact: true })).toHaveCount(0)
    const tracking = await checkQR(page)
    await page.getByRole('button', { name: 'Copy Link', exact: true }).click()
    await expect(page.locator('[data-toast][data-variant=info] [data-toast-title]')).toHaveText('Tracking link copied')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(tracking)
    const print = page.getByRole('link', { name: 'Print Stub', exact: true })
    expect((await page.request.get(await print.getAttribute('href') || '')).status()).toBe(200)
    await expect(print).toHaveAttribute('target', '_blank')
    await expect(page.locator('#record-payment')).toBeHidden()
    await page.locator('[data-dialog-target="#recordPaymentModal"]').click()
    await expect(page.locator('#record-payment')).toBeVisible()
    await expect(page.locator('#pa-1')).toHaveValue((Number(quote.total_raw) - 40).toFixed(2))
    await page.locator('[data-method=gcash]').click()
    await expect(page.locator('[data-payment-gcash]')).toBeVisible()
    await expect(page.locator('#pr-1')).toHaveAttribute('required', '')
    const paymentFooter = (await page.locator('#recordPaymentModal .modal-footer').boundingBox())!
    expect(paymentFooter.y + paymentFooter.height).toBeLessThanOrEqual(1000)
    await page.locator('[data-method=cash]').click()
    await page.locator('#recordPaymentModal [data-dialog-dismiss=modal]').first().click()
    await expect(page.locator('#recordPaymentModal')).toBeHidden()
    const [statusCard, informationCard, qrCard, smsCard] = await Promise.all([0, 1, 2, 3].map(index => cards.nth(index).boundingBox()))
    const layout = await page.locator('.order-detail__layout').boundingBox()
    expect(statusCard!.x).toBe(layout!.x)
    expect(await page.locator('[data-tracking-image]').evaluate(img => getComputedStyle(img).width)).toBe(width < 768 ? '132px' : '156px')
    if (width >= 1024) {
      expect(statusCard!.width / (statusCard!.width + informationCard!.width)).toBeCloseTo(0.6, 2)
      expect(statusCard!.y).toBe(informationCard!.y)
      expect(statusCard!.height).toBeCloseTo(informationCard!.height, 0)
      const actions = (await cards.first().locator('.order-detail__actions').boundingBox())!
      const firstAction = (await cards.first().locator('.order-detail__actions .btn').first().boundingBox())!
      expect(firstAction.x).toBeCloseTo(statusCard!.x + 17, 0)
      expect(actions.y + actions.height).toBeCloseTo(statusCard!.y + statusCard!.height - 17, 0)
      expect(qrCard!.y).toBe(smsCard!.y)
      expect(qrCard!.x).toBe(statusCard!.x)
      expect(qrCard!.width).toBeCloseTo(smsCard!.width, 0)
      expect(informationCard!.x + informationCard!.width).toBeCloseTo(layout!.x + layout!.width, 0)
      expect(smsCard!.x + smsCard!.width).toBeCloseTo(layout!.x + layout!.width, 0)
      expect(informationCard!.x - statusCard!.x - statusCard!.width).toBeCloseTo(16, 0)
      expect(qrCard!.y - Math.max(statusCard!.y + statusCard!.height, informationCard!.y + informationCard!.height)).toBeCloseTo(16, 0)
    } else {
      expect([statusCard, informationCard, qrCard, smsCard].map(card => card!.x)).toEqual(Array(4).fill(layout!.x))
      expect(informationCard!.y).toBeGreaterThan(statusCard!.y)
      expect(qrCard!.y).toBeGreaterThan(informationCard!.y)
      expect(smsCard!.y).toBeGreaterThan(qrCard!.y)
    }
    for (const label of await page.locator('.order-tracker__label').all()) expect(await label.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await page.screenshot({ path: `test-results/dashboard/order-details-${role}-${width}.png`, fullPage: true })
    expect(errors).toEqual([])
  })
}

for (const [role, width] of [['admin', 1440], ['admin', 390], ['staff', 320], ['staff', 1440]] as const) {
  test(`${role} Order Items shows saved prices and complete notes at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 540 })
    await page.emulateMedia({ colorScheme: width === 390 ? 'dark' : 'light' })
    await login(page, role)
    const notes = ['Wash separately from whites.', '', 'Do not tumble-dry the blue items.',
      'Check the care label before pressing.', 'Reference: ' + 'ABCD'.repeat(35),
      'Keep the spare buttons in a labeled bag.'].join('\n')
    const { quote } = await create(page, notes, width <= 390)
    const trigger = page.getByRole('button', { name: 'Items', exact: true })
    const modal = page.getByRole('dialog', { name: 'Order Items' })
    await trigger.click()
    const header = modal.locator('.modal-header')
    await expect(header.locator('.status')).toHaveText('Partially Paid')
    const reference = await page.locator('.order-detail').getAttribute('data-ref')
    await expect(header.locator('#orderItemsSubtitle')).toHaveText(`${reference} · Customer 00`)
    await expect(modal.locator('thead th')).toHaveText(['Item', 'Qty', 'Unit Price', 'Amount'])
    await expect(modal.locator('.order-items-section')).toHaveText(['Services', 'Extras and Add-ons', 'Notes'])
    expect(await modal.locator('.order-items-row').count()).toBe(quote.lines.length)
    for (const line of quote.lines) {
      const row = modal.locator('.order-items-row').filter({ has: page.getByText(line.name, { exact: true }) })
      await expect(row.locator('td').nth(1)).toHaveText(`${line.quantity} ${line.unit}`.trim())
      await expect(row.locator('td').nth(2)).toHaveText(line.unit_price)
      await expect(row.locator('td').nth(2)).toBeVisible()
      await expect(row.locator('td').nth(3)).toHaveText(line.line_total)
      if (line.measurement) await expect(row).toContainText(`${line.measurement} ${line.measurement_unit}`)
    }
    await expect(modal.getByText('Customer-supplied', { exact: true })).toHaveCount(0)
    const savedNotes = modal.locator('.order-items-notes-section p')
    expect(await savedNotes.textContent()).toBe(notes)
    await expect(savedNotes).toHaveCSS('white-space', 'pre-wrap')
    expect(await savedNotes.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await expect(modal.locator('.order-detail__total-row strong')).toHaveText([quote.subtotal, quote.total])
    await expect(modal.locator('.order-detail__total-row strong').last()).toHaveCSS('text-align', 'right')
    await expect(modal.getByText('Prices are the ones charged when the order was created.')).toBeVisible()
    const body = modal.getByRole('region', { name: 'Items and pricing' })
    await body.evaluate(el => { el.scrollTop = 0 })
    await page.screenshot({ path: testInfo.outputPath('items-table.png') })
    const originalHeader = await header.boundingBox()
    expect(await body.evaluate(el => {
      el.scrollTop = el.scrollHeight
      return el.scrollTop > 0 && el.scrollWidth <= el.clientWidth
    })).toBe(true)
    expect(await header.boundingBox()).toEqual(originalHeader)
    const surface = (await modal.locator('.modal-content').boundingBox())!
    expect(surface.x + surface.width / 2).toBeCloseTo(width / 2, 0)
    expect(surface.width).toBeLessThanOrEqual(800)
    if (width >= 1440) expect(surface.width).toBe(800)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('items-modal.png') })
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
    await trigger.click()
    await modal.getByRole('button', { name: 'Close', exact: true }).focus()
    await page.keyboard.press('Tab')
    expect(await modal.evaluate(el => el.contains(document.activeElement))).toBe(true)
    await page.mouse.click(1, 1)
    await expect(modal).toBeHidden()
    await expect(trigger).toBeFocused()

    for (const [customer, status] of [['Customer 00', 'Unpaid'], ['Customer 01', 'Paid']]) {
      const listing = await page.request.get('/orders/?q=' + encodeURIComponent(customer) + '&payment=' + status.toLowerCase())
      const url = await page.evaluate(html => new DOMParser().parseFromString(html, 'text/html')
        .querySelector('[data-order-summary]')?.getAttribute('href'), await listing.text())
      expect(url).toBeTruthy()
      await page.goto(url!, { waitUntil: 'domcontentloaded' })
      await trigger.click()
      await expect(header.locator('.status')).toHaveText(status)
      await expect(modal).toContainText('No extras on this order.')
      await expect(modal).toContainText('No order notes.')
      await modal.getByRole('button', { name: 'Close', exact: true }).click()
    }
  })
}

for (const [role, width] of [['admin', 1440], ['staff', 320]] as const) {
  test(`${role} Payment Details shows settled, unpaid and long histories at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 540 })
    await login(page, role)
    const { csrf, quote, detailURL } = await create(page)
    for (let index = 0; index < 7; index++) {
      const response = await page.request.post(`${detailURL}/payments`, {
        headers: { 'X-CSRFToken': csrf },
        data: { entries: [{ method: 'cash', amount: '1', notes: `Recorded installment ${index + 1}` }], idempotency_key: `ledger-modal-${detailURL.split('/').at(-1)}-${index}` },
      })
      expect(response.ok()).toBe(true)
      expect(await response.json()).toMatchObject({ ok: true, duplicate: false })
    }
    await page.reload({ waitUntil: 'domcontentloaded' })
    const trigger = page.getByRole('button', { name: 'Payment Details', exact: true })
    const modal = page.getByRole('dialog', { name: 'Payment Details' })
    await trigger.click()
    await expect(modal.locator('.order-detail__finance dd')).toHaveText([quote.total, money(47), money(Number(quote.total_raw) - 47)])
    await expect(modal.locator('.pay-txn')).toHaveCount(9)
    await expect(modal.locator('.pay-txn__notes')).toHaveText([
      'Cash collection note', 'GCash collection note', ...Array.from({ length: 7 }, (_, i) => `Recorded installment ${i + 1}`),
    ])
    await expect(modal.locator('.pay-txn__by').last()).toHaveText(`Recorded by ${role === 'admin' ? 'Browser Admin' : 'Sam Cruz'}`)
    await expect(modal.locator('.pay-txn time')).toHaveCount(9)
    await expect(modal.locator('.pay-txn__amount').last()).toHaveCSS('text-align', 'right')
    const body = modal.getByRole('region', { name: 'Payment summary and history' })
    const header = modal.locator('.modal-header')
    const position = await header.boundingBox()
    const close = modal.getByRole('button', { name: 'Close', exact: true })
    await page.screenshot({ path: testInfo.outputPath('payment-details.png') })
    expect(await body.evaluate(el => {
      el.scrollTop = el.scrollHeight
      return el.scrollTop > 0 && el.scrollWidth <= el.clientWidth
    })).toBe(true)
    expect(await header.boundingBox()).toEqual(position)
    const surface = (await modal.locator('.modal-content').boundingBox())!
    expect(surface.y).toBeGreaterThanOrEqual(0)
    expect(surface.y + surface.height).toBeLessThanOrEqual(540)
    await close.focus()
    await page.keyboard.press('Tab')
    expect(await modal.evaluate(el => el.contains(document.activeElement))).toBe(true)
    await close.click()
    await expect(trigger).toBeFocused()

    for (const [customer, status, arrangement, values] of [
      ['Customer 00', 'Unpaid', 'Pay Later', [80, 0, 80]],
      ['Customer 01', 'Paid', 'Full Payment', [80, 80, 0]],
    ] as const) {
      const listing = await page.request.get('/orders/?q=' + encodeURIComponent(customer) + '&payment=' + status.toLowerCase())
      const url = await page.evaluate(html => new DOMParser().parseFromString(html, 'text/html')
        .querySelector('[data-order-summary]')?.getAttribute('href'), await listing.text())
      expect(url).toBeTruthy()
      await page.goto(url!, { waitUntil: 'domcontentloaded' })
      await trigger.click()
      await expect(header.locator('.status')).toHaveText(status)
      await expect(modal.locator('.order-detail__finance dd')).toHaveText(values.map(money))
      await expect(modal.locator('.order-detail__finance dd').last()).toHaveClass(status === 'Paid' ? 'is-settled' : 'is-unpaid')
      await expect(modal.locator('.order-detail__pay-summary dd')).toHaveText(arrangement)
      if (status === 'Unpaid') await expect(modal.getByText('No payments recorded yet.')).toBeVisible()
      else await expect(modal.locator('.pay-txn__amount')).toHaveText(money(80))
      await page.keyboard.press('Escape')
      await expect(trigger).toBeFocused()
    }
  })
}

for (const role of ['admin', 'staff'] as const) test(`${role} original receipt/status/payment/reversal workflow stays functional`, async ({ page, browser }) => {
  test.setTimeout(90000)
  await login(page, role)
  const { quote, detailURL } = await create(page)
  await page.goto('about:blank')
  await page.goto(`${detailURL}#payment`, { waitUntil: 'domcontentloaded' })
  const recordPayment = page.getByRole('dialog', { name: 'Record Payment', exact: true })
  await expect(recordPayment).toBeVisible()
  await recordPayment.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(recordPayment).toBeHidden()
  await page.locator('[data-confirm-received]').click()
  await expect(page.locator('#confirmReceivedModal')).toBeVisible()
  await submitForm(page, '#confirmReceivedForm', `${detailURL}/confirm-received`)
  await expect(page.locator('#confirmReceivedModal')).toBeHidden()
  await expect(page.locator('#receipt')).toHaveCount(0)
  await expect(page.locator('[data-confirm-received]')).toHaveCount(0)
  for (const value of ['pending_processing', 'processing', 'ready_for_pickup']) await status(page, value)
  await page.getByRole('button', { name: 'History', exact: true }).click()
  await expect(page.locator('.order-detail__timeline li strong').first()).toHaveText('Ready for Pickup')
  await page.getByRole('button', { name: 'Close order history' }).click()
  const dark = await page.locator('html').getAttribute('data-lx-theme') === 'dark'
  expect(await page.locator('.order-tracker__step.is-done .order-tracker__marker').first().evaluate(el => getComputedStyle(el).backgroundColor)).toBe(dark ? 'rgb(21, 51, 70)' : 'rgb(224, 242, 254)')
  await expect(page.locator('#sms').getByText('SMS unavailable')).toBeVisible()
  await page.locator('#sms summary').click()
  await expect(page.locator('#sms details')).toHaveAttribute('open', '')
  await expect(page.locator('#sms')).toContainText('SMS is disabled. Nothing has been sent')
  await expect(page.locator('[data-sms-retry]')).toHaveCount(0)
  await expect(page.locator('#payment .order-detail__finance dd').nth(1)).toHaveText(quote.payment.received)
  await page.locator('[data-status-update][data-status=picked_up]').click()
  await expect(page.locator('[data-toast][data-variant=error] [data-toast-title]')).toHaveText('Settle the remaining balance first')
  await expect(page.locator('#statusUpdateModal')).toBeHidden()
  await expect(page.locator('.order-tracker__step[aria-current=step]')).toHaveAttribute('data-workflow-status', 'ready_for_pickup')
  await page.locator('[data-toast][data-variant=error] [data-toast-close]').click()
  await page.locator('[data-dialog-target="#recordPaymentModal"]').click()
  await page.locator('#pa-1').fill(String(Number(quote.total_raw) + 1))
  await page.locator('#record-payment button[type=submit]').click()
  expect(await page.locator('#pa-1').evaluate((el: HTMLInputElement) => el.validity.rangeOverflow)).toBe(true)
  await expect(page.locator('.pay-txn')).toHaveCount(2)
  await page.locator('[data-method=cash]').click(); await page.locator('#pa-1').fill('20')
  await page.locator('#record-payment details > summary').click()
  await page.locator('#pm-2').selectOption('gcash'); await page.locator('#pa-2').fill('10')
  await page.locator('#pr-2').fill('LaterReference123'); await page.locator('#pn').fill('Later split collection')
  await submitForm(page, '#record-payment', `${detailURL}/payments`)
  await expect(page.locator('.pay-txn')).toHaveCount(4)
  let paid = 70
  await expect(page.locator('#payment .order-detail__finance dd').nth(1)).toHaveText(money(paid))
  if (role === 'admin') {
    await page.getByRole('button', { name: 'Payment Details', exact: true }).click()
    const reverse = page.locator('[data-reverse-payment]').first()
    const amount = Number((await reverse.getAttribute('data-amount') || '').replace(/[^\d.]/g, ''))
    const action = await reverse.getAttribute('data-action') || ''
    await reverse.click(); await expect(page.locator('#reversePaymentModal')).toBeVisible()
    await page.locator('#reverseReason').fill('Correcting a duplicated collection entry')
    await submitForm(page, '#reversePaymentForm', action)
    await expect(page.locator('#reversePaymentModal')).toBeHidden()
    paid -= amount
    await expect(page.locator('#payment .order-detail__finance dd').nth(1)).toHaveText(money(paid))
    await expect(page.locator('.pay-txn')).toHaveCount(5)
    const paymentTrigger = page.getByRole('button', { name: 'Payment Details', exact: true })
    await paymentTrigger.click()
    const ledger = page.getByRole('dialog', { name: 'Payment Details' })
    await expect(ledger.locator('.pay-txn__value').getByText('Reversed', { exact: true })).toBeVisible()
    await expect(ledger.locator('.pay-txn__value').getByText('Reversal', { exact: true })).toBeVisible()
    await expect(ledger).toContainText('Correcting a duplicated collection entry')
    await expect(ledger.locator('.pay-txn__amount').last()).toHaveText('-' + money(amount))
    await page.keyboard.press('Escape')
    const staffContext = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: { width: 390, height: 720 } })
    try {
      const staffPage = await staffContext.newPage()
      await login(staffPage, 'staff')
      await staffPage.goto(detailURL, { waitUntil: 'domcontentloaded' })
      await staffPage.getByRole('button', { name: 'Payment Details', exact: true }).click()
      const staffLedger = staffPage.getByRole('dialog', { name: 'Payment Details' })
      await expect(staffLedger.locator('.pay-txn__value').getByText('Reversed', { exact: true })).toBeVisible()
      await expect(staffLedger.locator('.pay-txn__value').getByText('Reversal', { exact: true })).toBeVisible()
      await expect(staffLedger).toContainText('Correcting a duplicated collection entry')
      await expect(staffLedger.locator('[data-reverse-payment]')).toHaveCount(0)
    } finally {
      await staffContext.close()
    }
  } else await expect(page.locator('[data-reverse-payment]')).toHaveCount(0)
  const remaining = Number(quote.total_raw) - paid
  await page.locator('[data-dialog-target="#recordPaymentModal"]').click()
  await page.locator('[data-method=cash]').click(); await page.locator('#pa-1').fill(String(remaining))
  await submitForm(page, '#record-payment', `${detailURL}/payments`)
  await expect(page.locator('#payment .order-detail__finance dd').last()).toHaveText('₱0.00')
  await expect(page.locator('#record-payment')).toHaveCount(0)
  await expect(page.locator('.page-actions a[href="#record-payment"]')).toHaveCount(0)
  for (const value of ['picked_up', 'completed']) await status(page, value)
  await expect(page.locator('#orderPaymentDetailsModal .status')).toHaveText('Paid')
  if (role === 'admin') {
    await status(page, 'picked_up', 'Correcting premature completion')
    await page.getByRole('button', { name: 'History', exact: true }).click()
    await expect(page.locator('.order-detail__timeline li').first()).toContainText('Correcting premature completion')
  } else await expect(page.locator('[data-status-update]')).toHaveCount(0)
  await checkQR(page)
})


test('configured GCash modal, real server validation, split payment and settings refresh', async ({ page }) => {
  test.setTimeout(90000)
  await login(page, 'admin')
  const { detailURL } = await create(page)
  const csrf = await page.locator('#record-payment input[name=csrf_token]').inputValue()
  const headers = { 'X-CSRFToken': csrf }
  await page.locator('[data-dialog-target="#recordPaymentModal"]').click()
  await page.locator('[data-method=gcash]').click()
  await expect(page.locator('#pr-1')).toHaveAttribute('required', '')
  await page.locator('#record-payment button[type=submit]').click()
  expect(await page.locator('#pr-1').evaluate((el: HTMLInputElement) => el.validity.valueMissing)).toBe(true)
  await expect(page.locator('.pay-txn')).toHaveCount(2)
  await page.locator('#pr-1').fill('   ')
  expect(await page.locator('#pr-1').evaluate((el: HTMLInputElement) => el.validity.customError)).toBe(true)
  await expect(page.locator('[data-payment-config-status]')).toContainText('GCash QR code is not configured. Please check Payment Settings.')
  await expect(page.locator('[data-payment-qr]')).toBeHidden()
  await page.locator('#recordPaymentModal [data-dialog-dismiss=modal]').first().click()
  const settings = await page.request.post('/payments/settings', { headers, data: { partial_enabled: true, pay_later_enabled: true, gcash_account_name: 'Isolated QA Recipient', gcash_account_number: '09170000000', payment_instructions: 'Verify the isolated QA recipient.' } })
  expect(settings.status()).toBe(200)
  // A non-payment test image, uploaded only into the isolated fixture's temporary directory.
  const png = execFileSync('../.venv/Scripts/python.exe', ['-c', 'import io,sys; from PIL import Image; b=io.BytesIO(); Image.new("RGB",(160,160),"blue").save(b,"PNG"); sys.stdout.buffer.write(b.getvalue())'])
  const upload = await page.request.post('/payments/settings/qr', { headers, multipart: { image: { name: 'isolated-qa-image.png', mimeType: 'image/png', buffer: png } } })
  expect(upload.status()).toBe(200)
  await page.locator('[data-dialog-target="#recordPaymentModal"]').click()
  await expect(page.locator('[data-payment-account]')).toContainText('Isolated QA Recipient')
  await expect(page.locator('[data-payment-account]')).toContainText('09170000000')
  await expect(page.locator('[data-payment-qr]')).toBeVisible()
  const footer = (await page.locator('#recordPaymentModal .modal-footer').boundingBox())!
  expect(footer.y + footer.height).toBeLessThanOrEqual(page.viewportSize()!.height)
  await page.screenshot({ path: 'test-results/dashboard/order-details-payment-modal.png', fullPage: true })
  await expect(page.locator('[data-payment-qr]')).toHaveAttribute('src', /\/payments\/qr$/)
  expect(await page.locator('[data-payment-qr]').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(160)
  await page.locator('#pr-1').fill('invalid@reference')
  const rejected = page.waitForResponse(r => r.url().endsWith(`${detailURL}/payments`) && r.request().method() === 'POST')
  await page.locator('#record-payment button[type=submit]').click()
  expect((await rejected).status()).toBe(422)
  await expect(page.locator('[data-payment-errors]')).toContainText('reference may only contain')
  await expect(page.locator('#recordPaymentModal')).toBeVisible()
  await expect(page.locator('#pr-1')).toHaveValue('invalid@reference')
  await expect(page.locator('.pay-txn')).toHaveCount(2)
  await page.locator('[data-method=cash]').click()
  await expect(page.locator('[data-payment-gcash]')).toBeHidden()
  await page.locator('#pr-1').fill('')
  await page.locator('#record-payment details > summary').click()
  await page.locator('#pm-2').selectOption('cash')
  expect(await page.locator('#pm-2').evaluate((el: HTMLSelectElement) => el.validity.customError)).toBe(true)
  await page.locator('#pm-2').selectOption('gcash')
  await expect(page.locator('#pr-2')).toHaveAttribute('required', '')
  await page.locator('#pa-1').fill('120'); await page.locator('#pa-2').fill('100')
  expect(await page.locator('#pa-1').evaluate((el: HTMLInputElement) => el.validity.customError)).toBe(true)
  await page.locator('#pa-1').fill('100'); await page.locator('#pr-2').fill('VerifiedReference123')
  await expect(page.locator('[data-payment-gcash]')).toBeVisible()
  await expect(page.locator('[data-payment-preview]')).toContainText('Total to record:')
  const sent = page.waitForRequest(r => r.url().endsWith(`${detailURL}/payments`) && r.method() === 'POST')
  await submitForm(page, '#record-payment', `${detailURL}/payments`)
  const submitted = (await sent).postDataJSON()
  const replay = await page.request.post(`${detailURL}/payments`, { headers, data: submitted })
  expect((await replay.json()).duplicate).toBe(true)
  await expect(page.locator('.pay-txn')).toHaveCount(4)
  await expect(page.locator('#recordPaymentModal')).toHaveCount(0)
  await expect(page.locator('[data-toast][data-variant=success] [data-toast-title]')).toHaveText('Payment recorded')
  await expect(page.locator('#payment .order-detail__finance dd').last()).toHaveText(money(0))
  await expect(page.locator('#payment')).toContainText('VerifiedReference123')
  await expect(page.locator('.order-tracker__step[aria-current=step]')).toHaveAttribute('data-workflow-status', 'order_received')
  const reference = await page.locator('.order-detail').getAttribute('data-ref') || ''
  const outstanding = await page.request.get('/payments/outstanding?q=' + encodeURIComponent(reference))
  expect(await outstanding.text()).not.toContain(`href="${detailURL}"`)
  // Clean up only this test's temporary configuration through the original authorized endpoints.
  expect((await page.request.post('/payments/settings/qr/remove', { headers })).status()).toBe(200)
})

test('audit: unpaid later statuses stay outstanding; server-side release guard is a known blocker', async ({ page }) => {
  await login(page, 'admin')
  const { detailURL } = await create(page)
  const csrf = await page.locator('#record-payment input[name=csrf_token]').inputValue()
  await page.request.post(`${detailURL}/confirm-received`, { headers: { 'X-CSRFToken': csrf }, data: {} })
  // Exercise the existing server directly in the isolated test DB to document the missing guard.
  for (const value of values.slice(1)) {
    await page.request.post(`${detailURL}/status`, { form: { csrf_token: csrf, status: value } })
  }
  await page.goto(detailURL)
  await expect(page.locator('.order-tracker__step[aria-current=step]')).toHaveAttribute('data-workflow-status', 'completed')
  await expect(page.locator('#orderPaymentDetailsModal .status')).toHaveText('Partially Paid')
  const outstanding = await page.request.get('/payments/outstanding')
  expect(await outstanding.text()).toContain(`href="${detailURL}"`)
})


test('disabled payment methods disappear and are rejected by the original endpoint', async ({ page }) => {
  await login(page, 'admin')
  const { detailURL } = await create(page)
  const csrf = await page.locator('#record-payment input[name=csrf_token]').inputValue()
  const headers = { 'X-CSRFToken': csrf }
  await page.goto('/payments/settings')
  const gcashRow = page.locator('tr').filter({ has: page.locator('.mono', { hasText: /^gcash$/ }) })
  const action = await gcashRow.locator('form').getAttribute('action') || ''
  expect((await page.request.post(action, { headers })).status()).toBe(200)
  try {
    await page.goto(detailURL)
    await page.locator('[data-dialog-target="#recordPaymentModal"]').click()
    await expect(page.locator('[data-method=gcash]')).toHaveCount(0)
    await expect(page.locator('#pm-2 option[value=gcash]')).toHaveCount(0)
    const rejected = await page.request.post(`${detailURL}/payments`, { headers, data: { entries: [{ method: 'gcash', amount: '10' }] } })
    expect(rejected.status()).toBe(422)
    await expect(page.locator('.pay-txn')).toHaveCount(2)
  } finally { expect((await page.request.post(action, { headers })).status()).toBe(200) }
})
