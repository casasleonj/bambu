// @tests #1010 F4 — Cierre → historial → AUTO → anulación, solo datos sintéticos.
import { PrismaClient } from '@prisma/client'
import type { Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { test, expect, apiPost, createPedido, goto, loginAs, resetDatabase } from './fixtures'
import { startOfDayBogota, todayStringBogota } from '../src/lib/dates'
import { CLAVE_GESTION_ADMIN_SIN_EMBARQUE } from '../src/lib/gestion-admin'

const db = new PrismaClient()
const hoy = todayStringBogota()
const promesa = new Date(+startOfDayBogota(hoy) + 3 * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
const pedidoCreado = z.object({ pedido: z.object({ id: z.string(), numero: z.number() }) })

async function trabajo(page: Page, trabajadorId: string, clienteId: string, cantidad: number) {
  // Preparar trabajo mediante los escritores habituales, sin fabricar un pago ni evidencia.
  const creado = pedidoCreado.parse(await createPedido(page, { clienteId, canal: 'DOMICILIO', entregado: false, pacaAgua: cantidad }))
  const res = await apiPost(page, `/api/pedidos/${creado.pedido.id}/gestion-admin/entrega`, {
    repartidorId: trabajadorId, itemsEntregados: [{ producto: 'PACA_AGUA', cantidad }],
    fechaEntrega: startOfDayBogota(hoy).toISOString(), precisionFecha: 'DIA', promesaPagoFecha: promesa, offlineId: randomUUID(),
  })
  expect(res.status(), JSON.stringify(await res.json())).toBe(200)
  return creado.pedido
}

async function historial(page: Page, trabajadorId: string) {
  await goto(page, `/nomina?vista=comisiones&comisionesDesde=${hoy}&comisionesHasta=${hoy}&comisionesTrabajador=${trabajadorId}`)
}

const estadoFinanciero = () => Promise.all([
  db.pagoComisionRepartidor.findMany({ orderBy: { id: 'asc' } }),
  db.pagoComisionEvidencia.findMany({ orderBy: { pagoId: 'asc' } }),
  db.nomina.findMany({ orderBy: { id: 'asc' } }), db.gasto.findMany({ orderBy: { id: 'asc' } }),
  db.cierreDia.findMany({ orderBy: { id: 'asc' } }),
])

for (const dispositivo of [{ nombre: 'escritorio', ancho: 1280, alto: 900 }, { nombre: 'móvil', ancho: 390, alto: 844 }]) {
  test.describe(`#1010 F4 ciclo ${dispositivo.nombre}`, () => {
    test.describe.configure({ mode: 'serial' })
    // Recorre varios flujos completos; las aserciones conservan sus esperas normales.
    test.setTimeout(90_000)
    test.use({ viewport: { width: dispositivo.ancho, height: dispositivo.alto }, serviceWorkers: 'allow', storageState: { cookies: [], origins: [] } })
    test.beforeAll(async () => {
      resetDatabase()
      await db.config.upsert({ where: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE }, create: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE, valor: 'true' }, update: { valor: 'true' } })
      await db.config.upsert({ where: { clave: `BASE_DIA_${hoy}` }, create: { clave: `BASE_DIA_${hoy}`, valor: '1000000' }, update: { valor: '1000000' } })
    })
    test.afterAll(async () => { await db.$disconnect() })

    test('paga por UI, conserva AUTO35.000, anula sin borrar el desembolso y consulta dos pagos sin duplicar trabajo', async ({ page }) => {
      const errores: string[] = []
      page.on('pageerror', e => errores.push(e.message))
      await loginAs(page, 'admin')
      const t = await db.trabajador.create({ data: { nombre: `Ciclo F4 ${dispositivo.nombre}`, rol: 'REPARTIDOR', tipoPago: 'COMISION', usaMoto: true, capacidadKg: 200, comRepartAgua: 250 } })
      const c = await db.cliente.create({ data: { nombre: 'Cliente ficticio F4', telefono: '3001234567', direccion: 'Dirección ficticia', barrio: 'Centro', limitePedidosFiados: 100 } })
      const primero = await trabajo(page, t.id, c.id, 80)
      await goto(page, '/cierre')
      const fila = page.getByTestId('comisiones-repartidores').getByTestId(`comision-${t.id}`)
      await expect(fila.getByTestId('comision-pendiente')).toContainText('20.000')
      await expect(page.getByTestId('efectivo-debe-haber')).toContainText('1.000.000')
      await fila.getByTestId(`pagar-comision-${t.id}`).click()
      await page.getByRole('button', { name: /^Sí, le (entregué|pagué) / }).click()
      await expect(fila.getByTestId('comision-pagado')).toContainText('20.000')
      await expect(page.getByTestId('efectivo-debe-haber')).toContainText('980.000')
      const pago = await db.pagoComisionRepartidor.findFirstOrThrow({ where: { trabajadorId: t.id } })
      expect(Number(pago.monto)).toBe(20000)
      expect(pago.offlineId).toBeTruthy()
      // Un reintento HTTP con la misma identidad recupera el pago, no genera un tercero.
      const replay = await apiPost(page, '/api/nomina/dia/pagar', { trabajadorId: t.id, fecha: hoy, fechaPagoReal: hoy,
        concepto: 'REPARTO', metodo: 'EFECTIVO', offlineId: pago.offlineId, montoEsperado: 20000 })
      expect(replay.status()).toBe(200)
      expect(await db.pagoComisionRepartidor.count({ where: { trabajadorId: t.id } })).toBe(1)
      const evidenciaInicial = await db.pagoComisionEvidencia.findUniqueOrThrow({ where: { pagoId: pago.id } })

      await trabajo(page, t.id, c.id, 140)
      await historial(page, t.id)
      await expect(page.getByTestId('total-comisiones-filtro')).toContainText('20.000')
      await page.getByRole('button', { name: /Ver trabajo y trazabilidad/ }).click()
      await expect(page.getByRole('table').getByText('80', { exact: true })).toHaveCount(1)
      await page.getByRole('button', { name: 'Cálculo actual', exact: true }).click()
      await expect(page.getByRole('table').getByText('220', { exact: true })).toHaveCount(1)
      // Crear y pagar la liquidación desde sus controles existentes.
      await page.getByRole('button', { name: 'Liquidaciones', exact: true }).click()
      await page.getByRole('button', { name: /Nueva Nómina/ }).click()
      await page.locator('#nomina-trabajador').selectOption(t.id)
      await page.locator('#nomina-fechaInicio').fill(hoy)
      await page.locator('#nomina-fechaFin').fill(hoy)
      await page.getByRole('button', { name: /Calcular Automático/ }).click()
      await expect.poll(() => db.nomina.count({ where: { trabajadorId: t.id } })).toBe(1)
      const n = await db.nomina.findFirstOrThrow({ where: { trabajadorId: t.id } })
      expect(Number(n.totalComisiones)).toBe(55000)
      expect(Number(n.comisionPagadaCaja)).toBe(20000)
      expect(Number(n.total)).toBe(35000)
      await expect(page.getByText(t.nombre, { exact: true }).filter({ visible: true })).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(dispositivo.ancho)
      const detalle = page.getByRole('dialog', { name: 'Detalle de Nómina' })
      // La creación conserva su flujo: la tarjeta abre el detalle si no está abierto.
      if (!await detalle.isVisible()) await page.getByText(t.nombre, { exact: true }).filter({ visible: true }).click()
      await expect(detalle).toContainText('35.000')
      await expect(detalle).not.toContainText(/\$\s*\$/)
      await expect(detalle.getByTestId('nomina-pagado-caja')).toBeVisible()
      const bloqueado = await apiPost(page, '/api/nomina/dia/pagar', { trabajadorId: t.id, fecha: hoy, fechaPagoReal: hoy, concepto: 'REPARTO', metodo: 'EFECTIVO', offlineId: randomUUID() })
      expect(bloqueado.status()).toBe(409)
      await detalle.getByRole('button', { name: /Pagar/, exact: false }).click()
      const confirmar = page.getByRole('dialog', { name: 'Confirmar pago' })
      await confirmar.getByTestId('nomina-medio-pago').selectOption('FUERA_DE_CAJA')
      const confirmarPago = confirmar.getByTestId('nomina-confirmar-pago')
      const fechaEfectiva = confirmar.getByTestId('nomina-fecha-pago')
      await expect(fechaEfectiva).toHaveValue('')
      await expect(confirmarPago).toBeDisabled()
      await fechaEfectiva.fill(hoy)
      const observacion = `Pago F4 por fuera de Caja (${dispositivo.nombre})`
      await confirmar.getByTestId('nomina-observacion').fill(observacion)
      await expect(confirmarPago).toHaveText(/35\.000/)
      await expect(confirmarPago).toBeEnabled()
      await confirmarPago.click()
      await expect.poll(async () => (await db.nomina.findUniqueOrThrow({ where: { id: n.id } })).estado).toBe('PAGADA')
      const liquidacionPagada = await db.nomina.findUniqueOrThrow({ where: { id: n.id } })
      expect(liquidacionPagada.observacion).toBe(observacion)
      expect(await db.gasto.count({ where: { trabajadorId: t.id, categoria: 'NOMINA' } })).toBe(0)
      await historial(page, t.id)
      await expect(page.getByTestId('pago-comision')).toHaveCount(1)
      await expect(page.getByTestId('total-comisiones-filtro')).toContainText('20.000')
      await page.getByRole('button', { name: 'Liquidaciones', exact: true }).click()
      await page.getByRole('button', { name: 'Anular', exact: true }).click()
      await page.getByRole('dialog', { name: 'Confirmar anulación' }).getByRole('button', { name: 'Sí, anular' }).click()
      await expect.poll(async () => (await db.nomina.findUniqueOrThrow({ where: { id: n.id } })).estado).toBe('ANULADA')
      expect(await db.pagoComisionRepartidor.findUniqueOrThrow({ where: { id: pago.id } })).toEqual(pago)
      expect(await db.pagoComisionEvidencia.findUniqueOrThrow({ where: { pagoId: pago.id } })).toEqual(evidenciaInicial)

      await goto(page, '/cierre')
      await expect(fila.getByTestId('comision-pendiente')).toContainText('35.000')
      if (dispositivo.ancho < 640) await fila.getByTestId(`comision-medio-${t.id}-NEQUI`).click()
      else await fila.getByTestId(`comision-medio-select-${t.id}`).selectOption('NEQUI')
      await fila.getByTestId(`pagar-comision-${t.id}`).click()
      await page.getByRole('button', { name: /^Sí, le (entregué|pagué) / }).click()
      await expect(fila.getByTestId('comision-pagado')).toContainText('55.000')
      await expect(page.getByTestId('efectivo-debe-haber')).toContainText('980.000')
      const pagos = await db.pagoComisionRepartidor.findMany({ where: { trabajadorId: t.id } })
      expect(pagos).toHaveLength(2)
      expect(pagos.map(p => p.metodo).sort()).toEqual(['EFECTIVO', 'NEQUI'])
      const antes = await estadoFinanciero()
      await historial(page, t.id)
      await expect(page.getByTestId('pago-comision')).toHaveCount(2)
      await expect(page.getByTestId('total-comisiones-filtro')).toContainText('55.000')
      await page.getByRole('button', { name: /Ver trabajo y trazabilidad/ }).click()
      await expect(page.getByRole('table').getByText('220', { exact: true })).toHaveCount(1)
      const destino = page.waitForEvent('popup')
      await page.getByRole('link', { name: new RegExp(`Pedido #${primero.numero} .*abre otra pestaña`) }).click()
      const pedido = await destino
      await expect(pedido.getByRole('dialog').filter({ hasText: `Pedido #${primero.numero}` })).toBeVisible()
      await pedido.close()
      // Desconexión real de una consulta: sin totales anteriores ni operaciones financieras.
      if (dispositivo.ancho < 640) await page.getByRole('button', { name: /Filtros · trabajador/ }).click()
      await page.context().setOffline(true)
      try {
        await page.getByRole('button', { name: 'Consultar', exact: true }).click()
        await expect(page.getByRole('alert').filter({ hasText: 'No se pudo consultar el historial' })).toBeVisible()
        await expect(page.getByTestId('total-comisiones-filtro')).toHaveCount(0)
      } finally { await page.context().setOffline(false) }
      await page.getByRole('button', { name: 'Reintentar', exact: true }).click()
      await expect(page.getByTestId('total-comisiones-filtro')).toContainText('55.000')
      await page.reload()
      await expect(page.getByTestId('pago-comision')).toHaveCount(2)
      expect(await estadoFinanciero()).toEqual(antes)
      expect(errores).toEqual([])
    })
  })
}
