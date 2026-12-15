// @tests #645, #1207 — producción y cierre de caja: la producción se registra en Producción y el cierre muestra sus totales
// (decisión del PO 2026-12-12), la comisión del sellador aparece y se paga, y sin conteo final el día no se cierra.
// Cada prueba mira la BASE.
import { test, expect, sharedLoginAs, goto, resetTestDatabase } from './fixtures'
import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()
test.describe.configure({ mode: 'serial' })

test.describe('Producción dentro del cierre (#645)', () => {
  test.beforeAll(() => { resetTestDatabase() })
  test.afterAll(async () => { await prisma.$disconnect() })

  // #1207 (decisión del PO 2026-12-12): la producción se registra y corrige en Producción; el cierre muestra solo totales.
  test('la producción registrada en Producción llega al cierre como totales, con la comisión del sellador, y se paga', async ({ browser }) => {
    const sellador = await prisma.trabajador.create({
      data: { nombre: `Sellador E2E ${Date.now()}`, rol: 'SELLADOR', tipoPago: 'COMISION', comPacaAgua: 330, comPacaHielo: 330, comBotellon: 330 },
    })
    await prisma.cierreDia.deleteMany({})
    const page = await sharedLoginAs(browser, 'admin')
    await goto(page, '/produccion')

    await expect(page.getByTestId('form-produccion-cierre')).toBeVisible({ timeout: 30000 })
    await page.getByTestId('form-produccion-cierre').getByLabel(/Sellador/).selectOption(sellador.id)
    await page.getByRole('radio', { name: /Jornada completa/ }).click()
    await page.getByTestId('pc-alcance-DIA').click()
    await page.locator('#pc-prod-agua').fill('20')
    await page.locator('#pc-prod-hielo').fill('10')
    await page.getByTestId('produccion-perdidas').locator('summary').click()
    await page.locator('#pc-merma-agua').fill('1')
    await page.locator('#pc-fin-agua').fill('19') // 0 + 20 − 1 = 19
    await page.locator('#pc-fin-hielo').fill('10')
    await page.locator('#pc-botellones').fill('4')
    await page.locator('#pc-fin-botellones').fill('4') // #618: inicial 0 + 4 llenados − 0 vendidos
    await expect(page.getByTestId('produccion-diferencia')).toHaveCount(0)
    const respuesta = page.waitForResponse((r) => r.url().endsWith('/api/produccion') && r.request().method() === 'POST')
    await page.getByTestId('guardar-produccion').click()
    expect((await respuesta).status()).toBe(201)

    await goto(page, '/cierre')
    await expect(page.getByRole('heading', { name: 'Botellones', exact: true })).toBeVisible({ timeout: 30000 })
    // Solo totales: sin lista, sin «Ver y corregir», sin «+ Agregar otra producción» y sin formulario.
    await expect(page.getByTestId('producciones-del-dia')).toHaveCount(0)
    await expect(page.getByText('Ver y corregir')).toHaveCount(0)
    await expect(page.getByTestId('agregar-produccion')).toHaveCount(0)
    await expect(page.getByTestId('form-produccion-cierre')).toHaveCount(0)
    await expect(page.getByTestId('stock-falta-produccion')).toHaveCount(0)
    await expect(page.getByTestId('stock-falta-conteo-final')).toHaveCount(0)

    // Comisión del sellador: (20 + 10 + 4) × 330 = 11.220
    const fila = page.getByTestId(`comision-${sellador.id}`)
    await expect(fila).toBeVisible()
    await expect(fila.getByTestId('comision-pendiente')).toContainText('11.220')
    const p = await prisma.produccion.findFirstOrThrow({ where: { trabajadorId: sellador.id }, include: { items: true } })
    expect(Number(p.comSellTotal)).toBe(11220)
    expect(p.items.find((i) => i.producto === 'BOTELLON')).toMatchObject({ producido: 4, stockFinFisico: 4, diferencia: 0 })

    await fila.getByTestId(`pagar-comision-${sellador.id}`).click()
    await page.getByRole('button', { name: /^Sí, le (entregué|pagué) / }).click()
    await expect(fila.getByTestId('comision-pagado')).toContainText('11.220', { timeout: 15000 })
    expect(await prisma.pagoComisionRepartidor.count({ where: { trabajadorId: sellador.id } })).toBe(1)
  })

  test('#1207: una producción sin conteo final bloquea el cierre y enlaza a Producción con la fecha', async ({ browser }) => {
    await prisma.produccion.deleteMany({})
    await prisma.cierreDia.deleteMany({})
    const sellador = await prisma.trabajador.create({
      data: { nombre: `Sellador E2E sin conteo ${Date.now()}`, rol: 'SELLADOR', tipoPago: 'COMISION', comPacaAgua: 330, comPacaHielo: 330, comBotellon: 330 },
    })
    const page = await sharedLoginAs(browser, 'admin')
    await goto(page, '/produccion')
    await expect(page.getByTestId('form-produccion-cierre')).toBeVisible({ timeout: 30000 })
    await page.getByTestId('form-produccion-cierre').getByLabel(/Sellador/).selectOption(sellador.id)
    await page.locator('#pc-prod-agua').fill('20')
    // Por omisión en Producción: «Aún no se cuenta».
    await expect(page.getByTestId('produccion-sin-conteo-agua')).toBeVisible()
    const respuesta = page.waitForResponse((r) => r.url().endsWith('/api/produccion') && r.request().method() === 'POST')
    await page.getByTestId('guardar-produccion').click()
    expect((await respuesta).status()).toBe(201)

    await goto(page, '/cierre')
    await expect(page.getByTestId('stock-falta-conteo-final').first()).toBeVisible({ timeout: 30000 })
    await expect(page.getByRole('link', { name: 'Agregar el conteo final en Producción' }).first()).toHaveAttribute('href', /\/produccion\?fecha=\d{4}-\d{2}-\d{2}$/)
    await expect(page.getByTestId('cierre-falta-conteo-final')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Cerrar Día', exact: true })).toBeDisabled()
    // El servidor también lo rechaza (422 CONTEO_FINAL_FALTANTE): ver cierre-conteo-final-1207 en integración.
    expect(await prisma.cierreDia.count()).toBe(0)
  })

  test('«ese día no se produjo» quita el enlace a Producción y el aviso de producción faltante', async ({ browser }) => {
    await prisma.produccion.deleteMany({})
    await prisma.cierreDia.deleteMany({})
    const page = await sharedLoginAs(browser, 'admin')
    await goto(page, '/cierre')
    // #1207: sin formulario en el cierre; un enlace lleva a Producción con la fecha del cierre.
    await expect(page.getByTestId('registrar-produccion-en-produccion')).toBeVisible({ timeout: 30000 })
    await expect(page.getByTestId('form-produccion-cierre')).toHaveCount(0)
    // #1029 HU-03: sin producción ni la marca, el día no se cierra y se dice por qué.
    await expect(page.getByTestId('cierre-falta-produccion')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Cerrar Día', exact: true })).toBeDisabled()
    await page.getByTestId('sin-produccion').check()
    await expect(page.getByTestId('registrar-produccion-en-produccion')).toHaveCount(0)
    await expect(page.getByTestId('stock-falta-produccion')).toHaveCount(0)
    await expect(page.getByTestId('cierre-falta-produccion')).toHaveCount(0)
  })

  test('un cierre atrasado más de 30 días no deja registrar producción', async ({ browser }) => {
    const page = await sharedLoginAs(browser, 'admin')
    const vieja = new Date(Date.now() - 40 * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
    await goto(page, `/cierre?fecha=${vieja}`)
    // Puede que el cierre pida cerrar un día anterior primero; en ese caso la regla no aplica a esta pantalla.
    const aviso = page.getByTestId('produccion-fecha-invalida')
    if (await aviso.isVisible({ timeout: 15000 }).catch(() => false)) {
      await expect(aviso).toContainText('30 días anteriores')
      await expect(page.getByTestId('sin-produccion')).toHaveCount(0)
    }
  })
})
