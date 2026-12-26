// @tests #1029 HU-02 — borrador por fecha, cero explícito y esperado vigente.
import { PrismaClient } from '@prisma/client'
import { test, expect, goto, loginAs, resetTestDatabase, llenarConteosReporte } from './fixtures'

const prisma = new PrismaClient()
const fechaA = '2001-03-04'
const fechaB = '2001-03-03'

test.describe('Arqueo #1029: borrador local y confirmación', () => {
  test.describe.configure({ mode: 'serial' })
  test.beforeEach(async () => {
    resetTestDatabase()
    for (const fecha of [fechaA, fechaB]) {
      await prisma.config.upsert({
        where: { clave: `BASE_DIA_${fecha}` }, update: { valor: '10000' },
        create: { clave: `BASE_DIA_${fecha}`, valor: '10000' },
      })
    }
  })
  test.afterAll(async () => { await prisma.$disconnect() })

  test('A→B→A y recarga conservan los conteos sin convertir la X en confirmación', async ({ page }, info) => {
    await loginAs(page, 'admin')
    await goto(page, `/cierre?fecha=${fechaA}`)
    await page.getByRole('button', { name: 'Contar el efectivo' }).click()
    await page.getByRole('button', { name: 'Sumar 1 a $10.000', exact: true }).click()
    await page.getByRole('button', { name: 'Cerrar conteo del efectivo' }).click()
    await expect(page.getByRole('button', { name: 'Cerrar Día', exact: true })).toBeDisabled()
    await page.getByLabel('Fecha del cierre:').fill(fechaB)
    await page.getByRole('button', { name: 'Contar el efectivo' }).click()
    await page.getByRole('button', { name: 'Sumar 1 a $10.000', exact: true }).click({ clickCount: 2 })
    await page.getByRole('button', { name: 'Cerrar conteo del efectivo' }).click()
    await page.getByLabel('Fecha del cierre:').fill(fechaA)
    await page.getByRole('button', { name: 'Contar el efectivo' }).click()
    const cantidad = page.getByRole('button', { name: 'Sumar 1 a $10.000', exact: true }).locator('..').getByRole('spinbutton')
    await expect(cantidad).toHaveValue('1')
    await page.getByRole('button', { name: /Listo.*Terminar conteo/ }).click()
    await page.reload()
    await expect(page.getByText('Tu conteo del efectivo')).toBeVisible()
    await expect(page.getByText('Cuadra — Todo coincide', { exact: true })).toBeVisible()
    await llenarConteosReporte(page) // #1183: los conteos del Reporte Jefes no se guardan como borrador
    await expect(page.getByRole('button', { name: 'Cerrar Día', exact: true })).toBeEnabled()
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath('arqueo-restaurado.png'), fullPage: true })
  })

  test('cero necesita Listo y queda en el cierre del servidor, sin recrear borrador', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, `/cierre?fecha=${fechaA}`)
    await page.getByRole('button', { name: 'Contar el efectivo' }).click()
    await page.getByRole('button', { name: 'Cerrar conteo del efectivo' }).click()
    await expect(page.getByRole('button', { name: 'Cerrar Día', exact: true })).toBeDisabled()
    await page.getByRole('button', { name: 'Contar el efectivo' }).click()
    await page.getByRole('button', { name: /Listo.*Terminar conteo/ }).click()
    await llenarConteosReporte(page) // #1183
    await page.getByRole('button', { name: 'Cerrar Día', exact: true }).click()
    const dialogo = page.getByRole('dialog', { name: 'Confirmar cierre del día' })
    await dialogo.getByRole('checkbox').check()
    await dialogo.getByRole('button', { name: 'Confirmar cierre', exact: true }).click()
    await expect(page.getByTestId('reporte-recien-cerrado')).toBeVisible({ timeout: 30000 }) // #1183
    const guardado = await prisma.cierreDia.findUniqueOrThrow({ where: { fecha: new Date(`${fechaA}T05:00:00Z`) } })
    expect(guardado.reporte).toMatchObject({ totalContado: 0, diferenciaArqueo: -10000 })
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Día cerrado' })).toBeVisible()
    expect(await page.evaluate(fecha => Object.keys(sessionStorage).some(k => k.startsWith('bambu:arqueo-borrador:') && k.endsWith(`:${fecha}`)), fechaA)).toBe(false)
  })

  test('cambiar la base actualiza la diferencia y conserva las cantidades físicas', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, `/cierre?fecha=${fechaA}`)
    await page.getByRole('button', { name: 'Contar el efectivo' }).click()
    await page.getByRole('button', { name: 'Sumar 1 a $10.000', exact: true }).click()
    await page.getByRole('button', { name: /Listo.*Terminar conteo/ }).click()
    await expect(page.getByText('Cuadra — Todo coincide', { exact: true })).toBeVisible()
    // Simula la edición de la base por otra sesión; no sustituye el conteo de la persona.
    await prisma.config.update({ where: { clave: `BASE_DIA_${fechaA}` }, data: { valor: '15000' } })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(page.getByTestId('efectivo-debe-haber')).toContainText('15.000')
    await expect(page.getByText('Diferencia pendiente de confirmar')).toBeVisible()
    await expect(page.getByText(/^Falta\s*\$\s*5\.000$/)).not.toBeVisible()
    await page.getByRole('button', { name: 'Revisar conteo' }).click()
    await expect(page.getByRole('spinbutton', { name: 'Cantidad de $10.000' })).toHaveValue('1')
    await page.getByRole('button', { name: /Listo.*Terminar conteo/ }).click()
    await expect(page.getByRole('alertdialog', { name: 'Confirmar conteo sin cambios' })).toBeVisible()
    await page.getByRole('button', { name: 'Sí, confirmar' }).click()
    await expect(page.getByText(/^Falta\s*\$\s*5\.000$/)).toBeVisible()
  })

  test('billetes, controles y subtotales caben con cantidades altas', async ({ page, isMobile }, info) => {
    await loginAs(page, 'admin')
    await goto(page, `/cierre?fecha=${fechaA}`)
    await page.getByRole('button', { name: 'Contar el efectivo' }).click()
    const fila = page.getByRole('button', { name: 'Sumar 1 a $10.000', exact: true }).locator('../..')
    await fila.getByRole('spinbutton').fill('1234')
    for (const width of isMobile ? [320, 390] : [1280]) {
      await page.setViewportSize({ width, height: isMobile ? 844 : 960 })
      await expect.poll(() => fila.evaluate(el => {
        const imagen = el.querySelector('svg[role="img"]')?.getBoundingClientRect()
        const controles = el.querySelector('input')?.parentElement?.getBoundingClientRect()
        const subtotal = el.lastElementChild?.getBoundingClientRect()
        const etiqueta = Array.from(el.children).find(n => n.tagName === 'SPAN' && n !== el.lastElementChild)?.getBoundingClientRect()
        const limite = el.getBoundingClientRect()
        return Boolean(imagen && controles && subtotal
          && imagen.right <= controles.left + 1
          && (!etiqueta?.width || imagen.right <= etiqueta.left + 1)
          && subtotal.left >= limite.left && subtotal.right <= limite.right + 1
          && el.scrollWidth <= el.clientWidth + 1)
      })).toBe(true)
      await page.screenshot({ path: info.outputPath(`modal-${width}.png`) })
    }
    await page.getByRole('button', { name: 'Reiniciar', exact: true }).click()
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click()
    await expect(fila.getByRole('spinbutton')).toHaveValue('1234')
    await page.getByRole('button', { name: 'Reiniciar', exact: true }).click()
    await page.getByRole('button', { name: 'Sí, reiniciar', exact: true }).click()
    await expect(fila.getByRole('spinbutton')).toHaveValue('')
  })
})
