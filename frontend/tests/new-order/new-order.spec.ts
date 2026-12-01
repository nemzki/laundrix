import { expect, test, type Page } from '@playwright/test'

async function login(page: Page, role: 'admin' | 'staff' = 'admin') {
  await page.goto('/auth/login')
  await page.locator(`#identifier`).fill(role === 'admin' ? 'browseradmin' : 'staff@example.test')
  await page.locator(`#password`).fill('Browser-Test-Password!42')
  await page.locator(`form[data-auth-form] button[type=submit]`).click()
  await expect(page).toHaveURL(/dashboard/)
  await page.goto('/orders/new')
}
async function step(page: Page, number: number) {
  await expect(page.locator(`.wstep[data-step="${number}"]`)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}
async function next(page: Page, number: number) { await page.locator('#btn-next').click(); await step(page, number) }
async function openCatalogGroup(page: Page, group: 'services' | 'packages' | 'addons') {
  const section = page.locator(`[data-catalog-group="${group}"]`)
  if (!(await section.evaluate(element => (element as HTMLDetailsElement).open))) await section.locator(':scope > summary').click()
}
async function openPackageCategories(page: Page) {
  for (const section of await page.locator('[data-package-category]').all()) {
    if (!(await section.evaluate(element => (element as HTMLDetailsElement).open))) await section.locator('summary').click()
  }
}
async function existingCustomer(page: Page) {
  await page.locator('#cust-search').fill('Customer 00')
  await page.locator('#cust-results').getByRole('button', { name: /Customer 00/ }).click()
  await next(page, 2)
}
async function wash(page: Page, quantity = '1') {
  await openCatalogGroup(page, 'services')
  await page.locator('input[data-code=wash]').locator('..').click()
  await next(page, 3)
  await page.locator('[data-detail$=":quantity"]').fill(quantity)
}
async function arrangement(page: Page, value: string) { await page.locator(`input[name=arrangement][value=${value}]`).locator('..').click() }
async function method(page: Page, code: string) { await page.locator(`input[data-pay-method][value=${code}]`).locator('..').click() }
async function confirm(page: Page) {
  page.once('dialog', dialog => dialog.accept())
  const response = page.waitForResponse(response => response.url().endsWith('/orders/new/confirm') && response.request().method() === 'POST')
  await page.locator('#btn-confirm').click()
  const result = await response
  expect(result.status()).toBe(200)
  const body = result.request().postDataJSON()
  expect(body.sms_consent).toBe(false)
  expect(body.submission_token).toMatch(/^[A-Za-z0-9_-]{16,64}$/)
  expect(body).not.toHaveProperty('dueAt')
  expect(body).not.toHaveProperty('ready_time')
  await expect(page).toHaveURL(/\/orders\/[^/]+\/confirmation$/)
  await expect(page.locator('#laundrix-toasts [data-variant=success]')).toContainText('Order saved successfully.')
  return { body, redirect: new URL(page.url()).pathname }
}

for (const role of ['admin', 'staff'] as const) {
  test(`${role}: Review Order section editors save in place and cancel drafts`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await login(page, role)
    await existingCustomer(page)
    await openCatalogGroup(page, 'services')
    await page.locator('input[data-code=wash]').locator('..').click()
    await next(page, 3)
    await page.locator('[data-detail$=":quantity"]').fill('1')
    await next(page, 4)
    await arrangement(page, 'full'); await method(page, 'cash')
    await next(page, 5)
    const review = page.locator('.wstep[data-step="5"]')

    await review.getByRole('button', { name: 'Change customer', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Change Customer' })).toBeVisible()
    await expect(review).toBeVisible()
    await page.locator('#cust-search').fill('Customer 01')
    await page.locator('#cust-results').getByRole('button', { name: /Customer 01/ }).click()
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page.locator('#rev-customer')).toContainText('Customer 00')

    await review.getByRole('button', { name: 'Change customer', exact: true }).click()
    await page.locator('#cust-search').fill('Customer 01')
    await page.locator('#cust-results').getByRole('button', { name: /Customer 01/ }).click()
    await page.getByRole('button', { name: 'Save Changes' }).click()
    await expect(page.locator('#rev-customer')).toContainText('Customer 01')

    await review.getByRole('button', { name: 'Edit Details', exact: true }).click()
    await page.locator('#order-notes').fill('Keep the garments separate')
    await page.getByRole('button', { name: 'Save Changes' }).click()
    await expect(page.locator('#rev-notes')).toHaveText('Keep the garments separate')

    await review.getByRole('button', { name: 'Edit services', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Edit Services & Extras' })).toBeVisible()
    await openCatalogGroup(page, 'services')
    await page.locator('input[data-code=dry]').locator('..').click()
    const quantityFields = page.locator('#details-list [data-detail$=":quantity"]')
    await quantityFields.first().fill('2')
    await expect(page.locator('#details-list textarea')).toHaveCount(0)
    await page.getByRole('button', { name: 'Save Changes' }).click()
    await expect(page.locator('#rev-lines tr')).toHaveCount(2)
    await expect(page.locator('#pay-due')).toHaveText(/₱/)

    await review.getByRole('button', { name: 'Edit payment', exact: true }).click()
    await arrangement(page, 'partial')
    await page.locator('[data-pay-amount=cash]').fill('999999')
    await page.getByRole('button', { name: 'Save Changes' }).click()
    await expect(page.getByRole('dialog', { name: 'Edit Payment Arrangement' })).toBeVisible()
    await expect(page.locator('#review-edit-errors')).toBeVisible()
    await page.locator('[data-pay-amount=cash]').fill('10')
    await page.getByRole('button', { name: 'Save Changes' }).click()
    await expect(page.getByRole('dialog')).toBeHidden()
    await expect(page.locator('#rev-payment-status')).toHaveText('Partially Paid')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

    const result = await confirm(page)
    expect(result.body.customer.id).toBeTruthy()
    expect(result.body.items).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'service' })]))
    expect(result.body.items.every((item: { instructions?: string }) => !item.instructions)).toBe(true)
    expect(result.body.payment).toEqual(expect.objectContaining({ arrangement: 'partial' }))
  })
}

