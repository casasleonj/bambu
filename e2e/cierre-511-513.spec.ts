// @tests #511 #513 — pantalla → API → snapshot y columnas de PostgreSQL.
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import type { Page, TestInfo } from '@playwright/test'
import { test, expect, goto, loginAs, resetTestDatabase, llenarConteosReporte } from './fixtures'

const prisma = new PrismaClient()
const fecha = '2001-01-07'
const instante = new Date(`${fecha}T12:00:00-05:00`)

async function capturar(page: Page, info: TestInfo, nombre: string) {
  await info.attach(nombre, { body: await page.screenshot({ fullPage: nombre !== 'confirmacion' }), contentType: 'image/png' })
}

test.describe('Cierre diario: identidad y recuperación #511/#513', () => {
  test.describe.configure({ mode: 'serial' })
  test.beforeEach(() => { resetTestDatabase() })
  test.afterAll(async () => { await prisma.$disconnect() })
  test.afterEach(async ({}, info) => {
    console.info('CIERRE_511_513_E2E', JSON.stringify({ project: info.project.name, title: info.title, status: info.status, expectedStatus: info.expectedStatus }))
  })

  async function preparar(legado = false) {
    // #666: el efectivo inicial ya no se escribe en la sección 2; viene de la base de caja del día (Config BASE_DIA_<fecha>)
    await prisma.config.upsert({ where: { clave: `BASE_DIA_${fecha}` }, update: { valor: '10000' }, create: { clave: `BASE_DIA_${fecha}`, valor: '10000' } })
    const cliente = await prisma.cliente.create({ data: { nombre: 'Cliente sintético cierre', telefono: randomUUID(), direccion: 'Prueba' } })
    const pedido = await prisma.pedido.create({ data: {
      clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', fecha: instante,
      estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO', estadoPago: 'PARCIAL',
      total: 20000, totalPagado: 10000, saldo: 10000, entregadoAt: instante,
      // #885: «Entregado hoy» valora lo que salió por sus líneas (como el Dashboard); un pedido sin líneas
      // no existe en producción (0 en 60 días al 14-dic) y no tiene qué valorar.
      items: { create: { producto: 'PACA_AGUA', cantPedido: 10, cantEntrega: 10, precio: 2000, subtotal: 20000 } },
    } })
    const factura = await prisma.factura.create({ data: {
      numero: `FAC-${randomUUID()}`, pedidoId: pedido.id, clienteId: cliente.id,
      subtotal: 20000, total: 20000, montoPagado: 10000, saldo: 10000, fecha: instante,
    } })
    // #1142: un EFECTIVO nace CONFIRMADO (ADR-PAGO-REPORTADO-CONFIRMADO-001). Sin
    // fijarlo, el default REPORTADO del schema lo cuenta como «sin verificar» y el
    // fixture deja de representar un cobro real.
    const pago = await prisma.pago.create({ data: { pedidoId: pedido.id, metodo: 'EFECTIVO', monto: 5000, createdAt: instante, confirmacion: 'CONFIRMADO' } })
    const abono = { facturaId: factura.id, pedidoId: pedido.id, clienteId: cliente.id, monto: 5000, metodoPago: 'EFECTIVO', fecha: instante, createdAt: instante }
    await prisma.abono.create({ data: { ...abono, numero: 'AB-INDEPENDIENTE', origenCobro: legado ? null : 'INDEPENDIENTE' } })
    await prisma.abono.create({ data: { ...abono, numero: 'AB-ESPEJO', origenCobro: 'ESPEJO_PAGO', pagoOrigenId: pago.id } })
    // Un anulado queda con total, saldo y pagado en 0 (#512); la base lo exige con chk_pedido_saldo_calc (#715).
    const anulado = await prisma.pedido.create({ data: {
      clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', fecha: instante,
      estado: 'ANULADO', estadoEntrega: 'ANULADO', estadoPago: 'ANULADO', total: 0, saldo: 0,
    } })
    await prisma.notaCredito.create({ data: { numero: `NC-${randomUUID()}`, pedidoId: anulado.id, monto: 5000, motivo: 'Prueba sintética', fecha: instante } })
  }

  test('revisa, confirma una vez, conserva el resultado y permite imprimirlo', async ({ page }, testInfo) => {
    await preparar()
    await loginAs(page, 'admin')
    await goto(page, `/cierre?fecha=${fecha}`)
    await expect(page.getByTestId('cierre-kpi-ventas')).toContainText('20.000')
    // #1142: los dos $5.000 SÍ son dinero verificado — el pago en efectivo y el abono
    // de cartera en efectivo. Siguen sumando 10.000 aquí; lo que cambió es que un pago
    // REPORTADO ya no se suma. Con el fixture fiel a la app no hay nada por confirmar.
    await expect(page.getByTestId('cierre-kpi-cobros')).toContainText('10.000')
    await expect(page.getByTestId('cierre-kpi-por-confirmar')).toHaveCount(0)
    await expect(page.getByTestId('cierre-efectivo-esperado')).toContainText('Empezó con $ 10.000')
    await expect(page.getByLabel('Efectivo con el que empezó el día', { exact: true })).toHaveCount(0) // #666: un solo lugar
    // #644: el campo manual «Salarios» ya no existe
    await expect(page.getByLabel('Salarios', { exact: true })).toHaveCount(0)
    // #646: la respuesta es el efectivo que debe haber (10.000 + 5.000 de pago + 5.000 de abono); el «neto» ya no se muestra
    await expect(page.getByTestId('efectivo-debe-haber')).toContainText('20.000')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await capturar(page, testInfo, 'revision')

    await page.getByRole('button', { name: 'Contar Efectivo Físico' }).click()
    await page.getByRole('button', { name: 'Sumar 1 a $10.000', exact: true }).click()
    // #624: la moneda de $1.000 se cuenta y suma al total físico (10.000 + 3 × 1.000 = 13.000)
    for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Sumar 1 a $1.000', exact: true }).click()
    await expect(page.getByText(/^\$3[.,]000$/)).toBeVisible() // el separador depende del idioma del navegador
    await page.getByRole('button', { name: /Terminar conteo/ }).click()
    // #1183: sin los tres conteos del Reporte Jefes no se puede cerrar; 0 es un valor válido.
    await expect(page.getByRole('button', { name: 'Cerrar Día', exact: true })).toBeDisabled()
    await llenarConteosReporte(page, { tubularesAgua: '0', tubularesHielo: '2', reempaquesAgua: '5' })
    await page.getByRole('button', { name: 'Cerrar Día', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Confirmar cierre del día' })
    await expect(dialog.getByRole('button', { name: 'Confirmar cierre', exact: true })).toBeDisabled()
    // #601: se confirma el conteo del efectivo contra el efectivo que debe haber (base 10.000 + Pago 5.000
    // + abono 5.000 = 20.000); se contaron 13.000 (un billete de 10.000 y 3 monedas de 1.000), así que faltan 7.000.
    await expect(dialog.getByText(/Después de cerrar no podrás cambiar/)).toBeVisible()
    await expect(dialog.locator('dl > div').filter({ hasText: 'Efectivo que debe haber' })).toContainText('20.000')
    await expect(dialog.locator('dl > div').filter({ hasText: 'Efectivo contado' })).toContainText('13.000')
    await expect(dialog.locator('dl > div').filter({ hasText: 'Diferencia' })).toContainText(/Falta\s*\$\s*7\.000/)
    // El backdrop debe interceptar también la barra fija inferior, sin dejar
    // controles de la página por encima de una confirmación financiera.
    const cobertura = await page.evaluate(() => {
      const overlay = document.querySelector('[role="dialog"]')
      const hit = document.elementFromPoint(5, innerHeight - 5)
      return {
        intercepta: !!hit?.closest('[role="dialog"]'),
        hit: hit?.outerHTML.slice(0, 350),
        viewport: { width: innerWidth, height: innerHeight },
        overlay: overlay ? { clase: overlay.className, rect: overlay.getBoundingClientRect().toJSON(), z: getComputedStyle(overlay).zIndex } : null,
      }
    })
    expect(cobertura).toEqual(expect.objectContaining({ intercepta: true }))
    await capturar(page, testInfo, 'confirmacion')
    await dialog.getByRole('checkbox').check()
    const respuesta = page.waitForResponse(r => r.url().endsWith('/api/cierre') && r.request().method() === 'POST')
    await dialog.getByRole('button', { name: 'Confirmar cierre', exact: true }).click()
    expect((await respuesta).status()).toBe(201)
    // #1183: tras cerrar se muestra el Reporte Jefes del corte guardado; «Volver a Caja» lleva a la consulta.
    await expect(page.getByTestId('reporte-recien-cerrado')).toBeVisible()
    const reporte = page.getByTestId('reporte-jefes')
    await expect(reporte).toContainText('FALTANTE POR CONCILIAR $7.000')
    await expect(page.getByTestId('reporte-seccion-03')).toContainText('Reempaques de agua')
    await expect(page.getByRole('button', { name: /Dashboard/ })).toHaveCount(0)
    await capturar(page, testInfo, 'reporte-jefes')
    await page.getByTestId('reporte-volver-caja').click()
    await expect(page.getByRole('heading', { name: 'Día cerrado', exact: true })).toBeVisible()

    const guardado = await prisma.cierreDia.findUniqueOrThrow({ where: { fecha: new Date(`${fecha}T00:00:00-05:00`) } })
    expect(Number(guardado.totalVentas)).toBe(20000)
    expect(Number(guardado.netoCaja)).toBe(20000)
    expect(guardado.reporte).toMatchObject({ _version: '2.3', cobroVentasHoy: 5000, cobroCartera: 5000, salarios: 0, totalContado: 13000, netoCaja: 20000, efectivoEsperado: 20000, diferenciaArqueo: -7000, arqueo: { 10000: 1, 1000: 3 } })
    await page.reload()
    // #1142: los dos $5.000 SÍ son dinero verificado — el pago en efectivo y el abono
    // de cartera en efectivo. Siguen sumando 10.000 aquí; lo que cambió es que un pago
    // REPORTADO ya no se suma. Con el fixture fiel a la app no hay nada por confirmar.
    await expect(page.getByTestId('cierre-kpi-cobros')).toContainText('10.000')
    await expect(page.getByTestId('cierre-kpi-por-confirmar')).toHaveCount(0)
    await capturar(page, testInfo, 'registrado')
    expect(await prisma.cierreDia.count()).toBe(1)
    await goto(page, `/cierre/reporte?fecha=${fecha}`)
    await expect(page.getByRole('button', { name: 'Imprimir / Guardar como PDF' })).toBeVisible()
    await expect(page.getByRole('row').filter({ hasText: 'Dinero cobrado hoy' })).toContainText('10.000')
  })

  test('legado sin evidencia muestra referencias y bloquea solo la fecha afectada', async ({ page }, testInfo) => {
    await preparar(true)
    await loginAs(page, 'admin')
    await goto(page, `/cierre?fecha=${fecha}`)
    await expect(page.getByText('AB-INDEPENDIENTE', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Confirmar cierre' })).toBeDisabled()
    await expect(page.getByTestId('cierre-kpi-neto')).toHaveCount(0)
    await capturar(page, testInfo, 'conciliacion')
    await page.getByLabel('Fecha del cierre').fill('2001-01-08')
    await expect(page.getByTestId('cierre-kpi-cobros')).toBeVisible()
    expect(await prisma.cierreDia.count()).toBe(0)
    expect((await prisma.abono.findFirstOrThrow({ where: { numero: 'AB-INDEPENDIENTE' } })).origenCobro).toBeNull()
  })

  test('un error HTTP no se presenta como un cierre con importes cero', async ({ page }, testInfo) => {
    await loginAs(page, 'admin')
    await page.route('**/api/cierre?*', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Fallo sintético de consulta' } }) }))
    await goto(page, `/cierre?fecha=${fecha}`)
    await expect(page.getByRole('button', { name: 'Reintentar' })).toBeVisible()
    await expect(page.getByTestId('cierre-kpi-neto')).toHaveCount(0)
    await capturar(page, testInfo, 'error')
    await page.unroute('**/api/cierre?*')
    await page.getByRole('button', { name: 'Reintentar' }).click()
    await expect(page.getByTestId('cierre-kpi-cobros')).toBeVisible()
  })
})
