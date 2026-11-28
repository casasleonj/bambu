// @tests #859: cambio Recorrido↔Cercanía sin borrar orden, Llevar primero y restablecer.
// Solo CI/test DB. Nunca apunta a la producción real.
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { test, expect, loginAs, goto, resetTestDatabase, appMain } from './fixtures'

const db = new PrismaClient()
const fecha = new Date('2026-11-10T15:00:00Z')

async function generarPedidoEnBarrio(nombreBarrio: string) {
  const barrio = await db.barrio.create({
    data: { nombre: nombreBarrio, nombreNormalizado: nombreBarrio.toLowerCase() },
  })
  const cliente = await db.cliente.create({
    data: { nombre: 'E2E Recorrido ' + randomUUID().slice(0,8), telefono: randomUUID(),
      barrioId: barrio.id, barrio: nombreBarrio },
  })
  const admin = await db.user.findUniqueOrThrow({ where: { username:'admin' } })
  await db.pedido.create({
    data: {
      clienteId: cliente.id, createdById: admin.id, canal: 'DOMICILIO',
      origen: 'PEDIDO', fecha, createdAt: fecha,
      estado: 'PENDIENTE', estadoEntrega: 'PENDIENTE', estadoPago: 'PENDIENTE',
      total: 2300, totalPagado: 0, saldo: 2300,
      items: { create: { producto: 'PACA_AGUA', cantPedido: 1, cantEntrega: 0, precio: 2300, subtotal: 2300 } },
    },
  })
  return barrio.id
}