for (const role of ['admin', 'staff'] as const) for (const width of [320, 390, 768, 1024, 1440]) {
  test(`${role}: five steps, Back/Continue, real full payment at ${width}px`, async ({ page }) => {
    const errors: string[] = []; const qrRequests: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('request', request => { if (request.url().includes('/payments/qr')) qrRequests.push(request.url()) })
    await page.addInitScript(() => {
      Object.assign(window, { orderCsp: [] as string[] })
      document.addEventListener('securitypolicyviolation', event => (window as unknown as { orderCsp: string[] }).orderCsp.push(`${event.effectiveDirective}: ${event.blockedURI}`))
    })
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 1000 })
    await login(page, role)
    await expect(page.locator('.wstep')).toHaveCount(5)
    expect(await page.locator('.wstep').evaluateAll(elements => elements.map(element => element.getAttribute('data-step-title')))).toEqual(['Customer', 'Services', 'Details', 'Payment', 'Review'])
    await expect(page.locator('#sms-consent')).not.toBeChecked()
    await expect(page.locator('#gcash-box')).toBeHidden()
    await expect(page.getByText(/Expected Ready Time/)).toHaveCount(0)
    await existingCustomer(page)
    await expect(page.locator('.catalog-section')).toHaveCount(3)
    await expect(page.locator('[data-catalog-group="services"]')).toHaveAttribute('open', '')
    await expect(page.locator('[data-catalog-group="packages"]')).not.toHaveAttribute('open', '')
    await expect(page.locator('[data-catalog-group="addons"]')).not.toHaveAttribute('open', '')
    await openCatalogGroup(page, 'services')
    await openCatalogGroup(page, 'packages')
    await openPackageCategories(page)
    await openCatalogGroup(page, 'addons')
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    const services = page.locator('.wstep[data-step="2"]')
    const cards = services.locator('input[data-kind=service]').locator('..').locator('.choice-body')
    await expect(cards.first().locator('.thumb')).toBeVisible()
    for (const thumb of await services.locator('.thumb').all()) {
      const size = await thumb.boundingBox()
      expect(size?.width).toBe(36); expect(size?.height).toBe(36)
      await expect(thumb.locator('svg, img')).toBeVisible()
    }
    const first = (await cards.nth(0).boundingBox())!
    const second = (await cards.nth(1).boundingBox())!
    if (width >= 768) {
      expect(second.y).toBe(first.y)
      expect(second.height).toBe(first.height)
      expect(first.height).toBeLessThan(180)
    } else expect(second.y).toBeGreaterThan(first.y)
    const summary = page.locator('.wizard-side')
    const panel = (await page.locator('.wizard-main').boundingBox())!
    if (width === 1440) expect((await summary.boundingBox())!.y).toBe(panel.y)
    if (width === 320) expect((await summary.boundingBox())!.y).toBeGreaterThan(panel.y)
    if (role === 'admin' && width === 1440) {
      await expect(page.locator('.admin-topbar svg[data-icon=panel-left]')).toBeVisible()
      await expect(page.locator('.lx-sidebar__brand img')).toBeVisible()
    }
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await page.screenshot({ path: `test-results/new-order/${role}-${width}-services.png`, fullPage: true })
    await wash(page, '2')
    const notes = width === 390
      ? 'Order handling note\nKeep delicate items separate.\n'.repeat(8).trimEnd()
      : 'Order handling note\nKeep delicate items separate.'
    await page.locator('#order-notes').fill(notes)
    await next(page, 4)
    await expect(page.locator('#pay-due')).toHaveText('₱160.00')
    await expect(page.locator('#side-total')).toHaveText('₱160.00')
    await expect(page.locator('#side-list')).toContainText('2 load')
    await expect(page.locator('#side-list .side-item-amount')).toHaveText('₱160.00')
    await arrangement(page, 'full'); await method(page, 'cash')
    await expect(page.locator('[data-pay-amount=cash]')).toHaveValue('160.00')
    await page.locator('[data-pay-notes=cash]').fill('Counter collection')
    await next(page, 5)
    const review = page.locator('.wstep[data-step="5"]')
    await expect(summary).toBeHidden()
    await expect(review.locator('input, textarea, select')).toHaveCount(0)
    await expect(review.getByRole('columnheader')).toHaveText(['Item', 'Qty / Weight', 'Unit Price', 'Amount'])
    const [customerCard, detailsCard, linesCard, paymentCard] = await Promise.all(
      (await review.locator('.review-block').all()).map(card => card.boundingBox()))
    expect(linesCard!.width).toBeCloseTo(paymentCard!.width, 0)
    if (width >= 900) {
      expect(customerCard!.y).toBeCloseTo(detailsCard!.y, 0)
      expect(detailsCard!.x).toBeGreaterThan(customerCard!.x)
    } else expect(detailsCard!.y).toBeGreaterThan(customerCard!.y)
    expect(linesCard!.y).toBeGreaterThan(detailsCard!.y)
    expect(paymentCard!.y).toBeGreaterThan(linesCard!.y)
    await expect(page.locator('#rev-customer')).toContainText('Customer 00')
    await expect(page.locator('#rev-contact')).toHaveText('09170000000')
    await expect(page.locator('#rev-sms')).toHaveText('Not enabled')
    expect(await page.locator('#rev-notes').textContent()).toBe(notes)
    await expect(page.locator('#rev-notes')).toHaveCSS('white-space', 'pre-wrap')
    await expect(page.locator('#rev-lines tr').first().getByRole('cell')).toHaveText(['2 load', '₱80.00', '₱160.00'])
    await expect(page.locator('#rev-total')).toHaveText('₱160.00')
    await expect(page.locator('#rev-subtotal-row')).toBeHidden()
    await expect(page.locator('#rev-payment')).toContainText('Counter collection')
    await expect(page.locator('#rev-payment [data-payment-status]')).toHaveText('Paid')
    await expect(page.locator('#rev-received')).toHaveText('₱160.00')
    await expect(page.locator('#rev-balance')).toHaveText('₱0.00')
    const footer = page.locator('.wizard-nav')
    await expect(footer).toHaveCSS('position', 'sticky')
    if (width === 1440) {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
      const reviewPanel = (await page.locator('.wizard-main').boundingBox())!
      expect(reviewPanel.y + reviewPanel.height).toBeLessThanOrEqual(900)
    }
    if (width < 768) {
      const bottomNav = page.getByRole('navigation', { name: 'Primary mobile navigation' })
      const [footerBox, navBox] = await Promise.all([footer.boundingBox(), bottomNav.boundingBox()])
      expect(footerBox!.y + footerBox!.height).toBeLessThanOrEqual(navBox!.y)
    }
    if (width === 390) {
      await review.getByRole('button', { name: 'Edit payment' }).click()
      await expect(page.getByRole('dialog', { name: 'Edit Payment Arrangement' })).toBeVisible()
      await expect(review).toBeVisible()
      await expect(page.locator('[data-pay-notes=cash]')).toHaveValue('Counter collection')
      await page.getByRole('button', { name: 'Save Changes' }).click()
      await expect(page.getByRole('dialog')).toBeHidden()
      await expect(review).toBeVisible()
      await expect(summary).toBeHidden()
    }
    await page.locator('#btn-back').click(); await step(page, 4)
    await expect(summary).toBeVisible()
    await expect(page.locator('[data-pay-amount=cash]')).toHaveValue('160.00')
    await page.locator('#btn-back').click(); await step(page, 3)
    await expect(page.locator('#order-notes')).toHaveValue(notes)
    await page.locator('#btn-back').click(); await step(page, 2)
    await page.locator('#btn-back').click(); await step(page, 1)
    await expect(page.locator('#cust-picked')).toContainText('Customer 00')
    await next(page, 2); await next(page, 3)
    await expect(page.locator('[data-detail$=":quantity"]')).toHaveValue('2')
    await next(page, 4); await next(page, 5)
    await page.evaluate(() => document.fonts.ready)
    const font = 'Geist Sans'
    expect(await page.evaluate(family => document.fonts.check(`400 14px "${family}"`), font)).toBe(true)
    expect(await page.locator('#wizard').evaluate(element => getComputedStyle(element).fontFamily)).toContain(font)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(await page.evaluate(() => (window as unknown as { orderCsp: string[] }).orderCsp)).toEqual([])
    await page.screenshot({ path: `test-results/new-order/${role}-${width}-review.png` })
    const result = await confirm(page)
    expect(result.body.payment.entries[0].notes).toBe('Counter collection')
    expect(errors).toEqual([]); expect(qrRequests).toEqual([])
    expect(await page.evaluate(() => (window as unknown as { orderCsp: string[] }).orderCsp)).toEqual([])
  })
}

