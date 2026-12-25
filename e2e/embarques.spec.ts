// @tests embarques module - comprehensive E2E coverage
import type { Page } from '@playwright/test'
import {test, expect, loginAs, apiPost, apiGet, apiPut, apiDelete, createTrabajador, createCliente, BASE,  resetDatabase, usarStockSintetico} from './fixtures'

/** Login that skips base caja modal to avoid redirect to /cierre */
async function embarquesLogin(page: Page) {
  // Intercept cierre/last to return yesterday's cierre, preventing redirect
  const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0]
  await page.route('**/api/cierre/last', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ cierre: { fecha: yesterday } }),
    })
  })
  // loginAs() already does skipBaseCaja() internally; the route above stays
  // active through its dashboard navigation and for the rest of the test.
  await loginAs(page, 'admin')
}

/** Navigate to embarques without base caja interference */
async function gotoEmbarques(page: Page) {
  await page.goto(`${BASE}/embarques`)
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(500)
}

/** Build a valid cierre payload (schema requires productos array) */
function cierrePayload(partial: Record<string, unknown> = {}) {
  return {
    pedidos: [],
    ventasLibres: [],
    productos: [{ producto: 'PACA_AGUA', devueltas: 0, cambios: 0, rotas: 0 }],
    ...partial,
  }
}

/** Move embarque to EN_RUTA and close it (schema requires EN_RUTA -> CERRADO) */
async function cerrarEmbarqueTest(page: Page, embarqueId: string, payload: Record<string, unknown> = cierrePayload()) {
  await apiPut(page, `/api/embarques/${embarqueId}`, { estado: 'EN_RUTA' })
  return apiPost(page, `/api/embarques/${embarqueId}/cerrar`, payload)
}

test.describe('Embarques — Navegación y Carga', () => {
  test.describe.configure({ mode: 'serial' })

  test.use({ storageState: { cookies: [], origins: [] } })

  test.beforeAll(() => {
    resetDatabase()
  })


  test('page loads with correct heading', async ({ page }) => {
    await embarquesLogin(page)
    await gotoEmbarques(page)
    await expect(page.getByRole('heading', { name: 'Embarques del Día' })).toBeVisible()
  })

  test('buttons Nuevo Embarque and Planificar día are visible', async ({ page }) => {
    await embarquesLogin(page)
    await gotoEmbarques(page)
    await expect(page.locator('button:has-text("+ Nuevo Embarque")')).toBeVisible()
    await expect(page.locator('button:has-text("Planificar día")')).toBeVisible()
  })

  test('command center renders (grouped by derived phase)', async ({ page }) => {
    await embarquesLogin(page)
    await gotoEmbarques(page)
    // Fase 3: la lista plana + botones de filtro por fase se reemplazan por el
    // Command Center, que agrupa por fase derivada.
    await expect(page.getByTestId('command-center')).toBeVisible()
  })

  test('info banner shows capacity legend', async ({ page }) => {
    await embarquesLogin(page)
    await gotoEmbarques(page)
    await expect(page.getByText('Capacidad máxima:')).toBeVisible()
    await expect(page.getByText('≤75% Ideal')).toBeVisible()
    await expect(page.getByText('>100% Excedido')).toBeVisible()
  })

  test('invalid embarque id redirects gracefully', async ({ page }) => {
    await embarquesLogin(page)
    await page.goto(`${BASE}/embarques/nonexistent-id/cerrar`)
    await page.waitForLoadState('domcontentloaded')
    await page.waitForTimeout(500)
    // Should show "Embarque no encontrado" or redirect, not blank page
    const content = await page.locator('body').textContent()
    expect(content).toBeTruthy()
    expect(content?.length).toBeGreaterThan(10)
  })
})

test.describe('Embarques — Command Center (fases derivadas) y rangos', () => {

  test('un embarque ABIERTO con carga y sin pedidos cae en la sección Preparando', async ({ page }) => {
    await embarquesLogin(page)
    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    if (!trabajadorId) { test.skip(); return }
    await apiPost(page, '/api/embarques', { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 1 }] })
    await gotoEmbarques(page)
    // Fase derivada: ABIERTO + carga > 0 + 0 pedidos → PREPARANDO.
    await expect(page.getByTestId('fase-section-PREPARANDO').first()).toBeVisible()
  })

  test('el Command Center muestra los KPIs cuando hay embarques', async ({ page }) => {
    await embarquesLogin(page)
    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    if (!trabajadorId) { test.skip(); return }
    await apiPost(page, '/api/embarques', { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 1 }] })
    await gotoEmbarques(page)
    await expect(page.getByTestId('command-center-kpis')).toBeVisible()
    await expect(page.getByTestId('kpi-total')).toBeVisible()
  })

  test('el filtro de rango "Ver últimos 30 días" sigue disponible', async ({ page }) => {
    await embarquesLogin(page)
    await gotoEmbarques(page)
    await page.getByTestId('ver-ultimos-30-dias').click()
    await page.waitForTimeout(500)
    await expect(page.getByRole('heading', { name: 'Embarques del Día' })).toBeVisible()
  })
})

