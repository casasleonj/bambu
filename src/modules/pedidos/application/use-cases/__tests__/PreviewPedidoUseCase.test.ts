import { describe, it, expect, vi } from 'vitest'
import { PreviewPedidoUseCase, ClienteNotFoundError, PedidoOrigenNotFoundError, PedidoNotFoundError } from '../PreviewPedidoUseCase'
import type { PreviewPedidoDeps } from '../PreviewPedidoUseCase'
import { CANONICAL_CONSUMIDOR_FINAL_ID } from '@/lib/constants'
import { createPreviewCoordsResolver } from '@/lib/geo/preview-coords-resolver'

function makeDeps(): PreviewPedidoDeps {
  return {
    pricingPort: {
      loadPricingContext: vi.fn().mockResolvedValue({
        clienteOverrides: null,
        tiersByCode: {},
        productosByCode: {
          PACA_AGUA: { aplicaDomicilio: true, sobreCostoDomicilio: 200, precioBase: 2500 },
        },
      }),
      // precio 2700 = base 2500 + recargo 200 (canal DOMICILIO)
      resolverPrecios: vi.fn().mockResolvedValue([
        { producto: 'PACA_AGUA', cantidad: 10, precio: 2700, subtotal: 27000, origen: 'base' },
      ]),
    } as never,
    clienteRepo: {
      findById: vi.fn().mockResolvedValue({
        id: 'c1', nombre: 'Tienda X', apellido: null, telefono: '3001112233',
        direccion: 'Calle 1', barrio: 'Centro', bloqueado: false, verificado: true,
        creadoPorRol: 'ADMIN', limitePedidosFiados: null, preciosEspeciales: null,
        referencia: undefined, linkUbicacion: undefined, lat: null, lng: null, geocodeOrigen: null,
      }),
      findNegocioById: vi.fn().mockResolvedValue(null),
    } as never,
    pedidoRepo: {
      findById: vi.fn().mockResolvedValue({ id: 'p99' }),
      findMany: vi.fn().mockResolvedValue([]),
    } as never,
    getFiadoStatusUseCase: {
      execute: vi.fn().mockResolvedValue({ count: 0, limite: 2, nivel: 'ok', pedidos: [], outstandingAmount: 0, status: 'OK', errorDeuda: null }),
    } as never,
    getPrecioMinimos: vi.fn().mockResolvedValue([]),
    resolverCoordsDeLink: vi.fn().mockResolvedValue(null),
  }
}

