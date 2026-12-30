// @tests Fase 7 (Reconciliation) — wizard forzado de cierre de embarque.
//
// Cubre lo que los unit tests de wizard-gating.ts NO pueden: la navegación
// real por pasos, el "Siguiente" deshabilitado, el gate del preview y su
// degradación best-effort cuando la red falla.
import type { Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { test, expect, loginAs, apiPost, createTrabajador, createCliente, createNegocio, BASE, usarStockSintetico, appMain } from './fixtures'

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
async function seedEmbarqueEnRuta(page: Page, cargadas = 3, pedidoCantidad = 3, tienda?: string) {
  const c = await createCliente(page)
  const clienteId = c.cliente?.id || c.data?.id
  const t = await createTrabajador(page)
  const trabajadorId = t.trabajador?.id || t.data?.id
  expect(clienteId, 'cliente creado').toBeTruthy()
  expect(trabajadorId, 'trabajador creado').toBeTruthy()
  const negocioId = tienda ? (await createNegocio(page, { clienteId, nombre: tienda })).negocio?.id : undefined
  if (tienda) expect(negocioId, 'negocio creado').toBeTruthy()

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
    clienteId, ...(negocioId ? { negocioId } : {}), canal: 'DOMICILIO', ventaRapida: false,
    items: [{ producto: 'PACA_AGUA', cantidad: pedidoCantidad }],
  })
  const pData = await pRes.json()
  const pedidoId = pData.pedido?.id || pData.data?.id
  expect(pedidoId, 'pedido creado').toBeTruthy()

  const asignacion = await apiPost(page, `/api/pedidos/${pedidoId}/enviar`, { embarqueId })
  expect(asignacion.status(), await asignacion.text()).toBe(201)
  const despacho = await apiPost(page, `/api/embarques/${embarqueId}/enviar`, {})
  expect(despacho.ok(), await despacho.text()).toBe(true)
  return { embarqueId, pedidoId, negocioId }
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
    // Pulsaciones reales: el cero inicial se puede borrar sin que reaparezca
    // inmediatamente y el nuevo número no conserva un cero delante.
    await entrega.focus()
    await entrega.press('Control+a')
    await entrega.press('Backspace')
    await expect(entrega).toHaveValue('')
    await entrega.pressSequentially('3')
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
    await page.getByTestId('wizard-step-0').click()
    await page.setViewportSize({width:1280,height:850})
    await entrega.focus()
    await expect(entrega).toBeFocused()
    await siguiente.scrollIntoViewIfNeeded()
    const boton=await siguiente.boundingBox()
    expect(boton).not.toBeNull()
    await page.mouse.click(boton!.x+boton!.width/2,boton!.y+boton!.height/2)
    await expect(page.getByTestId('wizard-step-1')).toHaveAttribute('aria-current','step')
    await page.setViewportSize({ width: 390, height: 844 })
    await siguiente.click() // gastos
    await siguiente.click() // conciliación
    await expect(page.getByTestId('conciliacion-productos').getByTestId('conciliacion-fila-PACA_AGUA')).toBeVisible()
    await expect(page.getByTestId('confirmar-cierre')).toBeVisible()
    await expect(page.getByTestId('wizard-step-3')).toHaveAttribute('aria-current','step')
    // No se confirma el cierre: prueba visual de navegación y controles.
  })

  test('El cliente pidió más: 2 originales +1 adicional, precio/stock, cobros y factura separados; sin libres se bloquea', async ({ page }) => {
    test.skip(process.env.NEXT_PUBLIC_CIERRE_V2 !== 'true', 'requiere Cierre V2')
    test.setTimeout(150000)
    const db = new PrismaClient()
    try {
      await page.setViewportSize({ width: 390, height: 844 })
      await cierreLogin(page)
      const x = await seedEmbarqueEnRuta(page, 3, 2, 'Tienda QA adicional')
      const original = await db.pedido.findUniqueOrThrow({ where: { id:x.pedidoId }, select:{id:true,clienteId:true,negocioId:true,total:true,cPacaAguaPed:true} })
      const factura = () => db.factura.findUniqueOrThrow({where:{pedidoId:x.pedidoId},select:{id:true,numero:true,total:true,negocioId:true}})
      const antesFactura=await factura()
      const antesTotal=Number(original.total)
      expect(original.negocioId).toBe(x.negocioId)
      await page.goto(`${BASE}/embarques/${x.embarqueId}/cerrar`, { waitUntil:'domcontentloaded' })
      const card = page.getByTestId(/^cuadre-v2-/)
      const entrega = card.getByLabel('Entrega ahora Paca de agua')
      await expect(entrega).toHaveValue('0')
      await entrega.focus()
      await entrega.press('Control+a')
      await entrega.press('Backspace')
      await expect(entrega).toHaveValue('')
      await entrega.pressSequentially('3')
      await expect(entrega).toHaveValue('2') // jamás se reescribe el pedido
      const dinero = card.getByTestId('panel-dinero')
      async function anotar(panel: typeof dinero, monto:number) {
        await panel.getByRole('button',{name:/Efectivo/i}).click()
        await panel.getByLabel('Monto cobrado').fill(String(monto))
        await panel.getByLabel('Monto cobrado').press('Enter')
      }
      await anotar(dinero,antesTotal)
      const consulta = (cantidad:number) => page.waitForResponse(r => {
        if (!r.url().endsWith('/api/pedidos/'+x.pedidoId+'/extra-ruta/preview') || r.request().method()!=='POST') return false
        return r.request().postDataJSON()?.items?.some((i:{producto:string;cantidad:number})=>i.producto==='PACA_AGUA'&&i.cantidad===cantidad)
      })
      const cotizacion=consulta(1)
      await card.getByTestId('cuadre-pedir-mas-PACA_AGUA').click()
      const adicional=card.getByTestId(/^adicional-cierre-/)
      const precio=await cotizacion
      expect(precio.status(),await precio.text()).toBe(200)
      const datos=await precio.json()
      expect(datos).toMatchObject({libre:true,negocioId:x.negocioId,disponible:{PACA_AGUA:1}})
      const precioAdicional=Number(datos.total)
      expect(precioAdicional).toBeGreaterThan(0)
      await expect(adicional.getByTestId('adicional-unidades-PACA_AGUA')).toContainText('2 del pedido + 1 adicional = 3 unidades')
      await expect(adicional.getByTestId('adicional-libre-PACA_AGUA')).toContainText('Disponible antes del adicional: 1')
      await anotar(adicional,precioAdicional)
      const cant=adicional.getByLabel('Cantidad adicional PACA_AGUA')
      // Una corrección del borrador conserva el importe anotado, pero invalida
      // el precio/stock anterior; el servidor decide que 2 libres no caben.
      const insuficiente=consulta(2)
      await cant.focus(); await cant.press('Control+a'); await cant.press('Backspace')
      await expect(cant).toHaveValue('')
      await expect(adicional.getByRole('button',{name:'Quitar pago EFECTIVO'})).toBeVisible()
      await cant.pressSequentially('2')
      expect((await (await insuficiente).json()).libre).toBe(false)
      await expect(adicional.getByRole('alert')).toContainText('No hay mercancía libre suficiente')
      await expect(page.getByTestId('siguiente-paso')).toBeDisabled()
      await expect(adicional.getByText('Saldo pendiente del adicional')).toHaveCount(0)
      const restaurada=consulta(1)
      await cant.focus(); await cant.press('Control+a'); await cant.press('Backspace')
      await cant.pressSequentially('1')
      expect((await (await restaurada).json()).libre).toBe(true)
      await expect(adicional.getByRole('button',{name:'Editar importe EFECTIVO'})).toBeVisible()
      await expect(dinero.getByRole('button',{name:'Editar importe EFECTIVO'})).toBeVisible()
      await expect(page.getByTestId('siguiente-paso')).toBeEnabled()
      // Borrador, no venta/factura nueva hasta confirmar.
      expect(await db.pedido.count({where:{pedidoOrigenId:x.pedidoId}})).toBe(0)
      expect(await factura()).toEqual(antesFactura)
      await page.getByTestId('siguiente-paso').click()
      await expect(page.getByTestId('resumen-adicional-cierre')).toContainText('Tienda QA adicional')
      await page.getByTestId('wizard-step-0').click()
      await expect(card.getByTestId('adicional-unidades-PACA_AGUA')).toContainText('2 del pedido + 1 adicional = 3 unidades')
      await expect(card.getByTestId(/^adicional-cierre-/).getByRole('button',{name:'Editar importe EFECTIVO'})).toBeVisible()
      for(let i=0;i<3;i++) await page.getByTestId('siguiente-paso').click()
      const efectivo=page.locator('#dinero-entregado')
      await expect(efectivo).toHaveValue('')
      await expect(page.getByTestId('confirmar-cierre')).toBeDisabled()
      await efectivo.fill(String(antesTotal+precioAdicional))
      await efectivo.press('Control+a'); await efectivo.press('Backspace')
      await expect(efectivo).toHaveValue('')
      await expect(page.getByTestId('confirmar-cierre')).toBeDisabled()
      await efectivo.fill(String(antesTotal+precioAdicional))
      await expect(page.getByTestId('confirmar-cierre')).toBeEnabled({timeout:15000})
      await page.getByTestId('confirmar-cierre').click()
      await page.getByTestId('confirm-modal').getByRole('button',{name:/Confirmar|Cerrando/}).click()
      await page.waitForURL(/\/embarques(\?|$)/,{timeout:20000})
      expect(await factura()).toEqual(antesFactura)
      const originalDespues=await db.pedido.findUniqueOrThrow({where:{id:x.pedidoId}})
      expect(originalDespues).toMatchObject({cPacaAguaPed:2,cPacaAguaEnt:2,negocioId:x.negocioId,total:original.total})
      const extras=await db.pedido.findMany({where:{pedidoOrigenId:x.pedidoId},include:{factura:true,pagos:true}})
      expect(extras).toHaveLength(1)
      expect(extras[0]).toMatchObject({clienteId:original.clienteId,negocioId:x.negocioId,cPacaAguaPed:1,cPacaAguaEnt:1})
      expect(Number(extras[0].total)).toBe(precioAdicional)
      expect(extras[0].factura?.negocioId).toBe(x.negocioId)
      expect(extras[0].pagos.map(p=>Number(p.monto))).toEqual([precioAdicional])
      expect(await db.pago.count({where:{pedidoId:x.pedidoId}})).toBe(1)

      // Segundo cliente: exactamente 2 cargadas y 2 asignadas; no hay extra.
      const y = await seedEmbarqueEnRuta(page,2,2)
      await page.goto(`${BASE}/embarques/${y.embarqueId}/cerrar`,{waitUntil:'domcontentloaded'})
      await page.getByLabel('Entrega ahora Paca de agua').fill('2')
      await page.getByTestId('cuadre-pedir-mas-PACA_AGUA').click()
      await expect(page.getByRole('alert').filter({hasText:'No hay mercancía libre suficiente'})).toContainText('0 disponibles')
      await expect(page.getByTestId('siguiente-paso')).toBeDisabled()
      expect(await db.pedido.count({where:{pedidoOrigenId:y.pedidoId}})).toBe(0)
    } finally { await db.$disconnect() }
  })

  test('15/15 ya registrados desde Pedidos: oculta cero editable y conserva datos al abrir', async ({page}) => {
    test.skip(process.env.NEXT_PUBLIC_CIERRE_V2 !== 'true', 'requiere Cierre V2')
    const db = new PrismaClient()
    try {
      await cierreLogin(page)
      const {embarqueId,pedidoId} = await seedEmbarqueEnRuta(page,16,15)
      const antes = await db.pedido.findUniqueOrThrow({where:{id:pedidoId}})
      // Administración registra la entrega desde la API de Pedidos. La
      // prueba acredita explícitamente el origen físico/dinero, no infiere
      // una salida de vehículo a partir del estado comercial.
      const entrega = await apiPost(page,`/api/pedidos/${pedidoId}/entrega`,{
        itemsEntregados:[{producto:'PACA_AGUA',cantidad:15}],
        pagos:[{metodo:'EFECTIVO',monto:Number(antes.total)}],
        embarqueId,embarqueEntregaId:embarqueId,offlineId:randomUUID(),
      })
      expect(entrega.ok(),await entrega.text()).toBe(true)
      const registrado = await db.pedido.findUniqueOrThrow({where:{id:pedidoId},include:{pagos:true}})
      expect(registrado.cPacaAguaEnt).toBe(15)
      expect(Number(registrado.saldo)).toBe(0)
      expect(registrado.estadoEntrega).toBe('ENTREGADO')
      for(const width of [1280,390]) {
        await page.setViewportSize({width,height:844})
        await page.goto(`${BASE}/embarques/${embarqueId}/cerrar`,{waitUntil:'domcontentloaded'})
        const card=page.getByTestId(`cuadre-v2-${registrado.numero}`)
        await expect(card.getByTestId('linea-entregada-PACA_AGUA')).toContainText('Entregado 15 de 15')
        await expect(card.getByTestId('linea-entregada-PACA_AGUA')).toContainText('Sin unidades por registrar')
        await expect(card.getByLabel('Entrega ahora Paca de agua')).toHaveCount(0)
        await expect(card.getByTestId('estado-derivado')).toHaveText('Entrega completa')
        await expect(card.getByTestId('estado-pago-cuadre')).toHaveText('Pago registrado')
        await expect(card.getByTestId('cuadre-pedir-mas-PACA_AGUA')).toBeVisible()
      }
      const despues = await db.pedido.findUniqueOrThrow({where:{id:pedidoId},include:{pagos:true}})
      expect(despues).toEqual(registrado)
    } finally { await db.$disconnect() }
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

  test('evidencia contradictoria conocida bloquea confirmar aun si luego falla preview; lectura válida permite recuperar', async({page})=>{
    await cierreLogin(page)
    const {embarqueId}=await seedEmbarqueEnRuta(page)
    const url='**/api/embarques/'+embarqueId+'/cerrar/recibido'
    const motivo='Las entregas y el acumulado de este embarque no coinciden. Revisa su historial.'
    await page.route(url,route=>route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({success:false,error:{code:'ENTREGA_MISION_SIN_EVIDENCIA',message:motivo}})}))
    await page.route('**/api/embarques/*/cerrar/preview',route=>route.fulfill({status:503,contentType:'application/json',body:'{"success":false}'}))
    await page.goto(BASE+'/embarques/'+embarqueId+'/cerrar',{waitUntil:'domcontentloaded'})
    await page.getByLabel('Entrega ahora Paca de agua').fill('3')
    for(let i=0;i<3;i++)await page.getByTestId('siguiente-paso').click()
    await expect(page.getByTestId('cuadre-ruta-error')).toContainText(motivo)
    await expect(page.getByTestId('confirmar-cierre')).toBeDisabled()
    // Ni una nueva pérdida de red ni un error 503 borra el 409 conocido.
    await page.unroute(url)
    await page.route(url,route=>route.abort('failed'))
    await page.getByTestId('cuadre-ruta-error').getByRole('button',{name:'Reintentar'}).click()
    await expect(page.getByTestId('cuadre-ruta-error')).toContainText(motivo)
    await expect(page.getByTestId('confirmar-cierre')).toBeDisabled()
    // El servidor de laboratorio tiene datos consistentes. Una lectura real
    // exitosa después del conflicto simulado permite regresar a D7.
    await page.unroute(url)
    const recuperado=page.waitForResponse(r=>r.url().endsWith('/cerrar/recibido')&&r.ok())
    await page.getByTestId('cuadre-ruta-error').getByRole('button',{name:'Reintentar'}).click()
    await recuperado
    await expect(page.getByTestId('cuadre-ruta-error')).toHaveCount(0)
    await expect(page.getByTestId('wizard-advertencia')).toBeVisible({timeout:15000})
    await expect(page.getByTestId('confirmar-cierre')).toBeEnabled()
  })

})
