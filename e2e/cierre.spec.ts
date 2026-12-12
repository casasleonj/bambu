// @tests api/cierre, api/cierre-dia, api/embarque, api/pedido, api/trabajador
import { test, expect, loginAs, goto, apiPost, apiGet, resetDatabase, registrarBaseDia, CONTEOS_REPORTE_E2E, conConteosReporte } from './fixtures'

let _uniqueDateOffset = 0
function getUniqueFutureDate(): string {
  const d = new Date()
  d.setDate(d.getDate() + 1 + _uniqueDateOffset++)
  return d.toISOString().split('T')[0]
}

test.describe('Cierre', () => {
  test.describe.configure({ mode: 'serial' })

  test.use({ storageState: { cookies: [], origins: [] } })

  test.beforeAll(() => {
    resetDatabase()
  })

  test('page loads', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/cierre')
    await expect(page.getByRole('heading', { name: /^Cierre del día$/i, level: 1 })).toBeVisible({ timeout: 10000 })
    await expect(page.locator('text=Resumen del dinero del día').first()).toBeVisible({ timeout: 5000 })
  })

  test('admin sees cerrar dia button', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/cierre')
    const cerrarBtn = page.locator('button:has-text("Cerrar Día")')
    if (await cerrarBtn.count() === 0) {
      const yaCerrado = page.locator('text=Día ya cerrado')
      if (await yaCerrado.isVisible({ timeout: 2000 }).catch(() => false)) {
        test.skip()
        return
      }
    }
    await expect(cerrarBtn).toBeVisible({ timeout: 5000 })
  })

  // FIX: PR #126 (Known Issue #25 backlog) removió view:cierre de ASISTENTE
  // (decisión de negocio confirmada por el usuario, ver
  // src/lib/__tests__/permissions.test.ts "NO puede ver cierre ni productos").
  // src/proxy.ts redirige cualquier ruta no permitida a getRedirectForRole(role),
  // que para ASISTENTE es '/dashboard' -- este test asumía lo contrario y
  // nunca se actualizó tras ese cambio, bloqueando (mode: 'serial') los 7
  // tests siguientes de este archivo.
  test('asistente NO puede acceder a cierre -> redirect a /dashboard', async ({ page }) => {
    await loginAs(page, 'asistente')
    await page.waitForTimeout(300)
    await goto(page, '/cierre')
    await page.waitForURL('**/dashboard', { timeout: 10000 })
    expect(page.url()).toContain('/dashboard')
  })

  test('admin can input stock', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/cierre')
    const yaCerrado = page.locator('text=Día ya cerrado')
    if (await yaCerrado.isVisible({ timeout: 2000 }).catch(() => false)) {
      test.skip()
      return
    }
    const stockSection = page.locator('text="Inventario"')
    if (await stockSection.count() === 0) {
      test.skip()
      return
    }
    const stockInputs = page.locator('input[type="number"]')
    if (await stockInputs.count() > 0) {
      const firstInput = stockInputs.first()
      await firstInput.fill('50')
      await expect(firstInput).toHaveValue('50')
    }
  })

  test('admin can close day via API', async ({ page }) => {
    await loginAs(page, 'admin')
    const fecha = getUniqueFutureDate()
    await registrarBaseDia(page, fecha, 100000) // #688
    const res = await apiPost(page, '/api/cierre', { conteosReporte: CONTEOS_REPORTE_E2E,
      fecha,
      baseDia: 100000,
      comisiones: 8000,
      salarios: 0,
      stockIniAgua: 200,
      prodAgua: 150,
      stockFinAgua: 180,
      stockIniHielo: 100,
      prodHielo: 80,
      stockFinHielo: 90,
    })
    if (res.status() === 409) {
      test.skip()
      return
    }
    expect(res.status()).toBe(201)
  })

  test('double close same day fails', async ({ page }) => {
    await loginAs(page, 'admin')
    const fecha = getUniqueFutureDate()
    await registrarBaseDia(page, fecha, 100000) // #688
    const data = {
      fecha,
      baseDia: 100000,
      comisiones: 0,
      salarios: 0,
      stockIniAgua: 0,
      prodAgua: 0,
      stockFinAgua: 0,
      stockIniHielo: 0,
      prodHielo: 0,
      stockFinHielo: 0,
    }
    const res1 = await apiPost(page, '/api/cierre', conConteosReporte(data))
    if (res1.status() === 409) {
      const res2 = await apiPost(page, '/api/cierre', conConteosReporte(data))
      expect(res2.status()).toBe(409)
    } else if (res1.ok()) {
      const res2 = await apiPost(page, '/api/cierre', conConteosReporte(data))
      // Sequential validation returns 400 for same-day before duplicate check runs
      expect([400, 409]).toContain(res2.status())
    } else {
      test.skip()
    }
  })

  test('ver reporte para imprimir', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/cierre')
    const yaCerrado = page.locator('text=Día ya cerrado')
    if (await yaCerrado.isVisible({ timeout: 2000 }).catch(() => false)) {
      // #1183: el día cerrado ofrece el Reporte Jefes y ya no lleva al Dashboard.
      await expect(page.getByTestId('ver-reporte-jefes')).toBeVisible()
      await expect(page.locator('button:has-text("Volver al Dashboard")')).toHaveCount(0)
      return
    }
    const reporteBtn = page.locator('button:has-text("Ver Reporte para Imprimir")')
    if (await reporteBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
      await expect(reporteBtn).toBeVisible()
    }
  })

  test('arqueo de caja', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/cierre')
    const yaCerrado = page.locator('text=Día ya cerrado')
    if (await yaCerrado.isVisible({ timeout: 2000 }).catch(() => false)) {
      test.skip()
      return
    }
    const arqueoSection = page.locator('text=Conteo del efectivo')
    if (await arqueoSection.isVisible({ timeout: 5000 }).catch(() => false)) {
      await expect(arqueoSection).toBeVisible()
    }
  })

  test('cierre blocked by open embarques', async ({ page }) => {
    test.setTimeout(120000)
    await loginAs(page, 'admin')
    const trabajador = await (async () => {
      const res = await apiGet(page, '/api/trabajadores')
      const body = await res.json()
      return body.trabajadores?.[0]
    })()
    if (!trabajador) {
      test.skip()
      return
    }
    const embarqueRes = await apiPost(page, '/api/embarques', { trabajadorId: trabajador.id })
    if (!embarqueRes.ok()) {
      test.skip()
      return
    }
    const today = new Date().toISOString().split('T')[0]
    await registrarBaseDia(page, today, 100000) // #688
    const cierreRes = await apiPost(page, '/api/cierre', { conteosReporte: CONTEOS_REPORTE_E2E,
      fecha: today,
      baseDia: 100000,
      comisiones: 0,
      salarios: 0,
      stockIniAgua: 0,
      prodAgua: 0,
      stockFinAgua: 0,
      stockIniHielo: 0,
      prodHielo: 0,
      stockFinHielo: 0,
    })
    const cierreBody = await cierreRes.json()
    const blocked = cierreRes.status() === 400 || (cierreBody?.error && cierreBody.error.includes('embarque'))
    expect(blocked).toBeTruthy()
  })

  test('post-cierre: ventas nocturnas aparecen despues del cierre', async ({ page }) => {
    await loginAs(page, 'admin')
    const fecha = getUniqueFutureDate()
    await registrarBaseDia(page, fecha, 50000) // #688
    // 1. Cerrar el día
    const cierreRes = await apiPost(page, '/api/cierre', { conteosReporte: CONTEOS_REPORTE_E2E,
      fecha,
      baseDia: 50000,
      comisiones: 0,
      salarios: 0,
      stockIniAgua: 0,
      prodAgua: 0,
      stockFinAgua: 0,
      stockIniHielo: 0,
      prodHielo: 0,
      stockFinHielo: 0,
    })
    if (cierreRes.status() === 409) {
      test.skip()
      return
    }
    expect(cierreRes.status()).toBe(201)

    // 2. Crear un pedido post-cierre
    const pedidoRes = await apiPost(page, '/api/pedidos', {
      clienteId: 'CONSUMIDOR_FINAL',
      canal: 'PUNTO',
      origen: 'VENTA_RAPIDA',
      items: [{ producto: 'PACA_AGUA', cantidad: 1 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 5000 }],
    })
    expect(pedidoRes.status()).toBe(201)

    // 3. Verificar post-cierre via API
    const cierreGetRes = await apiGet(page, `/api/cierre?fecha=${fecha}`)
    expect(cierreGetRes.status()).toBe(200)
    const cierreData = await cierreGetRes.json()
    expect(cierreData.cierre).toBeTruthy()
    expect(cierreData.cierre.postCierre).toBeTruthy()
    expect(cierreData.cierre.postCierre.pedidos.length).toBeGreaterThan(0)
  })
})