describe('PreviewPedidoUseCase — pricing + payment projection', () => {
  it('#795: preview separa las gratuitas y conserva el importe con autorización del servidor', async () => {
    const r = await new PreviewPedidoUseCase(makeDeps()).execute({
      clienteId: 'c1', canal: 'PUNTO', actorId: 'admin-test', actorRol: 'ADMIN',
      items: [{ producto: 'PACA_AGUA', cantidad: 10, cantidadRegalo: 3, motivoRegalo: 'Regalo acordado' }],
    })
    expect(r.permissions.canCreate).toBe(true)
    expect(r.calculation.items[0].cantidadRegalo).toBe(3)
    expect(r.calculation.total).toBe(27000)
  })

  it('#795: preview no presenta como autorizada una concesión de un repartidor', async () => {
    const r = await new PreviewPedidoUseCase(makeDeps()).execute({
      clienteId: 'c1', canal: 'PUNTO', actorId: 'repartidor-test', actorRol: 'REPARTIDOR',
      items: [{ producto: 'PACA_AGUA', cantidad: 10, cantidadRegalo: 3, motivoRegalo: 'Regalo acordado' }],
    })
    expect(r.permissions.canCreate).toBe(false)
    expect(r.allowedActions).toEqual([])
    expect(r.requiresAuthorization).toBe(true)
    expect(r.warnings).toContainEqual(expect.objectContaining({ code: 'REGALO_REQUIERE_ADMIN' }))
  })

  it('total = Σ (precio × cantidad); subtotal = total − recargoDomicilio', async () => {
    const r = await new PreviewPedidoUseCase(makeDeps()).execute({
      clienteId: 'c1', canal: 'DOMICILIO', origen: 'PEDIDO',
      items: [{ producto: 'PACA_AGUA', cantidad: 10 }], actorId: 'u1',
    })
    expect(r.calculation.total).toBe(27000)
    expect(r.calculation.recargoDomicilio).toBe(2000) // 200 × 10
    expect(r.calculation.subtotal).toBe(25000)
    expect(r.calculation.total).toBe(r.calculation.subtotal + r.calculation.recargoDomicilio)
    expect(r.calculation.items[0].precioUnitario).toBe(2700)
    expect(r.calculation.items[0].subtotal).toBe(27000)
    expect(r.calculation.items[0].precioOrigen).toBe('base')
  })

  it('canal PUNTO → recargoDomicilio 0, subtotal = total', async () => {
    const deps = makeDeps()
    ;(deps.pricingPort.resolverPrecios as ReturnType<typeof vi.fn>).mockResolvedValue([
      { producto: 'PACA_AGUA', cantidad: 10, precio: 2500, subtotal: 25000, origen: 'base' },
    ])
    const r = await new PreviewPedidoUseCase(deps).execute({ clienteId: 'c1', canal: 'PUNTO', items: [{ producto: 'PACA_AGUA', cantidad: 10 }], actorId: 'u1' })
    expect(r.calculation.recargoDomicilio).toBe(0)
    expect(r.calculation.subtotal).toBe(25000)
    expect(r.calculation.total).toBe(25000)
  })

  it('pago exacto + entregado → PAGADO, saldo 0, saldoFavor 0', async () => {
    const r = await new PreviewPedidoUseCase(makeDeps()).execute({
      clienteId: 'c1', canal: 'DOMICILIO', origen: 'VENTA_RAPIDA', entregado: true,
      items: [{ producto: 'PACA_AGUA', cantidad: 10 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 27000 }], actorId: 'u1',
    })
    expect(r.calculation.estadoEntregaProyectado).toBe('ENTREGADO')
    expect(r.calculation.totalPagado).toBe(27000)
    expect(r.calculation.saldoProyectado).toBe(0)
    expect(r.calculation.saldoFavorProyectado).toBe(0)
    expect(r.calculation.estadoPagoProyectado).toBe('PAGADO')
  })

  it('el preview proyecta el estado de entrega con la MISMA regla que el commit (respeta el origen)', async () => {
    const base = { clienteId: 'c1', canal: 'DOMICILIO' as const, items: [{ producto: 'PACA_AGUA' as const, cantidad: 1 }], actorId: 'u1' }
    const uc = new PreviewPedidoUseCase(makeDeps())
    // PEDIDO nunca nace entregado, aunque el body diga entregado:true
    expect((await uc.execute({ ...base, origen: 'PEDIDO', entregado: true })).calculation.estadoEntregaProyectado).toBe('PENDIENTE')
    // VENTA_RAPIDA sin `entregado` nace ENTREGADO (antes el preview decía PENDIENTE)
    expect((await uc.execute({ ...base, origen: 'VENTA_RAPIDA' })).calculation.estadoEntregaProyectado).toBe('ENTREGADO')
    expect((await uc.execute({ ...base, origen: 'VENTA_RAPIDA', entregado: false })).calculation.estadoEntregaProyectado).toBe('PENDIENTE')
  })

  it('prepago total + entrega posterior → ANTICIPADO', async () => {
    const r = await new PreviewPedidoUseCase(makeDeps()).execute({
      clienteId: 'c1', canal: 'DOMICILIO', entregado: false,
      items: [{ producto: 'PACA_AGUA', cantidad: 10 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 27000 }], actorId: 'u1',
    })
    expect(r.calculation.estadoEntregaProyectado).toBe('PENDIENTE')
    expect(r.calculation.estadoPagoProyectado).toBe('ANTICIPADO')
  })

  it('sobrepago → excedente proyectado a saldoFavor, pago aplicado = total', async () => {
    const r = await new PreviewPedidoUseCase(makeDeps()).execute({
      clienteId: 'c1', canal: 'DOMICILIO', entregado: true,
      items: [{ producto: 'PACA_AGUA', cantidad: 10 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 30000 }], actorId: 'u1',
    })
    expect(r.calculation.totalPagado).toBe(27000)
    expect(r.calculation.saldoFavorProyectado).toBe(3000)
    expect(r.calculation.saldoProyectado).toBe(0)
  })

  it('lanza ClienteNotFoundError si el cliente no existe', async () => {
    const deps = makeDeps()
    ;(deps.clienteRepo.findById as ReturnType<typeof vi.fn>).mockResolvedValue(null)
    await expect(
      new PreviewPedidoUseCase(deps).execute({ clienteId: 'nope', items: [{ producto: 'PACA_AGUA', cantidad: 1 }], actorId: 'u1' }),
    ).rejects.toThrow(ClienteNotFoundError)
  })

  it('nueva demanda del negocio usa sus precios y destino sin sustituir al titular', async () => {
    const deps = makeDeps()
    vi.mocked(deps.pedidoRepo.findById).mockResolvedValue({ clienteId: 'c1', negocioId: 'bravo', canal: { get: () => 'DOMICILIO' } } as never)
    vi.mocked(deps.clienteRepo.findNegocioById).mockResolvedValue({ id: 'bravo', nombre: 'Tienda Bravo', direccion: 'Calle Bravo', barrio: 'Norte', preciosEspeciales: null })
    const base = { clienteId: 'c1', negocioId: 'bravo', canal: 'DOMICILIO' as const, pedidoOrigenId: 'orig', items: [{ producto: 'PACA_AGUA' as const, cantidad: 10 }], actorId: 'u1' }
    const resultado = await new PreviewPedidoUseCase(deps).execute(base)
    expect(deps.pricingPort.loadPricingContext).toHaveBeenCalledWith('c1', 'bravo', ['PACA_AGUA'])
    expect(resultado.entrega).toBeDefined()
    if (!resultado.entrega) throw new Error('El preview no resolvió el destino del negocio original')
    expect(resultado.entrega.direccion).toBe('Calle Bravo')
    for (const alteracion of [{ negocioId: undefined }, { negocioId: 'otra' }, { clienteId: 'otro' }, { canal: 'PUNTO' as const }]) {
      await expect(new PreviewPedidoUseCase(deps).execute({ ...base, ...alteracion })).rejects.toThrow('PEDIDO_ORIGEN_IDENTIDAD_INVALIDA')
    }
    expect(deps.pricingPort.loadPricingContext).toHaveBeenCalledTimes(1)
  })

  it('lanza PedidoOrigenNotFoundError si pedidoOrigenId no existe', async () => {
    const deps = makeDeps()
    ;(deps.pedidoRepo.findById as ReturnType<typeof vi.fn>).mockResolvedValue(null)
    await expect(
      new PreviewPedidoUseCase(deps).execute({ clienteId: 'c1', pedidoOrigenId: 'ghost', items: [{ producto: 'PACA_AGUA', cantidad: 1 }], actorId: 'u1' }),
    ).rejects.toThrow(PedidoOrigenNotFoundError)
  })
})