for (const width of [320, 1440]) test(`Details quantities, instructions and live server summary at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 1000 })
  await login(page); await existingCustomer(page); await wash(page, '2')
  await expect(page.locator('#side-step')).toHaveText('Step 3 of 5')
  await expect(page.getByRole('heading', { name: 'Service Details' })).toBeVisible()
  const card = page.locator('.detail-card').first()
  await expect(card.locator('.detail-identity')).toContainText('₱80.00 per load')
  const quantity = card.locator('input[data-detail$=":quantity"]')
  const minus = card.getByRole('button', { name: /Decrease Wash/ })
  const plus = card.getByRole('button', { name: /Increase Wash/ })
  await expect(page.locator('#side-total')).toHaveText('₱160.00')
  await expect(card.locator('[data-line-total]')).toHaveText('₱160.00')
  await minus.click(); await expect(quantity).toHaveValue('1')
  await minus.click(); await expect(quantity).toHaveValue('1')
  await expect(page.locator('#side-total')).toHaveText('₱80.00')
  await quantity.fill('50'); await plus.click(); await expect(quantity).toHaveValue('50')
  await quantity.fill('-1'); await expect(page.locator('#side-total')).toHaveText('—')
  await plus.click(); await expect(quantity).toHaveValue('1')
  await quantity.fill('2')
  const instructions = page.locator('#order-notes')
  await expect(instructions).toHaveAttribute('maxlength', '500')
  await instructions.fill('Keep separate')
  await expect(page.locator('#order-notes-count')).toHaveText('13/500')
  await expect(page.locator('#side-total')).toHaveText('₱160.00')
  await expect(page.locator('#side-list')).toContainText('2 load')
  await page.route('**/orders/new/quote', route => route.abort())
  await quantity.fill('3')
  await expect(page.locator('#side-quote-status')).toContainText('Quote unavailable')
  await expect(page.locator('#side-total')).toHaveText('—')
  await expect(card.locator('[data-line-total]')).toHaveText('—')
  await page.unroute('**/orders/new/quote')
  await quantity.fill('2')
  await expect(page.locator('#side-total')).toHaveText('₱160.00')
  await expect(page.locator('[data-step="3"]')).not.toContainText(/Expected Ready|Same day|Next day/)
  await page.locator('#btn-back').click(); await step(page, 2)
  await next(page, 3)
  await expect(quantity).toHaveValue('2'); await expect(instructions).toHaveValue('Keep separate')
  await expect(card.locator('[data-line-total]')).toHaveText('₱160.00')
  await expect(page.locator('#side-step')).toHaveText('Step 3 of 5')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  await page.screenshot({ path: `test-results/new-order/details-${width}.png`, fullPage: true })
  await page.locator('#btn-back').click(); await step(page, 2)
  await openCatalogGroup(page, 'services')
  const dry = page.locator('input[data-code=dry]')
  await dry.locator('..').click()
  await next(page, 3)
  await page.locator(`[data-detail="service:${await dry.getAttribute('data-id')}:quantity"]`).fill('1')
  await next(page, 4)
  await arrangement(page, 'pay_later'); await next(page, 5)
  await expect(page.locator('#rev-lines tr')).toHaveCount(2)
  await expect(page.locator('#rev-lines').getByRole('rowheader', { name: 'Wash' })).toBeVisible()
  await expect(page.locator('#rev-lines').getByRole('rowheader', { name: 'Dry' })).toBeVisible()
  await expect(page.locator('#rev-total')).toHaveText('₱235.00')
})

for (const width of [320, 390, 1440]) test(`Service detail and add-on controls align at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 1000 })
  await login(page); await existingCustomer(page)

  await openCatalogGroup(page, 'addons')
  const extras = page.locator('[data-extra]')
  await extras.nth(0).locator('input[value=paid]').check()
  await extras.nth(1).locator('input[value=customer_supplied]').check()
  await expect(extras.nth(0).locator('.extra-qty')).toBeVisible()
  await expect(extras.nth(1).locator('.extra-qty')).toBeVisible()
  const addonAlignment = await extras.evaluateAll(nodes => nodes.slice(0, 2).map(node => {
    const options = node.querySelector('.extra-opts')!.getBoundingClientRect()
    const quantity = node.querySelector('.extra-qty')!.getBoundingClientRect()
    const selected = node.querySelector('input[value="paid"], input[value="customer_supplied"]')!
      .closest('.check')!.getBoundingClientRect()
    return {
      quantityRight: quantity.right,
      optionsRight: options.right,
      selectedRight: selected.right,
      optionsLeft: options.left,
    }
  }))
  for (const addon of addonAlignment) {
    expect(Math.abs(addon.quantityRight - addon.optionsRight)).toBeLessThanOrEqual(1)
    expect(addon.selectedRight).toBeLessThanOrEqual(addon.optionsRight + 1)
    expect(addon.selectedRight).toBeGreaterThan(addon.optionsLeft)
  }
  expect(Math.abs(addonAlignment[0].quantityRight - addonAlignment[1].quantityRight)).toBeLessThanOrEqual(1)

  await openCatalogGroup(page, 'services')
  const washInput = page.locator('input[data-code=wash]')
  const dryInput = page.locator('input[data-code=dry]')
  await washInput.locator('..').click()
  await dryInput.locator('..').click()
  await next(page, 3)
  const serviceRows = await page.locator('.detail-card').evaluateAll(cards => cards.map(card => {
    const form = card.querySelector('.form-grid')!.getBoundingClientRect()
    const quantity = card.querySelector('.detail-quantity')!.getBoundingClientRect()
    return { formX: form.x, quantityX: quantity.x, quantityWidth: quantity.width }
  }))
  expect(serviceRows).toHaveLength(2)
  expect(Math.abs(serviceRows[0].formX - serviceRows[1].formX)).toBeLessThanOrEqual(1)
  expect(Math.abs(serviceRows[0].quantityX - serviceRows[1].quantityX)).toBeLessThanOrEqual(1)
  expect(Math.abs(serviceRows[0].quantityWidth - serviceRows[1].quantityWidth)).toBeLessThanOrEqual(1)

  await page.locator('#btn-back').click(); await step(page, 2)
  await washInput.locator('..').click()
  await dryInput.locator('..').click()
  await openCatalogGroup(page, 'packages')
  await openPackageCategories(page)
  const weightPackage = page.locator('input[data-kind=package][data-measure=weight]').first()
  await weightPackage.locator('..').click()
  await next(page, 3)
  const packageControls = await page.locator('.detail-card .detail-quantity').evaluateAll(nodes =>
    nodes.map(node => node.getBoundingClientRect().y))
  expect(packageControls).toHaveLength(2)
  expect(Math.abs(packageControls[0] - packageControls[1])).toBeLessThanOrEqual(1)
})