test.describe('Embarques — CRUD', () => {

  test('crear embarque via API returns 201', async ({ page }) => {
    await loginAs(page, 'admin')
    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    if (!trabajadorId) { test.skip(); return }
    const res = await apiPost(page, '/api/embarques', { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 1 }] })
    expect(res.status()).toBe(201)
    const data = await res.json()
    expect(data.data || data.embarque).toBeDefined()
  })

  test('crear embarque via API without trabajador fails', async ({ page }) => {
    await loginAs(page, 'admin')
    const res = await apiPost(page, '/api/embarques', {})
    expect(res.status()).toBeGreaterThanOrEqual(400)
  })

  test('Preparation Flow: ?step=asignar abre el modal de asignar en el detalle', async ({ page }) => {
    await loginAs(page, 'admin')
    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    if (!trabajadorId) { test.skip(); return }
    const res = await apiPost(page, '/api/embarques', { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 1 }] })
    const data = await res.json()
    const id = (data.data || data.embarque)?.id
    if (!id) { test.skip(); return }

    await page.goto(`${BASE}/embarques/${id}?step=asignar`)
    await page.waitForLoadState('domcontentloaded')
    // El deep-link abre el modal de asignación y limpia el ?step de la URL.
    await expect(page.getByRole('heading', { name: 'Asignar pedidos' })).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`/embarques/${id}(\\?|$)`))
    await expect(page).not.toHaveURL(/step=/)
  })

  test('cancelar embarque via DELETE', async ({ page }) => {
    await loginAs(page, 'admin')
    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    if (!trabajadorId) { test.skip(); return }
    const eRes = await apiPost(page, '/api/embarques', { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 1 }] })
    const eData = await eRes.json()
    const embarqueId = eData.data?.id || eData.embarque?.id
    if (!embarqueId) { test.skip(); return }
    const delRes = await apiDelete(page, `/api/embarques/${embarqueId}`)
    expect(delRes.status()).toBeLessThan(500)
    const delData = await delRes.json()
    expect(delData.success).toBe(true)
  })

  test('cannot cancel closed embarque', async ({ page }) => {
    await loginAs(page, 'admin')
    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    if (!trabajadorId) { test.skip(); return }
    const eRes = await apiPost(page, '/api/embarques', { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 1 }] })
    const eData = await eRes.json()
    const embarqueId = eData.data?.id || eData.embarque?.id
    if (!embarqueId) { test.skip(); return }
    // First close it with empty pedidos
    const closeRes = await cerrarEmbarqueTest(page, embarqueId)
    const closeData = await closeRes.json()
    if (!closeData.success) { test.skip(); return }
    // Then try to cancel
    const delRes = await apiDelete(page, `/api/embarques/${embarqueId}`)
    const delData = await delRes.json()
    // Should return error for closed embarque
    expect(delRes.status()).toBeGreaterThanOrEqual(400)
    expect(delData.success).toBe(false)
  })
})

