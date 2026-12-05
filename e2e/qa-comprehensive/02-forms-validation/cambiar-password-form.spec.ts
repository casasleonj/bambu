/**
 * Tier 2: Forms Validation - Cambiar Contraseña
 *
 * #988: este archivo tenía dos defectos que lo dejaban ciego al bug real:
 *  1. usaba `apiPost` contra endpoints cuyos handlers son PATCH (reset) y PUT (cambio);
 *  2. ningún caso enviaba el formulario ni comprobaba un cambio exitoso, nuevo
 *     login y desbloqueo — justo el hueco por donde pasó el defecto.
 *
 * Ahora: métodos correctos, recorrido positivo completo por la UI y verificación
 * del estado persistido. Las cuentas son sintéticas.
 */
import { test, expect, loginAsAdmin, apiPost, apiPatch, apiPut, expectStatus, BASE } from '../00-fixtures'

/** Crea una cuenta, la deja con contraseña temporal y devuelve sus datos. */
async function crearCuentaConTemporal(page: Parameters<typeof loginAsAdmin>[0]) {
  const username = `cp988_${Date.now() % 1000000}`
  const createRes = await apiPost(page, '/api/users', {
    username,
    nombre: 'CP988',
    apellido: 'Sintético',
    rol: 'ASISTENTE',
    password: 'test123',
  })
  expect([200, 201]).toContain(createRes.status())
  const payload = await createRes.json()
  const user = payload.user || payload

  // #988: reset-password es PATCH, no POST.
  const resetRes = await apiPatch(page, `/api/users/${user.id}/reset-password`, {})
  expect(resetRes.status()).toBe(200)
  const resetBody = await resetRes.json()
  const temporal = resetBody.password ?? resetBody.newPassword ?? resetBody.data?.password
  expect(temporal).toBeTruthy()

  return { username, userId: user.id, temporal }
}

async function iniciarSesion(page: Parameters<typeof loginAsAdmin>[0], username: string, password: string) {
  await page.goto(`${BASE}/login`)
  await page.fill('input[type="text"]', username)
  await page.fill('input[type="password"]', password)
  await page.click('button[type="submit"]')
}

test.describe('Form Validation - Cambiar Contraseña', () => {
  test('TC-CP-01: el formulario NO pide la contraseña temporal y permite guardar', async ({ page }) => {
    await loginAsAdmin(page)
    const { username, temporal } = await crearCuentaConTemporal(page)

    await iniciarSesion(page, username, temporal)
    await expect(page).toHaveURL(/\/cambiar-contrasena/, { timeout: 15000 })

    // #988: el recorrido que faltaba. Solo dos campos.
    await expect(page.locator('#newPassword')).toBeVisible()
    await expect(page.locator('#confirmNewPassword')).toBeVisible()
    // No debe existir un campo de contraseña actual.
    await expect(page.locator('#currentPassword')).toHaveCount(0)
    await expect(page.locator('input[name="currentPassword"]')).toHaveCount(0)

    const nueva = 'NuevaSegura988'
    await page.fill('#newPassword', nueva)
    await page.fill('#confirmNewPassword', nueva)
    await page.getByRole('button', { name: /Guardar y continuar/i }).click()

    // Cambio exitoso: sale del flujo obligatorio sin otro login.
    await expect(page).not.toHaveURL(/\/cambiar-contrasena/, { timeout: 20000 })

    // Recargar no devuelve al flujo obligatorio (no hay bucle de guard).
    await page.reload()
    await expect(page).not.toHaveURL(/\/cambiar-contrasena/, { timeout: 15000 })
  })

  test('TC-CP-02: nueva contraseña menor a 6 caracteres se rechaza', async ({ page }) => {
    await loginAsAdmin(page)
    const { username, temporal } = await crearCuentaConTemporal(page)
    await iniciarSesion(page, username, temporal)
    await expect(page).toHaveURL(/\/cambiar-contrasena/, { timeout: 15000 })

    const res = await apiPut(page, '/api/auth/force-password-change', {
      newPassword: 'abc',
      confirmNewPassword: 'abc',
    })
    await expectStatus(res, [400, 422])
  })

  test('TC-CP-03: sin sesión ligada a la credencial vigente, el cambio se rechaza', async ({ page }) => {
    // Sin autenticación previa no hay sesión que demuestre identidad.
    const res = await apiPut(page, '/api/auth/force-password-change', {
      newPassword: 'newpass123',
      confirmNewPassword: 'newpass123',
    })
    await expectStatus(res, [400, 401, 403])
  })

  test('TC-CP-04: la nueva igual a la temporal se rechaza sin desbloquear', async ({ page }) => {
    await loginAsAdmin(page)
    const { username, temporal } = await crearCuentaConTemporal(page)
    await iniciarSesion(page, username, temporal)
    await expect(page).toHaveURL(/\/cambiar-contrasena/, { timeout: 15000 })

    const res = await apiPut(page, '/api/auth/force-password-change', {
      newPassword: temporal,
      confirmNewPassword: temporal,
    })
    await expectStatus(res, [400, 422])
    // Sigue en el flujo obligatorio: el rechazo no desbloquea.
    await expect(page).toHaveURL(/\/cambiar-contrasena/)
  })

  test('TC-CP-05: confirmación distinta se rechaza', async ({ page }) => {
    await loginAsAdmin(page)
    const { username, temporal } = await crearCuentaConTemporal(page)
    await iniciarSesion(page, username, temporal)
    await expect(page).toHaveURL(/\/cambiar-contrasena/, { timeout: 15000 })

    const res = await apiPut(page, '/api/auth/force-password-change', {
      newPassword: 'UnaClave988',
      confirmNewPassword: 'OtraClave988',
    })
    await expectStatus(res, [400, 422])
  })

  test('TC-CP-06: tras el cambio, la temporal ya no autentica y la nueva sí', async ({ page }) => {
    await loginAsAdmin(page)
    const { username, temporal } = await crearCuentaConTemporal(page)
    await iniciarSesion(page, username, temporal)
    await expect(page).toHaveURL(/\/cambiar-contrasena/, { timeout: 15000 })

    const nueva = 'Definitiva988'
    const res = await apiPut(page, '/api/auth/force-password-change', {
      newPassword: nueva,
      confirmNewPassword: nueva,
    })
    expect(res.status()).toBe(200)

    // Cerrar sesión y comprobar que la nueva entra y la temporal no.
    await page.context().clearCookies()
    await iniciarSesion(page, username, nueva)
    await expect(page).not.toHaveURL(/\/login/, { timeout: 15000 })

    await page.context().clearCookies()
    await iniciarSesion(page, username, temporal)
    await expect(page).toHaveURL(/\/login/, { timeout: 15000 })
  })
})
