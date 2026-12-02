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

    test(vista + ': #1052 gestiones de entrega y cobro, sin ventas finalizadas', async ({page}) => {
      await page.setViewportSize(viewport)
      const barrio = await db.barrio.create({ data: { nombre: 'Centro', nombreNormalizado: 'centro' } })
      const cliente = await db.cliente.create({
        data: { nombre: 'E2E #1052', telefono: randomUUID(), barrioId: barrio.id, barrio: barrio.nombre,
          lat: 10.48, lng: -73.24 },
      })
      const admin = await db.user.findUniqueOrThrow({ where: { username: 'admin' } })
      // Pedido de Consumidor Final a domicilio ≠ venta anónima de mostrador.
      const domicilio = await db.pedido.create({ data: {
        clienteId: 'CONSUMIDOR_FINAL', createdById: admin.id,
        origen: 'PEDIDO', canal: 'DOMICILIO', fecha, createdAt: new Date(fecha.getTime() + 60_000),
        estado: 'PENDIENTE', estadoEntrega: 'PENDIENTE', estadoPago: 'PENDIENTE',
        total: 2300, totalPagado: 0, saldo: 2300,
        items: { create: { producto: 'PACA_AGUA', cantPedido: 1, cantEntrega: 0, precio: 2300, subtotal: 2300 } },
      } })
      // Punto con cliente registrado y deuda: nunca es visita.
      await db.pedido.create({ data: {
        clienteId: cliente.id, createdById: admin.id,
        origen: 'VENTA_RAPIDA', canal: 'PUNTO', fecha, createdAt: new Date(fecha.getTime() + 61_000),
        estado: 'PENDIENTE', estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE',
        total: 2300, totalPagado: 0, saldo: 2300,
        items: { create: { producto: 'PACA_AGUA', cantPedido: 1, cantEntrega: 1, precio: 2300, subtotal: 2300 } },
      } })
      // Equivalentes sintéticos a #1608 y #1648: entrega completa con fiado.
      const fiado1608 = await db.pedido.create({ data: {
        clienteId: cliente.id, createdById: admin.id,
        origen: 'PEDIDO', canal: 'DOMICILIO', fecha, createdAt: new Date(fecha.getTime() + 64_000),
        estado: 'PENDIENTE', estadoEntrega: 'ENTREGADO', estadoPago: 'PARCIAL',
        total: 34500, totalPagado: 27600, saldo: 6900,
        items: { create: { producto: 'PACA_AGUA', cantPedido: 15, cantEntrega: 15, precio: 2300, subtotal: 34500 } },
      } })
      const fiado1648 = await db.pedido.create({ data: {
        clienteId: cliente.id, createdById: admin.id,
        origen: 'PEDIDO', canal: 'DOMICILIO', fecha, createdAt: new Date(fecha.getTime() + 65_000),
        estado: 'PENDIENTE', estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE',
        total: 92000, totalPagado: 0, saldo: 92000,
        items: { create: { producto: 'PACA_AGUA', cantPedido: 40, cantEntrega: 40, precio: 2300, subtotal: 92000 } },
      } })
      // Entregado Y pagado no debe ocupar una parada.
      await db.pedido.create({ data: {
        clienteId: cliente.id, createdById: admin.id,
        origen: 'PEDIDO', canal: 'DOMICILIO', fecha, createdAt: new Date(fecha.getTime() + 66_000),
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
      // Venta libre ocurrida en ruta: aunque el cliente esté identificado
      // y haya saldo, no se planifica como una nueva parada.
      await db.pedido.create({ data: {
        clienteId: cliente.id, createdById: admin.id,
        origen: 'VENTA_LIBRE', canal: 'DOMICILIO', fecha, createdAt: new Date(fecha.getTime() + 67_000),
        estado: 'PENDIENTE', estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE',
        total: 2300, totalPagado: 0, saldo: 2300,
        items: { create: { producto: 'PACA_AGUA', cantPedido: 1, cantEntrega: 1, precio: 2300, subtotal: 2300 } },
      } })
      await loginAs(page, 'admin')
      const q = '?all=true&agrupar=barrio&pageSize=1&resumen=1'
      const general = await (await page.request.get('/api/pedidos/consulta' + q)).json()
      const operativa = q + '&soloGestionesPendientes=true'
      const operativo = await (await page.request.get('/api/pedidos/consulta' + operativa)).json()
      expect(general.success).toBe(true)
      expect(operativo.success).toBe(true)
      expect(general.total).toBe(8)
      expect(operativo.total).toBe(3)
      expect(operativo.grupos.map((g: { clave: string }) => g.clave)).not.toContain('venta-anonima')
      const idsVisibles = new Set<string>()
      for (let n = 1; n <= 3; n++) {
        const resultado = await (await page.request.get('/api/pedidos/consulta' + operativa + '&page=' + n)).json()
        expect(resultado.total).toBe(3)
        expect(resultado.pedidos).toHaveLength(1)
        idsVisibles.add(resultado.pedidos[0].id)
      }
      expect(idsVisibles).toEqual(new Set([domicilio.id, fiado1608.id, fiado1648.id]))
      // El resumen comercial del día no cambia al entrar en Recorrido.
      expect(operativo.resumen.importe).toEqual(general.resumen.importe)

      await goto(page, '/pedidos?all=true&agrupar=barrio&pageSize=25')
      const app = appMain(page)
      await expect(app.getByTestId('grupo-barrio-venta-anonima')).toBeVisible()
      await app.getByTestId('recorrido-toggle').click()
      const resumenScroll = app.getByTestId('scroll-infinito-pedidos')
      await expect(resumenScroll).toContainText('Mostrando 3 de 3 pedidos')
      await expect(app.getByTestId('grupo-barrio-venta-anonima')).toHaveCount(0)
      await app.getByTestId('cercania-toggle').click()
      await expect(resumenScroll).toContainText('Mostrando 3 de 3 pedidos')
      await expect(app.getByTestId('grupo-barrio-venta-anonima')).toHaveCount(0)
      await expect(app.getByTestId('cercania-check-' + fiado1608.id)).toBeVisible()
      await expect(app.getByTestId('cercania-check-' + fiado1648.id)).toBeVisible()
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
  for (const entrada of ['ratón', 'teclado', 'táctil'] as const) {
    test('arrastre real por ' + entrada, async ({ page, browserName }) => {
      test.skip(browserName !== 'chromium', 'CDP táctil disponible en Chromium')
      await page.setViewportSize({ width: 390, height: 844 })
      const centro = await generarPedidoEnBarrio('Centro')
      const villa = await generarPedidoEnBarrio('Villa Nueva')
      await loginAs(page, 'admin')
      await goto(page, '/pedidos?all=true&agrupar=barrio&pageSize=25')
      const app = appMain(page)
      await app.getByTestId('recorrido-toggle').click()
      await app.getByTestId('recorrido-barrio-select').selectOption('b:' + centro)
      await app.getByTestId('recorrido-posicion-global').selectOption('1')
      await expect.poll(() => new URL(page.url()).searchParams.getAll('recorrido')[0]).toBe('b:' + centro)
      const origen = app.getByRole('button', { name: 'Arrastrar barrio Villa Nueva', exact: true })
      const destino = app.getByRole('button', { name: 'Arrastrar barrio Centro', exact: true })
      await origen.scrollIntoViewIfNeeded()
      await expect(destino).toBeVisible()
      if (entrada === 'teclado') {
        // #1022: se comprueba primero que el asa entre en modo arrastre. Si no, se falla de
        // inmediato con un mensaje que dice qué falta, en vez de dejar que el timeout de
        // geometría dé un veredicto engañoso.
        await origen.focus()
        await page.keyboard.press('Space')
        await expect(origen, 'el asa no entra en modo arrastre con Space: el arrastre por teclado no arranca')
          .toHaveAttribute('aria-pressed', 'true')
        // Cada ArrowUp mueve UNA posición (verificado: con 10 pulsaciones el último barrio llegó
        // al primero). Suponer que un solo ArrowUp basta equivale a suponer que los dos barrios
        // del fixture quedan adyacentes, y eso NO se cumple en la base compartida del CI: otras
        // pruebas dejan sus barrios y la distancia entre Centro y Villa Nueva crece (medido con
        // 12 barrios: 11 posiciones, y el caso fallaba de forma reproducible). Mientras estén
        // más lejos, el rojo es azaroso y, en `main`, congela el alias de producción (#1022).
        // Se pulsa hasta que se mueva, con tope igual al número de barrios: al llegar arriba,
        // dnd-kit ignora las pulsaciones restantes, así que el orden no puede pasarse de largo.
        const villaSobreCentro = async () => {
          const a = await origen.boundingBox()
          const d = await destino.boundingBox()
          return !!a && !!d && a.y < d.y
        }
        const maximo = await page.locator('button[aria-label^="Arrastrar barrio"]').count()
        for (let intento = 0; intento < maximo && !(await villaSobreCentro()); intento++) {
          await page.keyboard.press('ArrowUp')
          await page.waitForTimeout(100)
        }
        await expect.poll(villaSobreCentro, { timeout: 10_000 }).toBe(true)
        await page.keyboard.press('Space')
      } else {
        const a = (await origen.boundingBox())!
        const d = (await destino.boundingBox())!
        const x = a.x + a.width / 2, y = a.y + a.height / 2
        const dx = d.x + d.width / 2, dy = d.y + d.height / 2
        if (entrada === 'ratón') {
          await page.mouse.move(x, y)
          await page.mouse.down()
          await page.mouse.move(dx, dy, { steps: 15 })
          await page.mouse.up()
        } else {
          const cdp = await page.context().newCDPSession(page)
          await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
          try {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
            // Superar el umbral contractual de activación de 200 ms.
            await page.waitForTimeout(300)
            for (let i = 1; i <= 15; i++) {
              await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx-x)*i/15, y: y + (dy-y)*i/15 }] })
            }
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
          } finally {
            await cdp.detach()
          }
        }
      }
      await expect.poll(() => new URL(page.url()).searchParams.getAll('recorrido')[0]).toBe('b:' + villa)
      await expect(app.getByTestId('recorrido-posicion-b:' + villa)).toHaveValue('1')
      await expect(app.getByTestId('recorrido-posicion-b:' + centro)).toHaveValue('2')
      await expect(app.getByTestId('grupo-barrio-toggle-b:' + villa)).toHaveAttribute('aria-expanded', 'false')
      await expect(app.getByTestId('grupo-barrio-toggle-b:' + centro)).toHaveAttribute('aria-expanded', 'false')
    })
  }

  test('#1067 conserva barrios durante reordenaciones consecutivas con red lenta', async ({page}) => {
    await page.setViewportSize({width:390,height:844})
    const centro = 'b:' + await generarPedidoEnBarrio('Centro')
    const villa = 'b:' + await generarPedidoEnBarrio('Villa Nueva')
    await loginAs(page,'admin')
    await goto(page,'/pedidos?all=true&agrupar=barrio&pageSize=25')
    const app = appMain(page)
    await app.getByTestId('recorrido-toggle').click()
    const a = app.getByTestId('recorrido-posicion-' + centro)
    const b = app.getByTestId('recorrido-posicion-' + villa)
    await expect(a).toBeVisible()
    await expect(b).toBeVisible()
    await expect(app.getByTestId('grupo-barrio-' + centro).getByTestId('recorrido-posicion-' + centro)).toBeVisible()
    await expect(app.getByRole('button',{name:/^(Subir|Bajar) /})).toHaveCount(0)
    await app.getByTestId('grupo-barrio-toggle-' + centro).click()
    await page.route('**/api/pedidos/consulta?**', async route => {
      await new Promise(resolve => setTimeout(resolve, 1800))
      await route.continue().catch(() => {})
    })
    const primero = (await a.inputValue()) === '1' ? b : a
    const segundo = primero === a ? b : a
    await primero.selectOption('1')
    await expect(primero).toHaveValue('1',{timeout:1000})
    await expect(segundo).toBeVisible({timeout:1000})
    await segundo.selectOption('1')
    await expect(segundo).toHaveValue('1',{timeout:1000})
    await expect(primero).toBeVisible()
    await expect(app.getByTestId('grupo-barrio-toggle-' + centro)).toHaveAttribute('aria-expanded','true')
    await expect(app.getByTestId('scroll-infinito-pedidos')).toContainText('Mostrando 2 de 2 pedidos')
    await page.waitForTimeout(2200)
    await expect(segundo).toHaveValue('1')
    await expect(primero).toHaveValue('2')
  })

})