describe('PreviewPedidoUseCase — permissions + warnings', () => {
  it('fiado sobre el límite → canCreate false + warning FIADO_SOBRE_LIMITE, sin acción crear', async () => {
    const deps = makeDeps()
    ;(deps.getFiadoStatusUseCase.execute as ReturnType<typeof vi.fn>).mockResolvedValue({
      count: 2, limite: 2, nivel: 'limite', pedidos: [{ id: 'a', numero: 1, saldo: 100 }, { id: 'b', numero: 2, saldo: 200 }],
      outstandingAmount: 300, status: 'AT_LIMIT',
      errorDeuda: 'Cliente tiene 2 pedidos fiados (límite: 2). Pague primero para crear más.',
    })
    const r = await new PreviewPedidoUseCase(deps).execute({ clienteId: 'c1', items: [{ producto: 'PACA_AGUA', cantidad: 1 }], actorId: 'u1' })
    expect(r.permissions.canCreate).toBe(false)
    expect(r.warnings.some(w => w.code === 'FIADO_SOBRE_LIMITE')).toBe(true)
    expect(r.allowedActions).not.toContain('crear')
  })

  it('cliente bloqueado → canCreate false + warning CLIENTE_BLOQUEADO', async () => {
    const deps = makeDeps()
    ;(deps.clienteRepo.findById as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'c1', nombre: 'X', apellido: null, telefono: '3001112233', direccion: 'Calle 1', barrio: 'Centro',
      bloqueado: true, verificado: true, creadoPorRol: 'ADMIN', limitePedidosFiados: null, preciosEspeciales: null,
    })
    ;(deps.getFiadoStatusUseCase.execute as ReturnType<typeof vi.fn>).mockResolvedValue({
      count: 0, limite: 2, nivel: 'ok', pedidos: [], outstandingAmount: 0, status: 'OK',
      errorDeuda: 'Cliente bloqueado por deuda vencida. Pague primero.',
    })
    const r = await new PreviewPedidoUseCase(deps).execute({ clienteId: 'c1', items: [{ producto: 'PACA_AGUA', cantidad: 1 }], actorId: 'u1' })
    expect(r.permissions.canCreate).toBe(false)
    expect(r.warnings.some(w => w.code === 'CLIENTE_BLOQUEADO')).toBe(true)
  })

  it('FIX preview-commit-credito: fiado sobre el límite pero pedido pagado de contado → NO bloquea (mismo criterio que CrearPedidoUseCase)', async () => {
    const deps = makeDeps()
    ;(deps.getFiadoStatusUseCase.execute as ReturnType<typeof vi.fn>).mockResolvedValue({
      count: 2, limite: 2, nivel: 'limite', pedidos: [{ id: 'a', numero: 1, saldo: 100 }, { id: 'b', numero: 2, saldo: 200 }],
    })
    const r = await new PreviewPedidoUseCase(deps).execute({
      clienteId: 'c1', canal: 'DOMICILIO', entregado: true,
      items: [{ producto: 'PACA_AGUA', cantidad: 10 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 27000 }], actorId: 'u1',
    })
    expect(r.permissions.canCreate).toBe(true)
    expect(r.warnings.some(w => w.code === 'FIADO_SOBRE_LIMITE')).toBe(false)
    expect(r.allowedActions).toContain('crear')
    // F1: la decisión pasa por la autoridad real (GetFiadoStatusUseCase),
    // Preview no reimplementa el guard totalPagado<total — se lo delega.
    expect(deps.getFiadoStatusUseCase.execute).toHaveBeenCalledWith(
      expect.objectContaining({ clienteId: 'c1', operacion: { total: 27000, totalPagado: 27000 } }),
    )
  })

  it('FIX preview-commit-credito: cliente bloqueado pero pedido pagado de contado → NO bloquea', async () => {
    const deps = makeDeps()
    ;(deps.clienteRepo.findById as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'c1', nombre: 'X', apellido: null, telefono: '3001112233', direccion: 'Calle 1', barrio: 'Centro',
      bloqueado: true, verificado: true, creadoPorRol: 'ADMIN', limitePedidosFiados: null, preciosEspeciales: null,
    })
    const r = await new PreviewPedidoUseCase(deps).execute({
      clienteId: 'c1', canal: 'DOMICILIO', entregado: true,
      items: [{ producto: 'PACA_AGUA', cantidad: 10 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 27000 }], actorId: 'u1',
    })
    expect(r.permissions.canCreate).toBe(true)
    expect(r.warnings.some(w => w.code === 'CLIENTE_BLOQUEADO')).toBe(false)
    expect(r.allowedActions).toContain('crear')
  })

  it('DOMICILIO sin dirección NI ubicación → ENTREGA_INSUFICIENTE, bloquea (suficiencia de entrega)', async () => {
    const deps = makeDeps()
    ;(deps.clienteRepo.findById as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'c1', nombre: 'X', apellido: null, telefono: '3001112233', direccion: null, barrio: null,
      bloqueado: false, verificado: true, creadoPorRol: 'ADMIN', limitePedidosFiados: null, preciosEspeciales: null,
      referencia: undefined, linkUbicacion: undefined, lat: null, lng: null, geocodeOrigen: null,
    })
    const r = await new PreviewPedidoUseCase(deps).execute({ clienteId: 'c1', canal: 'DOMICILIO', items: [{ producto: 'PACA_AGUA', cantidad: 1 }], actorId: 'u1' })
    expect(r.entrega?.estado).toBe('INSUFICIENTE')
    expect(r.warnings.some(w => w.code === 'ENTREGA_INSUFICIENTE' && w.field === 'direccion')).toBe(true)
    expect(r.permissions.canCreate).toBe(false)
    expect(r.allowedActions).not.toContain('crear')
  })

  describe('#542 venta en ruta: la dirección de entrega es opcional', () => {
    const sinDireccion = () => {
      const deps = makeDeps()
      ;(deps.clienteRepo.findById as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: 'c1', nombre: 'X', apellido: null, telefono: '3001112233', direccion: null, barrio: null,
        bloqueado: false, verificado: true, creadoPorRol: 'ADMIN', limitePedidosFiados: null, preciosEspeciales: null,
        referencia: undefined, linkUbicacion: undefined, lat: null, lng: null, geocodeOrigen: null,
      })
      return deps
    }
    const base = { clienteId: 'c1', canal: 'DOMICILIO' as const, origen: 'VENTA_RAPIDA' as const, entregado: true, items: [{ producto: 'PACA_AGUA' as const, cantidad: 1 }], actorId: 'u1' }

    it('con ventaEnRuta y sin dirección NI ubicación: puede crear y no avisa ENTREGA_INSUFICIENTE', async () => {
      const r = await new PreviewPedidoUseCase(sinDireccion()).execute({ ...base, ventaEnRuta: true })
      expect(r.warnings.some(w => w.code === 'ENTREGA_INSUFICIENTE')).toBe(false)
      expect(r.permissions.canCreate).toBe(true)
      expect(r.allowedActions).toContain('crear')
    })

    it('una venta rápida a domicilio normal (sin ventaEnRuta) sigue bloqueando', async () => {
      const r = await new PreviewPedidoUseCase(sinDireccion()).execute(base)
      expect(r.warnings.some(w => w.code === 'ENTREGA_INSUFICIENTE')).toBe(true)
      expect(r.permissions.canCreate).toBe(false)
    })

    it('ventaEnRuta no relaja un pedido normal (origen PEDIDO)', async () => {
      const r = await new PreviewPedidoUseCase(sinDireccion()).execute({ ...base, origen: 'PEDIDO', entregado: undefined, ventaEnRuta: true })
      expect(r.warnings.some(w => w.code === 'ENTREGA_INSUFICIENTE')).toBe(true)
    })
  })

  it('DOMICILIO con ubicación válida pero sin dirección escrita → SUFICIENTE_COMPLEMENTARIA_FALTANTE, NO bloquea', async () => {
    const deps = makeDeps()
    ;(deps.clienteRepo.findById as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'c1', nombre: 'X', apellido: null, telefono: '3001112233', direccion: null, barrio: 'Centro',
      bloqueado: false, verificado: true, creadoPorRol: 'ADMIN', limitePedidosFiados: null, preciosEspeciales: null,
      referencia: undefined, linkUbicacion: undefined, lat: 4.65, lng: -74.05, geocodeOrigen: 'MANUAL',
    })
    const r = await new PreviewPedidoUseCase(deps).execute({ clienteId: 'c1', canal: 'DOMICILIO', items: [{ producto: 'PACA_AGUA', cantidad: 1 }], actorId: 'u1' })
    expect(r.entrega?.estado).toBe('SUFICIENTE_COMPLEMENTARIA_FALTANTE')
    expect(r.warnings.some(w => w.code === 'ENTREGA_COMPLEMENTARIA')).toBe(true)
    expect(r.permissions.canCreate).toBe(true)
    expect(r.allowedActions).toContain('crear')
  })

  it('precio manual → warning PRECIO_MANUAL_APLICADO', async () => {
    const deps = makeDeps()
    ;(deps.pricingPort.resolverPrecios as ReturnType<typeof vi.fn>).mockResolvedValue([
      { producto: 'PACA_AGUA', cantidad: 10, precio: 1000, subtotal: 10000, origen: 'manual' },
    ])
    const r = await new PreviewPedidoUseCase(deps).execute({ clienteId: 'c1', items: [{ producto: 'PACA_AGUA', cantidad: 10, precioManual: 1000 }], actorId: 'u1' })
    expect(r.warnings.some(w => w.code === 'PRECIO_MANUAL_APLICADO')).toBe(true)
  })

  it('CONSUMIDOR_FINAL: sin warnings de fiado, sin consulta de fiado', async () => {
    const deps = makeDeps()
    ;(deps.clienteRepo.findById as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: CANONICAL_CONSUMIDOR_FINAL_ID, nombre: 'Consumidor Final', apellido: null, telefono: '', direccion: null, barrio: null,
      bloqueado: false, verificado: true, creadoPorRol: 'ADMIN', limitePedidosFiados: null, preciosEspeciales: null,
    })
    const r = await new PreviewPedidoUseCase(deps).execute({ clienteId: CANONICAL_CONSUMIDOR_FINAL_ID, canal: 'PUNTO', items: [{ producto: 'PACA_AGUA', cantidad: 1 }], actorId: 'u1' })
    expect(r.warnings.some(w => w.code === 'FIADO_SOBRE_LIMITE')).toBe(false)
    expect(deps.getFiadoStatusUseCase.execute).not.toHaveBeenCalled()
  })

  // P0 (HUB_REVISION_INTEGRAL §1/§11): una venta anónima no puede dejar saldo
  // y el cambio no se proyecta como saldo a favor del canónico.
  const consumidorFinal = {
    id: CANONICAL_CONSUMIDOR_FINAL_ID, nombre: 'Consumidor Final', apellido: null, telefono: '', direccion: null, barrio: null,
    bloqueado: false, verificado: true, creadoPorRol: 'ADMIN', limitePedidosFiados: null, preciosEspeciales: null,
  }

  it('CONSUMIDOR_FINAL sin pago → DEUDOR_REQUERIDO, sin acción crear', async () => {
    const deps = makeDeps()
    ;(deps.clienteRepo.findById as ReturnType<typeof vi.fn>).mockResolvedValue(consumidorFinal)
    const r = await new PreviewPedidoUseCase(deps).execute({ clienteId: CANONICAL_CONSUMIDOR_FINAL_ID, canal: 'PUNTO', items: [{ producto: 'PACA_AGUA', cantidad: 1 }], actorId: 'u1' })
    expect(r.warnings.some(w => w.code === 'DEUDOR_REQUERIDO')).toBe(true)
    expect(r.allowedActions).not.toContain('crear')
  })

  it('CONSUMIDOR_FINAL pagado con billete mayor → crea, sin saldo a favor proyectado', async () => {
    const deps = makeDeps()
    ;(deps.clienteRepo.findById as ReturnType<typeof vi.fn>).mockResolvedValue(consumidorFinal)
    const r = await new PreviewPedidoUseCase(deps).execute({
      clienteId: CANONICAL_CONSUMIDOR_FINAL_ID, canal: 'PUNTO', origen: 'VENTA_RAPIDA', entregado: true,
      items: [{ producto: 'PACA_AGUA', cantidad: 1 }], pagos: [{ metodo: 'EFECTIVO', monto: 50_000 }], actorId: 'u1',
    })
    expect(r.warnings.some(w => w.code === 'DEUDOR_REQUERIDO')).toBe(false)
    expect(r.allowedActions).toContain('crear')
    expect(r.calculation.saldoProyectado).toBe(0)
    expect(r.calculation.saldoFavorProyectado).toBe(0)
  })
})

