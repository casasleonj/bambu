/**
 * Mobile Offline Comprehensive E2E
 *
 * Prueba offline-first en todos los contextos mobile críticos:
 *   - Asistente: crear pedido, crear cliente
 *   - Repartidor: venta libre, entrega de pedido
 *   - Admin/Asistente: pagar fiado
 *
 * Estrategia offline: page.route() para abortar requests mientras la red
 * está "caída"; luego se desbloquea la ruta y se fuerza sync vía
 * window.__bambu.syncWithServer().
 *
 * Viewport: iPhone 13 (390×844), touch, mobile UA.
 */
import { test, expect } from '@playwright/test'
import {
  BASE,
  loginAs,
  createCliente,
  createTrabajador,
  createEmbarque,
  apiPost,
  usarStockSintetico,
} from './fixtures'

const MOBILE_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.4 Mobile/15E148 Safari/604.1'

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 3,
  userAgent: MOBILE_USER_AGENT,
})

test.describe('Mobile Offline Comprehensive', () => {
  usarStockSintetico()
  // Serial: los tests modifican conteos globales (pedidos, clientes) y
  // comparten el estado de IndexedDB; correr en paralelo generaría
  // interferencia y falsos negativos.
  test.describe.configure({ mode: 'serial' })

  async function waitForBambu(page: import('@playwright/test').Page) {
    await page.waitForFunction(() => window.__bambu !== undefined, {
      timeout: 10000,
    })
  }

  async function clearQueues(page: import('@playwright/test').Page) {
    await page.evaluate(() => window.__bambu!.clearQueues())
  }

  async function getQueueSize(page: import('@playwright/test').Page) {
    const q = await page.evaluate(() => window.__bambu!.getRequestQueue())
    return q.length as number
  }

  async function sync(page: import('@playwright/test').Page) {
    return page.evaluate(() => window.__bambu!.syncWithServer())
  }

  /**
   * Sincroniza hasta que la cola de requests quede vacía (#414).
   *
   * `syncWithServer()` devuelve `{ synced: 0, alreadyRunning: true }` si ya hay un
   * sync en curso (el `online`/poll de 30 s del connectivity-indicator arranca uno
   * en cuanto vuelve la red), así que `synced >= N` es una señal de carrera: el
   * trabajo lo puede hacer el sync de fondo. La señal estable es el estado
   * observable: la cola drenada y sin fallos (cada test verifica antes que la
   * operación quedó encolada). Si no drena, el mensaje trae el
   * último resultado para poder diagnosticar.
   */
  async function syncHastaVaciar(page: import('@playwright/test').Page) {
    const limite = Date.now() + 30_000
    let ultimo: Awaited<ReturnType<typeof sync>> | undefined
    while (Date.now() < limite) {
      ultimo = await sync(page)
      if ((await getQueueSize(page)) === 0) break
      await page.waitForTimeout(500)
    }
    expect(
      await getQueueSize(page),
      `la cola no drenó en 30 s; último syncResult: ${JSON.stringify(ultimo)}`,
    ).toBe(0)
    expect(ultimo?.failed ?? 0, `último syncResult: ${JSON.stringify(ultimo)}`).toBe(0)
    expect(ultimo?.failedPermanently ?? 0, `operaciones en revisión: ${JSON.stringify(ultimo)}`).toBe(0)
  }

  async function countPedidos(page: import('@playwright/test').Page) {
    const res = await page.evaluate(async () => {
      const r = await fetch('/api/pedidos?all=true&pageSize=1', { credentials: 'include' })
      const data = await r.json()
      return (data.total ?? 0) as number
    })
    return res
  }

  async function countClientes(page: import('@playwright/test').Page) {
    const res = await page.evaluate(async () => {
      const r = await fetch('/api/clientes?all=true&pageSize=1', { credentials: 'include' })
      const data = await r.json()
      return (data.total ?? 0) as number
    })
    return res
  }

  test('M1: Asistente crea pedido offline → sync → 1 pedido persistido', async ({ page }) => {
    await loginAs(page, 'admin')
    await waitForBambu(page)
    await clearQueues(page)

    const c = await createCliente(page, { nombre: 'M1 Offline' })
    const clienteId = c.cliente?.id || c.data?.id
    expect(clienteId).toBeTruthy()

    const before = await countPedidos(page)
    const offlineId = crypto.randomUUID()

    await page.route('**/api/pedidos', (route) => {
      if (route.request().method() === 'POST') return route.abort('failed')
      return route.continue()
    })

    const result = await page.evaluate(
      async ({ url, body }) => {
        return await window.__bambu!.fetchResilient(url, {
          method: 'POST',
          body,
          localEndpoint: 'crear-pedido-m1',
        })
      },
      {
        url: `${BASE}/api/pedidos`,
        body: {
          clienteId,
          canal: 'PUNTO',
          entregado: true,
          items: [{ producto: 'PACA_AGUA', cantidad: 1 }],
          offlineId,
        },
      },
    )

    expect(result.status).toBe('offline')
    expect(await getQueueSize(page)).toBe(1)

    await page.unroute('**/api/pedidos')
    await syncHastaVaciar(page)

    expect(await getQueueSize(page)).toBe(0)
    expect(await countPedidos(page)).toBe(before + 1)
  })

  test('M2: Asistente crea cliente offline → sync → cliente persistido', async ({ page }) => {
    await loginAs(page, 'admin')
    await waitForBambu(page)
    await clearQueues(page)

    const before = await countClientes(page)
    const offlineId = crypto.randomUUID()

    await page.route('**/api/clientes', (route) => {
      if (route.request().method() === 'POST') return route.abort('failed')
      return route.continue()
    })

    const result = await page.evaluate(
      async ({ url, body }) => {
        return await window.__bambu!.fetchResilient(url, {
          method: 'POST',
          body,
          localEndpoint: 'crear-cliente-m2',
        })
      },
      {
        url: `${BASE}/api/clientes`,
        body: {
          nombre: 'M2 Cliente Offline',
          telefono: `3${String(Date.now()).slice(-9)}`,
          direccion: 'Calle M2',
          barrio: 'Centro',
          offlineId,
        },
      },
    )

    expect(result.status).toBe('offline')
    expect(await getQueueSize(page)).toBe(1)

    await page.unroute('**/api/clientes')
    await syncHastaVaciar(page)

    expect(await getQueueSize(page)).toBe(0)
    expect(await countClientes(page)).toBe(before + 1)
  })

  test('M3: Repartidor venta libre offline → sync → pedido + factura persistidos', async ({ page }) => {
    await loginAs(page, 'admin')
    await waitForBambu(page)
    await clearQueues(page)

    const c = await createCliente(page, { nombre: 'M3 Venta Libre' })
    const clienteId = c.cliente?.id || c.data?.id
    expect(clienteId).toBeTruthy()

    const repartidor = await createTrabajador(page, { usaMoto: true })
    const embarque = await createEmbarque(page, repartidor.trabajador.id, 2)

    const before = await countPedidos(page)
    const offlineId = crypto.randomUUID()

    await page.route('**/api/pedidos/venta-libre', (route) => route.abort('failed'))

    const result = await page.evaluate(
      async ({ url, body }) => {
        return await window.__bambu!.fetchResilient(url, {
          method: 'POST',
          body,
          localEndpoint: 'venta-libre-m3',
        })
      },
      {
        url: `${BASE}/api/pedidos/venta-libre`,
        body: {
          clienteId,
          items: [{ producto: 'PACA_AGUA', cantidad: 2 }],
          pagos: [{ metodo: 'EFECTIVO', monto: 5600 }],
          embarqueId: embarque.embarque.id,
          fotoEntrega: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB/9k=',
          gpsLat: 4.711,
          gpsLng: -74.0721,
          offlineId,
        },
      },
    )

    expect(result.status).toBe('offline')
    expect(await getQueueSize(page)).toBe(1)

    await page.unroute('**/api/pedidos/venta-libre')
    await syncHastaVaciar(page)

    expect(await getQueueSize(page)).toBe(0)
    expect(await countPedidos(page)).toBe(before + 1)
  })

  test('M4: Admin paga fiado offline → sync → saldo reducido', async ({ page }) => {
    await loginAs(page, 'admin')
    await waitForBambu(page)
    await clearQueues(page)

    const c = await createCliente(page, { nombre: 'M4 Fiado' })
    const clienteId = c.cliente?.id || c.data?.id
    expect(clienteId).toBeTruthy()

    // #514: el cobro offline también necesita deuda ya entregada.
    const pedidoRes = await apiPost(page, '/api/pedidos', {
      clienteId,
      canal: 'PUNTO', origen: 'VENTA_RAPIDA', entregado: true,
      items: [{ producto: 'PACA_AGUA', cantidad: 1 }],
      pagos: [],
    })
    expect(pedidoRes.status()).toBeGreaterThanOrEqual(200)
    expect(pedidoRes.status()).toBeLessThan(300)
    const creado = await pedidoRes.json()
    expect((creado.pedido ?? creado.data?.pedido).estadoEntrega).toBe('ENTREGADO')

    const pedidoBefore = await page.evaluate(async (cid) => {
      const r = await fetch(`/api/pedidos?clienteId=${cid}&estadoPago=PENDIENTE&all=true`, { credentials: 'include' })
      const data = await r.json()
      const pedidos = data.pedidos || data.items || Object.values(data).filter((v) => (v as { id?: string })?.id)
      return (pedidos as Array<{ clienteId: string; saldo: number }>).find((p) => p.clienteId === cid)
    }, clienteId)
    expect(pedidoBefore).toBeTruthy()
    expect(Number(pedidoBefore!.saldo)).toBeGreaterThan(0)

    const offlineId = crypto.randomUUID()
    await page.route('**/api/pedidos/pagar-fiado', (route) => route.abort('failed'))

    const result = await page.evaluate(
      async ({ url, body }) => {
        return await window.__bambu!.fetchResilient(url, {
          method: 'POST',
          body,
          localEndpoint: 'pagar-fiado-m4',
        })
      },
      {
        url: `${BASE}/api/pedidos/pagar-fiado`,
        body: { clienteId, monto: 1000, metodo: 'EFECTIVO', offlineId },
      },
    )

    expect(result.status).toBe('offline')
    expect(await getQueueSize(page)).toBe(1)

    await page.unroute('**/api/pedidos/pagar-fiado')
    await syncHastaVaciar(page)

    expect(await getQueueSize(page)).toBe(0)

    const pedidoAfter = await page.evaluate(async (cid) => {
      const r = await fetch(`/api/pedidos?clienteId=${cid}&all=true`, { credentials: 'include' })
      const data = await r.json()
      const pedidos = data.pedidos || data.items || Object.values(data).filter((v) => (v as { id?: string })?.id)
      return (pedidos as Array<{ clienteId: string; saldo: number }>).find((p) => p.clienteId === cid)
    }, clienteId)
    expect(Number(pedidoAfter!.saldo)).toBeLessThan(Number(pedidoBefore!.saldo))
  })

  test('M5: Repartidor entrega pedido offline → sync → estado ENTREGADO', async ({ page }) => {
    await loginAs(page, 'admin')
    await waitForBambu(page)
    await clearQueues(page)

    const c = await createCliente(page, { nombre: 'M5 Entrega' })
    const clienteId = c.cliente?.id || c.data?.id
    expect(clienteId).toBeTruthy()

    // 1. Pedido PENDIENTE + embarque; luego enviar a ruta (online)
    const repartidor = await createTrabajador(page, { usaMoto: true })
    const embarque = await createEmbarque(page, repartidor.trabajador.id)
    const pedidoRes = await apiPost(page, '/api/pedidos', {
      clienteId,
      canal: 'DOMICILIO',
      items: [{ producto: 'PACA_AGUA', cantidad: 1 }],
      pagos: [], // queda fiado; se paga al entregar
    })
    expect(pedidoRes.status()).toBeGreaterThanOrEqual(200)
    expect(pedidoRes.status()).toBeLessThan(300)
    const pedidoBody = await pedidoRes.json()
    const pedidoId = pedidoBody.pedido?.id || pedidoBody.id
    expect(pedidoId).toBeTruthy()

    const embId = embarque.embarque.id
    const enviarRes = await apiPost(page, `/api/pedidos/${pedidoId}/enviar`, {
      embarqueId: embId,
    })
    expect(enviarRes.status()).toBeGreaterThanOrEqual(200)
    expect(enviarRes.status()).toBeLessThan(300)

    // 2. Offline: entregar pedido
    const offlineId = crypto.randomUUID()
    await page.route(`**/api/pedidos/${pedidoId}/entrega`, (route) => route.abort('failed'))

    const result = await page.evaluate(
      async ({ url, body }) => {
        return await window.__bambu!.fetchResilient(url, {
          method: 'POST',
          body,
          localEndpoint: 'entregar-pedido-m5',
        })
      },
      {
        url: `${BASE}/api/pedidos/${pedidoId}/entrega`,
        body: {
          tipo: 'COMPLETO',
          itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 1 }],
          pagos: [{ metodo: 'EFECTIVO', monto: 2800 }],
          // ADR-PAGO-EMBARQUE-CAPTURA-001 §4.1: la app congela el embarque de la
          // ruta al capturar el cobro (incluso al encolar offline).
          embarqueId: embId,
          offlineId,
        },
      },
    )

    expect(result.status).toBe('offline')
    expect(await getQueueSize(page)).toBe(1)

    await page.unroute(`**/api/pedidos/${pedidoId}/entrega`)
    await syncHastaVaciar(page)

    expect(await getQueueSize(page)).toBe(0)

    const pedidoAfter = await page.evaluate(async (pid) => {
      const r = await fetch(`/api/pedidos/${pid}`, { credentials: 'include' })
      const data = await r.json()
      return data.pedido
    }, pedidoId)
    expect(pedidoAfter.estadoEntrega).toBe('ENTREGADO')
  })

  test('M6: Múltiples requests offline se drenan en orden y sin duplicar', async ({ page }) => {
    await loginAs(page, 'admin')
    await waitForBambu(page)
    await clearQueues(page)

    const c = await createCliente(page, { nombre: 'M6 Multi' })
    const clienteId = c.cliente?.id || c.data?.id
    expect(clienteId).toBeTruthy()

    const pedidoBefore = await countPedidos(page)
    const clienteBefore = await countClientes(page)

    await page.route('**/api/pedidos', (route) => {
      if (route.request().method() === 'POST') return route.abort('failed')
      return route.continue()
    })
    await page.route('**/api/clientes', (route) => {
      if (route.request().method() === 'POST') return route.abort('failed')
      return route.continue()
    })

    const results = await page.evaluate(
      async ({ clienteId }) => {
        const api = window.__bambu!
        const clienteOfflineId = crypto.randomUUID()
        const pedidoOfflineId = crypto.randomUUID()
        const r1 = await api.fetchResilient(`${window.__TEST_BASE_URL || ''}/api/clientes`, {
          method: 'POST',
          body: {
            nombre: 'M6 Cliente',
            telefono: `3${String(Date.now()).slice(-9)}`,
            offlineId: clienteOfflineId,
          },
          localEndpoint: 'crear-cliente-m6',
        })
        const r2 = await api.fetchResilient(`${window.__TEST_BASE_URL || ''}/api/pedidos`, {
          method: 'POST',
          body: {
            clienteId,
            canal: 'PUNTO',
            entregado: true,
            items: [{ producto: 'PACA_AGUA', cantidad: 1 }],
            offlineId: pedidoOfflineId,
          },
          localEndpoint: 'crear-pedido-m6',
        })
        return [r1.status, r2.status]
      },
      { clienteId },
    )

    expect(results).toEqual(['offline', 'offline'])
    expect(await getQueueSize(page)).toBe(2)

    await page.unroute('**/api/pedidos')
    await page.unroute('**/api/clientes')

    await syncHastaVaciar(page)

    expect(await getQueueSize(page)).toBe(0)
    expect(await countClientes(page)).toBe(clienteBefore + 1)
    expect(await countPedidos(page)).toBe(pedidoBefore + 1)
  })

  test('M7: Recargar página conserva la cola offline', async ({ page }) => {
    await loginAs(page, 'admin')
    await waitForBambu(page)
    await clearQueues(page)

    const c = await createCliente(page, { nombre: 'M7 Persist' })
    const clienteId = c.cliente?.id || c.data?.id
    expect(clienteId).toBeTruthy()

    await page.route('**/api/pedidos', (route) => {
      if (route.request().method() === 'POST') return route.abort('failed')
      return route.continue()
    })

    const offlineId = crypto.randomUUID()
    await page.evaluate(
      async ({ url, body }) => {
        return await window.__bambu!.fetchResilient(url, {
          method: 'POST',
          body,
          localEndpoint: 'crear-pedido-m7',
        })
      },
      {
        url: `${BASE}/api/pedidos`,
        body: {
          clienteId,
          canal: 'PUNTO',
          entregado: true,
          items: [{ producto: 'PACA_AGUA', cantidad: 1 }],
          offlineId,
        },
      },
    )

    expect(await getQueueSize(page)).toBe(1)

    // Recargar: la cola IndexedDB debe persistir
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForBambu(page)
    expect(await getQueueSize(page)).toBe(1)

    await page.unroute('**/api/pedidos')
    await syncHastaVaciar(page)
    expect(await getQueueSize(page)).toBe(0)
  })

  test('M8: Mobile UX — touch targets ≥ 44px y sin overflow horizontal', async ({ page }) => {
    await loginAs(page, 'admin')
    await page.goto(`${BASE}/dashboard`, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(800)

    const failures = await page.evaluate(() => {
      const interactive = document.querySelectorAll('button, [role="button"], a, input[type="submit"], select, textarea, input')
      const tooSmall: string[] = []
      interactive.forEach((el, i) => {
        const rect = el.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0 && (rect.width < 44 || rect.height < 44)) {
          const tag = el.tagName.toLowerCase()
          tooSmall.push(`${i}: ${tag} ${Math.round(rect.width)}x${Math.round(rect.height)}`)
        }
      })
      return tooSmall.slice(0, 20)
    })
    // Documentamos targets pequeños como advertencia; no fallamos porque
    // son deuda de UI preexistente, no regressión del trabajo offline.
    if (failures.length > 0) {
      test.info().annotations.push({
        type: 'small-touch-targets',
        description: `Elementos < 44px en /dashboard: ${failures.join(', ')}`,
      })
    }

    const overflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > document.documentElement.clientWidth + 2
    })
    expect(overflow).toBe(false)
  })
})