test('new customer validation, duplicate suggestion and explicit override remain server-backed', async ({ page }) => {
  await login(page)
  await page.locator('[data-cust-mode=new]').click()
  await page.locator('#btn-next').click()
  await expect(page.locator('[data-error-for=customer_name]')).toBeVisible()
  await page.locator('#new-name').fill('Phase31 new customer')
  await page.locator('#new-contact').fill('invalid')
  await page.locator('#btn-next').click()
  await expect(page.locator('[data-error-for=customer_contact]')).toBeVisible()
  await page.locator('#new-contact').fill('09170000000')
  await page.locator('#btn-next').click()
  await expect(page.locator('#dupe-box')).toBeVisible()
  await page.locator('#dupe-create').click(); await step(page, 2)
  await wash(page); await next(page, 4)
  await arrangement(page, 'pay_later'); await next(page, 5)
  await expect(page.locator('#rev-payment')).toContainText('₱80.00')
  const { body } = await confirm(page)
  expect(body.customer.confirm_duplicate).toBe(true)
  expect(body.payment.entries).toEqual([])
})

for (const type of ['partial', 'full'] as const) test(`${type} split payment, references, notes and server validation`, async ({ page }) => {
  await login(page); await existingCustomer(page); await wash(page); await next(page, 4)
  await arrangement(page, type); await method(page, 'cash'); await method(page, 'gcash')
  await page.locator('[data-pay-amount=cash]').fill('30')
  await page.locator('[data-pay-amount=gcash]').fill(type === 'partial' ? '20' : '50')
  await page.locator('[data-pay-ref=gcash]').fill('invalid<reference>')
  await page.locator('#btn-next').click()
  await expect(page.locator('[data-error-for="payment:gcash"]')).toBeVisible()
  await page.locator('[data-pay-ref=gcash]').fill('GCASH-REF-31')
  await page.locator('[data-pay-notes=gcash]').fill('Manually received')
  await next(page, 5)
  await expect(page.locator('#rev-payment')).toContainText(type === 'partial' ? '₱50.00' : '₱80.00')
  await expect(page.locator('#rev-payment')).toContainText(type === 'partial' ? '₱30.00' : '₱0.00')
  const { body } = await confirm(page)
  expect(body.payment.entries.map((entry: { method: string }) => entry.method)).toEqual(['cash', 'gcash'])
  expect(body.payment.entries[1]).toMatchObject({ reference: 'GCASH-REF-31', notes: 'Manually received' })
})

