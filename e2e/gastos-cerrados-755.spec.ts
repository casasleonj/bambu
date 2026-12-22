// @tests api/gasto · corrección cerrada, navegación y reintento sin mover dinero
import { PrismaClient } from '@prisma/client'
import type { Page } from '@playwright/test'
import { test, expect, loginAs, goto, apiGet, apiPost, resetDatabase } from './fixtures'

const db = new PrismaClient()
let offset = 7
async function preparar() {
  const autor = await db.user.findUniqueOrThrow({ where: { username: 'admin' } })
  let dia: string
  do { dia = new Date(Date.now() - offset++ * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }) }
  while (await db.cierreDia.findUnique({ where: { fecha: new Date(dia + 'T00:00:00-05:00') } }))
  const fecha = new Date(dia + 'T12:00:00-05:00'), hora = new Date(dia + 'T20:00:00-05:00')
  const gasto = await db.gasto.create({ data: { fecha, createdAt: fecha, updatedAt: fecha, createdById: autor.id, categoria: 'INSUMOS', descripcion: 'E2E #755 · gasto cerrado sintético', monto: '30000', metodoPago: 'EFECTIVO' } })
  const cierre = await db.cierreDia.create({ data: { fecha: new Date(dia + 'T00:00:00-05:00'), createdAt: hora, horaCierre: hora, gastos: '30000', netoCaja: '70000', cerradoPor: autor.id,
    reporte: { gastosDelDia: [{ id: gasto.id, monto: 30000, metodoPago: 'EFECTIVO', descripcion: gasto.descripcion }], _version: '1.0' } } })
  return { dia, gasto, cierre }
}
async function formulario(page: Page, id: string, monto: string) {
  await goto(page, '/gastos?openGasto=' + id)
  const panel = page.getByTestId('gasto-ajustes')
  await panel.getByRole('button', { name: 'Registrar ajuste', exact: true }).click()
  await panel.getByLabel('Importe realmente desembolsado ese día').fill(monto)
  await panel.getByLabel('Referencia del comprobante o registro válido').fill('Comprobante sintético C-755')
  await panel.getByLabel('Motivo de la corrección').fill('Importe de la captura original mal digitado, evidencia sintética.')
  await panel.getByRole('checkbox').check()
  await panel.getByRole('button', { name: 'Revisar ajuste', exact: true }).click()
  return panel
}

