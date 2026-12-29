import { test, expect } from '@playwright/test'
import { loginAs, createEmbarque, apiGet, apiPost, usarStockSintetico } from './fixtures'

/**
 * Venta libre solo corresponde a un embarque EN_RUTA. Oficina puede dejar
 * varias preparaciones ABIERTO; priorizar la misión en ruta del actor real.
 */
async function ensureEmbarqueEnRuta(page: import('@playwright/test').Page, trabajadorId: string) {
  const res = await apiGet(page, '/api/embarques?all=true')
  expect(res.status()).toBe(200)
  const body = await res.json()
  const propios = (body.embarques ?? []).filter((e: { trabajadorId: string }) => e.trabajadorId === trabajadorId)
  const enRuta = propios.find((e: { estado: string }) => e.estado === 'EN_RUTA')
  if (enRuta) return enRuta
  const preparado = propios.find((e: { estado: string }) => e.estado === 'ABIERTO')
    ?? (await createEmbarque(page, trabajadorId)).embarque
  expect(preparado?.id).toBeTruthy()
  const despacho = await apiPost(page, '/api/embarques/' + preparado.id + '/enviar', {})
  expect(despacho.ok(), await despacho.text()).toBe(true)
  return preparado
}

test.describe('Entrega con GPS (repartidor)', () => {
  usarStockSintetico()
  test('captura de GPS aparece en venta libre con geolocalización simulada', async ({ context, page }) => {
    await context.grantPermissions(['geolocation'])
    await context.setGeolocation({ latitude: 4.65, longitude: -74.05 })

    // Tomar el vínculo de la cuenta de reparto real usada por esta prueba.
    await loginAs(page, 'repartidor')
    const sesion = await apiGet(page, '/api/auth/session')
    const repartidorId = (await sesion.json()).user?.id
    expect(repartidorId).toBeTruthy()
    await loginAs(page, 'admin')
    const trabajadoresRes = await apiGet(page, '/api/trabajadores?rol=REPARTIDOR&activo=true')
    expect(trabajadoresRes.status()).toBe(200)
    const trabajadoresBody = await trabajadoresRes.json()
    // /repartidor muestra el embarque del trabajador vinculado al usuario
    // 'repartidor' (`Trabajador.userId`): 'Yesid Ramírez' en el seed principal,
    // 'Carlos Andrés Vargas' en el seed de tests. Buscar por nombre o tomar el
    // primero elegía a veces un repartidor sin usuario y la página mostraba
    // "Sin embarque abierto" con "Venta Libre" deshabilitado (#413).
    const trabajador = trabajadoresBody.trabajadores?.find((t: { userId?: string | null }) => t.userId === repartidorId)
    expect(trabajador?.id, 'no hay un REPARTIDOR vinculado a un usuario').toBeTruthy()

    const embarque = await ensureEmbarqueEnRuta(page, trabajador.id)
    expect(embarque?.id).toBeTruthy()

    // Ingresar como repartidor
    await loginAs(page, 'repartidor')
    await page.goto('/repartidor')
    await page.waitForLoadState('domcontentloaded')
    await expect(page.getByTestId('estado-viaje-activo')).toHaveText('EN RUTA')

    // Abrir modal de venta libre
    // `visible`: en dev, tras el redirect de login a /repartidor + goto, el DOM
    // puede traer una copia oculta del árbol (mismo patrón que menu-reorder).
    const ventaLibreBtn = page.getByTestId('btn-venta-libre').filter({ visible: true }).first()
    await expect(ventaLibreBtn).toBeVisible({ timeout: 10000 })
    await expect(ventaLibreBtn).toBeEnabled({ timeout: 10000 })
    await ventaLibreBtn.click()

    // El botón de captura GPS debe estar visible
    const gpsBtn = page.locator('button:has-text("Capturar GPS")')
    await expect(gpsBtn).toBeVisible({ timeout: 10000 })

    // Simular clic en capturar GPS
    await gpsBtn.click()

    // Verificar que las coordenadas aparecen (formato "4.6500, -74.0500")
    await expect(page.locator('button:has-text("4.65")')).toBeVisible({ timeout: 10000 })
  })
})