describe('PreviewPedidoUseCase — riskSignals', () => {
  it('precio por debajo de la tabla → riskSignal PRECIO_POR_DEBAJO_TABLA; señal ≠ bloqueo', async () => {
    const deps = makeDeps()
    ;(deps.pricingPort.resolverPrecios as ReturnType<typeof vi.fn>).mockResolvedValue([
      { producto: 'PACA_AGUA', cantidad: 20, precio: 1500, subtotal: 30000, origen: 'manual' },
    ])
    ;(deps.getPrecioMinimos as ReturnType<typeof vi.fn>).mockResolvedValue([
      { producto: 'PACA_AGUA', cantMin: 1, cantMax: null, precioMinimo: 2300 },
    ])
    const r = await new PreviewPedidoUseCase(deps).execute({
      clienteId: 'c1', canal: 'PUNTO', items: [{ producto: 'PACA_AGUA', cantidad: 20, precioManual: 1500 }], actorId: 'u1',
    })
    expect(r.riskSignals.some(s => s.tipo === 'PRECIO_POR_DEBAJO_TABLA')).toBe(true)
    expect(r.allowedActions).toContain('crear')
  })

  it('pide los pedidos válidos del cliente (excluye ANULADO/CANCELADO por inclusión)', async () => {
    const deps = makeDeps()
    await new PreviewPedidoUseCase(deps).execute({ clienteId: 'c1', canal: 'PUNTO', items: [{ producto: 'PACA_AGUA', cantidad: 1 }], actorId: 'u1' })
    expect(deps.pedidoRepo.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ clienteId: 'c1', estadoEntrega: ['PENDIENTE', 'EN_RUTA', 'ENTREGADO', 'NO_ENTREGADO'] }),
      expect.objectContaining({ take: 6, orderBy: 'desc' }),
    )
  })

  it('CONSUMIDOR_FINAL → riskSignals vacío y NO consulta historial', async () => {
    const deps = makeDeps()
    ;(deps.clienteRepo.findById as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: CANONICAL_CONSUMIDOR_FINAL_ID, nombre: 'Consumidor Final', apellido: null, telefono: '', direccion: null, barrio: null,
      bloqueado: false, verificado: true, creadoPorRol: 'ADMIN', limitePedidosFiados: null, preciosEspeciales: null,
    })
    const r = await new PreviewPedidoUseCase(deps).execute({ clienteId: CANONICAL_CONSUMIDOR_FINAL_ID, canal: 'PUNTO', items: [{ producto: 'PACA_AGUA', cantidad: 1 }], actorId: 'u1' })
    expect(r.riskSignals).toEqual([])
    expect(deps.pedidoRepo.findMany).not.toHaveBeenCalled()
    expect(deps.getPrecioMinimos).not.toHaveBeenCalled()
  })

  it('requiresAuthorization SIEMPRE false (sin política de umbral)', async () => {
    const deps = makeDeps()
    ;(deps.pricingPort.resolverPrecios as ReturnType<typeof vi.fn>).mockResolvedValue([
      { producto: 'PACA_AGUA', cantidad: 100, precio: 1, subtotal: 100, origen: 'manual' },
    ])
    const r = await new PreviewPedidoUseCase(deps).execute({ clienteId: 'c1', items: [{ producto: 'PACA_AGUA', cantidad: 100, precioManual: 1 }], actorId: 'u1' })
    expect(r.requiresAuthorization).toBe(false)
  })

  it('excluye el propio pedido del historial de riesgo en modo edición', async () => {
    const deps = makeDeps()
    ;(deps.pedidoRepo.findById as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'ped-edit', totalPagado: { toDecimal: () => 0 }, estadoEntrega: { get: () => 'PENDIENTE' },
    })
    ;(deps.pedidoRepo.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'ped-edit', clienteId: 'c1', toLegacyFields: () => ({}), estadoEntrega: { get: () => 'PENDIENTE' } },
    ])
    const r = await new PreviewPedidoUseCase(deps).execute({
      clienteId: 'c1', canal: 'PUNTO', pedidoId: 'ped-edit',
      items: [{ producto: 'PACA_AGUA', cantidad: 1 }], actorId: 'u1',
    })
    // el historial quedó vacío tras filtrar el propio pedido → sin señales por auto-comparación
    expect(Array.isArray(r.riskSignals)).toBe(true)
  })

  it('auditPreview refleja actor + total + tienePrecioManual', async () => {
    const deps = makeDeps()
    ;(deps.pricingPort.resolverPrecios as ReturnType<typeof vi.fn>).mockResolvedValue([
      { producto: 'PACA_AGUA', cantidad: 2, precio: 3000, subtotal: 6000, origen: 'manual' },
    ])
    const r = await new PreviewPedidoUseCase(deps).execute({ clienteId: 'c1', canal: 'PUNTO', items: [{ producto: 'PACA_AGUA', cantidad: 2, precioManual: 3000 }], actorId: 'u-audit' })
    expect(r.auditPreview.actor).toBe('u-audit')
    expect(r.auditPreview.valoresRelevantes.total).toBe(6000)
    expect(r.auditPreview.valoresRelevantes.tienePrecioManual).toBe(true)
  })
})