test('package coverage, weight validation, paid and customer-supplied add-ons remain intact', async ({ page }) => {
  await login(page); await existingCustomer(page)
  await openCatalogGroup(page, 'services')
  const washInput = page.locator('input[data-code=wash]')
  await washInput.locator('..').click()
  await openCatalogGroup(page, 'packages')
  await openPackageCategories(page)
  const pack = page.locator('input[data-kind=package][data-measure=weight]').first()
  const id = await pack.getAttribute('data-id')
  await pack.locator('..').click()
  await expect(washInput).not.toBeChecked(); await expect(washInput).toBeDisabled()
  await openCatalogGroup(page, 'addons')
  const extras = page.locator('[data-extra]')
  await extras.nth(0).locator('input[value=paid]').check()
  await extras.nth(0).locator('[data-extra-qty]').fill('2')
  await extras.nth(1).locator('input[value=customer_supplied]').check()
  await next(page, 3)
  await page.locator(`[data-detail="package:${id}:measurement"]`).fill('1')
  await page.locator('#btn-next').click()
  await expect(page.locator(`[data-error-for="package:${id}"]`)).toBeVisible()
  await page.locator(`[data-detail="package:${id}:measurement"]`).fill('4')
  await page.locator(`[data-detail="package:${id}:quantity"]`).fill('2')
  await next(page, 4)
  await expect(page.locator('#pay-due')).toHaveText('₱400.00')
  await arrangement(page, 'pay_later'); await next(page, 5)
  await expect(page.locator('#rev-lines')).toContainText('Customer-supplied')
  await expect(page.locator('#rev-lines tr')).toHaveCount(3)
  await expect(page.locator('#rev-lines tr').first().getByRole('cell').first()).toContainText(/2 .*4 /)
  await page.getByRole('button', { name: 'Edit services' }).click()
  await expect(page.getByRole('dialog', { name: 'Edit Services & Extras' })).toBeVisible()
  await expect(page.locator('.wstep[data-step="5"]')).toBeVisible()
  await expect(pack).toBeChecked()
  await expect(extras.nth(1).locator('input[value=customer_supplied]')).toBeChecked()
  await page.getByRole('button', { name: 'Save Changes' }).click()
  await expect(page.locator('.wstep[data-step="5"]')).toBeVisible()
  await expect(page.locator('#rev-total')).toHaveText('₱400.00')
  const { body } = await confirm(page)
  expect(body.items).toHaveLength(1)
  expect(body.extras).toHaveLength(2)
})

