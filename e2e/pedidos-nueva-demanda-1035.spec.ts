// #1035: la nueva demanda nace del negocio real, no de la casa del titular.
// Reproduce la operación reportada en móvil con UI V2; reducción sigue separada.
import { PrismaClient } from '@prisma/client'
import { randomInt, randomUUID } from 'node:crypto'
import { test, expect, BASE, loginAs, createClienteFull, createNegocio, apiPost, apiGet, appMain } from './fixtures'

const db = new PrismaClient()
test.use({ trace: 'retain-on-failure', screenshot: 'only-on-failure' })

test.describe('#1035 Nueva demanda de un negocio', () => {
  test.skip(process.env.NEXT_PUBLIC_PEDIDOS_V2 !== 'true' || process.env.NEXT_PUBLIC_CIERRE_V2 !== 'true',
    'Requiere ambos flags V2 para probar el Hub y la reducción comercial separada')
  test.afterAll(async () => { await db.$disconnect() })

  test('El cliente pidió más: negocio, destino, precio y factura se conservan; no reduce el pedido original', async ({ page }) => {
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

    // UI exacta reportada: la fila móvil abre el peek, luego Cambiar cantidades.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(BASE + '/pedidos?all=true')
    const fila = appMain(page).getByTestId('operacion-row-' + original.id)
    await expect(fila).toContainText(nombreTienda)
    await fila.click()
    const peek = page.getByTestId('peek-mobile')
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
    await page.getByTestId('peek-mobile').getByTestId('peek-ver-factura').click()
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
})
