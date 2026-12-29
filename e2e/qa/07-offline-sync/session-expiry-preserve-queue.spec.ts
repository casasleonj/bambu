import { test, expect, type Page, type Request } from '@playwright/test'
import { BASE, login, prisma } from '../../fixtures-paranoid'
import { setupEmbarque, clearOfflineDb, mockGeolocation, guardarVentaLibreOffline } from './helpers'
import type { OfflineRequest, FailedItem, ComandoRutaPendiente } from '../../../src/lib/db/offline'

function leerColas(page: Page) {
  return page.evaluate(() => new Promise<{
    pendientes: OfflineRequest[]; fallidos: FailedItem[]; comandos: ComandoRutaPendiente[]
  }>((resolve, reject) => {
    const abrir = indexedDB.open('BambuOfflineDB')
    abrir.onupgradeneeded = () => abrir.transaction?.abort()
    abrir.onerror = () => reject(abrir.error)
    abrir.onsuccess = () => {
      const db = abrir.result
      const tx = db.transaction(['requestQueue', 'failedItems', 'comandosRuta'], 'readonly')
      const pendientes = tx.objectStore('requestQueue').getAll()
      const fallidos = tx.objectStore('failedItems').getAll()
      const comandos = tx.objectStore('comandosRuta').getAll()
      tx.onabort = () => { db.close(); reject(tx.error) }
      tx.oncomplete = () => { db.close(); resolve({ pendientes: pendientes.result, fallidos: fallidos.result, comandos: comandos.result }) }
    }
  }))
}

function esVenta(request: Request, offlineId: string) {
  return request.method() === 'POST' && new URL(request.url()).pathname === '/api/pedidos/venta-libre' &&
    request.postDataJSON()?.offlineId === offlineId
}

async function prepararVenta(page: Page) {
  await mockGeolocation(page)
  // No revocar una credencial compartida por el caché de autenticación del worker.
  await login(page, 'repartidor', 'rep123')
  await page.goto('/repartidor')
  await expect(page.getByTestId('btn-venta-libre').first()).toBeVisible()
  const sesion = await (await page.request.get(`${BASE}/api/auth/session`)).json()
  expect(sesion.authStatus).toBe('valid')
  const ownerId: string = sesion.user.id
  const sessionId: string = sesion.user.sessionId
  expect(ownerId).toBeTruthy()
  expect(sessionId).toBeTruthy()
  await guardarVentaLibreOffline(page)
  const inicial = await leerColas(page)
  expect(inicial.pendientes).toHaveLength(1)
  expect(inicial.fallidos).toHaveLength(0)
  const pendiente = inicial.pendientes[0]
  expect(pendiente).toMatchObject({ ownerId, localEndpoint: 'venta-libre' })
  expect(pendiente.offlineId).toBeTruthy()
  expect(await prisma.pedido.count({ where: { offlineId: pendiente.offlineId } })).toBe(0)
  return { ownerId, sessionId, pendiente, comandos: inicial.comandos }
}

async function conservarVenta(page: Page, pendiente: OfflineRequest, comandos: ComandoRutaPendiente[]) {
  const colas = await leerColas(page)
  expect(colas.pendientes).toHaveLength(1)
  expect(colas.pendientes[0]).toMatchObject({
    offlineId: pendiente.offlineId, ownerId: pendiente.ownerId, body: pendiente.body,
    url: pendiente.url, localEndpoint: pendiente.localEndpoint, attempts: pendiente.attempts ?? 0, authRejections: 1,
  })
  expect(colas.fallidos).toHaveLength(0)
  expect(colas.comandos).toEqual(comandos)
  expect(await prisma.pedido.count({ where: { offlineId: pendiente.offlineId } })).toBe(0)
}

