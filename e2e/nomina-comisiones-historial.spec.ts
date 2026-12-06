// @tests #1010 F3 — interfaz real de solo lectura, escritorio y móvil; fixtures sintéticos.
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { test, expect, loginAs, goto, resetDatabase, createPedido } from './fixtures'
import { construirEvidenciaComision } from '../src/lib/comision-evidencia'
import { startOfDayBogota, todayStringBogota } from '../src/lib/dates'

const db = new PrismaClient()
const hoy = todayStringBogota()
const dia = (offset: number) => new Date(+startOfDayBogota(hoy) + offset * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
const trabajo = dia(-3), pago1 = dia(-2), pago2 = dia(-1)

for (const dispositivo of [{ nombre: 'escritorio', ancho: 1280, alto: 900 }, { nombre: 'móvil', ancho: 390, alto: 844 }]) {
  test.describe(`#1010 F3 ${dispositivo.nombre}`, () => {
    test.describe.configure({ mode: 'serial' })
    test.use({ viewport: { width: dispositivo.ancho, height: dispositivo.alto }, serviceWorkers: 'allow', storageState: { cookies: [], origins: [] } })
    test.beforeAll(() => resetDatabase())
    test.afterAll(async () => { await db.$disconnect() })

    test('pagos únicos, evidencia separada, filtro parcial, enlaces y recarga sin escrituras financieras', async ({ page }) => {
      const erroresNavegador: string[] = []
      page.on('pageerror', e => erroresNavegador.push(e.message))
      await loginAs(page, 'admin')
      const admin = await db.user.findUniqueOrThrow({ where: { username: 'admin' } })
      const t = await db.trabajador.create({ data: { nombre: `Historial F3 ${randomUUID()}`, rol: 'REPARTIDOR', activo: false, tipoPago: 'COMISION', usaMoto: true } })
      // El pedido se crea por la API habitual. Los pagos históricos son fixtures, no acciones de la nueva vista.
      const creado = z.object({ pedido: z.object({ id: z.string(), numero: z.number() }) }).parse(await createPedido(page, { pacaAgua: 5 }))
      const pedidoId: string = creado.pedido.id
      const primero = await db.pagoComisionRepartidor.create({ data: { trabajadorId: t.id, fecha: startOfDayBogota(trabajo), fechaPagoReal: startOfDayBogota(pago1), monto: 20000, metodo: 'EFECTIVO', pagadoPorId: admin.id } })
      const segundo = await db.pagoComisionRepartidor.create({ data: { trabajadorId: t.id, fecha: startOfDayBogota(trabajo), fechaPagoReal: startOfDayBogota(pago2), monto: 35000, metodo: 'NEQUI', pagadoPorId: admin.id } })
      const evidencia = construirEvidenciaComision({ trabajadorId: t.id, fechaTrabajo: trabajo, fechaPagoRealDeclarada: pago2,
        registradoAt: segundo.createdAt.toISOString(), totalCentavos: 5500000, pagadoAntesCentavos: 2000000, desembolsoCentavos: 3500000 }, {
        tipo: 'REPARTO', tarifasCentavos: { agua: 25000, hielo: 50000, botellon: 0 }, unidades: { agua: 200, hielo: 10, botellon: 0 },
        importesCentavos: { agua: 5000000, hielo: 500000, botellon: 0 }, fuentes: [{ id: pedidoId, origen: 'SIN_EMBARQUE', unidades: { agua: 200, hielo: 10, botellon: 0 } }],
      })
      await db.pagoComisionEvidencia.create({ data: { pagoId: segundo.id, datos: evidencia } })
      const antes = await Promise.all([db.pagoComisionRepartidor.findMany(), db.pagoComisionEvidencia.findMany(), db.nomina.findMany(), db.gasto.findMany()])
      const detalles: string[] = []
      page.on('request', r => { if (r.url().includes('/api/nomina/comisiones?modo=detalle')) detalles.push(r.url()) })
      await goto(page, `/nomina?vista=comisiones&comisionesDesde=${trabajo}&comisionesHasta=${trabajo}&comisionesTrabajador=${t.id}`)
      await expect(page.getByTestId('total-comisiones-filtro')).toContainText('55.000')
      await expect(page.getByTestId('pago-comision')).toHaveCount(2)
      await expect(page.getByText('Desactivado', { exact: true })).toBeVisible()
      expect(detalles).toHaveLength(0)
      const desplegar = page.getByRole('button', { name: /Ver trabajo y trazabilidad/ })
      await desplegar.focus(); await page.keyboard.press('Enter')
      await expect(page.getByRole('table')).toBeVisible()
      expect(detalles).toHaveLength(1)
      await expect(page.getByRole('table').getByText('200', { exact: true })).toHaveCount(1)
      await expect(page.getByRole('table').getByText('10', { exact: true })).toHaveCount(1)
      if (dispositivo.ancho < 640) {
        const ancho = await page.getByRole('region', { name: 'Comisiones pagadas', exact: true }).boundingBox()
        expect(ancho?.width).toBeGreaterThan(dispositivo.ancho * 0.85)
        expect(await page.getByRole('table').evaluate(el => el.getBoundingClientRect().right <= innerWidth)).toBe(true)
      }
      const popupPromise = page.waitForEvent('popup')
      await page.getByRole('link', { name: /Pedido .*abre otra pestaña/ }).click()
      const popup = await popupPromise
      // El Hub consume y limpia openPedido al abrir el detalle; comprobar el destino visible, no un parámetro efímero.
      await expect(popup.getByRole('dialog').filter({ hasText: `Pedido #${creado.pedido.numero}` })).toBeVisible()
      await popup.close()
      await page.getByLabel('Registro a consultar').selectOption(primero.id)
      await expect(page.getByText('Evidencia al registrar: No verificable.')).toBeVisible()
      await page.getByRole('button', { name: 'Cálculo actual', exact: true }).click()
      // El pedido actual puede diferir del snapshot guardado. No se le atribuyen las unidades históricas.
      await expect(page.getByText(/Lectura de las fuentes disponibles ahora|Cálculo actual: No verificable/)).toBeVisible()
      if (dispositivo.ancho < 640) await page.getByRole('button', { name: /Filtros · trabajador/ }).click()
      await page.getByLabel('Filtrar fechas de').selectOption('PAGO')
      await page.locator('#comisiones-desde').fill(pago1)
      await page.locator('#comisiones-hasta').fill(pago1)
      await page.getByRole('button', { name: 'Consultar', exact: true }).click()
      await expect(page.getByTestId('total-comisiones-filtro')).toContainText('20.000')
      await expect(page.getByText(/Total pagado de la jornada:/)).toContainText('55.000')
      await expect(page.getByTestId('pago-comision')).toHaveCount(1)
      await page.reload()
      await expect(page.getByTestId('total-comisiones-filtro')).toContainText('20.000')
      if (dispositivo.ancho < 640) await page.getByRole('button', { name: /Filtros · trabajador/ }).click()
      await page.locator('#comisiones-desde').fill('2026-01-01')
      await page.locator('#comisiones-hasta').fill('2026-05-01')
      await page.getByRole('button', { name: 'Consultar', exact: true }).click()
      await expect(page.getByRole('alert').filter({ hasText: 'hasta 93 días' })).toBeVisible()
      await expect(page.getByTestId('total-comisiones-filtro')).toHaveCount(0)
      await page.locator('#comisiones-desde').fill(pago1)
      await page.locator('#comisiones-hasta').fill(pago1)
      await page.getByRole('button', { name: 'Consultar', exact: true }).click()
      await expect(page.getByTestId('total-comisiones-filtro')).toContainText('20.000')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await page.getByRole('button', { name: 'Liquidaciones', exact: true }).click()
      await expect(page.getByRole('button', { name: /Nueva Nómina/ })).toBeVisible()
      const despues = await Promise.all([db.pagoComisionRepartidor.findMany(), db.pagoComisionEvidencia.findMany(), db.nomina.findMany(), db.gasto.findMany()])
      expect(despues).toEqual(antes)
      expect(erroresNavegador).toEqual([])
    })
  })
}