test.describe('Embarques — Gestión de Pedidos', () => {

  test('asignar pedido a embarque via enviar endpoint', async ({ page }) => {
    await loginAs(page, 'admin')
    const c = await createCliente(page)
    const clienteId = c.cliente?.id || c.data?.id
    if (!clienteId) { test.skip(); return }
    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    if (!trabajadorId) { test.skip(); return }
    const pRes = await apiPost(page, '/api/pedidos', {
      clienteId, canal: 'DOMICILIO', ventaRapida: false,
      items: [{ producto: 'PACA_AGUA', cantidad: 1 }],
    })
    const pData = await pRes.json()
    const pedidoId = pData.pedido?.id || pData.data?.id
    if (!pedidoId) { test.skip(); return }
    const eRes = await apiPost(page, '/api/embarques', { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 1 }] })
    const eData = await eRes.json()
    const embarqueId = eData.data?.id || eData.embarque?.id
    if (!embarqueId) { test.skip(); return }
    const sendRes = await apiPost(page, `/api/pedidos/${pedidoId}/enviar`, { embarqueId })
    expect(sendRes.status()).toBeLessThan(500)
  })

  test('quitar pedido de embarque resetea estado a PENDIENTE', async ({ page }) => {
    await loginAs(page, 'admin')
    const c = await createCliente(page)
    const clienteId = c.cliente?.id || c.data?.id
    if (!clienteId) { test.skip(); return }
    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    if (!trabajadorId) { test.skip(); return }
    // Create pedido
    const pRes = await apiPost(page, '/api/pedidos', {
      clienteId, canal: 'DOMICILIO', ventaRapida: false,
      items: [{ producto: 'PACA_AGUA', cantidad: 1 }],
    })
    const pData = await pRes.json()
    const pedidoId = pData.pedido?.id || pData.data?.id
    if (!pedidoId) { test.skip(); return }
    // Create embarque and assign
    const eRes = await apiPost(page, '/api/embarques', { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 1 }] })
    const eData = await eRes.json()
    const embarqueId = eData.data?.id || eData.embarque?.id
    if (!embarqueId) { test.skip(); return }
    await apiPost(page, `/api/pedidos/${pedidoId}/enviar`, { embarqueId })
    // Remove from embarque
    const removeRes = await apiDelete(page, `/api/embarques/${embarqueId}/pedidos/${pedidoId}`)
    const removeData = await removeRes.json()
    expect(removeData.success).toBe(true)
    // Verify estado is PENDIENTE
    const getRes = await apiGet(page, `/api/pedidos/${pedidoId}`)
    const getData = await getRes.json()
    const pedido = getData.pedido || getData.data
    expect(pedido.estado).toBe('PENDIENTE')
    expect(pedido.embarqueId).toBeNull()
  })

  test('cannot assign pedido to closed embarque via PUT', async ({ page }) => {
    await loginAs(page, 'admin')
    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    if (!trabajadorId) { test.skip(); return }
    const eRes = await apiPost(page, '/api/embarques', { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 1 }] })
    const eData = await eRes.json()
    const embarqueId = eData.data?.id || eData.embarque?.id
    if (!embarqueId) { test.skip(); return }
    // Close embarque first
    await cerrarEmbarqueTest(page, embarqueId)
    // Try to assign pedidos via PUT
    const putRes = await apiPut(page, `/api/embarques/${embarqueId}`, { pedidoIds: ['fake-id'] })
    // Should not error on empty/invalid IDs, but embarque remains closed
    expect(putRes.status()).toBeLessThan(500)
  })
})