test.describe('Gastos cerrados · #755', () => {
  test.describe.configure({ mode: 'serial' })
  test.use({ storageState: { cookies: [], origins: [] } })
  test.beforeAll(() => {
    for (const k of ['DATABASE_URL', 'DIRECT_URL']) {
      const url = new URL(process.env[k] ?? '')
      if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Los fixtures financieros requieren PostgreSQL local de pruebas')
    }
    resetDatabase()
  })
  test.afterAll(async () => { await db.$disconnect() })

  test('guardar → recargar → reporte → cierre → mismo gasto, con centavos e histórico intacto', async ({ page }) => {
    const f = await preparar()
    await loginAs(page, 'admin')
    const panel = await formulario(page, f.gasto.id, '20000.57')
    await expect(panel.getByText(/^\$\s*20\.000,57$/)).toBeVisible()
    const [respuesta] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/ajustes') && r.request().method() === 'POST'),
      panel.getByRole('button', { name: 'Registrar ajuste', exact: true }).click(),
    ])
    expect(respuesta.status()).toBe(201)
    await expect(panel.getByRole('button', { name: 'Registrar ajuste', exact: true })).toBeVisible()
    await page.reload()
    await expect(page.getByTestId('gasto-ajustes').getByText(/^\$\s*20\.000,57$/)).toBeVisible()
    await page.getByTestId('gasto-ajustes').locator('summary').click()
    await expect(page.getByText('Comprobante sintético C-755', { exact: false })).toBeVisible()
    const lista = await (await apiGet(page, `/api/gastos?fecha=${f.dia}&origen=OPERATIVO`)).json()
    expect(lista.montoTotal).toBe(20000.57)
    expect(Number(lista.data.find((g: { id: string }) => g.id === f.gasto.id).monto)).toBe(20000.57)
    await goto(page, `/reportes?start=${f.dia}&end=${f.dia}`)
    const importeReporte = page.getByText(/^\$\s*20\.000,57$/).first()
    await expect(importeReporte).toBeVisible()
    await page.setViewportSize({ width: 320, height: 844 })
    // MainContent anima su margen durante 300 ms al cruzar el breakpoint.
    // Esperar el resultado observable, sin medir un fotograma intermedio.
    await expect.poll(() => importeReporte.evaluate(el => {
      const contenedor = el.parentElement?.getBoundingClientRect()
      const rango = document.createRange()
      rango.selectNodeContents(el)
      const texto = rango.getBoundingClientRect()
      return Boolean(contenedor && texto.left >= contenedor.left && texto.right <= contenedor.right)
    })).toBe(true)
    await goto(page, '/cierre?fecha=' + f.dia)
    const novedades = page.getByTestId('cierre-ajustes-gastos')
    await expect(novedades).toBeVisible()
    await expect(novedades.getByText(/→.*20\.000,57/)).toBeVisible()
    await novedades.getByRole('link', { name: 'Consultar original y ajuste' }).click()
    await expect(page.getByTestId('gasto-ajustes').getByText(/^\$\s*20\.000,57$/)).toBeVisible()
    expect(await db.gasto.findUnique({ where: { id: f.gasto.id } })).toEqual(f.gasto)
    expect(await db.cierreDia.findUnique({ where: { id: f.cierre.id } })).toEqual(f.cierre)
  })

  test('respuesta perdida después del commit → misma solicitud → una sola corrección', async ({ page }) => {
    const f = await preparar()
    await loginAs(page, 'admin')
    const panel = await formulario(page, f.gasto.id, '25000.50')
    let cuerpo: string | null = null
    await page.route(`**/api/gastos/${f.gasto.id}/ajustes`, async ruta => {
      if (ruta.request().method() !== 'POST') return ruta.continue()
      cuerpo = ruta.request().postData()
      const respuesta = await ruta.fetch()
      expect(respuesta.status()).toBe(201)
      return ruta.abort('failed')
    }, { times: 1 })
    await panel.getByRole('button', { name: 'Registrar ajuste', exact: true }).click()
    await expect(panel.getByRole('button', { name: 'Reintentar misma solicitud' })).toBeVisible()
    expect(await db.correccionGasto.count({ where: { gastoId: f.gasto.id } })).toBe(1)
    const [respuesta] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/ajustes') && r.request().method() === 'POST'),
      panel.getByRole('button', { name: 'Reintentar misma solicitud' }).click(),
    ])
    expect(respuesta.status()).toBe(200)
    expect(respuesta.request().postData()).toBe(cuerpo)
    await expect(panel.getByRole('button', { name: 'Registrar ajuste', exact: true })).toBeVisible()
    await expect(panel.getByText(/^\$\s*25\.000,5$/)).toBeVisible()
    expect(await db.correccionGasto.count({ where: { gastoId: f.gasto.id } })).toBe(1)
    expect(await db.gasto.findUnique({ where: { id: f.gasto.id } })).toEqual(f.gasto)
  })

  test('Contador consulta el historial; UI y servidor rechazan registrar otro ajuste', async ({ page, browser }) => {
    const f = await preparar()
    const admin = await browser.newPage()
    try {
      await loginAs(admin, 'admin')
      const r = await apiPost(admin, `/api/gastos/${f.gasto.id}/ajustes`, { solicitudId: crypto.randomUUID(), revision: 0, versionGasto: f.gasto.version,
        tipo: 'IMPORTE', monto: '20000', motivo: 'Corrección sintética para consultar', evidencia: 'C-755', confirmarRegistroOriginal: true })
      expect(r.status()).toBe(201)
    } finally { await admin.close() }
    await loginAs(page, 'contador')
    await goto(page, '/gastos?openGasto=' + f.gasto.id)
    const panel = page.getByTestId('gasto-ajustes')
    await expect(panel.getByText('Solo un administrador puede registrar ajustes de jornadas cerradas.')).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Registrar ajuste', exact: true })).toHaveCount(0)
    await panel.locator('summary').click()
    await expect(panel.getByText('Corrección sintética para consultar', { exact: false })).toBeVisible()
    expect((await apiPost(page, `/api/gastos/${f.gasto.id}/ajustes`, {})).status()).toBe(403)
    expect(await db.correccionGasto.count({ where: { gastoId: f.gasto.id } })).toBe(1)
  })

  test('medio → anulación del duplicado → corregir la anulación, sin tocar el original', async ({ page }) => {
    const f = await preparar()
    await loginAs(page, 'admin')
    await goto(page, '/gastos?openGasto=' + f.gasto.id)
    const pasos = [
      { tipo: 'MEDIO', monto: 30000, medio: 'NEQUI', anulado: false },
      { tipo: 'ANULAR', monto: 0, medio: 'NEQUI', anulado: true },
      { tipo: 'IMPORTE', monto: 25000.55, medio: 'NEQUI', anulado: false },
    ] as const
    for (const [indice, paso] of pasos.entries()) {
      const panel = page.getByTestId('gasto-ajustes')
      await panel.getByRole('button', { name: 'Registrar ajuste', exact: true }).click()
      await panel.getByLabel('¿Qué necesitas corregir?').selectOption(paso.tipo)
      if (paso.tipo === 'MEDIO') await panel.getByLabel('Medio realmente usado ese día').selectOption(paso.medio)
      if (paso.tipo === 'IMPORTE') await panel.getByLabel('Importe realmente desembolsado ese día').fill(String(paso.monto))
      await panel.getByLabel('Referencia del comprobante o registro válido').fill(`Evidencia sintética de revisión ${indice + 1}`)
      await panel.getByLabel('Motivo de la corrección').fill('Corrección respaldada para probar el ciclo completo del registro.')
      await panel.getByRole('checkbox').check()
      await panel.getByRole('button', { name: 'Revisar ajuste', exact: true }).click()
      const [respuesta] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/ajustes') && r.request().method() === 'POST'),
        panel.getByRole('button', { name: 'Registrar ajuste', exact: true }).click(),
      ])
      expect(respuesta.status()).toBe(201)
      await expect(panel.getByRole('button', { name: 'Registrar ajuste', exact: true })).toBeVisible()
      await page.reload()
      await expect(page.getByTestId('gasto-ajustes').getByRole('heading', { name: 'Registro vigente' })).toBeVisible()
      const consulta = await (await apiGet(page, `/api/gastos/${f.gasto.id}/ajustes`)).json()
      expect(Number(consulta.vigente.monto)).toBe(paso.monto)
      expect(consulta.vigente.metodoPago).toBe(paso.medio)
      expect(consulta.vigente.anuladoPorAjuste).toBe(paso.anulado)
      expect(consulta.total).toBe(indice + 1)
      const lista = await (await apiGet(page, `/api/gastos?fecha=${f.dia}&origen=OPERATIVO`)).json()
      expect(lista.montoTotal).toBe(paso.monto)
    }
    expect(await db.gasto.findUnique({ where: { id: f.gasto.id } })).toEqual(f.gasto)
    expect(await db.cierreDia.findUnique({ where: { id: f.cierre.id } })).toEqual(f.cierre)
  })
})
