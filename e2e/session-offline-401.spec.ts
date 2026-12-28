// @tests #760 — Un 401 de la cola offline no equivale a una sesión vencida.
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import type { Page } from '@playwright/test'
import { test, expect, login, skipBaseCaja, createCliente, BASE, waitForAuthenticatedShell } from './fixtures'

const db = new PrismaClient()

test.beforeAll(() => {
  // La prueba de revocación toca una sola sesión creada para QA.
  // Nunca ejecutar contra producción ni una base remota.
  expect(['localhost', '127.0.0.1']).toContain(new URL(process.env.DATABASE_URL!).hostname)
  expect(['localhost', '127.0.0.1']).toContain(new URL(BASE).hostname)
})
test.afterAll(() => db.$disconnect())

async function prepararPedidoPendiente(page: Page) {
  await skipBaseCaja(page)
  // Login nuevo, no se revoca una cookie del caché de fixtures de otros tests.
  await login(page, 'admin', 'admin123')
  await waitForAuthenticatedShell(page)
  await page.waitForFunction(() => window.__bambu !== undefined)
  await page.evaluate(() => window.__bambu!.clearQueues())

  const sesion = await (await page.request.get(`${BASE}/api/auth/session`)).json()
  expect(sesion.authStatus).toBe('valid')
  const ownerId: string = sesion.user.id
  const sessionId: string = sesion.user.sessionId
  expect(ownerId).toBeTruthy()
  expect(sessionId).toBeTruthy()

  const creado = await createCliente(page)
  const clienteId = creado.cliente?.id || creado.data?.id
  expect(clienteId).toBeTruthy()
  const offlineId = randomUUID()
  // Simular pérdida de conexión solamente al guardar el pedido sintético.
  await page.route('**/api/pedidos', route => route.request().method() === 'POST'
    ? route.abort('failed')
    : route.continue())
  try {
    const resultado = await page.evaluate(async ({ clienteId, ownerId, offlineId }) =>
      window.__bambu!.fetchResilient('/api/pedidos', {
        method: 'POST',
        localEndpoint: 'crear-pedido',
        ownerId,
        body: { clienteId, canal: 'DOMICILIO', items: [{ producto: 'PACA_AGUA', cantidad: 1 }], offlineId },
      }), { clienteId, ownerId, offlineId })
    expect(resultado.status).toBe('offline')
  } finally {
    await page.unroute('**/api/pedidos')
  }
  const pendientes = await page.evaluate(() => window.__bambu!.getRequestQueue())
  expect(pendientes).toHaveLength(1)
  expect(pendientes[0]).toMatchObject({ offlineId, ownerId, localEndpoint: 'crear-pedido' })
  expect(await db.pedido.count({ where: { offlineId } })).toBe(0)
  return { ownerId, sessionId, offlineId, cuerpo: pendientes[0].body }
}

test('401 temporal: verifica sesión real, conserva el pedido de su dueño y sincroniza una sola vez', async ({ page }) => {
  const { ownerId, sessionId, offlineId, cuerpo } = await prepararPedidoPendiente(page)

  let primer401 = false
  await page.route('**/api/pedidos', async route => {
    if (route.request().method() === 'POST' && !primer401) {
      expect(route.request().headers()['x-bambu-owner-id']).toBe(ownerId)
      primer401 = true
      await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { message: 'No autorizado' } }) })
      return
    }
    await route.continue()
  })
  // No interceptar auth/session: el guard debe verificar el servidor mismo.
  const comprobacion = page.waitForResponse(r => primer401 && r.url().endsWith('/api/auth/session'), { timeout: 15000 })
  const intento = await page.evaluate(id => window.__bambu!.syncWithServer(id), ownerId)
  expect(intento).toMatchObject({ sessionVerificationRequired: true, sessionExpired: false, remaining: 1, drained: false })
  const verificada = await (await comprobacion).json()
  expect(verificada.authStatus).toBe('valid')
  expect(verificada.user).toMatchObject({ id: ownerId, sessionId })
  await expect(page).not.toHaveURL(/\/login/)
  await expect(page.getByTestId('user-menu')).toBeVisible()
  const conserva = await page.evaluate(() => window.__bambu!.getRequestQueue())
  expect(conserva).toHaveLength(1)
  expect(conserva[0]).toMatchObject({ offlineId, ownerId, body: cuerpo, attempts: 0 })
  expect(await db.pedido.count({ where: { offlineId } })).toBe(0)

  await page.unroute('**/api/pedidos')
  const reintento = await page.evaluate(id => window.__bambu!.syncWithServer(id), ownerId)
  expect(reintento).toMatchObject({ synced: 1, remaining: 0, drained: true })
  expect(await db.pedido.count({ where: { offlineId } })).toBe(1)
  expect(await page.evaluate(() => window.__bambu!.getRequestQueue())).toHaveLength(0)
  const otraVez = await page.evaluate(id => window.__bambu!.syncWithServer(id), ownerId)
  expect(otraVez).toMatchObject({ synced: 0, remaining: 0 })
  expect(await db.pedido.count({ where: { offlineId } })).toBe(1)
  expect((await (await page.request.get(`${BASE}/api/auth/session`)).json()).user.sessionId).toBe(sessionId)
})

test('401 tras revocación real exige login y no reenvía ni descarta el comando', async ({ page }) => {
  const { ownerId, sessionId, offlineId, cuerpo } = await prepararPedidoPendiente(page)
  // Revocar justo cuando comienza el replay para que un poll anterior no
  // navegue antes de que la cola pueda recibir el 401 real del servidor.
  let postReplays = 0
  let revocadas = 0
  await page.route('**/api/pedidos', async route => {
    if (route.request().method() === 'POST') {
      postReplays++
      if (postReplays === 1) revocadas = (await db.sesionActiva.deleteMany({ where: { sessionId, usuarioId: ownerId } })).count
    }
    await route.continue()
  })
  const rechazo = page.waitForResponse(r => r.url().endsWith('/api/pedidos') && r.request().method() === 'POST' && r.status() === 401)
  // El guard puede navegar durante la evaluación; esperar por la respuesta y la URL.
  await page.evaluate(id => { void window.__bambu!.syncWithServer(id) }, ownerId)
  await rechazo
  await expect(page).toHaveURL(/\/login\?reason=expired/)
  await expect(page.getByRole('status')).toContainText('Tu sesión expiró')
  expect(postReplays).toBe(1)
  expect(revocadas).toBe(1)
  expect(await db.pedido.count({ where: { offlineId } })).toBe(0)

  // El login no monta ConnectivityIndicator; comprobar persistencia local
  // sin reautenticar ni cambiar datos. IndexedDB ya se creó al encolar.
  const conserva = await page.evaluate(ref => new Promise<unknown>((resolve, reject) => {
    const abrir = indexedDB.open('BambuOfflineDB')
    abrir.onerror = () => reject(abrir.error)
    abrir.onsuccess = () => {
      const base = abrir.result
      const req = base.transaction('requestQueue', 'readonly').objectStore('requestQueue').index('offlineId').get(ref)
      req.onerror = () => { base.close(); reject(req.error) }
      req.onsuccess = () => { base.close(); resolve(req.result) }
    }
  }), offlineId)
  expect(conserva).toMatchObject({ offlineId, ownerId, body: cuerpo, attempts: 0 })
})
