import { describe, it, expect, vi, beforeEach } from 'vitest'
import { AUTH_EXPIRED_EVENT } from '@/lib/auth-events'

class FakeTable {
  get = vi.fn()
  add = vi.fn()
  put = vi.fn()
  update = vi.fn()
  delete = vi.fn()
  clear = vi.fn()
  count = vi.fn()
  where = vi.fn(() => ({ equals: vi.fn(() => ({ first: vi.fn(), toArray: vi.fn().mockResolvedValue([]) })) }))
  modify = vi.fn()
  orderBy = vi.fn(() => ({ limit: vi.fn(() => ({ toArray: vi.fn() })) }))
  filter = vi.fn()
}

class FakeDexie {
  private tables: Record<string, FakeTable> = {}

  version() {
    return {
      stores: (schema: Record<string, string>) => {
        for (const name of Object.keys(schema)) {
          if (!this.tables[name]) {
            this.tables[name] = new FakeTable()
          }
        }
      },
    }
  }

  transaction(...args: unknown[]) {
    const fn = args[args.length - 1] as () => Promise<void>
    return fn()
  }

  get pedidos() { return this.tables.pedidos }
  get clientes() { return this.tables.clientes }
  get syncQueue() { return this.tables.syncQueue }
  get requestQueue() { return this.tables.requestQueue }
  get failedItems() { return this.tables.failedItems }
  get comandosRuta() { return this.tables.comandosRuta }
}

vi.mock('dexie', () => ({
  default: FakeDexie,
  Table: class FakeTableType {},
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}))

const { offlineDb, queuePedidoOffline } = await import('@/lib/db/offline')
const { syncWithServer } = await import('@/lib/db/sync')

const mockDb = offlineDb as unknown as {
  pedidos: FakeTable
  clientes: FakeTable
  syncQueue: FakeTable
  requestQueue: FakeTable
  failedItems: FakeTable
  comandosRuta: FakeTable
}

const mockFetch = vi.fn()
global.fetch = mockFetch as unknown as typeof fetch

describe('queuePedidoOffline', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(mockDb.pedidos.add).mockResolvedValue(undefined as never)
    vi.mocked(mockDb.requestQueue.add).mockResolvedValue(undefined as never)
  })

  it('crea pedido y requestQueue con body correcto', async () => {
    const data = {
      clienteId: 'CONSUMIDOR_FINAL',
      items: [{ producto: 'PACA_AGUA' as const, cantidad: 1 }],
      origen: 'VENTA_LIBRE' as const,
      canal: 'DOMICILIO' as const,
      embarqueId: 'emb-1',
      pagos: [{ metodo: 'EFECTIVO' as const, monto: 2800 }],
      total: 2800,
      estado: 'ENTREGADO',
      fotoEntrega: 'data:image/jpeg;base64,xxx',
      gpsLat: 1.23,
      gpsLng: -4.56,
    }

    const localId = await queuePedidoOffline(data)
    expect(localId).toBeTruthy()

    expect(mockDb.pedidos.add).toHaveBeenCalledTimes(1)
    const pedido = vi.mocked(mockDb.pedidos.add).mock.calls[0][0]
    expect(pedido.syncStatus).toBe('pending')
    expect(pedido.localId).toBe(localId)

    expect(mockDb.requestQueue.add).toHaveBeenCalledTimes(1)
    const req = vi.mocked(mockDb.requestQueue.add).mock.calls[0][0]
    expect(req.url).toBe('/api/pedidos/venta-libre')
    expect(req.method).toBe('POST')
    expect(req.localEndpoint).toBe('venta-libre')
    expect(req.offlineId).toBe(localId)

    const body = JSON.parse(req.body)
    expect(body.clienteId).toBe('CONSUMIDOR_FINAL')
    expect(body.offlineId).toBe(localId)
    expect(body.items).toEqual(data.items)
    // B1a: en una operación offline el instante almacenado queda fijo.
    expect(body.occurredAt).toBe(req.createdAt.toISOString())
    expect(body.capturedAt).toBe(body.occurredAt)
    expect(body).not.toHaveProperty('syncStatus')
    expect(body).not.toHaveProperty('estado')
  })

  it('la captura del repartidor conserva su ID, autor y hora al volver a intentar en la cola local', async () => {
    const data = {
      clienteId: 'cliente-real', items: [{ producto: 'PACA_AGUA' as const, cantidad: 1 }],
      origen: 'VENTA_LIBRE' as const, estado: 'ENTREGADO', embarqueId: 'emb1',
      pagos: [{ metodo: 'EFECTIVO' as const, monto: 3000 }], total: 0
    }
    const captura = { offlineId: 'venta-capturada', instante: '2032-04-12T04:59:00.000Z' }
    expect(await queuePedidoOffline(data, 'actor', captura)).toBe(captura.offlineId)
    const req = vi.mocked(mockDb.requestQueue.add).mock.calls[0][0]
    expect(req.ownerId).toBe('actor')
    expect(JSON.parse(req.body)).toMatchObject({ offlineId: captura.offlineId, occurredAt: captura.instante, capturedAt: captura.instante, clienteId: 'cliente-real' })
    vi.mocked(mockDb.requestQueue.where).mockReturnValueOnce({ equals: vi.fn().mockReturnValue({ first: vi.fn().mockResolvedValue(req) }) } as never)
    expect(await queuePedidoOffline(data, 'actor', captura)).toBe(captura.offlineId)
    expect(mockDb.pedidos.add).toHaveBeenCalledTimes(1)
    expect(mockDb.requestQueue.add).toHaveBeenCalledTimes(1)
    vi.mocked(mockDb.requestQueue.where).mockReturnValueOnce({ equals: vi.fn().mockReturnValue({ first: vi.fn().mockResolvedValue(req) }) } as never)
    await expect(queuePedidoOffline({ ...data, clienteId: 'otro' }, 'actor', captura)).rejects.toThrow(/otra versión/)
    expect(mockDb.requestQueue.add).toHaveBeenCalledTimes(1)
  })

  it('usa transacción: si requestQueue.add falla, pedidos.add no persiste', async () => {
    vi.mocked(mockDb.requestQueue.add).mockRejectedValue(new Error('fail'))

    await expect(
      queuePedidoOffline({
        clienteId: 'CONSUMIDOR_FINAL',
        items: [{ producto: 'PACA_AGUA' as const, cantidad: 1 }],
        origen: 'VENTA_LIBRE' as const,
        canal: 'DOMICILIO' as const,
        embarqueId: 'emb-1',
        pagos: [{ metodo: 'EFECTIVO' as const, monto: 2800 }],
        total: 2800,
        estado: 'ENTREGADO',
      })
    ).rejects.toThrow('fail')
  })
})