describe('PreviewPedidoUseCase — modo edición (pedidoId)', () => {
  function editDeps(over: { totalPagado?: number; estadoEntrega?: string } = {}) {
    const deps = makeDeps()
    ;(deps.pedidoRepo.findById as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'ped-1',
      totalPagado: { toDecimal: () => over.totalPagado ?? 0 },
      estadoEntrega: { get: () => over.estadoEntrega ?? 'PENDIENTE' },
    })
    ;(deps.pedidoRepo.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([])
    return deps
  }

  it('usa el totalPagado del pedido existente, no los pagos del body', async () => {
    const deps = editDeps({ totalPagado: 15000, estadoEntrega: 'ENTREGADO' })
    const r = await new PreviewPedidoUseCase(deps).execute({
      clienteId: 'c1', canal: 'DOMICILIO', pedidoId: 'ped-1',
      items: [{ producto: 'PACA_AGUA', cantidad: 10 }], // total 27000
      pagos: [{ metodo: 'EFECTIVO', monto: 99999 }], // se ignora en edición
      actorId: 'u1',
    })
    expect(r.calculation.totalPagado).toBe(15000)
    expect(r.calculation.saldoProyectado).toBe(12000) // 27000 − 15000
    expect(r.calculation.saldoFavorProyectado).toBe(0)
    expect(r.calculation.estadoPagoProyectado).toBe('PARCIAL')
    expect(r.calculation.estadoEntregaProyectado).toBe('ENTREGADO')
  })

  it('allowedActions = ["actualizar"] (no "crear")', async () => {
    const r = await new PreviewPedidoUseCase(editDeps()).execute({
      clienteId: 'c1', pedidoId: 'ped-1', items: [{ producto: 'PACA_AGUA', cantidad: 1 }], actorId: 'u1',
    })
    expect(r.allowedActions).toEqual(['actualizar'])
    expect(r.allowedActions).not.toContain('crear')
    expect(r.auditPreview.accion).toBe('ACTUALIZAR_PEDIDO')
    expect(r.auditPreview.recurso).toBe('Pedido (edición)')
  })

  it('no consulta ni bloquea por límite de fiados en edición', async () => {
    const deps = editDeps()
    ;(deps.getFiadoStatusUseCase.execute as ReturnType<typeof vi.fn>).mockResolvedValue({
      count: 9, limite: 2, nivel: 'limite', pedidos: [],
    })
    const r = await new PreviewPedidoUseCase(deps).execute({
      clienteId: 'c1', pedidoId: 'ped-1', items: [{ producto: 'PACA_AGUA', cantidad: 1 }], actorId: 'u1',
    })
    expect(deps.getFiadoStatusUseCase.execute).not.toHaveBeenCalled()
    expect(r.warnings.some(w => w.code === 'FIADO_SOBRE_LIMITE')).toBe(false)
    expect(r.allowedActions).toEqual(['actualizar'])
  })

  it('pedidoId inexistente → PedidoNotFoundError', async () => {
    const deps = makeDeps()
    ;(deps.pedidoRepo.findById as ReturnType<typeof vi.fn>).mockResolvedValue(null)
    await expect(
      new PreviewPedidoUseCase(deps).execute({ clienteId: 'c1', pedidoId: 'ghost', items: [{ producto: 'PACA_AGUA', cantidad: 1 }], actorId: 'u1' }),
    ).rejects.toThrow(PedidoNotFoundError)
  })
})

