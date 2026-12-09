// @tests #1010 — lector de liquidaciones y permisos separados en Cierre.
import { PrismaClient } from '@prisma/client'
import { test, expect, loginAs, goto, resetDatabase } from './fixtures'
import { startOfDayBogota, todayStringBogota } from '../src/lib/dates'

const db = new PrismaClient()
const hoy = todayStringBogota()
const estadoFinanciero = async () => JSON.stringify(await Promise.all([
  db.nomina.findMany({ orderBy: { id: 'asc' } }), db.gasto.findMany({ orderBy: { id: 'asc' } }),
  db.deudaTrabajador.findMany({ orderBy: { id: 'asc' } }), db.deduccionDeuda.findMany({ orderBy: { id: 'asc' } }),
  db.pagoComisionRepartidor.findMany({ orderBy: { id: 'asc' } }), db.pagoComisionEvidencia.findMany({ orderBy: { pagoId: 'asc' } }),
  db.cierreDia.findMany({ orderBy: { id: 'asc' } }),
]))

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test.describe(`#1010 Contador consulta — ${viewport.width}px`, () => {
    test.describe.configure({ mode: 'serial' })
    test.use({ viewport, storageState: { cookies: [], origins: [] } })
    test.beforeAll(() => resetDatabase())
    test.afterAll(async () => { await db.$disconnect() })

    test('lectura, detalle, filtros y recarga no permiten crear, pagar ni anular', async ({ page }) => {
      const t = await db.trabajador.create({ data: { nombre: `Lector sintético ${viewport.width}`, rol: 'SELLADOR', tipoPago: 'FIJO', salarioFijo: 100000 } })
      const n = await db.nomina.create({ data: { trabajadorId: t.id, fechaInicio: startOfDayBogota(hoy), fechaFin: startOfDayBogota(hoy), salario: 100000, total: 100000 } })
      await loginAs(page, 'contador')
      const antes = await estadoFinanciero()
      await goto(page, '/nomina')
      await expect(page.getByRole('button', { name: t.nombre, exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: /Nueva Nómina|Pagar|Anular/i })).toHaveCount(0)
      await page.getByPlaceholder('Buscar por nombre...').fill(t.nombre)
      await page.getByRole('button', { name: t.nombre, exact: true }).click()
      await expect(page.getByRole('dialog')).toContainText('100.000')
      await page.getByRole('dialog').getByRole('button', { name: 'Cerrar', exact: true }).click()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await page.reload()
      await expect(page.getByRole('button', { name: t.nombre, exact: true })).toBeVisible()
      for (const [path, method, data] of [
        ['/api/nomina', 'POST', { trabajadorId: t.id, fechaInicio: hoy, fechaFin: hoy, total: 100000, tipoCalculo: 'MANUAL' }],
        [`/api/nomina/${n.id}`, 'PUT', { action: 'PAGAR' }],
        [`/api/nomina/${n.id}`, 'PUT', { action: 'ANULAR' }],
        ['/api/nomina/sueldo/pagar', 'POST', { trabajadorId: t.id, fecha: hoy, fechaPago: hoy }],
      ] as const) {
        const res = await page.request.fetch(path, { method, data })
        expect(res.status()).toBe(403)
      }
      await page.getByRole('button', { name: 'Comisiones pagadas', exact: true }).click()
      if (viewport.width < 640) await page.getByRole('button', { name: /Filtros · trabajador/ }).click()
      await expect(page.getByRole('button', { name: 'Consultar', exact: true })).toBeVisible()
      expect(await estadoFinanciero()).toBe(antes)
    })

    test('Cierre conserva consulta del sueldo y pago de comisión para Contador', async ({ page }) => {
      const t = await db.trabajador.create({ data: { nombre: `Sueldo lector ${viewport.width}`, rol: 'SELLADOR', tipoPago: 'FIJO', salarioFijo: 100000,
        frecuenciaPago: 'FECHAS', diasPago: [Number(hoy.slice(8, 10))], frecuenciaDesde: startOfDayBogota(hoy) } })
      const productor = await db.trabajador.create({ data: { nombre: `Comisión lector ${viewport.width}`, rol: 'SELLADOR', tipoPago: 'COMISION' } })
      await db.produccion.create({ data: { trabajadorId: productor.id, fecha: startOfDayBogota(hoy), turno: 'JORNADA', comSellTotal: 1234.56,
        items: { create: { producto: 'PACA_AGUA', producido: 3, comSellador: 1234.56 } } } })
      await loginAs(page, 'contador')
      await goto(page, '/cierre')
      const fila = page.getByTestId(`sueldo-${t.id}-${hoy}`)
      await expect(fila).toBeVisible()
      await expect(fila).toContainText('100.000')
      await expect(fila).toContainText('Pendiente')
      await expect(page.getByTestId(`pagar-sueldo-${t.id}`)).toHaveCount(0)
      await expect(page.getByTestId(`sueldo-medio-${t.id}`)).toHaveCount(0)
      await expect(page.getByText('Solo un administrador puede registrar el pago de estos sueldos.')).toBeVisible()
      await page.getByTestId(`pagar-comision-${productor.id}`).click()
      await page.getByRole('button', { name: 'Sí, ya le pagué', exact: true }).click()
      await expect(page.getByTestId(`comision-${productor.id}`)).toContainText('Pagado')
      await page.reload()
      await expect(page.getByTestId(`comision-${productor.id}`)).toContainText('Pagado')
      await expect(page.getByTestId(`pagar-sueldo-${t.id}`)).toHaveCount(0)
      expect(await db.nomina.count({ where: { trabajadorId: productor.id } })).toBe(0)
      expect(await db.pagoComisionRepartidor.count({ where: { trabajadorId: productor.id } })).toBe(1)
    })

    test('ADMIN conserva sueldo desde Cierre y pago/anulación de liquidaciones', async ({ page }) => {
      const t = await db.trabajador.create({ data: { nombre: `Sueldo admin ${viewport.width}`, rol: 'SELLADOR', tipoPago: 'FIJO', salarioFijo: 100000,
        frecuenciaPago: 'FECHAS', diasPago: [Number(hoy.slice(8, 10))], frecuenciaDesde: startOfDayBogota(hoy) } })
      await loginAs(page, 'admin')
      await goto(page, '/cierre')
      await page.getByTestId(`sueldo-medio-${t.id}`).selectOption('NEQUI')
      await page.getByTestId(`pagar-sueldo-${t.id}`).click()
      const confirmacion = page.getByRole('dialog').filter({ hasText: t.nombre })
      await confirmacion.locator('input[type="date"]').fill(hoy)
      await confirmacion.getByRole('button', { name: 'Confirmar pago', exact: true }).click()
      await expect(page.getByTestId(`sueldo-${t.id}-${hoy}`)).toHaveCount(0)
      await goto(page, '/nomina')
      await expect(page.getByRole('button', { name: /Nueva Nómina/ })).toBeVisible()
      await page.getByPlaceholder('Buscar por nombre...').fill(t.nombre)
      await page.getByRole('button', { name: t.nombre, exact: true }).click()
      await expect(page.getByRole('dialog')).toContainText('Pagada')
      await page.getByRole('dialog').getByRole('button', { name: 'Anular', exact: true }).click()
      await page.getByRole('button', { name: 'Sí, anular', exact: true }).click()
      await expect(page.getByRole('button', { name: t.nombre, exact: true })).toBeVisible()
      await page.reload()
      const n = await db.nomina.findFirstOrThrow({ where: { trabajadorId: t.id } })
      expect(n.estado).toBe('ANULADA')
      expect(await db.gasto.count({ where: { trabajadorId: t.id } })).toBe(0)
    })
  })
}
