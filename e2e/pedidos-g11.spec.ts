// @tests Fase 6 — G11: corrección vs nueva demanda (docs/pedidos/fase6-g11-flujo-plan.md).
//
// La mayoría de los casos se prueban a nivel API (los endpoints funcionan con
// o sin NEXT_PUBLIC_PEDIDOS_V2). El smoke de UI del punto de decisión va
// detrás del flag:
//
//   NEXT_PUBLIC_PEDIDOS_V2=true PW_WORKERS=1 npx playwright test e2e/pedidos-g11.spec.ts
//
// Casos NO cubiertos acá (ya cubiertos por integración/unit):
//   G11-02 (corrección sobre cantidad ya entregada) — ajuste-pedido.test.ts
//   G11-07 (concurrencia: preview obsoleto no dirige la mutación) — ajuste-pedido.test.ts
//   G11-08 (Venta Libre no se crea desde el Hub) — hub-accion-frontera.test.ts

import { test, expect, apiPost, apiGet, createCliente, BASE, sharedLoginAs, appMain, loginAs, createClienteFull, createNegocio } from './fixtures'
import { PrismaClient } from '@prisma/client'
import { randomInt, randomUUID } from 'node:crypto'

const HUB_ON = process.env.NEXT_PUBLIC_PEDIDOS_V2 === 'true'