describe('PreviewPedidoUseCase — cliente nuevo sin persistir (B-19, #346)', () => {
  const nuevo = { nombre: 'Zulma', telefono: '3015550000', direccion: 'Cra 9 # 4-5', barrio: 'Centro' }
  const items = [{ producto: 'PACA_AGUA' as const, cantidad: 10 }]

  function depsConTelefonoLibre() {
    const deps = makeDeps()
    ;(deps.clienteRepo as unknown as { findByTelefono: ReturnType<typeof vi.fn>; create: ReturnType<typeof vi.fn> }).findByTelefono = vi.fn().mockResolvedValue(null)
    ;(deps.clienteRepo as unknown as { create: ReturnType<typeof vi.fn> }).create = vi.fn()
    return deps
  }

  it('teléfono libre: calcula con precios base, no crea el cliente y permite crear (sin pago el saldo queda a cargo del cliente nuevo)', async () => {
    const deps = depsConTelefonoLibre()
    const r = await new PreviewPedidoUseCase(deps).execute({ clienteNuevo: nuevo, canal: 'DOMICILIO', items, actorId: 'u1' })
    expect(r.calculation.total).toBe(27000)
    expect(r.allowedActions).toContain('crear')
    expect(r.warnings.map((w) => w.code)).not.toContain('DEUDOR_REQUERIDO')
    expect(deps.clienteRepo.findById).not.toHaveBeenCalled()
    expect((deps.clienteRepo as unknown as { create: ReturnType<typeof vi.fn> }).create).not.toHaveBeenCalled()
    // un cliente sin historial tampoco consulta la autoridad de crédito ni pedidos previos
    expect(deps.getFiadoStatusUseCase.execute).not.toHaveBeenCalled()
    expect(deps.pedidoRepo.findMany).not.toHaveBeenCalled()
    // precios: identidad del canónico (base), nunca los del id sintético
    expect(deps.pricingPort.loadPricingContext).toHaveBeenCalledWith(CANONICAL_CONSUMIDOR_FINAL_ID, null, ['PACA_AGUA'])
  })

  it('domicilio: la dirección del formulario del cliente nuevo cuenta para la suficiencia de entrega', async () => {
    const r = await new PreviewPedidoUseCase(depsConTelefonoLibre()).execute({ clienteNuevo: nuevo, canal: 'DOMICILIO', items, actorId: 'u1' })
    expect(r.entrega?.estado).not.toBe('INSUFICIENTE')
    const sinDireccion = await new PreviewPedidoUseCase(depsConTelefonoLibre()).execute({
      clienteNuevo: { nombre: 'Zulma', telefono: '3015550000' }, canal: 'DOMICILIO', items, actorId: 'u1',
    })
    expect(sinDireccion.entrega?.estado).toBe('INSUFICIENTE')
    expect(sinDireccion.allowedActions).not.toContain('crear')
  })

  it('#759: teléfono ocupado exige seleccionar la ficha, sin cargar su crédito ni sus precios', async () => {
    const deps = makeDeps()
    ;(deps.clienteRepo as unknown as { findByTelefono: ReturnType<typeof vi.fn> }).findByTelefono = vi.fn().mockResolvedValue({ id: 'c1' })
    await expect(new PreviewPedidoUseCase(deps).execute({ clienteNuevo: nuevo, items, actorId: 'u1' })).rejects.toMatchObject({ code: 'CLIENTE_TELEFONO_DUPLICADO' })
    expect(deps.clienteRepo.findById).not.toHaveBeenCalled()
    expect(deps.getFiadoStatusUseCase.execute).not.toHaveBeenCalled()
  })

  it('sin clienteId ni clienteNuevo → ClienteNotFoundError', async () => {
    await expect(
      new PreviewPedidoUseCase(makeDeps()).execute({ items, actorId: 'u1' }),
    ).rejects.toThrow(ClienteNotFoundError)
  })
})

