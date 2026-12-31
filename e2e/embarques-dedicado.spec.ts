// @tests embarques detail page — dedicated E2E coverage
// Covers: action bar, assign modal, send/cancel flows, closed summary
//
// #822: estos casos no prueban la validación de stock, solo las acciones del detalle. El stock
// estimado es compartido entre specs (sale de la última producción), así que cargan lo mínimo
// (lo que necesita cada caso) para no agotarlo según el shard en que caigan.
import { test, expect, apiPost, createTrabajador, createCliente, BASE, usarStockSintetico } from './fixtures'

test.describe('Embarques — Detail Page Actions', () => {

  // Stock sintético por test y restauración al terminar (ver usarStockSintetico).
  usarStockSintetico()

  test('ADMIN puede asignar pedidos desde embarque ABIERTO', async ({ page }) => {


    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    expect(trabajadorId).toBeTruthy()

    const eRes = await apiPost(page, '/api/embarques', {
      trabajadorId,
      horaSalida: '08:00',
      carga: [{ producto: 'PACA_AGUA', cargadas: 2 }],
    })
    expect(eRes.ok(), `POST embarque: HTTP ${eRes.status()} ${await eRes.text()}`).toBe(true)
    const eData = await eRes.json()
    const embarqueId = eData.data?.id || eData.embarque?.id
    expect(embarqueId).toBeTruthy()

    const c = await createCliente(page)
    const clienteId = c.cliente?.id || c.data?.id
    expect(clienteId).toBeTruthy()

    const pRes = await apiPost(page, '/api/pedidos', {
      clienteId,
      canal: 'DOMICILIO',
      ventaRapida: false,
      items: [{ producto: 'PACA_AGUA', cantidad: 2 }],
    })
    expect(pRes.ok()).toBe(true)

    await page.goto(`${BASE}/embarques/${embarqueId}`)
    await page.waitForLoadState('domcontentloaded')
    await page.waitForTimeout(1000)

    await page.locator('[data-testid="embarque-actions-menu"]').first().click()
    await page.locator('[data-testid="asignar-pedidos-button"]').first().click()
    await page.waitForTimeout(500)

    const pData = await pRes.json()
    const pedidoId = pData.pedido?.id ?? pData.data?.id
    const numero = pData.pedido?.numero ?? pData.data?.numero
    expect(pedidoId).toBeTruthy()
    expect(numero).toBeTruthy()
    const modal = page.getByRole('dialog')
    const checkbox = modal.getByRole('checkbox', { name: new RegExp(`#${numero} —`) })
    await expect(checkbox).toBeVisible()
    await checkbox.check()
    await expect(modal.getByRole('button', { name: 'Asignar solo parte de un pedido', exact: true })).toBeVisible()
    const guardado = page.waitForResponse(r => r.request().method() === 'PUT' && new URL(r.url()).pathname === `/api/embarques/${embarqueId}`)
    await modal.getByRole('button', { name: 'Asignar', exact: true }).click()
    expect((await guardado).ok()).toBe(true)
    await expect(modal).toBeHidden()
    const verificado = await page.request.get(`${BASE}/api/embarques/${embarqueId}`)
    expect(verificado.ok()).toBe(true)
    const detalle = await verificado.json()
    expect(detalle.embarque.pedidos.map((p: { id: string }) => p.id)).toContain(pedidoId)
  })

  test('ADMIN puede enviar embarque ABIERTO en ruta', async ({ page }) => {


    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    expect(trabajadorId).toBeTruthy()

    const eRes = await apiPost(page, '/api/embarques', {
      trabajadorId,
      horaSalida: '08:00',
      carga: [{ producto: 'PACA_AGUA', cargadas: 1 }],
    })
    expect(eRes.ok(), `POST embarque: HTTP ${eRes.status()} ${await eRes.text()}`).toBe(true)
    const eData = await eRes.json()
    const embarqueId = eData.data?.id || eData.embarque?.id
    expect(embarqueId).toBeTruthy()

    await page.goto(`${BASE}/embarques/${embarqueId}`)
    await page.waitForLoadState('domcontentloaded')
    await page.waitForTimeout(1000)

    await page.locator('[data-testid="enviar-embarque-button"]').first().click()
    await page.waitForTimeout(300)
    await page.locator('[role="dialog"] button:has-text("Enviar en Ruta")').click()

    // El botón primario debe cambiar a "Cerrar y Cuadrar" al pasar a EN_RUTA
    await expect(page.locator('[data-testid="cerrar-embarque-button"]').first()).toBeVisible({ timeout: 8000 })
  })

  test('ADMIN puede cancelar embarque ABIERTO', async ({ page }) => {


    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    expect(trabajadorId).toBeTruthy()

    const eRes = await apiPost(page, '/api/embarques', {
      trabajadorId,
      horaSalida: '08:00',
      carga: [{ producto: 'PACA_AGUA', cargadas: 1 }],
    })
    expect(eRes.ok(), `POST embarque: HTTP ${eRes.status()} ${await eRes.text()}`).toBe(true)
    const eData = await eRes.json()
    const embarqueId = eData.data?.id || eData.embarque?.id
    expect(embarqueId).toBeTruthy()

    await page.goto(`${BASE}/embarques/${embarqueId}`)
    await page.waitForLoadState('domcontentloaded')
    await page.waitForTimeout(1000)

    await page.locator('[data-testid="embarque-actions-menu"]').first().click()
    await page.locator('[data-testid="cancelar-embarque-button"]').first().click()
    await page.waitForTimeout(300)
    await page.locator('[role="dialog"] button:has-text("Cancelar Embarque")').click()

    // Al cancelar se redirige al listado de embarques
    await page.waitForURL('**/embarques', { timeout: 8000 })
  })

  test('embarque EN_RUTA muestra Cerrar y Cuadrar y Asignar pedidos', async ({ page }) => {


    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    expect(trabajadorId).toBeTruthy()

    const eRes = await apiPost(page, '/api/embarques', {
      trabajadorId,
      horaSalida: '08:00',
      carga: [{ producto: 'PACA_AGUA', cargadas: 1 }],
    })
    expect(eRes.ok(), `POST embarque: HTTP ${eRes.status()} ${await eRes.text()}`).toBe(true)
    const eData = await eRes.json()
    const embarqueId = eData.data?.id || eData.embarque?.id
    expect(embarqueId).toBeTruthy()

    const enviarRes = await apiPost(page, `/api/embarques/${embarqueId}/enviar`, {})
    expect(enviarRes.ok()).toBe(true)

    await page.goto(`${BASE}/embarques/${embarqueId}`)
    await page.waitForLoadState('domcontentloaded')
    await page.waitForTimeout(1000)

    await expect(page.locator('[data-testid="cerrar-embarque-button"]').first()).toBeVisible()
    await page.locator('[data-testid="embarque-actions-menu"]').first().click()
    await expect(page.locator('[data-testid="asignar-pedidos-button"]').first()).toBeVisible()
  })

  test('embarque CERRADO muestra resumen y link a cierre', async ({ page }) => {


    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    expect(trabajadorId).toBeTruthy()

    const eRes = await apiPost(page, '/api/embarques', {
      trabajadorId,
      horaSalida: '08:00',
      carga: [
        { producto: 'PACA_AGUA', cargadas: 1 },
        { producto: 'PACA_HIELO', cargadas: 0 },
        { producto: 'BOTELLON', cargadas: 0 },
        { producto: 'BOLSA_AGUA', cargadas: 0 },
        { producto: 'BOLSA_HIELO', cargadas: 0 },
      ],
    })
    expect(eRes.ok(), `POST embarque: HTTP ${eRes.status()} ${await eRes.text()}`).toBe(true)
    const eData = await eRes.json()
    const embarqueId = eData.data?.id || eData.embarque?.id
    expect(embarqueId).toBeTruthy()

    // Cerrar requiere que el embarque esté EN_RUTA
    const enviarRes = await apiPost(page, `/api/embarques/${embarqueId}/enviar`, {})
    expect(enviarRes.ok()).toBe(true)

    const cierreRes = await apiPost(page, `/api/embarques/${embarqueId}/cerrar`, {
      pedidos: [],
      ventasLibres: [],
      productos: [
        { producto: 'PACA_AGUA', devueltas: 0, cambios: 0, rotas: 0 },
        { producto: 'PACA_HIELO', devueltas: 0, cambios: 0, rotas: 0 },
        { producto: 'BOTELLON', devueltas: 0, cambios: 0, rotas: 0 },
        { producto: 'BOLSA_AGUA', devueltas: 0, cambios: 0, rotas: 0 },
        { producto: 'BOLSA_HIELO', devueltas: 0, cambios: 0, rotas: 0 },
      ],
      gastos: [],
      dineroEntregado: 0,
    })
    expect(cierreRes.ok()).toBe(true)

    await page.goto(`${BASE}/embarques/${embarqueId}`)
    await page.waitForLoadState('domcontentloaded')
    await page.waitForTimeout(1000)

    await expect(page.locator('[data-testid="ver-cierre-button"]').first()).toBeVisible()
    await page.locator('[data-testid="ver-cierre-button"]').first().click()
    await page.waitForURL(`**/embarques/${embarqueId}/cerrar`, { timeout: 5000 })
  })
})