test('overpayment and incomplete full payment cannot reach Review', async ({ page }) => {
  await login(page); await existingCustomer(page); await wash(page); await next(page, 4)
  await arrangement(page, 'full'); await method(page, 'cash')
  await page.locator('[data-pay-amount=cash]').fill('100')
  await page.locator('#btn-next').click()
  await expect(page.locator('[data-error-for=payment]')).toContainText('cannot exceed')
  await page.locator('[data-pay-amount=cash]').fill('40')
  await page.locator('#btn-next').click()
  await expect(page.locator('[data-error-for=payment]')).toContainText('must equal')
  await step(page, 4)
})

test('configured reference-required method and payment notes persist through the original ledger', async ({ page }) => {
  await login(page)
  const csrf = await page.locator('#wizard').getAttribute('data-csrf')
  const response = await page.request.post('/payments/methods', { headers: { 'X-CSRFToken': csrf! }, data: { label: 'Reference check', requires_reference: true } })
  expect(response.status()).toBe(200)
  const created = await response.json() as { id: number; code: string }
  try {
    await page.reload(); await existingCustomer(page); await wash(page); await next(page, 4)
    await arrangement(page, 'full'); await method(page, created.code)
    await page.locator('#btn-next').click()
    await expect(page.locator(`[data-error-for="payment:${created.code}"]`)).toContainText('reference number is required')
    await page.locator(`[data-pay-ref="${created.code}"]`).fill('REF_31/AB')
    await page.locator(`[data-pay-notes="${created.code}"]`).fill('Original ledger note')
    await next(page, 5)
    await expect(page.locator('#rev-payment-entries')).toContainText('Ref. REF_31/AB')
    await expect(page.locator('#rev-payment-entries')).toContainText('Original ledger note')
    const { redirect } = await confirm(page)
    await page.goto(redirect.replace('/confirmation', ''))
    await page.getByRole('button', { name: 'Payment Details', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Payment Details' }).getByText('Original ledger note', { exact: true })).toBeVisible()
  } finally {
    const disabled = await page.request.post(`/payments/methods/${created.id}/toggle`, { headers: { 'X-CSRFToken': csrf! } })
    expect(disabled.status()).toBe(200)
  }
})

test('original settings control partial/pay-later choices and enabled GCash visibility', async ({ page }) => {
  await login(page)
  const csrf = await page.locator('#wizard').getAttribute('data-csrf')
  const settingsResponse = await page.request.get('/payments/settings')
  const state = await page.evaluate(html => {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const form = doc.querySelector('form[action="/payments/settings"]') as HTMLFormElement
    const values = Object.fromEntries(new FormData(form))
    const row = [...doc.querySelectorAll('tr')].find(row => row.querySelector('strong')?.textContent === 'GCash')!
    return { values, toggleUrl: row.querySelector('form')!.getAttribute('action')! }
  }, await settingsResponse.text())
  try {
    const saved = await page.request.post('/payments/settings', { headers: { 'X-CSRFToken': csrf! }, data: { ...state.values, partial_enabled: false, pay_later_enabled: false } })
    expect(saved.status()).toBe(200)
    const disabled = await page.request.post(state.toggleUrl, { headers: { 'X-CSRFToken': csrf! } })
    expect(disabled.status()).toBe(200)
    await page.reload()
    await expect(page.locator('input[value=partial], input[value=pay_later], input[data-pay-method][value=gcash]')).toHaveCount(0)
    await existingCustomer(page); await wash(page); await next(page, 4)
    await arrangement(page, 'full'); await method(page, 'cash'); await next(page, 5)
  } finally {
    const restored = await page.request.post('/payments/settings', { headers: { 'X-CSRFToken': csrf! }, data: state.values })
    expect(restored.status()).toBe(200)
    const enabled = await page.request.post(state.toggleUrl, { headers: { 'X-CSRFToken': csrf! } })
    expect(enabled.status()).toBe(200)
  }
})