test.describe('Embarques — Cierre Completo', () => {
  usarStockSintetico()

  test('cerrar embarque sin pedidos returns success', async ({ page }) => {
    await loginAs(page, 'admin')
    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    if (!trabajadorId) { test.skip(); return }
    const eRes = await apiPost(page, '/api/embarques', { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 1 }] })
    const eData = await eRes.json()
    const embarqueId = eData.data?.id || eData.embarque?.id
    if (!embarqueId) { test.skip(); return }
    const closeRes = await cerrarEmbarqueTest(page, embarqueId, cierrePayload({ obs: 'Test cierre' }))
    expect(closeRes.status()).toBeLessThan(500)
    const closeData = await closeRes.json()
    expect(closeData.success).toBe(true)
  })

  test('cerrar embarque ya cerrado returns 400', async ({ page }) => {
    await loginAs(page, 'admin')
    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    if (!trabajadorId) { test.skip(); return }
    const eRes = await apiPost(page, '/api/embarques', { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 1 }] })
    const eData = await eRes.json()
    const embarqueId = eData.data?.id || eData.embarque?.id
    if (!embarqueId) { test.skip(); return }
    // First close
    await cerrarEmbarqueTest(page, embarqueId)
    // Second close should fail
    const closeRes = await apiPost(page, `/api/embarques/${embarqueId}/cerrar`, cierrePayload())
    expect(closeRes.status()).toBe(400)
  })

  test('cerrar con entrega COMPLETA y pago', async ({ page }) => {
    await loginAs(page, 'admin')
    const c = await createCliente(page)
    const clienteId = c.cliente?.id || c.data?.id
    if (!clienteId) { test.skip(); return }
    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    if (!trabajadorId) { test.skip(); return }
    // Create pedido
    const pRes = await apiPost(page, '/api/pedidos', {
      clienteId, canal: 'DOMICILIO', ventaRapida: false,
      items: [{ producto: 'PACA_AGUA', cantidad: 2 }],
    })
    const pData = await pRes.json()
    const pedidoId = pData.pedido?.id || pData.data?.id
    if (!pedidoId) { test.skip(); return }
    // Create embarque and assign
    const eRes = await apiPost(page, '/api/embarques', { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 2 }] })
    const eData = await eRes.json()
    const embarqueId = eData.data?.id || eData.embarque?.id
    expect(eRes.status(), await eRes.text()).toBe(201)
    expect(embarqueId).toBeTruthy()
    const asignacion = await apiPost(page, `/api/pedidos/${pedidoId}/enviar`, { embarqueId })
    expect(asignacion.status(), await asignacion.text()).toBe(201)
    // Close with complete delivery
    const closeRes = await cerrarEmbarqueTest(page, embarqueId, cierrePayload({
      pedidos: [{
        pedidoId,
        entregado: 'COMPLETO',
        productosEntregados: { cPacaAguaEnt: 2, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 },
        preciosReales: { pacaAgua: 2600, pacaHielo: 0, botellonFab: 0, botellonDom: 0, bolsaAgua: 0, bolsaHielo: 0 },
        pagado: 'COMPLETO',
        pagos: [{ metodo: 'EFECTIVO', monto: Number(pData.pedido.precioPacaAgua) * 2 }],
      }],
    }))
    expect(closeRes.status()).toBeLessThan(500)
    const closeData = await closeRes.json()
    expect(closeData.success).toBe(true)
    // Verify embarque is closed
    const getRes = await apiGet(page, `/api/embarques/${embarqueId}`)
    const getData = await getRes.json()
    const embarque = getData.embarque || getData.data
    expect(embarque.estado).toBe('CERRADO')
  })

  test('cerrar con entrega PARCIAL ya no crea pedido hijo: el pedido original queda actualizado', async ({ page }) => {
    await loginAs(page, 'admin')
    const c = await createCliente(page)
    const clienteId = c.cliente?.id || c.data?.id
    if (!clienteId) { test.skip(); return }
    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    if (!trabajadorId) { test.skip(); return }
    const pRes = await apiPost(page, '/api/pedidos', {
      clienteId, canal: 'DOMICILIO', ventaRapida: false,
      items: [{ producto: 'PACA_AGUA', cantidad: 4 }],
    })
    const pData = await pRes.json()
    const pedidoId = pData.pedido?.id || pData.data?.id
    if (!pedidoId) { test.skip(); return }
    const eRes = await apiPost(page, '/api/embarques', { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 4 }] })
    const eData = await eRes.json()
    const embarqueId = eData.data?.id || eData.embarque?.id
    expect(eRes.status(), await eRes.text()).toBe(201)
    expect(embarqueId).toBeTruthy()
    const asignacion = await apiPost(page, `/api/pedidos/${pedidoId}/enviar`, { embarqueId })
    expect(asignacion.status(), await asignacion.text()).toBe(201)
    const closeRes = await cerrarEmbarqueTest(page, embarqueId, cierrePayload({
      productos: [{ producto: 'PACA_AGUA', devueltas: 2, cambios: 0, rotas: 0 }],
      pedidos: [{
        pedidoId,
        entregado: 'PARCIAL',
        productosEntregados: { cPacaAguaEnt: 2, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 },
        preciosReales: { pacaAgua: 2600, pacaHielo: 0, botellonFab: 0, botellonDom: 0, bolsaAgua: 0, bolsaHielo: 0 },
        pagado: 'PARCIAL',
        pagos: [{ metodo: 'EFECTIVO', monto: Number(pData.pedido.precioPacaAgua) * 2 }],
      }],
    }))
    expect(closeRes.status()).toBeLessThan(500)
    const closeData = await closeRes.json()
    expect(closeData.success).toBe(true)
    // Verify no child pedido and the original is updated
    // El pedido hijo se eliminó (PR-1): ninguna entrega parcial crea pedidos nuevos.
    expect(closeData.pedidosHijosCreados).toEqual([])
    expect(closeData.pedidosActualizados.map((p: { id: string }) => p.id)).toContain(pedidoId)
  })

  test('cerrar con NO_ENTREGADO y reasignación', async ({ page }) => {
    await loginAs(page, 'admin')
    const c = await createCliente(page)
    const clienteId = c.cliente?.id || c.data?.id
    if (!clienteId) { test.skip(); return }
    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    if (!trabajadorId) { test.skip(); return }
    // Create 2 embarques
    const e1Res = await apiPost(page, '/api/embarques', { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 1 }] })
    const e1Data = await e1Res.json()
    const embarque1Id = e1Data.data?.id || e1Data.embarque?.id
    const destino = await createTrabajador(page)
    const destinoId = destino.trabajador?.id || destino.data?.id
    expect(destinoId).toBeTruthy()
    const e2Res = await apiPost(page, '/api/embarques', { trabajadorId: destinoId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 1 }] })
    const e2Data = await e2Res.json()
    const embarque2Id = e2Data.data?.id || e2Data.embarque?.id
    expect(e1Res.status(), await e1Res.text()).toBe(201)
    expect(e2Res.status(), await e2Res.text()).toBe(201)
    expect(embarque1Id && embarque2Id).toBeTruthy()
    // Create and assign pedido to embarque 1
    const pRes = await apiPost(page, '/api/pedidos', {
      clienteId, canal: 'DOMICILIO', ventaRapida: false,
      items: [{ producto: 'PACA_AGUA', cantidad: 1 }],
    })
    const pData = await pRes.json()
    const pedidoId = pData.pedido?.id || pData.data?.id
    if (!pedidoId) { test.skip(); return }
    const asignacion = await apiPost(page, `/api/pedidos/${pedidoId}/enviar`, { embarqueId: embarque1Id })
    expect(asignacion.status(), await asignacion.text()).toBe(201)
    // Close embarque 1 with NO_ENTREGADO + reassign to embarque 2
    const closeRes = await cerrarEmbarqueTest(page, embarque1Id, cierrePayload({
      productos: [{ producto: 'PACA_AGUA', devueltas: 1, cambios: 0, rotas: 0 }],
      pedidos: [{
        pedidoId,
        entregado: 'NO_ENTREGADO',
        productosEntregados: { cPacaAguaEnt: 0, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 },
        preciosReales: { pacaAgua: 0, pacaHielo: 0, botellonFab: 0, botellonDom: 0, bolsaAgua: 0, bolsaHielo: 0 },
        pagado: 'NO_PAGADO',
        pagos: [],
        nuevoEmbarqueId: embarque2Id,
      }],
    }))
    expect(closeRes.status()).toBeLessThan(500)
    const closeData = await closeRes.json()
    expect(closeData.success).toBe(true)
    // Verify pedido is now in embarque 2 with EN_RUTA state
    const getRes = await apiGet(page, `/api/pedidos/${pedidoId}`)
    const getData = await getRes.json()
    const pedido = getData.pedido || getData.data
    expect(pedido.embarqueId).toBe(embarque2Id)
    expect(pedido.estado).toBe('EN_RUTA')
  })

  test('cerrar con venta libre crea pedido y factura', async ({ page }) => {
    await loginAs(page, 'admin')
    const c = await createCliente(page)
    const clienteId = c.cliente?.id || c.data?.id
    if (!clienteId) { test.skip(); return }
    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    if (!trabajadorId) { test.skip(); return }
    const eRes = await apiPost(page, '/api/embarques', { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 1 }] })
    const eData = await eRes.json()
    const embarqueId = eData.data?.id || eData.embarque?.id
    if (!embarqueId) { test.skip(); return }
    const closeRes = await cerrarEmbarqueTest(page, embarqueId, cierrePayload({
      ventasLibres: [{
        clienteId,
        cPacaAgua: 1, cPacaHielo: 0, cBotellonFab: 0, cBotellonDom: 0, cBolsaAgua: 0, cBolsaHielo: 0,
        pagos: [{ metodo: 'EFECTIVO', monto: 2600 }],
        obs: 'Venta libre test',
      }],
    }))
    expect(closeRes.status()).toBeLessThan(500)
    const closeData = await closeRes.json()
    expect(closeData.success).toBe(true)
  })

  test('cerrar con discrepancia crea descuento', async ({ page }) => {
    await loginAs(page, 'admin')
    const c = await createCliente(page)
    const clienteId = c.cliente?.id || c.data?.id
    if (!clienteId) { test.skip(); return }
    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    if (!trabajadorId) { test.skip(); return }
    const pRes = await apiPost(page, '/api/pedidos', {
      clienteId, canal: 'DOMICILIO', ventaRapida: false,
      items: [{ producto: 'PACA_AGUA', cantidad: 5 }],
    })
    const pData = await pRes.json()
    const pedidoId = pData.pedido?.id || pData.data?.id
    if (!pedidoId) { test.skip(); return }
    const eRes = await apiPost(page, '/api/embarques', { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 5 }] })
    const eData = await eRes.json()
    const embarqueId = eData.data?.id || eData.embarque?.id
    expect(eRes.status(), await eRes.text()).toBe(201)
    expect(embarqueId).toBeTruthy()
    const asignacion = await apiPost(page, `/api/pedidos/${pedidoId}/enviar`, { embarqueId })
    expect(asignacion.status(), await asignacion.text()).toBe(201)
    // Close with discrepancy: loaded 5, delivered 3, returned 1, broken 0 = discrepancy of 1
    const closeRes = await cerrarEmbarqueTest(page, embarqueId, cierrePayload({
      productos: [{ producto: 'PACA_AGUA', devueltas: 1, cambios: 0, rotas: 0 }],
      pedidos: [{
        pedidoId,
        // B-12 (AB-ALS-EMB-2026-10-13): `COMPLETO` exige entregar TODO lo pedido (5). Este
        // test simula una entrega con faltante (3 de 5), que es PARCIAL.
        entregado: 'PARCIAL',
        productosEntregados: { cPacaAguaEnt: 3, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 },
        preciosReales: { pacaAgua: 2600, pacaHielo: 0, botellonFab: 0, botellonDom: 0, bolsaAgua: 0, bolsaHielo: 0 },
        pagado: 'COMPLETO',
        pagos: [{ metodo: 'EFECTIVO', monto: Number(pData.pedido.precioPacaAgua) * 3 }],
      }],
      // No justificacionDiscrepancia → should create discount
    }))
    expect(closeRes.status()).toBeLessThan(500)
    const closeData = await closeRes.json()
    expect(closeData.success).toBe(true)
    // Discount should be created
    expect(closeData.descuento).toBeDefined()
  })
})

