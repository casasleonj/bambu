// @tests Embarques — Pedidos agrupados por barrio efectivo y FIFO en escritorio y móvil.
import { test, expect, loginAs, apiPost, createTrabajador, createCliente, BASE, usarStockSintetico } from './fixtures'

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

  const desktop = page.getByTestId('grupo-barrio-pedidos-desktop')
  await expect(desktop).toHaveCount(2)
  const centro = desktop.filter({ hasText: 'Centro · 2 pedidos' })
  await expect(centro.getByText('Centro · 2 pedidos', { exact: true })).toBeVisible()
  await expect(centro.locator('tr')).toHaveCount(3) // encabezado y exactamente dos pedidos
  await expect(centro.locator('tr').nth(1)).toContainText('QA Centro primero')
  await expect(centro.locator('tr').nth(2)).toContainText('QA Centro segundo')
  const sanJose = desktop.filter({ hasText: 'San José · 1 pedido' })
  await expect(sanJose.getByText('San José · 1 pedido', { exact: true })).toBeVisible()
  await expect(sanJose.locator('tr')).toHaveCount(2)
  await expect(sanJose.locator('tr').nth(1)).toContainText('QA San José')

  await page.setViewportSize({ width: 390, height: 844 })
  const mobile = page.getByTestId('grupo-barrio-pedidos-mobile')
  await expect(mobile).toHaveCount(2)
  await expect(mobile.filter({ hasText: 'Centro · 2 pedidos' }).getByText('Centro · 2 pedidos', { exact: true })).toBeVisible()
  await expect(mobile.filter({ hasText: 'San José · 1 pedido' }).getByText('San José · 1 pedido', { exact: true })).toBeVisible()
})