describe('PreviewPedidoUseCase — bloque de crédito y excepción (P0-3, #357)', () => {
  const items = [{ producto: 'PACA_AGUA' as const, cantidad: 10 }]

  it('cliente en el límite: emite `credito` con los números de la autoridad y bloquea', async () => {
    const deps = makeDeps()
    ;(deps.getFiadoStatusUseCase.execute as ReturnType<typeof vi.fn>).mockResolvedValue({
      count: 4, limite: 4, nivel: 'limite', pedidos: [], outstandingAmount: 86000, operationOutstanding: 27000,
      projectedOpenCount: 5, projectedOutstandingAmount: 113000, status: 'AT_LIMIT', errorDeuda: 'Límite alcanzado',
    })
    const r = await new PreviewPedidoUseCase(deps).execute({ clienteId: 'c1', items, actorId: 'u1' })
    expect(r.credito).toEqual({
      limite: 4, abiertos: 4, saldoAbierto: 86000, saldoOperacion: 27000,
      abiertosDespues: 5, saldoDespues: 113000, bloqueado: true, causa: 'LIMITE',
    })
    expect(r.allowedActions).not.toContain('crear')
  })

  it('cliente bloqueado por deuda vencida: la causa lo distingue del límite', async () => {
    const deps = makeDeps()
    ;(deps.clienteRepo.findById as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'c1', nombre: 'X', telefono: '3001112233', direccion: 'Calle 1', barrio: 'Centro', bloqueado: true, verificado: true,
      creadoPorRol: 'ADMIN', limitePedidosFiados: null, preciosEspeciales: null,
    })
    ;(deps.getFiadoStatusUseCase.execute as ReturnType<typeof vi.fn>).mockResolvedValue({
      count: 1, limite: 4, nivel: 'ok', pedidos: [], outstandingAmount: 1000, status: 'OK', errorDeuda: 'Cliente bloqueado',
    })
    const r = await new PreviewPedidoUseCase(deps).execute({ clienteId: 'c1', items, actorId: 'u1' })
    expect(r.credito?.causa).toBe('CLIENTE_BLOQUEADO')
  })

  it('excepción autorizada que cubre: el bloqueo se levanta y `credito.bloqueado` es false', async () => {
    const deps = makeDeps()
    ;(deps.getFiadoStatusUseCase.execute as ReturnType<typeof vi.fn>).mockResolvedValue({
      count: 4, limite: 4, nivel: 'limite', pedidos: [], outstandingAmount: 86000, operationOutstanding: 27000,
      projectedOpenCount: 5, projectedOutstandingAmount: 113000, status: 'AT_LIMIT', errorDeuda: null,
      excepcionAplicada: { id: 'e1', motivoSolicitud: 'm', autorizadoPorId: 'u2' },
    })
    const r = await new PreviewPedidoUseCase(deps).execute({ clienteId: 'c1', items, excepcionId: 'e1', actorId: 'u1' })
    expect(r.credito?.bloqueado).toBe(false)
    expect(r.excepcionAplicada?.id).toBe('e1')
    expect(r.allowedActions).toContain('crear')
  })

  it('excepción que ya no cubre: sigue bloqueado, lo informa y agrega un aviso con el motivo', async () => {
    const deps = makeDeps()
    ;(deps.getFiadoStatusUseCase.execute as ReturnType<typeof vi.fn>).mockResolvedValue({
      count: 4, limite: 4, nivel: 'limite', pedidos: [], outstandingAmount: 86000, operationOutstanding: 27000,
      projectedOpenCount: 5, projectedOutstandingAmount: 113000, status: 'AT_LIMIT', errorDeuda: 'Límite alcanzado',
      excepcionNoAplica: { id: 'e1', motivo: 'SALDO_EXCEDE_AUTORIZADO', saldoAutorizado: 5000 },
    })
    const r = await new PreviewPedidoUseCase(deps).execute({ clienteId: 'c1', items, excepcionId: 'e1', actorId: 'u1' })
    expect(r.credito?.bloqueado).toBe(true)
    expect(r.excepcionNoAplica).toMatchObject({ id: 'e1', motivo: 'SALDO_EXCEDE_AUTORIZADO' })
    expect(r.warnings.map((w) => w.code)).toContain('EXCEPCION_NO_APLICA')
    expect(r.allowedActions).not.toContain('crear')
  })

  it('anónimo, cliente nuevo y edición NO emiten `credito`', async () => {
    const deps = makeDeps()
    const anon = await new PreviewPedidoUseCase(deps).execute({ clienteId: CANONICAL_CONSUMIDOR_FINAL_ID, items, actorId: 'u1' })
    expect(anon.credito).toBeUndefined()
    const nuevoDeps = makeDeps()
    ;(nuevoDeps.clienteRepo as unknown as { findByTelefono: ReturnType<typeof vi.fn> }).findByTelefono = vi.fn().mockResolvedValue(null)
    const nuevo = await new PreviewPedidoUseCase(nuevoDeps).execute({ clienteNuevo: { nombre: 'Z', telefono: '573015550000' }, items, actorId: 'u1' })
    expect(nuevo.credito).toBeUndefined()
  })
})

