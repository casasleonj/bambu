/**
 * Integration test for POST /api/pedidos/venta-libre BLOQUEAR_PRECIOS_REPARTIDOR rule.
 *
 * Verifies:
 *   - REPARTIDOR with BLOQUEAR=true cannot set precioManual (403)
 *   - REPARTIDOR with BLOQUEAR=false can set precioManual
 *   - ADMIN/ASISTENTE with BLOQUEAR=true CAN set precioManual (rule is repartidor-only)
 *   - REPARTIDOR without precioManual passes the check (other rules still apply)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

// ── Mocks ───────────────────────────────────────────────────────────────

const mockAuth = vi.fn()
const mockGetConfigBool = vi.fn()
const mockUploadBase64Foto = vi.fn()
const mockIsBase64Image = vi.fn()
const mockPrismaPedido = {
  findUnique: vi.fn(),
  create: vi.fn(),
  findFirst: vi.fn(),
  findMany: vi.fn().mockResolvedValue([]),
}
const mockPrismaEmbarque = {
  findUnique: vi.fn(),
  findUniqueOrThrow: (args: unknown) => mockPrismaEmbarque.findUnique(args),
}
// Pruebas de política de precio: para los positivos del repartidor se
// simula una carga verificada. #1362/#452 verifican custodia y pagos reales en PG.
const mockCargaFindFirst = vi.fn().mockResolvedValue(null)
vi.mock('@/modules/embarques/domain/services/disponibilidad-fisica.service',async importOriginal=>{
  const real=await importOriginal<typeof import('@/modules/embarques/domain/services/disponibilidad-fisica.service')>()
  const stock={PACA_AGUA:10,PACA_HIELO:0,BOTELLON:0,BOLSA_AGUA:0,BOLSA_HIELO:0}
  return {...real,calcularDisponibilidadFisicaPrisma:async()=>({disponible:stock})}
})
const mockPrismaCliente = {
  findUnique: vi.fn(),
  update: vi.fn(),
}
const mockPrismaTrabajador = {
  findFirst: vi.fn(),
}
const mockPrismaPago = {
  create: vi.fn(),
}
const mockPrismaFactura = {
  create: vi.fn(),
}
const mockPrismaConfig = {
  findUnique: vi.fn(),
  findMany: vi.fn(),
}
const mockResolverPreciosPedido = vi.fn()
const mockGetNextNumero = vi.fn()
const mockLogAudit = vi.fn()
const mockPuedePrecios = vi.fn()
const mockMarcarAutorizados = vi.fn()

vi.mock('@/lib/auth', () => ({
  auth: () => mockAuth(),
}))
vi.mock('@/lib/auth-check', () => ({
  requireAuth: async () => {
    const session = await mockAuth()
    return session ?? new Response('No autorizado', { status: 401 })
  },
  requireRole: async (_roles: unknown, existing: unknown) => {
    if (existing instanceof Response) return existing
    return existing
  },
}))
vi.mock('@/lib/config', () => ({
  getConfigBool: (...args: unknown[]) => mockGetConfigBool(...args),
  getConfig: async () => null, // METODOS_REQUIEREN_CONFIRMACION → default del ADR
  // F1: GetFiadoStatusUseCase (autoridad de crédito compartida) usa
  // getConfigInt para el límite de fiados global — sin config seedeada,
  // cae al defaultValue que le pasa el caller (LIMITE_FIADOS_DEFAULT).
  getConfigInt: async (_clave: string, defaultValue = 0) => defaultValue,
}))
// #1057: el permiso por usuario se lee de la base; aquí se controla por prueba.
vi.mock('@/lib/permiso-precios', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/permiso-precios')>()
  return {
    ...real,
    leerPermisoPrecios: async (...args: unknown[]) => {
      const manual = await mockPuedePrecios(...args)
      return { manual, excepcionMinimo: manual && args[0] === 'u-admin' }
    },
    marcarPreciosManualesAutorizados: (...a: unknown[]) => mockMarcarAutorizados(...a),
  }
})
vi.mock('@/lib/storage', () => ({
  uploadBase64Foto: (...args: unknown[]) => mockUploadBase64Foto(...args),
  isBase64Image: (...args: unknown[]) => mockIsBase64Image(...args),
}))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    pedido: mockPrismaPedido,
    embarque: mockPrismaEmbarque,
    cliente: mockPrismaCliente,
    clienteUnificacion: { findUnique: vi.fn().mockResolvedValue(null) },
    trabajador: mockPrismaTrabajador,
    pago: mockPrismaPago,
    factura: mockPrismaFactura,
    config: mockPrismaConfig,
  },
}))
vi.mock('@/lib/audit', () => ({
  logAudit: (...args: unknown[]) => mockLogAudit(...args),
}))
vi.mock('@/lib/api-response', () => ({
  apiSuccess: (data: unknown, status = 200) =>
    new Response(JSON.stringify({ success: true, data }), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  apiError: (msg: string, status = 400) =>
    new Response(JSON.stringify({ error: msg }), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
}))
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))
vi.mock('@/lib/locks', () => ({
  withAdvisoryLock: async (_namespace: string, _entityKey: string, fn: (tx: unknown) => Promise<unknown>) => {
    // Build a tx object that has all the prisma models the route touches.
    // The route uses tx.embarque, tx.cliente, tx.pedido, tx.pago, tx.factura, tx.config, tx.trabajador.
    const tx = {
      embarque: mockPrismaEmbarque,
      embarqueCarga: { findFirst: mockCargaFindFirst },
      cliente: mockPrismaCliente,
      clienteUnificacion: { findUnique: vi.fn().mockResolvedValue(null) },
      pedido: {
        ...mockPrismaPedido,
        findFirst: vi.fn().mockResolvedValue([]), // for "pedidos pendientes" lookup
      },
      pago: mockPrismaPago,
      factura: mockPrismaFactura,
      config: mockPrismaConfig,
      trabajador: mockPrismaTrabajador,
      receivableEntry: { create: vi.fn().mockResolvedValue({}) },
      $queryRaw: vi.fn().mockResolvedValue([]),
      $executeRaw: vi.fn().mockResolvedValue(1),
    }
    return fn(tx)
  },
  // FASE 0 (ADR-CONCURRENCIA-001): multi-lock SECUENCIA:pedido → SECUENCIA:factura.
  acquireAdvisoryLockTx: async () => {},
}))
vi.mock('@/lib/sequence', () => ({
  getNextNumero: (...args: unknown[]) => mockGetNextNumero(...args),
}))
vi.mock('@/lib/pricing', () => ({
  resolverPreciosPedido: (...args: unknown[]) => mockResolverPreciosPedido(...args),
  // D5 (#1060): sin líneas bajo el mínimo en estas pruebas de contrato.
  validarPreciosMinimos: async () => [],
}))
vi.mock('@/lib/pedido-utils', () => ({
  calcularEstadoPago: (total: number, pagado: number, estadoEntrega?: string) =>
    pagado >= total
      ? (estadoEntrega && estadoEntrega !== 'ENTREGADO' ? 'ANTICIPADO' : 'PAGADO')
      : 'PENDIENTE',
  puedeFiar: () => true,
  puedeCrearPedido: () => null,
  resolverLimiteFiados: (_cliente: { limitePedidosFiados?: number | null }, _configValor?: string | null) =>
    _cliente.limitePedidosFiados ?? 2,
}))

// ── Import under test ──────────────────────────────────────────────────

const { POST } = await import('@/app/api/pedidos/venta-libre/route')

// ── Helpers ─────────────────────────────────────────────────────────────

function makeRequest(body: unknown, extraHeaders: Record<string, string> = {}): NextRequest {
  return new NextRequest('http://localhost/api/pedidos/venta-libre', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body),
  })
}

const validBody = {
  clienteId: 'c1',
  items: [
    { producto: 'PACA_AGUA', cantidad: 2 },
  ],
  pagos: [{ metodo: 'EFECTIVO', monto: 13000 }],
  embarqueId: 'emb1',
  fotoEntrega: 'data:image/jpeg;base64,/9j/test',
  gpsLat: 4.65,
  gpsLng: -74.05,
  offlineId: 'off-1',
}

const bodyWithPrecioManual = {
  ...validBody,
  items: [
    { producto: 'PACA_AGUA', cantidad: 2, precioManual: 9000 },
  ],
}

// ── Tests ───────────────────────────────────────────────────────────────

describe('POST /api/pedidos/venta-libre — BLOQUEAR_PRECIOS_REPARTIDOR', () => {
  beforeEach(() => {
    mockAuth.mockReset()
    mockGetConfigBool.mockReset()
    mockPuedePrecios.mockReset()
    mockMarcarAutorizados.mockReset()
    mockPuedePrecios.mockResolvedValue(true)
    mockUploadBase64Foto.mockReset()
    mockIsBase64Image.mockReset()
    mockPrismaEmbarque.findUnique.mockReset()
    mockCargaFindFirst.mockReset().mockResolvedValue(null)
    mockPrismaCliente.findUnique.mockReset()
    mockPrismaCliente.update.mockReset()
    mockPrismaPedido.findUnique.mockReset()
    mockPrismaPedido.create.mockReset()
    mockPrismaTrabajador.findFirst.mockReset()
    mockPrismaPago.create.mockReset()
    mockPrismaFactura.create.mockReset()
    mockPrismaConfig.findUnique.mockReset()
    mockPrismaConfig.findMany.mockReset()
    mockResolverPreciosPedido.mockReset()
    mockGetNextNumero.mockReset()

    // Defaults
    mockAuth.mockResolvedValue({ user: { id: 'u1', role: 'REPARTIDOR' } })
    mockGetConfigBool.mockResolvedValue(false) // default off
    mockIsBase64Image.mockReturnValue(false)
    mockPrismaEmbarque.findUnique.mockResolvedValue({
      id: 'emb1',
      estado: 'EN_RUTA',
      trabajadorId: 't1',
      trabajador: { user: { id: 'u1' }, activo: true },
    })
    mockPrismaCliente.findUnique.mockResolvedValue({
      id: 'c1',
      nombre: 'Test',
      limitePedidosFiados: 3,
    })
    mockPrismaPedido.findUnique.mockResolvedValue(null) // no dedup match
    mockPrismaTrabajador.findFirst.mockResolvedValue({ id: 't1' })
    mockResolverPreciosPedido.mockResolvedValue([
      { codigo: 'PACA_AGUA', precio: 6500, subtotal: 13000 },
    ])
    mockGetNextNumero.mockResolvedValue(100)
    mockPrismaConfig.findMany.mockResolvedValue([
      { clave: 'empresa_nombre', valor: 'Agua Bambú' },
      { clave: 'empresa_nit', valor: '49008664' },
      { clave: 'empresa_direccion', valor: 'Vereda Centro' },
      { clave: 'empresa_telefono', valor: '300 000 0000' },
      { clave: 'empresa_email', valor: 'contacto@aguabambu.com' },
    ])
    mockPrismaPedido.create.mockResolvedValue({ id: 'p-new', numero: 100 })
    mockPrismaCliente.update.mockResolvedValue({})
  })

  describe('when BLOQUEAR is ON', () => {
    beforeEach(() => mockGetConfigBool.mockResolvedValue(true))

    it('rejects REPARTIDOR with precioManual (403)', async () => {
      mockAuth.mockResolvedValue({ user: { id: 'u-repar', role: 'REPARTIDOR' } })
      const res = await POST(makeRequest(bodyWithPrecioManual))
      expect(res.status).toBe(403)
      const json = await res.json()
      expect(json.error).toMatch(/no pueden modificar precios/i)
      expect(mockPrismaPedido.create).not.toHaveBeenCalled()
    })

    it('allows REPARTIDOR without precioManual', async () => {
      mockCargaFindFirst.mockResolvedValue({id:'carga-qa'})
      mockAuth.mockResolvedValue({ user: { id: 'u-repar', role: 'REPARTIDOR' } })
      const res = await POST(makeRequest(validBody))
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
    })

    it('rechaza venta nueva del repartidor en preparación',async()=>{
      mockAuth.mockResolvedValue({ user: { id: 'u-repar', role: 'REPARTIDOR' } })
      mockPrismaEmbarque.findUnique.mockResolvedValue({id:'emb1',estado:'ABIERTO',trabajadorId:'t1',trabajador:{user:{id:'u-repar'},activo:true}})
      const res=await POST(makeRequest(validBody))
      expect(res.status).toBe(400)
      expect(mockPrismaPedido.create).not.toHaveBeenCalled()
    })

    it('allows ADMIN with precioManual when it has the price permission (BLOQUEAR rule is repartidor-only)', async () => {
      mockAuth.mockResolvedValue({ user: { id: 'u-admin', role: 'ADMIN' } })
      mockPrismaEmbarque.findUnique.mockResolvedValue({
        id: 'emb1',
        estado: 'ABIERTO',
        trabajadorId: 't1',
        trabajador: { user: null },
      })
      const res = await POST(makeRequest(bodyWithPrecioManual))
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
      // #1060 F5: quien tiene el permiso deja el precio a mano marcado como autorizado por él.
      expect(mockMarcarAutorizados).toHaveBeenCalledWith(expect.any(String), 'u-admin', ['PACA_AGUA'])
    })

    it('allows ASISTENTE with precioManual when it has the price permission (BLOQUEAR rule is repartidor-only)', async () => {
      mockAuth.mockResolvedValue({ user: { id: 'u-asis', role: 'ASISTENTE' } })
      mockPrismaEmbarque.findUnique.mockResolvedValue({
        id: 'emb1',
        estado: 'ABIERTO',
        trabajadorId: 't1',
        trabajador: { user: null },
      })
      const res = await POST(makeRequest(bodyWithPrecioManual))
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
    })
  })

  describe('when BLOQUEAR is OFF', () => {
    beforeEach(() => mockGetConfigBool.mockResolvedValue(false))

    it('allows REPARTIDOR with precioManual when it has the price permission', async () => {
      mockCargaFindFirst.mockResolvedValue({id:'carga-qa'})
      mockAuth.mockResolvedValue({ user: { id: 'u-repar', role: 'REPARTIDOR' } })
      const res = await POST(makeRequest(bodyWithPrecioManual))
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
    })
  })

  // #1057 (F3 de #1060): el precio a mano exige el permiso por usuario, también con BLOQUEAR apagado.
  describe('#1057: permiso para modificar precios', () => {
    beforeEach(() => {
      mockGetConfigBool.mockResolvedValue(false)
      mockPuedePrecios.mockResolvedValue(false)
      mockPrismaEmbarque.findUnique.mockResolvedValue({ id: 'emb1', estado: 'ABIERTO', trabajadorId: 't1', trabajador: { user: null } })
    })

    it('rejects a precioManual from someone without the permission (403 PRECIO_SIN_PERMISO)', async () => {
      mockAuth.mockResolvedValue({ user: { id: 'u-asis', role: 'ASISTENTE' } })
      const res = await POST(makeRequest(bodyWithPrecioManual))
      expect(res.status).toBe(403)
      expect(JSON.stringify(await res.json())).toContain('personas autorizadas')
    })

    // #1246 (decisión del PO, 14 dic): la marca de reenvío offline ya no salta el permiso.
    it('#1246: an offline replay without the permission is rejected (403) and nothing is created', async () => {
      mockAuth.mockResolvedValue({ user: { id: 'u-repar', role: 'REPARTIDOR' } })
      mockPrismaPedido.findUnique.mockResolvedValue(null)
      const res = await POST(makeRequest({ ...bodyWithPrecioManual, offlineId: 'off-1246' }, { 'x-bambu-replay': 'offline' }))
      expect(res.status).toBe(403)
      expect(mockPrismaPedido.create).not.toHaveBeenCalled()
      expect(mockMarcarAutorizados).not.toHaveBeenCalled()
    })

    it('a sale without manual price is not affected by the permission', async () => {
      mockAuth.mockResolvedValue({ user: { id: 'u-asis', role: 'ASISTENTE' } })
      const res = await POST(makeRequest(validBody))
      expect(mockPuedePrecios).not.toHaveBeenCalled()
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
    })
  })

  describe('F3 fix: any precioManual override is rejected for REPARTIDOR', () => {
    beforeEach(() => mockGetConfigBool.mockResolvedValue(true))

    it('rejects REPARTIDOR with precioManual=0 (was bypassed by `> 0` check)', async () => {
      mockAuth.mockResolvedValue({ user: { id: 'u-repar', role: 'REPARTIDOR' } })
      // Schema currently rejects 0 with a validation error, but the route's
      // own defense (now `!== undefined`) would also catch it if the schema
      // were relaxed. We assert the schema rejection here.
      const body = {
        ...validBody,
        items: [{ producto: 'PACA_AGUA', cantidad: 2, precioManual: 0 }],
      }
      const res = await POST(makeRequest(body))
      // Schema rejects precioManual=0 with 400 before reaching the route check.
      // This is the right behavior (defense in depth).
      expect(res.status).toBe(400)
    })
  })

  describe('FIX: factura incluye montoPagado y snapshot de empresa', () => {
    beforeEach(() => {
      mockAuth.mockResolvedValue({ user: { id: 'u-asis', role: 'ASISTENTE' } })
      mockPrismaEmbarque.findUnique.mockResolvedValue({
        id: 'emb1',
        estado: 'ABIERTO',
        trabajadorId: 't1',
        trabajador: { user: null },
      })
    })

    it('crea factura PAGADA con montoPagado=total y datos de empresa', async () => {
      const res = await POST(makeRequest(validBody))
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
      expect(mockPrismaFactura.create).toHaveBeenCalledTimes(1)
      const facturaData = mockPrismaFactura.create.mock.calls[0][0].data
      expect(facturaData.montoPagado).toBe(13000)
      expect(facturaData.saldo).toBe(0)
      expect(facturaData.estado).toBe('PAGADA')
      expect(facturaData.empresaNit).toBe('49008664')
      expect(facturaData.empresaNombre).toBe('Agua Bambú')
    })


  })

  describe('ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001: embarqueOrigenId', () => {
    beforeEach(() => {
      mockAuth.mockResolvedValue({ user: { id: 'u-asis', role: 'ASISTENTE' } })
      mockPrismaEmbarque.findUnique.mockResolvedValue({
        id: 'emb1',
        estado: 'ABIERTO',
        trabajadorId: 't1',
        trabajador: { user: null },
      })
    })

    it('persiste embarqueOrigenId = embarqueId al crear la venta libre', async () => {
      const res = await POST(makeRequest(validBody))
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
      const pedidoData = mockPrismaPedido.create.mock.calls[0][0].data
      expect(pedidoData.embarqueId).toBe('emb1')
      expect(pedidoData.embarqueOrigenId).toBe('emb1')
    })
  })

  describe('ADR-PAGO-REPORTADO-CONFIRMADO-001: confirmacion inicial del pago', () => {
    beforeEach(() => {
      mockAuth.mockResolvedValue({ user: { id: 'u-asis', role: 'ASISTENTE' } })
      mockPrismaEmbarque.findUnique.mockResolvedValue({
        id: 'emb1',
        estado: 'ABIERTO',
        trabajadorId: 't1',
        trabajador: { user: null },
      })
    })

    it('EFECTIVO nace CONFIRMADO', async () => {
      const res = await POST(makeRequest(validBody))
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
      expect(mockPrismaPago.create.mock.calls[0][0].data.confirmacion).toBe('CONFIRMADO')
    })

    it('NEQUI nace REPORTADO', async () => {
      mockResolverPreciosPedido.mockResolvedValue([
        { codigo: 'PACA_AGUA', precio: 6500, subtotal: 13000 },
      ])
      const res = await POST(makeRequest({
        ...validBody,
        pagos: [{ metodo: 'NEQUI', monto: 13000 }],
      }))
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
      expect(mockPrismaPago.create.mock.calls[0][0].data.confirmacion).toBe('REPORTADO')
    })
  })

  describe('ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001: entrega posterior (venta en ruta)', () => {
    const OLD = process.env.NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR

    beforeEach(() => {
      mockAuth.mockResolvedValue({ user: { id: 'u-asis', role: 'ASISTENTE' } })
      mockPrismaEmbarque.findUnique.mockResolvedValue({
        id: 'emb1',
        estado: 'ABIERTO',
        trabajadorId: 't1',
        trabajador: { user: null },
      })
    })

    afterEach(() => {
      if (OLD === undefined) delete process.env.NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR
      else process.env.NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR = OLD
    })

    it('flag ON + entregado:false + prepago → PENDIENTE/ANTICIPADO, embarqueId null, embarqueOrigenId conservado, sin foto, cantEntrega 0', async () => {
      process.env.NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR = 'true'
      const res = await POST(makeRequest({
        ...validBody,
        entregado: false,
        fotoEntrega: undefined,
        direccionEntrega: 'Cra 7 # 10-20',
        barrioEntrega: 'Centro',
      }))
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
      const data = mockPrismaPedido.create.mock.calls[0][0].data
      expect(data.estadoEntrega).toBe('PENDIENTE')
      expect(data.estado).toBe('PENDIENTE')
      expect(data.estadoPago).toBe('ANTICIPADO')
      expect(data.embarqueId).toBeNull()
      expect(data.embarqueOrigenId).toBe('emb1')
      expect(data.fotoEntrega).toBeNull()
      expect(data.items.create[0].cantEntrega).toBe(0)
      expect(data.items.create[0].cantPedido).toBe(2)
      expect(data.cPacaAguaEnt).toBe(0)
      expect(data.cPacaAguaPed).toBe(2)
    })

    it('flag ON + entregado:false SIN prepago → PENDIENTE (no ANTICIPADO)', async () => {
      process.env.NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR = 'true'
      const res = await POST(makeRequest({
        ...validBody,
        clienteId: 'c1',
        entregado: false,
        fotoEntrega: undefined,
        pagos: [],
        direccionEntrega: 'Cra 7 # 10-20',
      }))
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
      const data = mockPrismaPedido.create.mock.calls[0][0].data
      expect(data.estadoEntrega).toBe('PENDIENTE')
      expect(data.estadoPago).toBe('PENDIENTE')
    })

    describe('suficiencia del destino de la entrega posterior (fase 2)', () => {
      const posterior = { ...validBody, entregado: false, fotoEntrega: undefined } // el anónimo debe pagar completo

      it('CONSUMIDOR_FINAL + entrega posterior SIN destino → 422 ENTREGA_INSUFICIENTE y no crea nada', async () => {
        process.env.NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR = 'true'
        const res = await POST(makeRequest({ ...posterior, clienteId: 'CONSUMIDOR_FINAL' }))
        expect(res.status).toBe(422)
        expect(JSON.stringify(await res.json())).toContain("localizar el domicilio")
        expect(mockPrismaPedido.create).not.toHaveBeenCalled()
      })

      it('barrio SOLO no basta (ni para el anónimo)', async () => {
        process.env.NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR = 'true'
        const res = await POST(makeRequest({ ...posterior, clienteId: 'CONSUMIDOR_FINAL', barrioEntrega: 'Chapinero' }))
        expect(res.status).toBe(422)
        expect(mockPrismaPedido.create).not.toHaveBeenCalled()
      })

      it('ubicación propia basta y se persiste en entregaLat/entregaLng — NUNCA se copia el GPS de comprobación', async () => {
        process.env.NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR = 'true'
        const res = await POST(makeRequest({
          ...posterior,
          clienteId: 'CONSUMIDOR_FINAL',
          gpsLat: 4.1111,
          gpsLng: -74.2222,
          entregaLat: 4.711,
          entregaLng: -74.0721,
        }))
        expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
        const data = mockPrismaPedido.create.mock.calls[0][0].data
        expect(data.entregaLat).toBe(4.711)
        expect(data.entregaLng).toBe(-74.0721)
        expect(data.gpsLat).toBe(4.1111) // el GPS de comprobación sigue siendo otro dato
        expect(data.entregaLat).not.toBe(data.gpsLat)
      })

      it('sin ubicación propia, el GPS de comprobación NO se usa como destino', async () => {
        process.env.NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR = 'true'
        const res = await POST(makeRequest({ ...posterior, clienteId: 'CONSUMIDOR_FINAL', gpsLat: 4.1111, gpsLng: -74.2222 }))
        expect(res.status).toBe(422)
      })

      it('ubicación inválida ((0,0) o a medias) → 422 UBICACION_ENTREGA_INVALIDA', async () => {
        process.env.NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR = 'true'
        const cero = await POST(makeRequest({ ...posterior, clienteId: 'CONSUMIDOR_FINAL', entregaLat: 0, entregaLng: 0, direccionEntrega: 'Cra 1' }))
        expect(cero.status).toBe(422)
        const mitad = await POST(makeRequest({ ...posterior, clienteId: 'CONSUMIDOR_FINAL', entregaLat: 4.7, direccionEntrega: 'Cra 1' }))
        expect(mitad.status).toBe(422)
        expect(mockPrismaPedido.create).not.toHaveBeenCalled()
      })

      it('venta ya ENTREGADA físicamente (entregado ausente) NO exige un destino futuro ni lo persiste', async () => {
        process.env.NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR = 'true'
        const res = await POST(makeRequest({ ...validBody, clienteId: 'CONSUMIDOR_FINAL' }))
        expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
        const data = mockPrismaPedido.create.mock.calls[0][0].data
        expect(data.estadoEntrega).toBe('ENTREGADO')
        expect(data.entregaLat).toBeNull()
        expect(data.direccionEntrega).toBeNull()
      })

      it('flag OFF: entregado:false se ignora → entregada, sin exigir destino', async () => {
        delete process.env.NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR
        const res = await POST(makeRequest({ ...validBody, clienteId: 'CONSUMIDOR_FINAL', entregado: false }))
        expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
        expect(mockPrismaPedido.create.mock.calls[0][0].data.estadoEntrega).toBe('ENTREGADO')
      })
    })

    it('flag OFF → entregado:false se ignora, foto obligatoria (400 sin foto)', async () => {
      delete process.env.NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR
      const res = await POST(makeRequest({
        ...validBody,
        entregado: false,
        fotoEntrega: undefined,
      }))
      expect(res.status).toBe(400)
    })

    it('flag ON + entregado ausente → ENTREGADO (comportamiento histórico)', async () => {
      process.env.NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR = 'true'
      const res = await POST(makeRequest(validBody))
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
      const data = mockPrismaPedido.create.mock.calls[0][0].data
      expect(data.estadoEntrega).toBe('ENTREGADO')
      expect(data.embarqueId).toBe('emb1')
    })
  })

  describe('FIX venta-libre-sobrepago: pago > total no debe violar constraints de DB', () => {
    beforeEach(() => {
      mockAuth.mockResolvedValue({ user: { id: 'u-asis', role: 'ASISTENTE' } })
      mockPrismaEmbarque.findUnique.mockResolvedValue({
        id: 'emb1',
        estado: 'ABIERTO',
        trabajadorId: 't1',
        trabajador: { user: null },
      })
    })

    it('cliente paga con billete grande: Pedido queda saldo=0/totalPagado=total, excedente va a saldoFavor', async () => {
      const res = await POST(makeRequest({
        ...validBody,
        pagos: [{ metodo: 'EFECTIVO', monto: 20000 }], // total resuelto = 13000
      }))
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)

      const pedidoData = mockPrismaPedido.create.mock.calls[0][0].data
      expect(pedidoData.totalPagado).toBe(13000)
      expect(pedidoData.saldo).toBe(0) // nunca negativo — antes violaba chk_pedido_saldo_nonneg

      // El Pago creado queda acotado al total, no al monto crudo recibido.
      expect(mockPrismaPago.create).toHaveBeenCalledTimes(1)
      expect(mockPrismaPago.create.mock.calls[0][0].data.monto).toBe(13000)

      // El excedente ($7.000) se acredita como saldo a favor del cliente de la venta.
      expect(mockPrismaCliente.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { saldoFavor: { increment: 7000 } },
      })

      const facturaData = mockPrismaFactura.create.mock.calls[0][0].data
      expect(facturaData.montoPagado).toBe(13000)
      expect(facturaData.saldo).toBe(0)
      expect(facturaData.estado).toBe('PAGADA')
    })

    it('pago exacto: no se llama a cliente.update (sin excedente)', async () => {
      const res = await POST(makeRequest(validBody)) // pagos = 13000, total = 13000
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
      expect(mockPrismaCliente.update).not.toHaveBeenCalled()
    })
  })
})