test.describe('M7 session expiry preserve queue', () => {
  test.beforeAll(() => {
    expect(['localhost', '127.0.0.1']).toContain(new URL(process.env.DATABASE_URL!).hostname)
    expect(['localhost', '127.0.0.1']).toContain(new URL(BASE).hostname)
  })
  test.beforeEach(async ({ page }) => {
    await setupEmbarque(page)
  })
  test.afterEach(async ({ page }) => {
    await clearOfflineDb(page)
  })

  test('401 temporal: verifica sesión real sin logout y reenvía la venta de su dueño una sola vez', async ({ page }) => {
    const { ownerId, sessionId, pendiente, comandos } = await prepararVenta(page)
    let rechazada = false
    await page.route('/api/pedidos/venta-libre', async route => {
      if (!rechazada && esVenta(route.request(), pendiente.offlineId)) {
        expect(route.request().headers()['x-bambu-owner-id']).toBe(ownerId)
        rechazada = true
        await route.fulfill({ status: 401, json: { error: 'unauthorized' } })
        return
      }
      await route.continue()
    })
    const comprobacion = page.waitForResponse(r => rechazada && r.url().endsWith('/api/auth/session'))
    await page.context().setOffline(false)
    const boton = page.getByTestId('btn-sync-repartidor').first()
    await expect(boton).toBeEnabled()
    await boton.click()
    const verificada = await (await comprobacion).json()
    expect(verificada.authStatus).toBe('valid')
    expect(verificada.user).toMatchObject({ id: ownerId, sessionId })
    await expect(page).toHaveURL(/\/repartidor/)
    await expect(boton).toBeEnabled()
    await conservarVenta(page, pendiente, comandos)
    await page.unroute('/api/pedidos/venta-libre')

    const replay = page.waitForResponse(r => esVenta(r.request(), pendiente.offlineId))
    await boton.click()
    expect((await replay).ok()).toBe(true)
    await expect.poll(async () => (await leerColas(page)).pendientes.length).toBe(0)
    expect((await leerColas(page)).fallidos).toHaveLength(0)
    expect(await prisma.pedido.count({ where: { offlineId: pendiente.offlineId } })).toBe(1)
    const otraVez = await page.evaluate(id => window.__bambu!.syncWithServer(id), ownerId)
    expect(otraVez).toMatchObject({ synced: 0, remaining: 0 })
    expect(await prisma.pedido.count({ where: { offlineId: pendiente.offlineId } })).toBe(1)
    expect((await (await page.request.get(`${BASE}/api/auth/session`)).json()).user.sessionId).toBe(sessionId)
  })

  test('401 por revocación real: exige login y conserva intacta la venta pendiente', async ({ page }) => {
    const { ownerId, sessionId, pendiente, comandos } = await prepararVenta(page)
    let replays = 0
    let revocadas = 0
    // Dejar que la API real rechace la credencial, no simular su revocación.
    await page.route('/api/pedidos/venta-libre', async route => {
      if (esVenta(route.request(), pendiente.offlineId)) {
        replays++
        if (replays === 1) revocadas = (await prisma.sesionActiva.deleteMany({ where: { usuarioId: ownerId, sessionId } })).count
      }
      await route.continue()
    })
    const rechazo = page.waitForResponse(r => esVenta(r.request(), pendiente.offlineId) && r.status() === 401)
    await page.context().setOffline(false)
    const boton = page.getByTestId('btn-sync-repartidor').first()
    await expect(boton).toBeEnabled()
    await boton.click()
    await rechazo
    await expect(page).toHaveURL(/\/login\?reason=expired/)
    await expect(page.getByRole('status')).toContainText('Tu sesión expiró')
    expect(replays).toBe(1)
    expect(revocadas).toBe(1)
    await conservarVenta(page, pendiente, comandos)

    await page.unroute('/api/pedidos/venta-libre')
    await login(page, 'repartidor', 'rep123')
    await page.goto('/repartidor')
    await expect(page.getByTestId('btn-sync-repartidor').first()).toBeEnabled()
    const nueva = await (await page.request.get(`${BASE}/api/auth/session`)).json()
    expect(nueva.user.id).toBe(ownerId)
    expect(nueva.user.sessionId).not.toBe(sessionId)
    await conservarVenta(page, pendiente, comandos)
  })
})