test.describe('#859 Recorrido temporal por barrios', () => {
  test.skip(process.env.NEXT_PUBLIC_PEDIDOS_V2 !== 'true', 'requiere Hub V2 activo')
  test.setTimeout(120_000)
  test.beforeEach(() => resetTestDatabase())
  test.afterAll(() => db.$disconnect())

  for (const [vista, viewport] of [
    ['escritorio', {width:1280,height:850}],
    ['móvil',{width:390,height:844}],
  ] as const) {
    test(vista + ': Recorrido contrae pedidos y permite mover barrio a posición', async ({page}) => {
      await page.setViewportSize(viewport)
      const centroId = await generarPedidoEnBarrio('Centro')
      const villaId = await generarPedidoEnBarrio('Villa Nueva')
      await loginAs(page,'admin')
      await goto(page,'/pedidos?all=true&agrupar=barrio&pageSize=25')
      const app = appMain(page)
      await expect(app.getByTestId('pedidos-agrupados-barrio')).toBeVisible()
      await app.getByTestId('recorrido-toggle').click()
      const centroToggle = app.getByTestId('grupo-barrio-toggle-b:'+centroId)
      await expect(centroToggle).toHaveAttribute('aria-expanded','false')
      await expect(app.locator('[data-testid^="operacion-row-"]')).toHaveCount(0)
      await centroToggle.click()
      await expect(centroToggle).toHaveAttribute('aria-expanded','true')
      await expect(app.locator('[data-testid^="operacion-row-"]')).toHaveCount(1)
      await centroToggle.click()

      await app.getByTestId('recorrido-barrio-select').selectOption('b:'+villaId)
      await app.getByTestId('recorrido-posicion-global').selectOption('1')
      await expect.poll(() => new URL(page.url()).searchParams.getAll('recorrido')[0]).toBe('b:'+villaId)
      await expect(app.getByTestId('grupo-barrio-toggle-b:'+villaId)).toHaveAttribute('aria-expanded','false')
    })

    test(vista + ': #1052 excluye venta sin cliente de Recorrido y Cercanía antes de paginar', async ({page}) => {
      await page.setViewportSize(viewport)
      const barrio = await db.barrio.create({
        data: { nombre: 'Centro', nombreNormalizado: 'centro' },
      })
      const cliente = await db.cliente.create({
        data: { nombre: 'E2E #1052', telefono: randomUUID(), barrioId: barrio.id, barrio: barrio.nombre },
      })
      const admin = await db.user.findUniqueOrThrow({ where: { username: 'admin' } })
      // Domicilio de Consumidor Final sigue siendo visita válida; una venta en
      // punto CON cliente registrado sigue en la consulta de Recorrido.
      const domicilio = await db.pedido.create({ data: {
        clienteId: 'CONSUMIDOR_FINAL', createdById: admin.id,
        origen: 'PEDIDO', canal: 'DOMICILIO', fecha, createdAt: new Date(fecha.getTime() + 60_000),
        estado: 'PENDIENTE', estadoEntrega: 'PENDIENTE', estadoPago: 'PENDIENTE',
        total: 2300, totalPagado: 0, saldo: 2300,
        items: { create: { producto: 'PACA_AGUA', cantPedido: 1, cantEntrega: 0, precio: 2300, subtotal: 2300 } },
      } })
      const registrado = await db.pedido.create({ data: {
        clienteId: cliente.id, createdById: admin.id,
        origen: 'VENTA_RAPIDA', canal: 'PUNTO', fecha, createdAt: new Date(fecha.getTime() + 61_000),
        estado: 'PENDIENTE', estadoEntrega: 'ENTREGADO', estadoPago: 'PAGADO',
        total: 2300, totalPagado: 2300, saldo: 0,
        items: { create: { producto: 'PACA_AGUA', cantPedido: 1, cantEntrega: 1, precio: 2300, subtotal: 2300 } },
      } })
      for (const [index, origen] of ['VENTA_RAPIDA', 'VENTA_LIBRE'].entries()) {
        await db.pedido.create({ data: {
          clienteId: 'CONSUMIDOR_FINAL', createdById: admin.id,
          origen: origen as 'VENTA_RAPIDA' | 'VENTA_LIBRE', canal: 'PUNTO', fecha,
          createdAt: new Date(fecha.getTime() + (62 + index) * 1000),
          estado: 'PENDIENTE', estadoEntrega: 'ENTREGADO', estadoPago: 'PAGADO',
          total: 2300, totalPagado: 2300, saldo: 0,
          items: { create: { producto: 'PACA_AGUA', cantPedido: 1, cantEntrega: 1, precio: 2300, subtotal: 2300 } },
        } })
      }
      await loginAs(page, 'admin')
      const q = '?all=true&agrupar=barrio&pageSize=1&resumen=1'
      const general = await (await page.request.get('/api/pedidos/consulta' + q)).json()
      const operativo = await (await page.request.get('/api/pedidos/consulta' + q + '&soloGestionesPendientes=true')).json()
      const segunda = await (await page.request.get('/api/pedidos/consulta' + q + '&soloGestionesPendientes=true&page=2')).json()
      expect(general.success).toBe(true)
      expect(operativo.success).toBe(true)
      expect(general.total).toBe(4)
      expect(operativo.total).toBe(2)
      expect(operativo.grupos.map((g: { clave: string }) => g.clave)).not.toContain('venta-anonima')
      expect(new Set([operativo.pedidos[0].id, segunda.pedidos[0].id])).toEqual(
        new Set([domicilio.id, registrado.id]))
      // La contabilidad conserva las cuatro ventas aun si el listado operativo excluye dos.
      expect(operativo.resumen.importe).toEqual(general.resumen.importe)

      await goto(page, '/pedidos?all=true&agrupar=barrio&pageSize=25')
      const app = appMain(page)
      await expect(app.getByTestId('grupo-barrio-venta-anonima')).toBeVisible()
      await app.getByTestId('recorrido-toggle').click()
      await expect(app.getByTestId('scroll-infinito-pedidos')).toContainText('Mostrando 2 de 2 pedidos')
      await expect(app.getByTestId('grupo-barrio-venta-anonima')).toHaveCount(0)
      await app.getByTestId('cercania-toggle').click()
      await expect(app.getByTestId('scroll-infinito-pedidos')).toContainText('Mostrando 2 de 2 pedidos')
      await expect(app.getByTestId('grupo-barrio-venta-anonima')).toHaveCount(0)
      await app.getByTestId('cercania-toggle').click()
      await expect(app.getByTestId('grupo-barrio-venta-anonima')).toBeVisible()
    })

    test(vista + ': scroll infinito en ambos modos sin modificar la página de la URL', async ({page}) => {
      await page.setViewportSize(viewport)
      const barrioId = await generarPedidoEnBarrio('Centro')
      const cliente = await db.cliente.findFirstOrThrow({ where: { barrioId } })
      const admin = await db.user.findUniqueOrThrow({ where: { username: 'admin' } })
      await db.$transaction(Array.from({length: 26}, (_, i) => db.pedido.create({
        data: {
          clienteId: cliente.id, createdById: admin.id, canal: 'DOMICILIO',
          origen: 'PEDIDO', fecha, createdAt: new Date(fecha.getTime() + (i + 1) * 1000),
          estado: 'PENDIENTE', estadoEntrega: 'PENDIENTE', estadoPago: 'PENDIENTE',
          total: 2300, totalPagado: 0, saldo: 2300,
          items: {create: {producto: 'PACA_AGUA', cantPedido: 1,
            cantEntrega: 0, precio: 2300, subtotal: 2300}},
        },
      })))

      await loginAs(page, 'admin')
      await goto(page, '/pedidos?all=true&agrupar=barrio&pageSize=25')
      const app = appMain(page)
      await expect(app.getByRole('navigation', {name:'Páginas de la consulta'})).toBeVisible()

      await app.getByTestId('recorrido-toggle').click()
      await expect(app.getByTestId('scroll-infinito-pedidos')).toBeVisible()
      await expect(app.getByRole('navigation', {name:'Páginas de la consulta'})).toHaveCount(0)
      // Si el IntersectionObserver inició una petición, esperar. Si no,
      // activar el botón accesible cuando realmente esté habilitado.
      const resumenScroll = app.getByTestId('scroll-infinito-pedidos')
      await expect.poll(async () => {
        if ((await resumenScroll.textContent())?.includes('Mostrando 27 de 27 pedidos')) return true
        const boton = app.getByTestId('scroll-infinito-cargar-mas')
        if (await boton.count() && await boton.isEnabled()) await boton.click()
        return false
      }, { timeout: 30_000 }).toBe(true)
      expect(new URL(page.url()).searchParams.get('page')).toBe('1')
      await expect(app.getByTestId('grupo-barrio-toggle-b:' + barrioId)).toHaveAttribute('aria-expanded', 'false')

      await app.getByTestId('cercania-toggle').click()
      await expect(app.getByTestId('scroll-infinito-pedidos')).toBeVisible()
      await expect.poll(async () => {
        if ((await resumenScroll.textContent())?.includes('Mostrando 27 de 27 pedidos')) return true
        const boton = app.getByTestId('scroll-infinito-cargar-mas')
        if (await boton.count() && await boton.isEnabled()) await boton.click()
        return false
      }, { timeout: 30_000 }).toBe(true)
      expect(new URL(page.url()).searchParams.get('page')).toBe('1')
      await expect(app.getByRole('navigation', {name:'Páginas de la consulta'})).toHaveCount(0)

      await app.getByTestId('cercania-toggle').click()
      await expect(app.getByRole('navigation', {name:'Páginas de la consulta'})).toBeVisible()
      await expect(app.getByTestId('scroll-infinito-pedidos')).toHaveCount(0)
    })

    test(vista + ': Llevar primero se conserva al entrar a Cercanía y se restablece', async ({page}) => {
      await page.setViewportSize(viewport)
      const centroId = await generarPedidoEnBarrio('Centro')
      const villaId = await generarPedidoEnBarrio('Villa Nueva')
      await loginAs(page,'admin')
      await goto(page,'/pedidos?all=true&agrupar=barrio&pageSize=25')
      const app = appMain(page)
      await expect(app.getByTestId('pedidos-agrupados-barrio')).toBeVisible()
      await app.getByTestId('recorrido-toggle').click()
      const selector = app.getByTestId('recorrido-barrio-select')
      await expect(selector).toBeVisible()
      await selector.selectOption('b:'+villaId)
      await app.getByTestId('recorrido-priorizar').click()

      await expect.poll(() => new URL(page.url()).searchParams.getAll('recorrido')[0]).toBe('b:'+villaId)
      await expect(app.getByTestId('recorrido-restablecer')).toBeVisible()

      // La consulta GPS es independiente y suspende el orden sin borrarlo.
      await app.getByTestId('cercania-toggle').click()
      await expect(app.getByTestId('cercania-toggle')).toHaveAttribute('aria-pressed','true')
      await expect.poll(() => new URL(page.url()).searchParams.getAll('recorrido').length).toBe(0)
      await app.getByTestId('recorrido-toggle').click()
      await expect(app.getByTestId('recorrido-toggle')).toHaveAttribute('aria-pressed','true')
      await expect.poll(() => new URL(page.url()).searchParams.getAll('recorrido')[0]).toBe('b:'+villaId)

      // Restablecer vuelve al orden aproximado desde la marca en San José;
      // Centro es conocido, Villa Nueva sin centro confirmado queda visible.
      await app.getByTestId('recorrido-restablecer').click()
      await expect.poll(() => new URL(page.url()).searchParams.getAll('recorrido')[0]).toBe('b:'+centroId)
      await expect.poll(() => new URL(page.url()).searchParams.getAll('recorrido')).toContain('b:'+villaId)
    })
  }
})
