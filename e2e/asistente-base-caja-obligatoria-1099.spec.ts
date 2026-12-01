import { test, expect } from '@playwright/test'
import { login, resetDatabase } from './fixtures'

// #1099: el ASISTENTE debe ingresar la base de caja al iniciar el día; el ADMIN puede posponerla.
test.describe('Base de caja obligatoria para el ASISTENTE (#1099)', () => {
  test.describe.configure({ mode: 'serial' })
  test.use({ storageState: { cookies: [], origins: [] } })

  test.beforeEach(() => {
    resetDatabase()
  })

  test('el ASISTENTE no puede posponerla: sin «Ahora no», reaparece al recargar y se cierra al guardar', async ({ page }) => {
    await login(page, 'asistente', 'asist123')

    const input = page.locator('#base-dia-input')
    await expect(input).toBeVisible({ timeout: 10000 })
    await expect(input).toHaveValue('')
    await expect(page.getByTestId('base-caja-modal-skip')).toHaveCount(0)
    await expect(page.getByTestId('base-caja-obligatoria')).toContainText('Es lo primero del día')

    // Escape no la cierra.
    await page.keyboard.press('Escape')
    await expect(input).toBeVisible()

    // Recargar sin guardar: vuelve a pedirla.
    await page.reload()
    await expect(page.locator('#base-dia-input')).toBeVisible({ timeout: 10000 })
    await expect(page.getByTestId('base-caja-modal-skip')).toHaveCount(0)

    // Guardar un valor válido cierra el diálogo y no vuelve a aparecer.
    await page.locator('#base-dia-input').fill('120000')
    await page.getByRole('button', { name: 'Guardar y continuar' }).click()
    await expect(page.locator('#base-dia-input')).not.toBeVisible({ timeout: 10000 })
    // Tras recargar la app comprueba la base de hoy (GET /api/config?clave=BASE_DIA_<hoy>); con base guardada no hay diálogo.
    // No se depende de la barra lateral: en móvil está colapsada.
    const comprobacion = page.waitForResponse(r => r.url().includes('/api/config') && r.url().includes('BASE_DIA_'))
    await page.reload()
    await comprobacion
    // La app mantiene conexiones abiertas (tiempo real): no existe «red inactiva». Se cede el turno a React
    // (dos cuadros) para que procese la respuesta antes de comprobar que NO apareció el diálogo.
    await page.evaluate(() => new Promise<void>(res => requestAnimationFrame(() => requestAnimationFrame(() => res()))))
    await expect(page.locator('#base-dia-input')).toHaveCount(0)
  })
})
