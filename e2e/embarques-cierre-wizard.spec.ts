// @tests Fase 7 (Reconciliation) — wizard forzado de cierre de embarque.
//
// Cubre lo que los unit tests de wizard-gating.ts NO pueden: la navegación
// real por pasos, el "Siguiente" deshabilitado, el gate del preview y su
// degradación best-effort cuando la red falla.
import type { Page } from '@playwright/test'
import { test, expect, loginAs, apiPost, createTrabajador, createCliente, BASE, usarStockSintetico, appMain } from './fixtures'

async function cierreLogin(page: Page) {
  const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0]
  await page.route('**/api/cierre/last', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ cierre: { fecha: yesterday } }),
    })
  })
  await loginAs(page, 'admin')
}

/** Embarque EN_RUTA con 1 pedido de 3 PACA_AGUA, listo para cerrar por la UI. */
async function seedEmbarqueEnRuta(page: Page, cargadas = 3) {
  const c = await createCliente(page)
  const clienteId = c.cliente?.id || c.data?.id
  const t = await createTrabajador(page)
  const trabajadorId = t.trabajador?.id || t.data?.id
  expect(clienteId, 'cliente creado').toBeTruthy()
  expect(trabajadorId, 'trabajador creado').toBeTruthy()

  const eRes = await apiPost(page, '/api/embarques', {
    trabajadorId,
    horaSalida: '08:00',
    carga: [{ producto: 'PACA_AGUA', cargadas }],
  })
  expect(eRes.ok(), 'crear embarque: ' + await eRes.text()).toBeTruthy()
  const eData = await eRes.json()
  const embarqueId = eData.data?.id || eData.embarque?.id
  expect(embarqueId, 'embarque creado').toBeTruthy()

  const pRes = await apiPost(page, '/api/pedidos', {
    clienteId, canal: 'DOMICILIO', ventaRapida: false,
    items: [{ producto: 'PACA_AGUA', cantidad: 3 }],
  })
  const pData = await pRes.json()
  const pedidoId = pData.pedido?.id || pData.data?.id
  expect(pedidoId, 'pedido creado').toBeTruthy()

  const asignacion = await apiPost(page, `/api/pedidos/${pedidoId}/enviar`, { embarqueId })
  expect(asignacion.status(), await asignacion.text()).toBe(201)
  const despacho = await apiPost(page, `/api/embarques/${embarqueId}/enviar`, {})
  expect(despacho.ok(), await despacho.text()).toBe(true)
  return { embarqueId, pedidoId }
}