function mockOrderByToArray(table: FakeTable, items: unknown[]) {
  const collection = (rows: unknown[]) => ({
    limit: vi.fn((n: number) => collection(rows.slice(0, n))),
    filter: vi.fn((predicate: (row: unknown) => boolean) => collection(rows.filter(predicate))),
    toArray: vi.fn().mockResolvedValue(rows),
    count: vi.fn().mockResolvedValue(rows.length),
  })
  vi.mocked(table.orderBy).mockReturnValue(collection(items) as never)
  vi.mocked(table.filter).mockImplementation((predicate: (row: unknown) => boolean) => collection(items.filter(predicate)) as never)
}

function mockWhereFirst(table: FakeTable, item: unknown, modifyMock?: ReturnType<typeof vi.fn>) {
  const modify = modifyMock ?? vi.fn().mockResolvedValue(undefined)
  const equalsMock = vi.fn().mockReturnValue({
    first: vi.fn().mockResolvedValue(item),
    modify,
  })
  vi.mocked(table.where).mockReturnValue({
    equals: equalsMock,
  } as never)
  return modify
}

describe('syncWithServer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockOrderByToArray(mockDb.syncQueue, [])
    mockOrderByToArray(mockDb.requestQueue, [])
    vi.mocked(mockDb.requestQueue.count).mockResolvedValue(0)
    vi.mocked(mockDb.syncQueue.count).mockResolvedValue(0)
    vi.mocked(mockDb.requestQueue.update).mockResolvedValue(undefined as never)
    vi.mocked(mockDb.requestQueue.delete).mockResolvedValue(undefined as never)
    vi.mocked(mockDb.failedItems.add).mockResolvedValue(undefined as never)
    vi.mocked(mockDb.pedidos.modify).mockResolvedValue(undefined as never)
    vi.mocked(mockDb.clientes.modify).mockResolvedValue(undefined as never)
  })

  it('success: actualiza pedido a synced y borra requestQueue', async () => {
    const req = {
      id: 1,
      url: '/api/pedidos/venta-libre',
      method: 'POST',
      body: '{}',
      offlineId: 'local-1',
      localEndpoint: 'venta-libre',
      createdAt: new Date(),
      attempts: 0,
    }
    mockOrderByToArray(mockDb.requestQueue, [req])
    mockWhereFirst(mockDb.pedidos, { id: 1, localId: 'local-1', syncStatus: 'pending' })
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 201,
      json: async () => ({ pedido: { id: 'server-1', numero: 123 } }),
    })

    const modifyMock = mockWhereFirst(mockDb.pedidos, { id: 1, localId: 'local-1', syncStatus: 'pending' })

    const result = await syncWithServer()
    expect(result.synced).toBe(1)
    expect(result.drained).toBe(true)
    expect(modifyMock).toHaveBeenCalledWith(
      expect.objectContaining({ syncStatus: 'synced', numero: 123 })
    )
    expect(mockDb.requestQueue.delete).toHaveBeenCalledWith(1)
  })

  it.each(['crear-embarque', 'embarque-con-pedidos'])('#1331: %s conserva versionAlta y referencia exacta', async (localEndpoint) => {
    const body = JSON.stringify({ trabajadorId: 'qa-trabajador', offlineId: 'qa-alta', versionAlta: 2, carga: [{ producto: 'PACA_AGUA', cargadas: 5 }] })
    const req = { id: 1331, url: '/api/embarques', method: 'POST', body, offlineId: 'qa-alta', localEndpoint, createdAt: new Date(), attempts: 0 }
    mockOrderByToArray(mockDb.requestQueue, [req])
    mockFetch.mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ embarque: { id: 'e-qa' } }) })
    expect((await syncWithServer()).synced).toBe(1)
    expect(mockFetch).toHaveBeenCalledWith('/api/embarques', expect.objectContaining({ body }))
  })
  it.each([
    ['crear-embarque','EMBARQUE_CLAVE_ALTA_REQUERIDA'], ['crear-embarque','EMBARQUE_REFERENCIA_DISTINTA'],
    ['embarque-con-pedidos','EMBARQUE_CLAVE_ALTA_REQUERIDA'], ['embarque-con-pedidos','EMBARQUE_REFERENCIA_DISTINTA'],
  ])('#1331: %s rechazada %s queda en revisión, no sincronizada', async (localEndpoint, code) => {
    const req = { id: 1331, url: '/api/embarques', method: 'POST', ownerId: 'autor', body: '{"offlineId":"qa-alta","versionAlta":2}', offlineId: 'qa-alta', localEndpoint, createdAt: new Date(), attempts: 0 }
    mockOrderByToArray(mockDb.requestQueue, [req])
    mockFetch.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: { code, message: 'Revisa la preparación' } }) })
    expect(await syncWithServer('autor')).toMatchObject({ synced: 0, conflicts: 0, failedPermanently: 1 })
    expect(mockDb.failedItems.add).toHaveBeenCalledWith(expect.objectContaining({ ownerId: req.ownerId, offlineId: req.offlineId, body: req.body, errorCode: code }))
  })
  it('#630 B1a: un replay offline preserva los timestamps originales, no los del intento', async () => {
    const instant = '2032-04-12T04:59:00.000Z'
    const body = JSON.stringify({
      clienteId: 'CONSUMIDOR_FINAL',
      offlineId: 'vl-b1a',
      occurredAt: instant,
      capturedAt: instant,
      items: [{ producto: 'PACA_AGUA', cantidad: 1 }],
    })
    const req = {
      id: 771, url: '/api/pedidos/venta-libre', method: 'POST',
      body, offlineId: 'vl-b1a', localEndpoint: 'venta-libre',
      createdAt: new Date('2032-04-13T05:00:00.000Z'), attempts: 2,
    }
    mockOrderByToArray(mockDb.requestQueue, [req])
    mockWhereFirst(mockDb.pedidos, { id: 88, localId: req.offlineId, syncStatus: 'pending' })
    mockFetch.mockResolvedValueOnce({
      ok: true, status: 201, json: async () => ({ pedido: { id: 'server-b1a', numero: 77 } }),
    })
    const result = await syncWithServer()
    expect(result.synced).toBe(1)
    expect(mockFetch).toHaveBeenCalledWith('/api/pedidos/venta-libre', expect.objectContaining({ body }))
    expect(JSON.parse((mockFetch.mock.calls[0][1] as RequestInit).body as string)).toMatchObject({
      occurredAt: instant, capturedAt: instant, offlineId: 'vl-b1a',
    })
    expect(mockDb.requestQueue.delete).toHaveBeenCalledWith(771)
  })

  it.each(['venta-libre', 'embarque-post', 'embarque-put'])('401 en %s: solicita verificar la sesión sin redirigir ni perder la cola', async (caso) => {
    const compuesto = caso !== 'venta-libre'
    const req = {
      id: 1,
      url: compuesto ? '/api/embarques' : '/api/pedidos/venta-libre',
      method: 'POST',
      body: '{}',
      offlineId: 'local-1',
      localEndpoint: compuesto ? 'embarque-con-pedidos' : 'venta-libre',
      pedidoIds: ['pedido-sintetico'],
      createdAt: new Date(),
      attempts: 2,
    }
    mockOrderByToArray(mockDb.requestQueue, [req])
    vi.mocked(mockDb.requestQueue.count).mockResolvedValue(1)
    mockWhereFirst(mockDb.pedidos, { id: 1, localId: 'local-1', syncStatus: 'pending' })
    if (caso === 'embarque-put') {
      mockFetch.mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ embarque: { id: 'e-sintetico' } }) })
    }
    mockFetch.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) })

    const originalLocation = window.location
    const locationHref = { value: originalLocation.href }
    const verificar = vi.fn()
    window.addEventListener(AUTH_EXPIRED_EVENT, verificar)
    Object.defineProperty(window, 'location', {
      value: {
        ...originalLocation,
        set href(value: string) { locationHref.value = value },
        get href() { return locationHref.value },
      },
      writable: true,
      configurable: true,
    })
    try {
      const result = await syncWithServer()
      expect(verificar).toHaveBeenCalledTimes(1)
      expect(result).toMatchObject({ sessionExpired: false, sessionVerificationRequired: true, remaining: 1, drained: false })
      expect(mockDb.requestQueue.clear).not.toHaveBeenCalled()
      expect(mockDb.requestQueue.delete).not.toHaveBeenCalled()
      expect(mockDb.syncQueue.clear).not.toHaveBeenCalled()
      expect(mockDb.failedItems.add).not.toHaveBeenCalled()
      expect(mockDb.requestQueue.update).toHaveBeenLastCalledWith(1, expect.objectContaining({ attempts: 2 }))
      expect(window.location.href).toBe(originalLocation.href)
    } finally {
      window.removeEventListener(AUTH_EXPIRED_EVENT, verificar)
      Object.defineProperty(window, 'location', {
        value: originalLocation, writable: true, configurable: true,
      })
    }
  })

  it('401 persistente preserva el comando, detiene los reintentos automáticos y permite reintento manual', async () => {
    const req = {
      id: 1, url: '/api/pedidos', method: 'POST', body: '{}',
      offlineId: 'local-1', localEndpoint: 'crear-pedido', ownerId: 'actor',
      createdAt: new Date(), attempts: 0, authRejections: 1,
    }
    mockOrderByToArray(mockDb.requestQueue, [req])
    vi.mocked(mockDb.requestQueue.count).mockResolvedValue(1)
    mockFetch.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) })
    expect(await syncWithServer('actor')).toMatchObject({ authRetryRequired: true, remaining: 1, drained: false })
    expect(mockDb.requestQueue.update).toHaveBeenLastCalledWith(1, expect.objectContaining({ authRejections: 2, attempts: 0 }))
    mockOrderByToArray(mockDb.requestQueue, [{ ...req, authRejections: 2 }])
    expect(await syncWithServer('actor')).toMatchObject({ authRetryRequired: true, remaining: 1, drained: false })
    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(mockDb.requestQueue.delete).not.toHaveBeenCalled()
    mockFetch.mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ pedido: { id: 'server-1', numero: 123 } }) })
    const r = await syncWithServer('actor', true)
    expect(r.synced).toBe(1)
    expect(mockDb.requestQueue.delete).toHaveBeenCalledWith(1)
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('otro status corta la sucesión de 401 del mismo comando', async () => {
    const req = { id: 1, url: '/api/pedidos', method: 'POST', body: '{}', offlineId: 'r1',
      localEndpoint: 'crear-pedido', ownerId: 'actor', createdAt: new Date(), attempts: 0, authRejections: 1 }
    mockOrderByToArray(mockDb.requestQueue, [req])
    mockFetch.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) })
    await syncWithServer('actor')
    expect(mockDb.requestQueue.update).toHaveBeenCalledWith(1, { authRejections: 0 })
    expect(mockDb.requestQueue.delete).not.toHaveBeenCalled()
  })

  it('concurrente: devuelve alreadyRunning', async () => {
    mockOrderByToArray(mockDb.requestQueue, [])
    const first = syncWithServer()
    const second = syncWithServer()
    const [, r2] = await Promise.all([first, second])
    expect(r2.alreadyRunning).toBe(true)
    await first
  })

  it('429: mantiene en cola y registra lastError', async () => {
    const req = {
      id: 1,
      url: '/api/pedidos/venta-libre',
      method: 'POST',
      body: '{}',
      offlineId: 'local-1',
      localEndpoint: 'venta-libre',
      createdAt: new Date(),
      attempts: 0,
    }
    mockOrderByToArray(mockDb.requestQueue, [req])
    vi.mocked(mockDb.requestQueue.count).mockResolvedValue(1)
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 429,
      headers: new Headers({ 'Retry-After': '120' }),
      json: async () => ({}),
    })

    const result = await syncWithServer()
    expect(result.failed).toBe(1)
    expect(mockDb.requestQueue.delete).not.toHaveBeenCalled()
    expect(mockDb.requestQueue.update).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ lastError: '429: retry after 120s' })
    )
  })

  it('4xx: mueve a DLQ y marca conflict', async () => {
    const req = {
      id: 1,
      url: '/api/pedidos/venta-libre',
      method: 'POST',
      body: '{}',
      offlineId: 'local-1',
      localEndpoint: 'venta-libre',
      createdAt: new Date(),
      attempts: 0,
    }
    mockOrderByToArray(mockDb.requestQueue, [req])
    const modifyMock = mockWhereFirst(mockDb.pedidos, { id: 1, localId: 'local-1', syncStatus: 'pending' })
    mockFetch.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({}) })

    const result = await syncWithServer()
    expect(result.failedPermanently).toBe(1)
    expect(mockDb.failedItems.add).toHaveBeenCalledTimes(1)
    expect(mockDb.requestQueue.delete).toHaveBeenCalledWith(1)
    expect(modifyMock).toHaveBeenCalledWith(
      expect.objectContaining({ syncStatus: 'conflict' })
    )
  })

  it('#759: el conflicto de alta conserva cuerpo y dueño, sin anunciar sincronización', async () => {
    const req = { id: 759, url: '/api/clientes', method: 'POST', ownerId: 'autor-759',
      body: JSON.stringify({ nombre: 'Cliente sintético', telefono: '3007597001' }),
      offlineId: 'cliente-759', localEndpoint: 'crear-cliente', createdAt: new Date(), attempts: 0 }
    mockOrderByToArray(mockDb.requestQueue, [req])
    mockFetch.mockResolvedValueOnce({ ok: false, status: 409,
      json: async () => ({ success: false, error: { code: 'CLIENTE_TELEFONO_DUPLICADO', message: 'Ese teléfono ya está registrado.' } }) })
    const result = await syncWithServer('autor-759')
    expect(result.synced).toBe(0)
    expect(result.conflicts).toBe(0)
    expect(result.failedPermanently).toBe(1)
    expect(mockDb.failedItems.add).toHaveBeenCalledWith(expect.objectContaining({ body: req.body, ownerId: req.ownerId, offlineId: req.offlineId }))
    expect(mockDb.clientes.modify).not.toHaveBeenCalled()
  })

  it.each([undefined, 'otro-usuario'])('#759: una sesión ajena o sin dueño no envía el alta pendiente (%s)', async actor => {
    const req = { id: 759, url: '/api/clientes', method: 'POST', ownerId: 'autor-759', body: '{}',
      offlineId: 'cliente-759', localEndpoint: 'crear-cliente', createdAt: new Date(), attempts: 0 }
    mockOrderByToArray(mockDb.requestQueue, [req])
    await syncWithServer(actor)
    expect(mockFetch).not.toHaveBeenCalled()
    expect(mockDb.requestQueue.delete).not.toHaveBeenCalled()
    expect(mockDb.failedItems.add).not.toHaveBeenCalled()
  })

  it.each([undefined,'otro-actor'])('#452: una sesión ajena no envía la venta de otro dueño (%s)',async(actor)=>{
    const req={id:452,url:'/api/pedidos/venta-libre',method:'POST',ownerId:'autor',body:'{"offlineId":"k"}',offlineId:'k',localEndpoint:'venta-libre',createdAt:new Date(),attempts:0}
    mockOrderByToArray(mockDb.requestQueue,[req]);await syncWithServer(actor)
    expect(mockFetch).not.toHaveBeenCalled()
    expect(mockDb.requestQueue.delete).not.toHaveBeenCalled()
  })

  it.each(['entregar-pedido','venta-libre','recarga'])('#452: 403 de sesión conserva el comando exacto sin consumir intento (%s)',async(localEndpoint)=>{
    const req={id:433,url:'/api/ruta/sintetica',method:'POST',ownerId:'autor',body:'{"offlineId":"k"}',offlineId:'k',localEndpoint,createdAt:new Date(),attempts:2}
    const otro={...req,id:434,offlineId:'otro'}
    mockOrderByToArray(mockDb.requestQueue,[req,otro])
    mockFetch.mockResolvedValueOnce({ok:false,status:403,json:async()=>({success:false,error:{message:'Sesión distinta'}})})
    const r=await syncWithServer('autor')
    expect(r.synced).toBe(0);expect(r.failed).toBe(1);expect(r.failedPermanently).toBe(0)
    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(mockFetch.mock.calls[0][1]).toMatchObject({body:req.body,headers:{'X-Bambu-Owner-Id':'autor'}})
    expect(mockDb.requestQueue.update).toHaveBeenCalledWith(req.id,expect.objectContaining({attempts:2}))
    expect(mockDb.requestQueue.delete).not.toHaveBeenCalled()
    expect(mockDb.failedItems.add).not.toHaveBeenCalled()
    expect(mockDb.comandosRuta.delete).not.toHaveBeenCalled()
  })

  it.each(['RUTA_NO_PERMITIDA_ROL','PEDIDO_NO_PERTENECE','EMBARQUE_NO_PERTENECE','PRECIO_NO_AUTORIZADO'])('#1362: 403 definitivo conserva comando propio para revisión (%s)',async(code)=>{
    const req={id:433,url:'/api/pedidos/venta-libre',method:'POST',ownerId:'autor',body:'{"offlineId":"k"}',offlineId:'k',localEndpoint:'venta-libre',createdAt:new Date(),attempts:0}
    mockOrderByToArray(mockDb.requestQueue,[req])
    mockFetch.mockResolvedValueOnce({ok:false,status:403,json:async()=>({success:false,error:{code}})})
    const r=await syncWithServer('autor',false,true)
    expect(r.failedPermanently).toBe(1)
    expect(mockDb.failedItems.add).toHaveBeenCalledWith(expect.objectContaining({ownerId:'autor',body:req.body,errorCode:code}))
    expect(mockDb.requestQueue.delete).toHaveBeenCalledWith(req.id)
  })
  it('#1362: 403 de cambio de cuenta conserva la cola y el intento',async()=>{
    const req={id:433,url:'/api/pedidos/venta-libre',method:'POST',ownerId:'autor',body:'{"offlineId":"k"}',offlineId:'k',localEndpoint:'venta-libre',createdAt:new Date(),attempts:2}
    mockOrderByToArray(mockDb.requestQueue,[req])
    mockFetch.mockResolvedValueOnce({ok:false,status:403,json:async()=>({success:false,error:{code:'ACTOR_OFFLINE_DISTINTO'}})})
    const r=await syncWithServer('autor',false,true)
    expect(r.failedPermanently).toBe(0)
    expect(mockDb.requestQueue.update).toHaveBeenCalledWith(req.id,expect.objectContaining({attempts:2}))
    expect(mockDb.failedItems.add).not.toHaveBeenCalled()
    expect(mockDb.requestQueue.delete).not.toHaveBeenCalled()
  })

  it.each([409,200])('#429: conflicto o pagosNoAplicados se conservan para revisar (%s)',async(status)=>{
    const req={id:429,url:'/api/pedidos/p/entrega',method:'POST',ownerId:'autor',body:'{"offlineId":"k"}',offlineId:'k',localEndpoint:'entregar-pedido',createdAt:new Date(),attempts:0}
    mockOrderByToArray(mockDb.requestQueue,[req])
    mockFetch.mockResolvedValueOnce({ok:status===200,status,json:async()=>status===200?{success:true,pagosNoAplicados:true}:{success:false,error:{message:'Revisa el registro'}}})
    const r=await syncWithServer('autor')
    expect(r.synced).toBe(0);expect(r.failedPermanently).toBe(1)
    expect(mockDb.failedItems.add).toHaveBeenCalledWith(expect.objectContaining({ownerId:'autor',body:req.body,offlineId:'k'}))
    expect(mockDb.comandosRuta.delete).not.toHaveBeenCalled()
  })

  it('#429: un comando ya marcado en revisión no se vuelve a enviar por worker',async()=>{
    const req={id:431,url:'/api/pedidos/p/entrega',method:'POST',ownerId:'autor',body:'{"offlineId":"revision"}',offlineId:'revision',localEndpoint:'entregar-pedido',createdAt:new Date(),attempts:0}
    const c={...req,scope:'e:entregar-pedido:p',enRevisionAt:new Date(),revisionMotivo:'Revisión de pago'}
    mockOrderByToArray(mockDb.requestQueue,[req])
    vi.mocked(mockDb.comandosRuta.where).mockReturnValue({equals:()=>({first:async()=>c})} as never)
    const r=await syncWithServer('autor')
    expect(mockFetch).not.toHaveBeenCalled();expect(r.failedPermanently).toBe(1)
    expect(mockDb.failedItems.add).toHaveBeenCalledWith(expect.objectContaining({body:req.body,offlineId:req.offlineId}))
    expect(mockDb.comandosRuta.delete).not.toHaveBeenCalled()
  })

  it('#429: confirmación del worker resuelve solo el comando idéntico del mismo actor',async()=>{
    const req={id:430,url:'/api/pedidos/p/entrega',method:'POST',ownerId:'autor',body:'{"offlineId":"k"}',offlineId:'k',localEndpoint:'entregar-pedido',createdAt:new Date(),attempts:0}
    const c={...req,scope:'e:entregar-pedido'}
    mockOrderByToArray(mockDb.requestQueue,[req])
    vi.mocked(mockDb.comandosRuta.where).mockReturnValue({equals:()=>({first:async()=>c})} as never)
    mockDb.comandosRuta.get.mockResolvedValue(c)
    mockFetch.mockResolvedValueOnce({ok:true,status:200,json:async()=>({success:true,deduped:true})})
    const r=await syncWithServer('autor')
    expect(r.synced).toBe(1)
    expect(mockDb.comandosRuta.delete).toHaveBeenCalledWith(c.scope)
    expect(mockFetch.mock.calls[0][1].headers).toMatchObject({'X-Bambu-Owner-Id':'autor'})
  })

  it('#1362: 25 comandos de otro actor no bloquean el primero propio posterior', async () => {
    const base={url:'/api/embarques/e1/botellones',method:'POST',body:'{}',localEndpoint:'embarque-botellones',createdAt:new Date(),attempts:0}
    const ajenos=Array.from({length:25},(_,i)=>({...base,id:i+1,offlineId:'ajeno-'+i,ownerId:'otro'}))
    const propio={...base,id:26,offlineId:'propio',ownerId:'autor'}
    mockOrderByToArray(mockDb.requestQueue,[...ajenos,propio])
    mockFetch.mockResolvedValueOnce({ok:true,status:200,json:async()=>({success:true,deduped:true})})
    const result=await syncWithServer('autor')
    expect(result.synced).toBe(1)
    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(mockDb.requestQueue.delete).toHaveBeenCalledTimes(1)
    expect(mockDb.requestQueue.delete).toHaveBeenCalledWith(26)
  })

  it('#1362: modo ruta no remite ni migra legados sin autor, ni cuenta otros usuarios', async () => {
    const base={url:'/api/pedidos/venta-libre',method:'POST',body:'{}',localEndpoint:'venta-libre',createdAt:new Date(),attempts:0}
    const legado={...base,id:1,offlineId:'legado'}
    const ajeno={...base,id:2,offlineId:'ajeno',ownerId:'otro'}
    const propio={...base,id:3,offlineId:'propio',ownerId:'autor'}
    mockOrderByToArray(mockDb.requestQueue,[legado,ajeno,propio])
    mockOrderByToArray(mockDb.syncQueue,[{id:4,table:'pedidos',operation:'create',localId:'viejo',createdAt:new Date()}])
    mockFetch.mockResolvedValueOnce({ok:true,status:200,json:async()=>({success:true,deduped:true})})
    const result=await syncWithServer('autor',false,true)
    expect(result.synced).toBe(1)
    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(mockDb.requestQueue.delete).toHaveBeenCalledTimes(1)
    expect(mockDb.requestQueue.delete).toHaveBeenCalledWith(3)
    expect(mockDb.syncQueue.delete).not.toHaveBeenCalled()
    expect(mockDb.requestQueue.add).not.toHaveBeenCalled()
  })
  it('#1362: muestra sólo conteos y rechazos del autor conocido', async () => {
    const {leerColaPropia}=await import('@/lib/db/offline')
    mockOrderByToArray(mockDb.requestQueue,[{ownerId:'a'},{ownerId:'b'},{}])
    mockOrderByToArray(mockDb.failedItems,[{ownerId:'a',offlineId:'a'},{ownerId:'b',offlineId:'b'},{offlineId:'legado'}])
    expect(await leerColaPropia('a')).toEqual({pending:1,failed:[{ownerId:'a',offlineId:'a'}]})
    expect(await leerColaPropia('b')).toEqual({pending:1,failed:[{ownerId:'b',offlineId:'b'}]})
    expect(await leerColaPropia()).toEqual({pending:0,failed:[]})
  })

  it('#1362: recogida con autor ajeno o legado sin autor no se reenvía', async () => {
    const req={id:2301,url:'/api/embarques/e1/botellones',method:'POST',ownerId:'autor-a',body:'{"offlineId":"qa-recogida"}',offlineId:'qa-recogida',localEndpoint:'embarque-botellones',createdAt:new Date(),attempts:0}
    mockOrderByToArray(mockDb.requestQueue,[req,{...req,id:2302,offlineId:'legado',ownerId:undefined}])
    vi.mocked(mockDb.requestQueue.count).mockResolvedValue(2)
    const r=await syncWithServer('autor-b')
    expect(r.synced).toBe(0)
    expect(mockFetch).not.toHaveBeenCalled()
    expect(mockDb.requestQueue.delete).not.toHaveBeenCalledWith(2301)
    expect(mockDb.requestQueue.delete).toHaveBeenCalledWith(2302)
    expect(mockDb.failedItems.add).toHaveBeenCalledWith(expect.objectContaining({ownerId:undefined,offlineId:'legado',body:req.body,errorCode:'AUTOR_OFFLINE_NO_VERIFICADO'}))
  })
  it('#1362: rechazo 409 de recogida no es entrega confirmada; conserva autor y comando en revisión', async () => {
    const req={id:2303,url:'/api/embarques/e1/botellones',method:'POST',ownerId:'autor-a',body:'{"offlineId":"qa-recogida"}',offlineId:'qa-recogida',localEndpoint:'embarque-botellones',createdAt:new Date(),attempts:0}
    mockOrderByToArray(mockDb.requestQueue,[req])
    mockFetch.mockResolvedValueOnce({ok:false,status:409,json:async()=>({success:false,error:{code:'REFERENCIA_MOVIMIENTO_DISTINTA',message:'Revisa la recogida'}})})
    const r=await syncWithServer('autor-a')
    expect(r).toMatchObject({synced:0,conflicts:0,failedPermanently:1})
    expect(mockDb.failedItems.add).toHaveBeenCalledWith(expect.objectContaining({ownerId:req.ownerId,body:req.body,errorCode:'REFERENCIA_MOVIMIENTO_DISTINTA'}))
  })
  it('#515: DEUDA_CAMBIO409 conserva el cobro para revisión y no anuncia pago aplicado', async () => {
    const req = { id: 51, url: '/api/pedidos/pagar-fiado', method: 'POST',
      body: JSON.stringify({ clienteId: 'cliente', offlineId: 'cobro-51', versionDeuda: 'anterior', pagos: [{ metodo: 'EFECTIVO', monto: 1000 }] }),
      offlineId: 'cobro-51', localEndpoint: 'pagar-fiado', createdAt: new Date(), attempts: 0 }
    mockOrderByToArray(mockDb.requestQueue, [req])
    mockFetch.mockResolvedValueOnce({ ok: false, status: 409,
      json: async () => ({ success: false, error: { code: 'DEUDA_CAMBIO', message: 'Actualiza el reparto antes de registrar.' } }) })
    const events: unknown[] = []
    const listener = (event: Event) => events.push((event as CustomEvent).detail)
    window.addEventListener('bambu:sync-item-done', listener)
    try {
      const result = await syncWithServer()
      expect(result.synced).toBe(0)
      expect(result.conflicts).toBe(0)
      expect(result.failedPermanently).toBe(1)
      expect(mockDb.failedItems.add).toHaveBeenCalledWith(expect.objectContaining({
        body: req.body, offlineId: req.offlineId, lastError: 'Actualiza el reparto antes de registrar.' }))
      expect(events).toContainEqual(expect.objectContaining({ offlineId: 'cobro-51', status: 'dlq' }))
    } finally { window.removeEventListener('bambu:sync-item-done', listener) }
  })

  it('#1332 B cierre obsoleto no se da por aplicado: conserva cuerpo, dueño y borrador para revisión', async () => {
    const req = { id:1332,url:'/api/embarques/e1/cerrar',method:'POST', ownerId:'autor',
      body:JSON.stringify({offlineId:'qa-cierre',revisionConciliacion:'a'.repeat(64),pedidos:[{pedidoId:'p1'}],dineroEntregado:120000}),
      localDraft:{cuadres:{p1:{decisionPendiente:'OTRA_VISITA'}}},
      offlineId:'qa-cierre',localEndpoint:'cerrar-embarque',createdAt:new Date(),attempts:0 }
    mockOrderByToArray(mockDb.requestQueue,[req])
    mockFetch.mockResolvedValueOnce({ok:false,status:409,json:async()=>({success:false,error:{code:'PREVIEW_CIERRE_OBSOLETO',message:'Revisa el nuevo cuadre.'}})})
    const events:unknown[]=[]
    const listener=(event:Event)=>events.push((event as CustomEvent).detail)
    window.addEventListener('bambu:sync-item-done',listener)
    try {
      const result=await syncWithServer('autor')
      expect(result.synced).toBe(0);expect(result.conflicts).toBe(0);expect(result.failedPermanently).toBe(1)
      expect(mockDb.failedItems.add).toHaveBeenCalledWith(expect.objectContaining({body:req.body,ownerId:req.ownerId,offlineId:req.offlineId,localDraft:req.localDraft,errorCode:'PREVIEW_CIERRE_OBSOLETO'}))
      expect(mockDb.requestQueue.delete).toHaveBeenCalledWith(req.id)
      expect(events).toContainEqual(expect.objectContaining({offlineId:req.offlineId,status:'dlq'}))
    }finally{window.removeEventListener('bambu:sync-item-done',listener)}
  })

  it.each(['PEDIDOS_SIN_RESOLVER','PEDIDO_FUERA_DEL_EMBARQUE','PEDIDO_NO_ENTREGABLE','PEDIDO_DUPLICADO','CAMBIOS_NO_COINCIDEN','EMBARQUE_CAMBIO_DURANTE_CIERRE','COBRO_CAMBIO_CONCURRENTE','REGALO_DESGLOSE_REQUERIDO','BONO_NO_ADMITIDO_CIERRE','ENTREGA_MISION_SIN_EVIDENCIA',undefined])('#1332 B 409 de cierre %s no es evidencia de aplicación',async code=>{
    const req={id:1335,url:'/api/embarques/e1/cerrar',method:'POST',ownerId:'autor',body:'{"offlineId":"qa-cierre4"}',offlineId:'qa-cierre4',localEndpoint:'cerrar-embarque',createdAt:new Date(),attempts:0}
    mockOrderByToArray(mockDb.requestQueue,[req])
    mockFetch.mockResolvedValueOnce({ok:false,status:409,json:async()=>({success:false,error:{code,message:'Revisar antes de cerrar'}})})
    const r=await syncWithServer('autor')
    expect(r.conflicts).toBe(0);expect(r.synced).toBe(0);expect(r.failedPermanently).toBe(1)
    expect(mockDb.failedItems.add).toHaveBeenCalledWith(expect.objectContaining({ownerId:req.ownerId,body:req.body,errorCode:code??'CIERRE_CONFLICTO_409',lastError:'Revisar antes de cerrar'}))
  })
  it.each([409,403])('#1392 conserva la reserva y el autor al rechazar asignación offline (%s)',async status=>{
    const req={id:1392,url:'/api/embarques/e1?origen=offline',method:'PUT',ownerId:'autor',body:JSON.stringify({pedidoIds:['p1'],reservaOperacionId:'op1',reservasParciales:[{pedidoId:'p1',items:[{itemId:'agua',cantidad:10,regalo:0},{itemId:'hielo',cantidad:0,regalo:0}]}]}),offlineId:'qa-reserva-1392',localEndpoint:'asignar-pedidos-embarque',createdAt:new Date(),attempts:0}
    const code=status===403?'AUTOR_OFFLINE_NO_VERIFICADO':'RESERVA_EXCEDIDA'
    mockOrderByToArray(mockDb.requestQueue,[req])
    mockFetch.mockResolvedValueOnce({ok:false,status,json:async()=>({success:false,error:{code,message:'Revisar asignación'}})})
    const result=await syncWithServer('autor')
    expect(mockFetch).toHaveBeenCalledWith(req.url,expect.objectContaining({body:req.body,headers:expect.objectContaining({'X-Bambu-Owner-Id':'autor'})}))
    expect(result.synced).toBe(0);expect(result.conflicts).toBe(0);expect(result.failedPermanently).toBe(1)
    expect(mockDb.failedItems.add).toHaveBeenCalledWith(expect.objectContaining({body:req.body,ownerId:req.ownerId,errorCode:code}))
    expect(mockDb.requestQueue.delete).toHaveBeenCalledWith(req.id)
  })
  it('#760 + #452: un 401 temporal conserva el cierre; al recuperar la sesión un 409 real exige revisión sin falso éxito', async () => {
    const req = { id: 1452, url: '/api/embarques/e-sintetico/cerrar', method: 'POST', ownerId: 'autor',
      body: JSON.stringify({ offlineId: 'qa-401-409', revisionConciliacion: 'b'.repeat(64), pedidos: [{ pedidoId: 'p1' }], dineroEntregado: 12500 }),
      localDraft: { cuadres: { p1: { decisionPendiente: 'OTRA_VISITA' } } },
      offlineId: 'qa-401-409', localEndpoint: 'cerrar-embarque', createdAt: new Date(), attempts: 0 }
    const events: unknown[] = [], verificar = vi.fn()
    const listener = (event: Event) => events.push((event as CustomEvent).detail)
    window.addEventListener('bambu:sync-item-done', listener)
    window.addEventListener(AUTH_EXPIRED_EVENT, verificar)
    try {
      mockOrderByToArray(mockDb.requestQueue, [req])
      vi.mocked(mockDb.requestQueue.count).mockResolvedValue(1)
      mockFetch.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) })
      expect(await syncWithServer('autor')).toMatchObject({ synced: 0, sessionVerificationRequired: true, sessionExpired: false, remaining: 1, drained: false })
      expect(verificar).toHaveBeenCalledTimes(1)
      expect(mockDb.requestQueue.update).toHaveBeenLastCalledWith(req.id, expect.objectContaining({ authRejections: 1, attempts: 0 }))
      expect(mockDb.requestQueue.delete).not.toHaveBeenCalled()
      expect(mockDb.failedItems.add).not.toHaveBeenCalled()
      expect(events).toEqual([])

      // La verificación central confirmó la sesión, por lo que el mismo
      // propietario puede volver a enviar EL MISMO comando y borrador.
      mockOrderByToArray(mockDb.requestQueue, [{ ...req, authRejections: 1 }])
      mockFetch.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ success: false, error: { code: 'ENTREGA_MISION_SIN_EVIDENCIA', message: 'Revisar antes de cerrar' } }) })
      expect(await syncWithServer('autor')).toMatchObject({ synced: 0, conflicts: 0, failedPermanently: 1, sessionExpired: false })
      expect(mockFetch).toHaveBeenCalledTimes(2)
      for (const args of mockFetch.mock.calls) expect(args).toEqual([req.url, expect.objectContaining({ body: req.body, method: req.method })])
      expect(mockDb.requestQueue.update).toHaveBeenCalledWith(req.id, { authRejections: 0 })
      expect(mockDb.failedItems.add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ownerId: req.ownerId, body: req.body, localDraft: req.localDraft, offlineId: req.offlineId, errorCode: 'ENTREGA_MISION_SIN_EVIDENCIA' }))
      expect(mockDb.requestQueue.delete).toHaveBeenCalledExactlyOnceWith(req.id)
      expect(events).toEqual([expect.objectContaining({ offlineId: req.offlineId, status: 'dlq' })])
      expect(verificar).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('bambu:sync-item-done', listener)
      window.removeEventListener(AUTH_EXPIRED_EVENT, verificar)
    }
  })
  it('#1332 B un verdadero dedup 409 con evidencia explícita conserva compatibilidad',async()=>{
    const req={id:1336,url:'/api/embarques/e1/cerrar',method:'POST',ownerId:'autor',body:'{"offlineId":"qa-cierre5"}',offlineId:'qa-cierre5',localEndpoint:'cerrar-embarque',createdAt:new Date(),attempts:0}
    mockOrderByToArray(mockDb.requestQueue,[req])
    mockFetch.mockResolvedValueOnce({ok:false,status:409,json:async()=>({deduped:true})})
    const r=await syncWithServer('autor')
    expect(r.conflicts).toBe(1);expect(r.failedPermanently).toBe(0)
    expect(mockDb.failedItems.add).not.toHaveBeenCalled()
  })
  it('#1332 B cierre sólo se reenvía por su dueño y 403 conserva intento original',async()=>{
    const req={id:1333,url:'/api/embarques/e1/cerrar',method:'POST',ownerId:'autor',body:'{"offlineId":"qa-cierre2"}',offlineId:'qa-cierre2',localEndpoint:'cerrar-embarque',createdAt:new Date(),attempts:0}
    mockOrderByToArray(mockDb.requestQueue,[req])
    await syncWithServer('otro')
    expect(mockFetch).not.toHaveBeenCalled()
    expect(mockDb.requestQueue.delete).not.toHaveBeenCalled()
    mockFetch.mockResolvedValueOnce({ok:false,status:403,json:async()=>({})})
    await syncWithServer('autor')
    expect(mockDb.failedItems.add).not.toHaveBeenCalled()
    expect(mockDb.requestQueue.delete).not.toHaveBeenCalled()
    expect(mockDb.requestQueue.update).toHaveBeenCalledWith(req.id,expect.objectContaining({attempts:0}))
  })
  it('#1332 B replay 200 exacto de cierre sí se sincroniza sin DLQ',async()=>{
    const req={id:1334,url:'/api/embarques/e1/cerrar',method:'POST',ownerId:'autor',body:'{"offlineId":"qa-cierre3"}',offlineId:'qa-cierre3',localEndpoint:'cerrar-embarque',createdAt:new Date(),attempts:0}
    mockOrderByToArray(mockDb.requestQueue,[req])
    mockFetch.mockResolvedValueOnce({ok:true,status:200,json:async()=>({success:true,deduped:true})})
    const r=await syncWithServer('autor')
    expect(r.synced).toBe(1)
    expect(mockDb.failedItems.add).not.toHaveBeenCalled()
    expect(mockDb.requestQueue.delete).toHaveBeenCalledWith(req.id)
  })
  it.each(['BODEGA_CAMBIO_CONCURRENTE', 'BODEGA_SIN_EVIDENCIA', 'BODEGA_PRODUCCION_INCIERTA', 'DIA_CERRADO', 'OFFLINE_ID_CONFLICTO'])('#630: %s conserva íntegra la producción offline para revisar', async code => {
    const req = { id: 630, url: '/api/produccion', method: 'POST',
      body: JSON.stringify({ offlineId: 'prod-630', huellaBodegaEsperada: { agua: 'antes' }, items: [{ producto: 'PACA_AGUA', producido: 50, stockFinFisico: 130 }] }),
      offlineId: 'prod-630', localEndpoint: 'produccion', createdAt: new Date(), attempts: 0 }
    mockOrderByToArray(mockDb.requestQueue, [req])
    mockFetch.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: { code, message: 'Revisa el conteo' } }) })
    const events: unknown[] = []
    const listener = (event: Event) => events.push((event as CustomEvent).detail)
    window.addEventListener('bambu:sync-item-done', listener)
    try {
      const result = await syncWithServer()
      expect(result.synced).toBe(0)
      expect(result.conflicts).toBe(0)
      expect(result.failedPermanently).toBe(1)
      expect(mockDb.failedItems.add).toHaveBeenCalledWith(expect.objectContaining({ body: req.body, offlineId: req.offlineId, lastError: 'Revisa el conteo' }))
      expect(events).toContainEqual(expect.objectContaining({ offlineId: 'prod-630', status: 'dlq' }))
    } finally { window.removeEventListener('bambu:sync-item-done', listener) }
  })

  // Fix pedidos offline (post bug Aponte): un rechazo permanente (ej.
  // límite de fiado) debe llevar el motivo real del servidor en el evento
  // bambu:sync-item-done, para que la fila pendiente pueda mostrar POR QUÉ
  // se rechazó en vez de simplemente desaparecer.
  it('4xx: el evento bambu:sync-item-done lleva el reason del error real del server', async () => {
    const req = {
      id: 1,
      url: '/api/pedidos',
      method: 'POST',
      body: '{}',
      offlineId: 'local-fiado-1',
      localEndpoint: 'crear-pedido',
      createdAt: new Date(),
      attempts: 0,
    }
    mockOrderByToArray(mockDb.requestQueue, [req])
    mockWhereFirst(mockDb.pedidos, undefined)
    mockWhereFirst(mockDb.clientes, undefined)
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({ error: { message: 'El cliente ya debe 3 pedidos fiados' } }),
    })

    const events: CustomEvent[] = []
    const handler = (e: Event) => events.push(e as CustomEvent)
    window.addEventListener('bambu:sync-item-done', handler)

    await syncWithServer()

    window.removeEventListener('bambu:sync-item-done', handler)
    expect(events).toHaveLength(1)
    expect(events[0].detail).toEqual({
      offlineId: 'local-fiado-1',
      localEndpoint: 'crear-pedido',
      status: 'dlq',
      reason: 'El cliente ya debe 3 pedidos fiados',
    })
  })

  it('#759: el reintento corregido confirmado limpia solo el rechazo del mismo dueño y referencia', async () => {
    const req = { id: 759, url: '/api/clientes', method: 'POST', ownerId: 'autor-759', body: '{}',
      offlineId: 'cliente-759', localEndpoint: 'crear-cliente', createdAt: new Date(), attempts: 0 }
    mockOrderByToArray(mockDb.requestQueue, [req])
    vi.mocked(mockDb.failedItems.where).mockReturnValue({ equals: () => ({ toArray: async () => [
      { id: 1, ownerId: 'autor-759', localEndpoint: 'crear-cliente' },
      { id: 2, ownerId: 'otro', localEndpoint: 'crear-cliente' },
      { id: 3, ownerId: 'autor-759', localEndpoint: 'pagar-fiado' },
    ] }) } as never)
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ success: true, cliente: { id: 'vigente' }, deduped: true }) })
    const result = await syncWithServer('autor-759')
    expect(result.synced).toBe(1)
    expect(mockDb.failedItems.delete).toHaveBeenCalledTimes(1)
    expect(mockDb.failedItems.delete).toHaveBeenCalledWith(1)
    expect(mockDb.requestQueue.delete).toHaveBeenCalledWith(759)
  })

})