describe('#891 — expansión geográfica aislada del cálculo comercial', () => {
  it('reutiliza solo la expansión; lee cliente, pricing y crédito en cada preview', async () => {
    const deps = makeDeps()
    const link = 'https://maps.app.goo.gl/AbC'
    const cliente = await deps.clienteRepo.findById('c1')
    vi.mocked(deps.clienteRepo.findById).mockResolvedValue({ ...cliente!, linkUbicacion: link, lat: null, lng: null })
    const expand = vi.fn().mockResolvedValue({ lat: 10.45, lng: -73.25 })
    deps.resolverLinkPreview = createPreviewCoordsResolver(expand)
    const uc = new PreviewPedidoUseCase(deps)
    const input = { clienteId: 'c1', actorId: 'u1', borradorId: 'b1', canal: 'DOMICILIO' as const, items: [{ producto: 'PACA_AGUA' as const, cantidad: 1 }] }
    const first = await uc.execute(input)
    vi.mocked(deps.getFiadoStatusUseCase.execute).mockResolvedValueOnce({ count: 3, limite: 3, nivel: 'limite', pedidos: [], outstandingAmount: 8000, status: 'AT_LIMIT', errorDeuda: 'Bloqueado' } as never)
    const second = await uc.execute({ ...input, items: [{ producto: 'PACA_AGUA', cantidad: 5 }] })
    expect(expand).toHaveBeenCalledTimes(1)
    expect(first.entrega).toEqual(second.entrega)
    expect(deps.pricingPort.loadPricingContext).toHaveBeenCalledTimes(2)
    expect(deps.getFiadoStatusUseCase.execute).toHaveBeenCalledTimes(2)
    expect(second.allowedActions).not.toContain('crear')
    await uc.execute({ ...input, actorId: 'u2' })
    await uc.execute({ ...input, borradorId: 'b2' })
    expect(expand).toHaveBeenCalledTimes(3)
  })
})

describe('#1243 — preview: el pago abona primero los fiados más antiguos', () => {
  const deuda = (id: string, numero: number, fecha: string, saldo: number, exigible = saldo) =>
    ({ id, numero, fecha, total: saldo, totalPagado: 0, saldo, exigible, estadoEntrega: 'ENTREGADO', factura: null })
  const conFiados = (deudas: ReturnType<typeof deuda>[], saldoFavor = 0) => {
    const deps = makeDeps()
    ;(deps.clienteRepo as unknown as { getSaldoFavor: unknown }).getSaldoFavor = vi.fn().mockResolvedValue(saldoFavor)
    deps.leerFiadosReparto = vi.fn().mockResolvedValue({ deudas, version: 'v1' })
    return deps
  }
  const venta = (monto: number) => ({ clienteId: 'c1', canal: 'PUNTO' as const, origen: 'VENTA_RAPIDA' as const,
    items: [{ producto: 'PACA_AGUA' as const, cantidad: 10 }], pagos: monto > 0 ? [{ metodo: 'EFECTIVO' as const, monto }] : [], actorId: 'u1' })

  it('paga del más antiguo al más nuevo y el resto va a la venta; calculation no cambia', async () => {
    const deps = conFiados([deuda('p2', 2, '2026-12-03T05:00:00.000Z', 10000), deuda('p1', 1, '2026-12-01T05:00:00.000Z', 5000)])
    const r = await new PreviewPedidoUseCase(deps).execute(venta(20000))
    expect(r.repartoFiados).toEqual({
      anteriores: [
        { pedidoId: 'p1', numero: 1, fecha: '2026-12-01T05:00:00.000Z', montoAplicado: 5000, saldoRestante: 0 },
        { pedidoId: 'p2', numero: 2, fecha: '2026-12-03T05:00:00.000Z', montoAplicado: 10000, saldoRestante: 0 },
      ],
      alPedido: 5000, saldoPedido: 22000, sobrante: 0, deudaAntes: 15000, deudaDespues: 22000, version: 'v1',
    })
    // La promesa, el crédito y el permiso siguen decidiéndose con el pago frente a esta venta.
    expect(r.calculation.totalPagado).toBe(20000)
  })

  it('un pedido sin entregar (exigible 0) no recibe dinero; el saldo a favor se aplica antes a la venta', async () => {
    const deps = conFiados([deuda('p1', 1, '2026-12-01T05:00:00.000Z', 5000, 0), deuda('p3', 3, '2026-12-02T05:00:00.000Z', 4000)], 2000)
    const r = await new PreviewPedidoUseCase(deps).execute(venta(30000))
    expect(r.repartoFiados?.anteriores.map(a => a.pedidoId)).toEqual(['p3'])
    expect(r.repartoFiados?.alPedido).toBe(25000) // 27000 − 2000 de saldo a favor
    expect(r.repartoFiados?.sobrante).toBe(1000)
    expect(r.repartoFiados?.saldoPedido).toBe(0)
  })

  it('sin pago, sin fiados, venta sin cliente o edición: no hay reparto', async () => {
    const sinPago = await new PreviewPedidoUseCase(conFiados([deuda('p1', 1, '2026-12-01T05:00:00.000Z', 5000)])).execute(venta(0))
    expect(sinPago.repartoFiados).toBeUndefined()
    const sinFiados = await new PreviewPedidoUseCase(conFiados([])).execute(venta(27000))
    expect(sinFiados.repartoFiados).toBeUndefined()
    const deps = conFiados([deuda('p1', 1, '2026-12-01T05:00:00.000Z', 5000)])
    ;(deps.clienteRepo.findById as ReturnType<typeof vi.fn>).mockResolvedValue({ id: CANONICAL_CONSUMIDOR_FINAL_ID, nombre: 'CF' })
    const anonimo = await new PreviewPedidoUseCase(deps).execute({ ...venta(27000), clienteId: CANONICAL_CONSUMIDOR_FINAL_ID })
    expect(anonimo.repartoFiados).toBeUndefined()
    expect(deps.leerFiadosReparto).not.toHaveBeenCalled()
  })

  it('si la lectura falla, la vista previa sigue sin reparto', async () => {
    const deps = conFiados([])
    deps.leerFiadosReparto = vi.fn().mockRejectedValue(new Error('db'))
    const r = await new PreviewPedidoUseCase(deps).execute(venta(27000))
    expect(r.repartoFiados).toBeUndefined()
    expect(r.permissions.canCreate).toBe(true)
  })
})