async function crearPedido(page: import('@playwright/test').Page, clienteId: string, cantidad: number, pagos: Array<{ metodo: string; monto: number }> = []) {
  const res = await apiPost(page, '/api/pedidos', {
    clienteId, canal: 'DOMICILIO', origen: 'PEDIDO',
    items: [{ producto: 'PACA_AGUA', cantidad }],
    pagos,
    offlineId: `g11-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  })
  expect(res.status()).toBe(201)
  const body = await res.json()
  return body.pedido ?? body
}

test.describe('G11 — corrección (rama A)', () => {
  test('G11-01: corrección válida antes de entrega — proyección coincide con el commit', async ({ browser }) => {
    const page = await sharedLoginAs(browser, 'admin')
    const { cliente } = await createCliente(page, { nombre: 'G11-01' })
    const pedido = await crearPedido(page, cliente.id, 12)
    const totalOriginal = Number(pedido.total)

    // proyección read-only
    const prevRes = await apiPost(page, `/api/pedidos/${pedido.id}/ajustar-cantidad/preview`, { producto: 'PACA_AGUA', cantidadNueva: 10 })
    expect(prevRes.status()).toBe(200)
    const prev = await prevRes.json()
    expect(prev.puedeCorregir).toBe(true)
    expect(prev.bloqueadoPor).toBeNull()
    expect(prev.cantidadOriginal).toBe(12)

    // el pedido NO cambió por la proyección
    const midRes = await apiGet(page, `/api/pedidos/${pedido.id}`)
    const mid = (await midRes.json()).pedido
    expect(Number(mid.total)).toBe(totalOriginal)

    // commit
    const commitRes = await apiPost(page, `/api/pedidos/${pedido.id}/ajustar-cantidad`, {
      producto: 'PACA_AGUA', cantidadNueva: 10, motivo: 'se capturaron 12, eran 10',
      offlineId: `g11-01-fix-${Date.now()}`,
    })
    expect(commitRes.status()).toBe(201)

    const afterRes = await apiGet(page, `/api/pedidos/${pedido.id}`)
    const after = (await afterRes.json()).pedido
    expect(Number(after.total)).toBe(prev.totalDespues)
    const item = (after.items as Array<{ producto: string; cantPedido: number }>).find((i) => i.producto === 'PACA_AGUA')
    expect(item?.cantPedido).toBe(10)
  })

  test('G11-03: pedido cerrado → 409 CORRECCION_PEDIDO_CERRADO, sin mutación', async ({ browser }) => {
    const page = await sharedLoginAs(browser, 'admin')
    const { cliente } = await createCliente(page, { nombre: 'G11-03' })
    const pedido = await crearPedido(page, cliente.id, 5)

    const cancel = await apiPost(page, `/api/pedidos/${pedido.id}/cancelar`, { motivo: 'test G11-03', offlineId: `g11-03-cxl-${Date.now()}` })
    // `/api/pedidos/[id]/cancelar` → apiSuccess(result) = 200 (no 201; ver la route).
    expect(cancel.status()).toBe(200)

    const res = await apiPost(page, `/api/pedidos/${pedido.id}/ajustar-cantidad`, {
      producto: 'PACA_AGUA', cantidadNueva: 3, motivo: 'intento tardío', offlineId: `g11-03-fix-${Date.now()}`,
    })
    expect(res.status()).toBe(409)
    const body = await res.json()
    expect(body.error?.code).toBe('CORRECCION_PEDIDO_CERRADO')

    // no se creó ningún pedido nuevo relacionado
    const detail = await (await apiGet(page, `/api/pedidos/${pedido.id}`)).json()
    expect(detail.pedido?.pedidosVinculados ?? []).toHaveLength(0)
  })

  test('G11-04: corrección que generaría sobrepago → 409 CORRECCION_GENERARIA_SOBREPAGO, sin mutación', async ({ browser }) => {
    const page = await sharedLoginAs(browser, 'admin')
    const { cliente } = await createCliente(page, { nombre: 'G11-04' })
    // sonda para conocer el total de 10 pacas
    const sonda = await crearPedido(page, cliente.id, 10)
    const total = Number(sonda.total)

    // pedido real: 10 pacas con prepago COMPLETO (sigue PENDIENTE → ANTICIPADO)
    const pedido = await crearPedido(page, cliente.id, 10, [{ metodo: 'EFECTIVO', monto: total }])
    expect(Number(pedido.totalPagado)).toBe(total)

    const prev = await (await apiPost(page, `/api/pedidos/${pedido.id}/ajustar-cantidad/preview`, { producto: 'PACA_AGUA', cantidadNueva: 3 })).json()
    expect(prev.bloqueadoPor).toBe('CORRECCION_GENERARIA_SOBREPAGO')
    expect(prev.sobrepagoProyectado).toBeGreaterThan(0)

    const res = await apiPost(page, `/api/pedidos/${pedido.id}/ajustar-cantidad`, {
      producto: 'PACA_AGUA', cantidadNueva: 3, motivo: 'bajar', offlineId: `g11-04-fix-${Date.now()}`,
    })
    expect(res.status()).toBe(409)
    expect((await res.json()).error?.code).toBe('CORRECCION_GENERARIA_SOBREPAGO')

    // sin mutación
    const after = (await (await apiGet(page, `/api/pedidos/${pedido.id}`)).json()).pedido
    expect(Number(after.total)).toBe(total)
  })
})

test.describe('G11 — nueva demanda (rama B)', () => {
  test('G11-05 + G11-06: pedido nuevo independiente con pedidoOrigenId; vínculo visible en ambos peeks; el original no cambia', async ({ browser }) => {
    const page = await sharedLoginAs(browser, 'admin')
    const { cliente } = await createCliente(page, { nombre: 'G11-05' })
    const original = await crearPedido(page, cliente.id, 20)
    const totalOriginal = Number(original.total)

    const ndRes = await apiPost(page, '/api/pedidos', {
      clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO',
      items: [{ producto: 'PACA_AGUA', cantidad: 5 }], pagos: [],
      pedidoOrigenId: original.id,
      offlineId: `g11-05-nd-${Date.now()}`,
    })
    expect(ndRes.status()).toBe(201)
    const nd = (await ndRes.json()).pedido

    expect(nd.id).not.toBe(original.id)

    // peek del ORIGINAL → ve la nueva demanda con rol "demanda".
    // `GET /api/pedidos/[id]` → `{ pedido: { …, pedidosVinculados } }` (anidado).
    const detOrig = await (await apiGet(page, `/api/pedidos/${original.id}`)).json()
    const vinculadosOrig = detOrig.pedido.pedidosVinculados as Array<{ id: string; rol: string }>
    expect(vinculadosOrig.some((v) => v.id === nd.id && v.rol === 'demanda')).toBe(true)

    // peek de la NUEVA DEMANDA → ve el origen con rol "origen"
    const detNd = await (await apiGet(page, `/api/pedidos/${nd.id}`)).json()
    const vinculadosNd = detNd.pedido.pedidosVinculados as Array<{ id: string; rol: string }>
    expect(vinculadosNd.some((v) => v.id === original.id && v.rol === 'origen')).toBe(true)

    // G11-06: corregir la nueva demanda NO toca el original
    await apiPost(page, `/api/pedidos/${nd.id}/ajustar-cantidad`, {
      producto: 'PACA_AGUA', cantidadNueva: 8, motivo: 'ajuste de la nueva demanda', offlineId: `g11-06-fix-${Date.now()}`,
    })
    const origAfter = (await (await apiGet(page, `/api/pedidos/${original.id}`)).json()).pedido
    expect(Number(origAfter.total)).toBe(totalOriginal)
    const origItem = (origAfter.items as Array<{ producto: string; cantPedido: number }>).find((i) => i.producto === 'PACA_AGUA')
    expect(origItem?.cantPedido).toBe(20)
  })
})

test.describe('G11 — punto de decisión (UI, NEXT_PUBLIC_PEDIDOS_V2)', () => {
  test.skip(!HUB_ON, 'requiere NEXT_PUBLIC_PEDIDOS_V2=true + webServer fresco')

  test('"Cambiar cantidades" → "¿Qué pasó?" ofrece exactamente 2 opciones, sin Venta Libre', async ({ browser }) => {
    const page = await sharedLoginAs(browser, 'admin')
    const app = appMain(page)
    const nombreCli = `G11 UI ${Date.now()}`
    const { cliente } = await createCliente(page, { nombre: nombreCli })
    await crearPedido(page, cliente.id, 6)

    await page.goto(`${BASE}/pedidos?all=true`)
    // La fila de ESTE test; `.first()` no garantiza que sea el recién creado.
    await app.locator('[data-testid^="operacion-row-"]').filter({ hasText: nombreCli }).first().click()
    await expect(page.getByTestId('peek-desktop')).toBeVisible()

    await page.getByTestId('cambio-cantidad-abrir').click()
    const decision = page.getByTestId('cambio-cantidad-decision')
    await expect(decision).toBeVisible()
    await expect(page.getByTestId('cambio-causa-correccion')).toBeVisible()
    await expect(page.getByTestId('cambio-causa-nueva-demanda')).toBeVisible()
    // "sin Venta Libre" = dentro del panel de decisión (scoped: la copia de
    // streaming SSR fuera de <main> puede contener el texto en otro contexto).
    await expect(decision.getByText(/venta libre|venta durante la ruta/i)).toHaveCount(0)

    // elegir corrección → formulario inline con motivo obligatorio
    await page.getByTestId('cambio-causa-correccion').click()
    await expect(page.getByTestId('correccion-cantidad-form')).toBeVisible()
    await expect(page.getByTestId('correccion-confirmar')).toBeDisabled()
  })
})

// #1035: regresión del flujo G11.B en los dos tamaños de pantalla.
test.describe('#1035 Nueva demanda de un negocio', () => {
  const db = new PrismaClient()
  test.use({ trace: 'retain-on-failure', screenshot: 'only-on-failure' })
  test.skip(process.env.NEXT_PUBLIC_PEDIDOS_V2 !== 'true' || process.env.NEXT_PUBLIC_CIERRE_V2 !== 'true',
    'Requiere ambos flags V2 para probar el Hub y la reducción comercial separada')
  test.afterAll(async () => { await db.$disconnect() })

  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 720 }]) {
    test(`El cliente pidió más (${viewport.width}px): negocio, destino, precio y factura se conservan; no reduce el pedido original`, async ({ page }) => {
      test.setTimeout(120000)
      await loginAs(page, 'admin')
      const marca = randomUUID().slice(0, 8)
      const titular = 'Jorge QA ' + marca
      const nombreTienda = 'Tienda Bravo QA ' + marca
      const direccionTienda = 'Carrera Bravo ' + marca
      const barrioTienda = 'Norte QA ' + marca
      const direccionTitular = 'Casa Jorge ' + marca
      const barrioTitular = 'Centro QA ' + marca
      const otraTienda = 'Otra tienda QA ' + marca
      const { cliente } = await createClienteFull(page, { nombre: titular, telefono: '3' + randomInt(100000000, 999999999), direccion: direccionTitular, barrio: barrioTitular })
      expect(cliente?.id).toBeTruthy()
      // Dos negocios del mismo titular; seleccionar el segundo no debe caer en
      // el primero ni en la ficha personal.
      const otro = await createNegocio(page, { clienteId: cliente.id, nombre: otraTienda, direccion: 'Otra dirección ' + marca, barrio: barrioTitular })
      expect(otro.negocio?.id).toBeTruthy()
      const { negocio } = await createNegocio(page, { clienteId: cliente.id, nombre: nombreTienda, direccion: direccionTienda, barrio: barrioTienda })
      expect(negocio?.id).toBeTruthy()
      // Pines sintéticos distintos: el pedido tiene destino propio que gana
      // sobre la tienda y el titular. Ninguna ficha debe cambiar al crear.
      const pinOrigen = { entregaLat: 10.012345, entregaLng: -73.012345 }
      await db.cliente.update({ where: { id: cliente.id }, data: { lat: 10.023456, lng: -73.023456 } })
      const titularAntes = await db.cliente.findUniqueOrThrow({ where: { id: cliente.id } })
      // Precio de negocio sintético distinto de la tarifa de 2 unidades.
      await db.negocio.update({ where: { id: negocio.id }, data: {
        preciosEspeciales: JSON.stringify({ DOMICILIO: { PACA_AGUA: 2300 } }),
        lat: 10.034567, lng: -73.034567,
      } })

      const negocioAntes = await db.negocio.findUniqueOrThrow({ where: { id: negocio.id } })

      const res = await apiPost(page, '/api/pedidos', {
        clienteId: cliente.id, negocioId: negocio.id, canal: 'DOMICILIO', origen: 'PEDIDO',
        items: [{ producto: 'PACA_AGUA', cantidad: 10 }], pagos: [], offlineId: randomUUID(), ...pinOrigen,
      })
      expect(res.status(), await res.text()).toBe(201)
      const original = (await res.json()).pedido
      const antes = await db.pedido.findUniqueOrThrow({ where: { id: original.id }, include: { items: true, factura: true } })
      expect(antes.factura?.negocioId).toBe(negocio.id)
      expect(Number(antes.total)).toBe(23000)
      expect(Number(antes.entregaLat)).toBe(pinOrigen.entregaLat)
      expect(Number(antes.entregaLng)).toBe(pinOrigen.entregaLng)

      // Móvil y escritorio conservan la misma identidad, con el peek correspondiente.
      await page.setViewportSize(viewport)
      const peekId = viewport.width < 1024 ? 'peek-mobile' : 'peek-desktop'
      await page.goto(BASE + '/pedidos?all=true')
      const fila = appMain(page).getByTestId('operacion-row-' + original.id)
      await expect(fila).toContainText(nombreTienda)
      await fila.click()
      const peek = page.getByTestId(peekId)
      await expect(peek).toBeVisible()
      await peek.getByTestId('cambio-cantidad-abrir').click()
      const decision = peek.getByTestId('cambio-cantidad-decision')
      await expect(decision).toBeVisible()
      const mas = decision.getByTestId('cambio-causa-nueva-demanda')
      await expect(mas.getByText('El cliente pidió más', { exact: true })).toBeVisible()
      await expect(mas).not.toContainText('/ menos')
      await expect(decision.getByTestId('cambio-causa-correccion')).toContainText('Me equivoqué al capturar')
      await mas.click()
      const banner = page.getByTestId('workspace-nueva-demanda')
      await expect(banner.getByText('Nueva demanda de ' + nombreTienda, { exact: true })).toBeVisible()
      await expect(banner).toContainText('Titular: ' + titular)
      await expect(banner).not.toContainText(otraTienda)
      await expect(banner).toContainText('Domicilio')

      // Capturar el preview verdadero de dos pacas: negocio y canal no se infieren.
      const cotizacion = page.waitForResponse(r => {
        if (new URL(r.url()).pathname !== '/api/pedidos/preview' || r.request().method() !== 'POST') return false
        const body = r.request().postDataJSON()
        return body?.pedidoOrigenId === original.id && body.items?.some((i: { producto: string; cantidad: number }) => i.producto === 'PACA_AGUA' && i.cantidad === 2)
      })
      const inc = page.getByTestId('workspace-inc-PACA_AGUA')
      await inc.click()
      await inc.click()
      const preview = await cotizacion
      expect(preview.status(), await preview.text()).toBe(200)
      expect(preview.request().postDataJSON()).toMatchObject({ clienteId: cliente.id, negocioId: negocio.id, canal: 'DOMICILIO', pedidoOrigenId: original.id, direccionEntrega: direccionTienda, barrioEntrega: barrioTienda, ...pinOrigen })
      expect((await preview.json()).calculation.total).toBe(4600)
      const entrega = page.getByTestId('workspace-entrega')
      await expect(entrega).toContainText(direccionTienda)
      await expect(entrega).toContainText(barrioTienda)
      await expect(entrega).not.toContainText(direccionTitular)

      const guardar = page.getByTestId('workspace-commit')
      await expect(guardar).toBeEnabled()
      const guardado = page.waitForResponse(r => new URL(r.url()).pathname === '/api/pedidos' && r.request().method() === 'POST')
      await guardar.click()
      const commit = await guardado
      expect(commit.status(), await commit.text()).toBe(201)
      expect(commit.request().postDataJSON()).toMatchObject({ clienteId: cliente.id, negocioId: negocio.id, ...pinOrigen })
      const nuevo = (await commit.json()).pedido
      expect(nuevo.id).not.toBe(original.id)
      const despues = await db.pedido.findUniqueOrThrow({ where: { id: nuevo.id }, include: { items: true, factura: true } })
      expect(despues).toMatchObject({ clienteId: cliente.id, negocioId: negocio.id, pedidoOrigenId: original.id, canal: 'DOMICILIO' })
      expect(Number(despues.total)).toBe(4600)
      expect(Number(despues.entregaLat)).toBe(pinOrigen.entregaLat)
      expect(Number(despues.entregaLng)).toBe(pinOrigen.entregaLng)
      expect(despues.items).toHaveLength(1)
      expect(despues.items[0].cantPedido).toBe(2)
      expect(despues.factura?.negocioId).toBe(negocio.id)
      expect(despues.factura?.id).not.toBe(antes.factura?.id)
      const titularDespues = await db.cliente.findUniqueOrThrow({ where: { id: cliente.id } })
      expect(titularDespues).toMatchObject({ direccion: titularAntes.direccion, barrio: titularAntes.barrio, lat: titularAntes.lat, lng: titularAntes.lng })
      const negocioDespues = await db.negocio.findUniqueOrThrow({ where: { id: negocio.id } })
      expect(negocioDespues).toMatchObject({ direccion: negocioAntes.direccion, barrio: negocioAntes.barrio, lat: negocioAntes.lat, lng: negocioAntes.lng, preciosEspeciales: negocioAntes.preciosEspeciales })
      expect(await db.pedido.findUniqueOrThrow({ where: { id: original.id }, include: { items: true, factura: true } })).toEqual(antes)

      // Fila y documento del nuevo pedido conservan identidad comercial y barrio.
      await page.goto(BASE + '/pedidos?all=true&agrupar=barrio')
      const nuevaFila = appMain(page).getByTestId('operacion-row-' + nuevo.id)
      await expect(nuevaFila).toContainText(nombreTienda)
      await expect(nuevaFila.getByTestId('operacion-barrio-' + nuevo.id)).toContainText(barrioTienda)
      const detalle = await apiGet(page, '/api/pedidos/' + nuevo.id)
      expect(detalle.status()).toBe(200)
      expect((await detalle.json()).pedido).toMatchObject({ negocioId: negocio.id, zonaCli: direccionTienda, barrioCli: barrioTienda })
      await nuevaFila.click()
      await page.getByTestId(peekId).getByTestId('peek-ver-factura').click()
      const factura = page.getByTestId('factura-consulta-modal')
      await expect(factura).toContainText(nombreTienda)
      await expect(factura).toContainText(titular)
      await expect(factura).toContainText('Negocio del pedido')
      await factura.getByRole('button', { name: 'Cerrar factura' }).click()

      // La reducción es otra operación: sigue disponible con sus propios
      // controles de consentimiento. Abrir/cancelar no modifica cantidad ni factura.
      await page.goto(BASE + '/pedidos/' + original.id)
      const reducir = page.getByTestId('reduccion-abrir')
      await expect(reducir).toHaveText('El cliente ya no quiere el resto')
      await reducir.click()
      await expect(page.getByTestId('reduccion-form')).toBeVisible()
      await expect(page.getByTestId('reduccion-cantidad')).toBeVisible()
      await expect(page.getByTestId('reduccion-revisar')).toBeDisabled()
      await page.getByTestId('reduccion-cancelar').click()
      expect(await db.pedidoReduccionComercial.count({ where: { pedidoId: original.id } })).toBe(0)
      expect(await db.pedido.findUniqueOrThrow({ where: { id: original.id }, include: { items: true, factura: true } })).toEqual(antes)
    })
  }
})
