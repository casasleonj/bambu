// @tests Embarques — Pedidos agrupados por barrio efectivo y FIFO en escritorio y móvil.
import { test, expect, loginAs, apiPost, createTrabajador, createCliente, BASE, usarStockSintetico, appMain } from './fixtures'

usarStockSintetico()

test('detalle de embarque: agrupa tres pedidos en dos barrios y mantiene FIFO en escritorio y móvil', async ({ page }) => {
  const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0]
  await page.route('**/api/cierre/last', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ cierre: { fecha: yesterday } }),
  }))
  await loginAs(page, 'admin')

  const trabajador = await createTrabajador(page)
  const trabajadorId = trabajador.trabajador?.id || trabajador.data?.id
  expect(trabajadorId, 'trabajador creado').toBeTruthy()

  const creado = await apiPost(page, '/api/embarques', {
    trabajadorId,
    horaSalida: '08:00',
    carga: [{ producto: 'PACA_AGUA', cargadas: 3 }],
  })
  expect(creado.ok(), 'embarque creado').toBe(true)
  const body = await creado.json()
  const embarqueId = body.data?.id || body.embarque?.id
  expect(embarqueId).toBeTruthy()

  const pedidos = [
    { nombre: 'QA Centro primero', barrio: 'Centro' },
    { nombre: 'QA San José', barrio: 'San José' },
    { nombre: 'QA Centro segundo', barrio: 'Centro' },
  ]
  const sufijo = String(Date.now()).slice(-8)
  for (const [i, pedido] of pedidos.entries()) {
    const cliente = await createCliente(page, { ...pedido, telefono: `3${sufijo}${i}` })
    const clienteId = cliente.cliente?.id || cliente.data?.id
    expect(clienteId, `cliente creado: ${pedido.nombre}`).toBeTruthy()
    const creacion = await apiPost(page, '/api/pedidos', {
      clienteId,
      canal: 'DOMICILIO',
      ventaRapida: false,
      items: [{ producto: 'PACA_AGUA', cantidad: 1 }],
    })
    expect(creacion.ok()).toBe(true)
    const p = await creacion.json()
    const pedidoId = p.pedido?.id || p.data?.id
    expect(pedidoId).toBeTruthy()
    const asignacion = await apiPost(page, `/api/pedidos/${pedidoId}/enviar`, { embarqueId })
    expect(asignacion.ok(), `asignación: ${pedido.nombre}`).toBe(true)
  }
  const despacho = await apiPost(page, `/api/embarques/${embarqueId}/enviar`, {})
  expect(despacho.ok(), 'despacho a ruta').toBe(true)

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(`${BASE}/embarques/${embarqueId}`, { waitUntil: 'domcontentloaded' })

  // App Router puede conservar temporalmente copias de streaming ocultas.
  const app = appMain(page)
  await expect(app).toHaveCount(1)
  await expect(app).toBeVisible()
  const desktop = app.getByTestId('grupo-barrio-pedidos-desktop').filter({ visible: true })
  await expect(desktop).toHaveCount(2)
  const centro = desktop.filter({ has: page.getByRole('rowheader', { name: 'Centro · 2 pedidos', exact: true }) })
  await expect(centro).toHaveCount(1)
  await expect(centro.getByRole('rowheader', { name: 'Centro · 2 pedidos', exact: true })).toBeVisible()
  await expect(centro.locator('tr')).toHaveCount(3) // encabezado y exactamente dos pedidos
  await expect(centro.locator('tr').nth(1)).toContainText('QA Centro primero')
  await expect(centro.locator('tr').nth(2)).toContainText('QA Centro segundo')
  const sanJose = desktop.filter({ has: page.getByRole('rowheader', { name: 'San José · 1 pedido', exact: true }) })
  await expect(sanJose).toHaveCount(1)
  await expect(sanJose.getByRole('rowheader', { name: 'San José · 1 pedido', exact: true })).toBeVisible()
  await expect(sanJose.locator('tr')).toHaveCount(2)
  await expect(sanJose.locator('tr').nth(1)).toContainText('QA San José')

  await page.setViewportSize({ width: 390, height: 844 })
  const mobile = app.getByTestId('grupo-barrio-pedidos-mobile').filter({ visible: true })
  await expect(mobile).toHaveCount(2)
  await expect(desktop).toHaveCount(0)
  const centroMovil = mobile.filter({ has: page.getByRole('heading', { name: 'Centro · 2 pedidos', exact: true }) })
  const sanJoseMovil = mobile.filter({ has: page.getByRole('heading', { name: 'San José · 1 pedido', exact: true }) })
  await expect(centroMovil).toHaveCount(1)
  await expect(sanJoseMovil).toHaveCount(1)
  await expect(centroMovil.getByRole('heading', { name: 'Centro · 2 pedidos', exact: true })).toBeVisible()
  await expect(sanJoseMovil.getByRole('heading', { name: 'San José · 1 pedido', exact: true })).toBeVisible()
  await expect(centroMovil.getByRole('heading', { name: /^QA Centro / })).toHaveText(['QA Centro primero', 'QA Centro segundo'])
  await expect(sanJoseMovil.getByRole('heading', { name: 'QA San José', exact: true })).toHaveCount(1)
})
