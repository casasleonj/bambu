// #1362: prueba de entrada real (proxy + handler + SSR), datos sintéticos.
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { test, expect, BASE, loginAs, goto, apiPost, createCliente, createTrabajador, createEmbarque, login, usarStockSintetico } from './fixtures'
const db = new PrismaClient()

test.describe('Aislamiento de dos repartidores #1362', () => {
  usarStockSintetico()
  test.afterAll(async () => { await db.$disconnect() })
  test('repartidores A/B solo ven misión propia; oficina conserva ambas', async ({ page }) => {
    test.setTimeout(120000)
    await loginAs(page, 'admin')
    const seed = await db.user.findUniqueOrThrow({ where: { username: 'repartidor' } })
    const crear = async (etiqueta: string) => {
      const trabajador = (await createTrabajador(page, { nombre: 'QA 1362 ' + etiqueta + randomUUID(), rol: 'REPARTIDOR', usaMoto: true })).trabajador
      const username = 'qa-1362-' + randomUUID()
      const usuario = await db.user.create({ data: { username, password: seed.password, nombre: 'QA 1362 ' + etiqueta, rol: 'REPARTIDOR' } })
      await db.trabajador.update({ where: { id: trabajador.id }, data: { userId: usuario.id } })
      const nombreCliente = 'QA 1362 cliente ' + etiqueta + ' ' + randomUUID()
      const cliente = (await createCliente(page,{nombre:nombreCliente})).cliente
      const pedidoRes = await apiPost(page, '/api/pedidos', {
        clienteId: cliente.id, canal: 'DOMICILIO', ventaRapida: false,
        items: [{ producto: 'PACA_AGUA', cantidad: 2 }],
        pagos: [],
      })
      expect(pedidoRes.status()).toBe(201)
      const p = (await pedidoRes.json()).pedido
      const embarque = (await createEmbarque(page, trabajador.id, 2)).embarque
      expect((await apiPost(page, '/api/pedidos/' + p.id + '/enviar', { embarqueId: embarque.id })).status()).toBe(201)
      return { username, pedidoId: p.id, embarqueId: embarque.id, clienteId: cliente.id, trabajadorId: trabajador.id, nombreCliente }
    }
    const a = await crear('A')
    const b = await crear('B')
    for (const [mi, ajeno] of [[a,b],[b,a]]) {
      const ctx = await page.context().browser()!.newContext({ viewport: mi === a ? {width:1280,height:800} : {width:390,height:844} })
      try {
        const driver = await ctx.newPage()
        await login(driver, mi.username, 'rep123')
        const request = driver.request
        const ids = (await (await request.get(BASE + '/api/embarques?all=true')).json()).embarques.map((e: { id:string }) => e.id)
        expect(ids).toContain(mi.embarqueId)
        expect(ids).not.toContain(ajeno.embarqueId)
        const own = await request.get(BASE + '/api/embarques/' + mi.embarqueId + '?full=true')
        expect(own.status()).toBe(200)
        const detail = await own.json()
        expect(detail.embarque.pedidos.map((p: {id:string})=>p.id)).toContain(mi.pedidoId)
        const serialized = JSON.stringify(detail)
        for (const forbidden of [ajeno.pedidoId, ajeno.clienteId, ajeno.trabajadorId, 'stockSnapshot', 'salarioBase', 'password']) expect(serialized).not.toContain(forbidden)
        for (const path of [
          '/api/pedidos','/api/rutas','/api/embarques?stock=true','/api/embarques/stats',
          '/api/pedidos/' + ajeno.pedidoId,
          '/api/pedidos/' + ajeno.pedidoId + '/entrega/deudas',
          '/api/embarques/' + ajeno.embarqueId + '?full=true',
          '/api/embarques/' + ajeno.embarqueId + '/botellones',
          '/api/embarques/' + ajeno.embarqueId + '/optimizar-orden',
        ]) expect((await request.get(BASE + path)).status(), path).toBe(403)
        await goto(driver, '/repartidor')
        await expect(driver.getByText(mi.nombreCliente,{exact:true})).toBeVisible()
        await expect(driver.getByText(ajeno.nombreCliente,{exact:true})).toHaveCount(0)
        await expect(driver.getByTestId('btn-venta-libre')).toBeDisabled()
        const denegado=await apiPost(driver,'/api/embarques/'+mi.embarqueId+'/cerrar',{})
        expect(denegado.status()).toBe(403)
        expect((await denegado.json()).error.code).toBe('RUTA_NO_PERMITIDA_ROL')
        const envio=await apiPost(page,'/api/embarques/'+mi.embarqueId+'/enviar',{})
        expect(envio.ok(),await envio.text()).toBe(true)
        await goto(driver,'/repartidor')
        await expect(driver.getByTestId('estado-viaje-activo')).toHaveText('EN RUTA')
        await expect(driver.getByText(mi.nombreCliente,{exact:true})).toBeVisible()
        await expect(driver.getByTestId('btn-venta-libre')).toBeEnabled()
        await goto(driver, '/pedidos')
        expect(new URL(driver.url()).pathname).not.toBe('/pedidos')
      } finally { await ctx.close() }
    }
    for (const e of [a,b]) expect((await page.request.get(BASE + '/api/embarques/' + e.embarqueId + '?full=true')).status()).toBe(200)
  })
})