test.describe('Cierre — wizard forzado (Fase 7)', () => {
  usarStockSintetico()
  test('no se puede saltar a un paso futuro; "Siguiente" avanza de a uno', async ({ page }) => {
    await cierreLogin(page)
    const { embarqueId } = await seedEmbarqueEnRuta(page)

    await page.goto(`${BASE}/embarques/${embarqueId}/cerrar`, { waitUntil: 'domcontentloaded' })
    await page.waitForLoadState('domcontentloaded')
    const entrega = page.getByLabel('Entrega ahora Paca de agua')
    await expect(entrega).toHaveValue('0')
    await entrega.fill('3') // entrega observada, nunca presumida al abrir

    // Paso 0 activo; los pasos futuros están deshabilitados (no se saltan).
    await expect(page.getByTestId('wizard-step-0')).toBeVisible()
    await expect(page.getByTestId('wizard-step-3')).toBeDisabled()
    await expect(page.getByTestId('wizard-step-4')).toHaveCount(0)

    // Avanzar con "Siguiente" hasta el paso 3.
    for (let i = 0; i < 3; i++) {
      await page.getByTestId('siguiente-paso').click()
    }
    // Paso 3 ahora es el actual (habilitado) y "Confirmar Cierre" reemplaza a "Siguiente".
    await expect(page.getByTestId('wizard-step-3')).toBeEnabled()
    await expect(page.getByTestId('confirmar-cierre')).toBeVisible()
    // Ahora sí se puede volver a un paso ya visitado.
    await expect(page.getByTestId('wizard-step-1')).toBeEnabled()
  })

  test('un embarque en ruta se abre para gestionar, con asignación y recarga disponibles al administrador', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await cierreLogin(page)
    const { embarqueId } = await seedEmbarqueEnRuta(page)
    await page.goto(`${BASE}/embarques`, { waitUntil: 'domcontentloaded' })
    // El stream de Next puede mantener una copia oculta fuera del <main>.
    const tarjeta = appMain(page).getByTestId('fase-section-EN_RUTA')
      .locator(`[data-testid="embarque-card"][href="/embarques/${embarqueId}"]`)
      .filter({ visible: true })
    await expect(tarjeta).toHaveCount(1)
    await expect(tarjeta).toBeVisible()
    await tarjeta.click()
    await expect(page).toHaveURL(new RegExp(`/embarques/${embarqueId}$`))
    await expect(page.getByTestId('cerrar-embarque-button')).toBeVisible()
    await page.getByTestId('embarque-actions-menu').click()
    await expect(page.getByTestId('asignar-pedidos-button')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Registrar recarga' })).toBeVisible()
  })

  test('móvil: las cuatro pestañas y todos los controles de producto caben sin scroll horizontal', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await cierreLogin(page)
    const { embarqueId } = await seedEmbarqueEnRuta(page)
    await page.goto(`${BASE}/embarques/${embarqueId}/cerrar`, { waitUntil: 'domcontentloaded' })
    const entrega = page.getByLabel('Entrega ahora Paca de agua')
    await expect(entrega).toBeVisible()
    await entrega.fill('3')
    const pasos = page.getByRole('navigation', { name: 'Pasos del cierre' })
    await expect(pasos.getByRole('button')).toHaveCount(4)
    for (const ancho of [320, 390]) {
      await page.setViewportSize({ width: ancho, height: 844 })
      await expect(pasos).toBeVisible()
      for (let i = 0; i < 4; i++) {
        const paso = page.getByTestId(`wizard-step-${i}`)
        const bounds = await paso.boundingBox()
        expect(bounds).not.toBeNull()
        expect(bounds!.x).toBeGreaterThanOrEqual(0)
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(ancho)
      }
    }
    for (let i = 0; i < 3; i++) await page.getByTestId('siguiente-paso').click()
    const productos = page.getByTestId('conciliacion-productos')
    await expect(productos.getByTestId('conciliacion-fila-PACA_AGUA')).toBeVisible()
    await expect(productos.getByTestId('conciliacion-fila-BOTELLON')).toHaveCount(0)
    await expect(productos.getByTestId('conciliacion-fila-PACA_HIELO')).toHaveCount(0)
    for (const ancho of [320, 390, 1280]) {
      await page.setViewportSize({ width: ancho, height: 844 })
      await expect(productos).toBeVisible()
      const inputs = productos.getByRole('spinbutton')
      expect(await inputs.count()).toBeGreaterThanOrEqual(2)
      for (const input of await inputs.all()) {
        const bounds = await input.boundingBox()
        expect(bounds).not.toBeNull()
        expect(bounds!.x).toBeGreaterThanOrEqual(0)
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(ancho)
      }
      expect(await productos.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    }
  })

  test('responsive: carga sin duplicados, teclado simulado permite enfocar, desplazar y seguir conciliando', async ({ page }, testInfo) => {
    test.setTimeout(120000)
    await cierreLogin(page)
    const { embarqueId } = await seedEmbarqueEnRuta(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${BASE}/embarques/${embarqueId}`, { waitUntil: 'domcontentloaded' })
    const resumen = page.getByTestId('resumen-carga-fisica').filter({ visible: true })
    await expect(resumen).toHaveCount(1)
    await expect(resumen.getByTestId('resumen-carga-producto-PACA_AGUA')).toContainText('Pacas de agua')
    await expect(resumen.getByTestId('resumen-carga-desglose')).toHaveCount(0)
    for (const titulo of ['Pendientes de entrega', 'Disponible para venta libre', 'A bordo']) {
      await expect(resumen.getByText(titulo, { exact: true })).toHaveCount(1)
    }
    await expect(resumen.getByTestId('resumen-carga-producto-BOTELLON')).toHaveCount(0)
    for (const ancho of [320, 360, 390, 1280]) {
      await page.setViewportSize({ width: ancho, height: 844 })
      const rect = await resumen.boundingBox()
      expect(rect).not.toBeNull()
      expect(rect!.height, 'el resumen de un SKU no debe ocupar casi toda la pantalla').toBeLessThan(320)
      expect(await resumen.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await resumen.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('resumen-detalle-movil.png') })

    await page.goto(`${BASE}/embarques/${embarqueId}/cerrar`, { waitUntil: 'domcontentloaded' })
    const entrega = page.getByLabel('Entrega ahora Paca de agua')
    const cabecera = page.getByTestId('cierre-wizard-header')
    const acciones = page.getByTestId('cierre-wizard-actions')
    const pasos = page.getByRole('navigation', { name: 'Pasos del cierre' })
    await expect(entrega).toHaveValue('0')
    const posiciones = () => Promise.all([
      cabecera.evaluate(el => getComputedStyle(el).position),
      acciones.evaluate(el => getComputedStyle(el).position),
    ])
    // El viewport corto es una simulación real del espacio que deja un
    // teclado; no se afirma haber abierto el teclado de un Android físico.
    const campoAccesible = async () => entrega.evaluate(el => {
      const r = el.getBoundingClientRect()
      const vv = window.visualViewport
      const superior = (vv?.offsetTop ?? 0) + 56
      const inferior = (vv?.offsetTop ?? 0) + (vv?.height ?? innerHeight)
      const centro = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2)
      return document.activeElement === el && r.top >= superior && r.bottom <= inferior && centro === el
    })
    for (const ancho of [320, 360, 390, 1280]) {
      await page.setViewportSize({ width: ancho, height: 844 })
      await entrega.blur()
      await expect(pasos.getByRole('button')).toHaveCount(4)
      const botones = await pasos.getByRole('button').all()
      const rects = await Promise.all(botones.map(b => b.boundingBox()))
      expect(rects.every(r => r && r.x >= 0 && r.x + r.width <= ancho)).toBe(true)
      // Una sola fila en todos los anchos, nunca un bloque 2×2.
      expect(Math.max(...rects.map(r => r!.y)) - Math.min(...rects.map(r => r!.y))).toBeLessThan(2)
      if (ancho === 1280) await expect.poll(posiciones).toEqual(['sticky','sticky'])
      else await expect.poll(posiciones).toEqual(['static','static'])
      await entrega.scrollIntoViewIfNeeded()
      await entrega.focus()
      await expect(entrega).toBeFocused()
      // Desktop alto con edición también abandona sticky para tablet/teclado
      // que solo reduce el viewport visual.
      await expect.poll(posiciones).toEqual(['static','static'])
      await page.setViewportSize({ width: ancho, height: 320 })
      await expect.poll(() => page.evaluate(() => window.visualViewport?.height ?? innerHeight)).toBeLessThanOrEqual(320)
      await expect.poll(campoAccesible, { message: 'campo numérico visible y sin elementos encima' }).toBe(true)
      if (ancho === 390) await page.screenshot({ path: testInfo.outputPath('cierre-movil-teclado-simulado.png') })
      await expect.poll(posiciones).toEqual(['static','static'])
    }
    await page.setViewportSize({ width: 390, height: 320 })
    await entrega.fill('3')
    await expect(entrega).toHaveValue('3')
    const siguiente = page.getByTestId('siguiente-paso')
    await expect(siguiente).toBeEnabled()
    // Si el usuario desplaza el documento, las acciones se alcanzan sin
    // perder el campo ni forzar el teclado a cerrar para poder navegar.
    await siguiente.scrollIntoViewIfNeeded()
    await expect.poll(() => siguiente.evaluate(el => {
      const r=el.getBoundingClientRect()
      const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
      return hit === el || el.contains(hit)
    })).toBe(true)
    await siguiente.click()
    await expect(page.getByTestId('wizard-step-1')).toHaveAttribute('aria-current','step')
    await expect(page.getByTestId('wizard-step-1')).toBeFocused()
    await page.setViewportSize({ width: 390, height: 844 })
    await siguiente.click() // gastos
    await siguiente.click() // conciliación
    await expect(page.getByTestId('conciliacion-productos').getByTestId('conciliacion-fila-PACA_AGUA')).toBeVisible()
    await expect(page.getByTestId('confirmar-cierre')).toBeVisible()
    await expect(page.getByTestId('wizard-step-3')).toHaveAttribute('aria-current','step')
    // No se confirma el cierre: prueba visual de navegación y controles.
  })

  test('paso Conciliación bloquea el avance ante discrepancia sin justificar', async ({ page }) => {
    await cierreLogin(page)
    // 5 cargadas, el pedido entrega 3 → discrepancia de 2 sin devoluciones.
    const { embarqueId } = await seedEmbarqueEnRuta(page, 5)

    await page.goto(`${BASE}/embarques/${embarqueId}/cerrar`, { waitUntil: 'domcontentloaded' })
    await page.waitForLoadState('domcontentloaded')
    const entrega = page.getByLabel('Entrega ahora Paca de agua')
    await expect(entrega).toHaveValue('0')
    await entrega.fill('3') // entrega observada, nunca presumida al abrir

    // Paso 0 → 1 → 2 (Gastos) → 3 (Conciliación).
    await page.getByTestId('siguiente-paso').click()
    await page.getByTestId('siguiente-paso').click()

    await page.getByTestId('siguiente-paso').click()
    // Con discrepancia sin justificar, el cierre no está habilitado.
    await expect(page.getByTestId('justificacion-discrepancia')).toBeVisible()
    await expect(page.getByTestId('confirmar-cierre')).toBeDisabled()

    // Al justificar, se habilita.
    await page.getByTestId('justificacion-discrepancia').fill('2 pacas quedaron en bodega, no salieron a ruta')
    await expect(page.getByTestId('confirmar-cierre')).toBeEnabled({ timeout: 15000 })
  })

  test('happy path: preview OK → Confirmar Cierre habilitado → embarque CERRADO', async ({ page }) => {
    await cierreLogin(page)
    const { embarqueId } = await seedEmbarqueEnRuta(page)

    await page.goto(`${BASE}/embarques/${embarqueId}/cerrar`, { waitUntil: 'domcontentloaded' })
    await page.waitForLoadState('domcontentloaded')
    const entrega = page.getByLabel('Entrega ahora Paca de agua')
    await expect(entrega).toHaveValue('0')
    await entrega.fill('3') // entrega observada, nunca presumida al abrir
    for (let i = 0; i < 3; i++) await page.getByTestId('siguiente-paso').click()

    // El preview autoritativo habilita "Confirmar Cierre".
    const confirmar = page.getByTestId('confirmar-cierre')
    await expect(confirmar).toBeEnabled({ timeout: 15000 })
    await confirmar.click()

    await page.getByTestId('confirm-modal').getByRole('button', { name: /Confirmar|Cerrando/ }).click()
    await page.waitForURL(/\/embarques(\?|$)/, { timeout: 15000 })

    // El embarque quedó CERRADO.
    const check = await page.request.get(`${BASE}/api/embarques/${embarqueId}`)
    const checkData = await check.json()
    expect(checkData.embarque?.estado || checkData.data?.estado).toBe('CERRADO')
  })

  test('preview best-effort: si /cerrar/preview falla, NO bloquea — muestra advertencia y deja confirmar', async ({ page }) => {
    await cierreLogin(page)
    const { embarqueId } = await seedEmbarqueEnRuta(page)

    // Simular red mala solo para el preview (dry-run), no para el cierre real.
    await page.route('**/api/embarques/*/cerrar/preview', (route) => route.abort('failed'))

    await page.goto(`${BASE}/embarques/${embarqueId}/cerrar`, { waitUntil: 'domcontentloaded' })
    await page.waitForLoadState('domcontentloaded')
    const entrega = page.getByLabel('Entrega ahora Paca de agua')
    await expect(entrega).toHaveValue('0')
    await entrega.fill('3') // entrega observada, nunca presumida al abrir
    for (let i = 0; i < 3; i++) await page.getByTestId('siguiente-paso').click()

    // Advertencia ámbar visible, pero "Confirmar Cierre" NO queda bloqueado.
    await expect(page.getByTestId('wizard-advertencia')).toBeVisible({ timeout: 15000 })
    await expect(page.getByTestId('confirmar-cierre')).toBeEnabled()
  })
})
