// @tests api/auth/profile, api/auth/force-password-change
import { test, expect, type Page } from '@playwright/test'
import { skipBaseCaja } from './fixtures'

const BASE = process.env.PLAYWRIGHT_TEST_BASE_URL || 'http://localhost:3000'

async function login(page: Page, user: string, pass: string) {
  await page.goto(`${BASE}/login`)
  await page.fill('input[placeholder="Ingrese usuario"]', user)
  await page.fill('input[placeholder="Ingrese contraseña"]', pass)
  await page.click('button[type="submit"]')
  await page.waitForURL('**/dashboard', { timeout: 15000 })
}

async function apiGetAuth(page: Page, path: string) {
  return page.request.get(`${BASE}${path}`)
}

async function apiPutAuth(page: Page, path: string, data: unknown) {
  return page.request.put(`${BASE}${path}`, { data })
}

test.describe('Auth Endpoints', () => {
  test('profile GET requires authentication', async ({ page }) => {
    const res = await apiGetAuth(page, '/api/auth/profile')
    expect(res.status()).toBe(401)
  })

  test('profile PUT requires authentication', async ({ page }) => {
    const res = await apiPutAuth(page, '/api/auth/profile', { nombre: 'Test' })
    expect(res.status()).toBe(401)
  })

  test('profile GET returns user data when authenticated', async ({ page }) => {
    await login(page, 'admin', 'admin123')
    const res = await apiGetAuth(page, '/api/auth/profile')
    expect(res.status()).toBe(200)
    const body = await res.json()
    expect(body.user).toBeDefined()
    expect(body.user.username).toBe('admin')
  })

  test('profile PUT updates display name', async ({ page }) => {
    await login(page, 'admin', 'admin123')
    const res = await apiPutAuth(page, '/api/auth/profile', {
      nombre: 'Admin',
      apellido: 'Test',
    })
    expect(res.status()).toBe(200)
    const body = await res.json()
    expect(body.user.nombre).toBe('Admin')
    expect(body.user.apellido).toBe('Test')
  })

  test('force-password-change requires authentication', async ({ page }) => {
    const res = await apiPutAuth(page, '/api/auth/force-password-change', {
      newPassword: 'newpass123',
      confirmNewPassword: 'newpass123',
    })
    expect(res.status()).toBe(401)
  })

  test('force-password-change rejects when mustChangePassword is false', async ({ page }) => {
    await login(page, 'admin', 'admin123')
    const res = await apiPutAuth(page, '/api/auth/force-password-change', {
      newPassword: 'newpass123',
      confirmNewPassword: 'newpass123',
    })
    expect(res.status()).toBe(400)
    const body = await res.json()
    // apiError() serializa como { success: false, error: { message } }
    const errMsg = typeof body.error === 'string' ? body.error : body.error?.message ?? ''
    expect(errMsg).toContain('No se requiere cambio')
  })

  // #988: el defecto original pasó todos los controles porque no había ningún
  // caso que enviara el cambio de verdad. Este es el recorrido positivo completo,
  // y vive acá (no en qa-comprehensive, que está excluido del CI) para que corra
  // en cada PR.
  test('#988: cambio obligatorio sin repetir la temporal desbloquea la cuenta', async ({ page }) => {
    // El rol ASISTENTE tiene el modal de Base de Caja como OBLIGATORIO: sin esto
    // el modal tapa el formulario e intercepta el clic. `skipBaseCaja` es el
    // mecanismo que el propio repo expone para tests (pre-siembra localStorage y
    // activa `__PLAYWRIGHT_TEST__`, que hace que el modal no se abra).
    await skipBaseCaja(page)
    await login(page, 'admin', 'admin123')

    // Cuenta sintética con contraseña temporal.
    const username = `e988_${Date.now() % 1000000}`
    const create = await page.request.post(`${BASE}/api/users`, {
      data: { username, nombre: 'E988', apellido: 'Sintético', rol: 'ASISTENTE', password: 'test123' },
    })
    expect([200, 201]).toContain(create.status())
    const created = await create.json()
    const userId = (created.user ?? created).id

    const reset = await page.request.patch(`${BASE}/api/users/${userId}/reset-password`, { data: {} })
    expect(reset.status()).toBe(200)
    const resetBody = await reset.json()
    const temporal = resetBody.password ?? resetBody.newPassword ?? resetBody.data?.password
    expect(temporal).toBeTruthy()

    // Entrar con la temporal: el sistema debe exigir el cambio.
    await page.context().clearCookies()
    await page.goto(`${BASE}/login`)
    await page.fill('input[placeholder="Ingrese usuario"]', username)
    await page.fill('input[placeholder="Ingrese contraseña"]', temporal)
    await page.click('button[type="submit"]')
    await page.waitForURL('**/cambiar-contrasena', { timeout: 20000 })

    // El formulario NO debe pedir la contraseña temporal.
    await expect(page.locator('#currentPassword')).toHaveCount(0)

    const nueva = 'E988NuevaClave'
    await page.fill('#newPassword', nueva)
    await page.fill('#confirmNewPassword', nueva)
    // La pantalla de cambio usa AuthShell (un <div>, no <main>) y el modal de
    // Base de Caja tiene otro botón con el mismo texto. El formulario tiene id.
    await page.locator('#newPassword').locator('xpath=ancestor::form').getByRole('button', { name: /Guardar y continuar/i }).click()

    // Cambio exitoso sin otro login.
    await page.waitForURL((url) => !url.pathname.includes('/cambiar-contrasena'), { timeout: 25000 })

    // Sin bucle: recargar no devuelve al flujo obligatorio.
    await page.reload()
    await expect(page).not.toHaveURL(/\/cambiar-contrasena/, { timeout: 15000 })
  })
})