test.describe('Embarques — Validaciones y Edge Cases', () => {

  test('GET embarque not found returns 404', async ({ page }) => {
    await loginAs(page, 'admin')
    const res = await apiGet(page, '/api/embarques/nonexistent-id')
    expect(res.status()).toBe(404)
  })

  test('embarque detail includes pedidos and trabajador', async ({ page }) => {
    await loginAs(page, 'admin')
    const t = await createTrabajador(page)
    const trabajadorId = t.trabajador?.id || t.data?.id
    if (!trabajadorId) { test.skip(); return }
    const eRes = await apiPost(page, '/api/embarques', { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 1 }] })
    const eData = await eRes.json()
    const embarqueId = eData.data?.id || eData.embarque?.id
    if (!embarqueId) { test.skip(); return }
    const getRes = await apiGet(page, `/api/embarques/${embarqueId}`)
    const getData = await getRes.json()
    const embarque = getData.embarque || getData.data
    expect(embarque.trabajador).toBeDefined()
    expect(embarque.pedidos).toBeDefined()
  })

  test('cerrar un embarque ABIERTO explica que falta despacharlo (no dice «ya está cerrado», #550)', async ({ page }) => {
    await loginAs(page, 'admin')
    const t = await createTrabajador(page)
    const eRes = await apiPost(page, '/api/embarques', { trabajadorId: t.trabajador.id, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 1 }] })
    const embarqueId = (await eRes.json()).embarque.id

    // Sin despacharlo (ABIERTO → CERRADO no es una transición válida)
    const sinDespachar = await apiPost(page, `/api/embarques/${embarqueId}/cerrar`, cierrePayload())
    expect(sinDespachar.status()).toBe(400)
    const msgSinDespachar = (await sinDespachar.json()).error.message as string
    expect(msgSinDespachar).toMatch(/aún no salió a ruta/)
    expect(msgSinDespachar).not.toMatch(/ya esta cerrado/i)

    // Ya cerrado de verdad: ahí sí es «ya está cerrado»
    const cerrado = await cerrarEmbarqueTest(page, embarqueId)
    expect(cerrado.status()).toBeLessThan(300)
    const otraVez = await apiPost(page, `/api/embarques/${embarqueId}/cerrar`, cierrePayload())
    expect(otraVez.status()).toBe(400)
    expect(((await otraVez.json()).error.message as string)).toMatch(/ya esta cerrado/i)
  })
})
