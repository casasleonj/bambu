import { describe, it, expect } from 'vitest'
import { workspaceReducer, initWorkspace, canCommit, ventaAnonimaConSaldo, EMPTY_DRAFT } from '../workspace-reducer'
import type { PreviewPedidoResult } from '@/modules/pedidos/application/dto'
import type { WorkspaceState } from '../types'

const previewOk = (over: Partial<PreviewPedidoResult> = {}): PreviewPedidoResult => ({
  calculation: {
    items: [], subtotal: 0, recargoDomicilio: 0, total: 27000, totalPagado: 0,
    saldoProyectado: 27000, saldoFavorProyectado: 0,
    estadoEntregaProyectado: 'PENDIENTE', estadoPagoProyectado: 'PENDIENTE',
  },
  permissions: { canCreate: true, canSetManualPrice: true },
  allowedActions: ['crear', 'crear-y-enviar-a-ruta'],
  warnings: [], riskSignals: [], requiresAuthorization: false,
  auditPreview: { actor: 'u', accion: 'CREAR_PEDIDO', recurso: 'Pedido (nuevo)', valoresRelevantes: { total: 27000, clienteId: 'c1', canal: 'DOMICILIO', origen: 'PEDIDO', tienePrecioManual: false } },
  ...over,
})

const s0 = () => initWorkspace()

describe('workspaceReducer — máquina de UI adaptativa', () => {
  it('EMPTY → CONTEXT_READY al elegir cliente', () => {
    const s = workspaceReducer(s0(), { type: 'SET_CLIENTE', clienteId: 'c1' })
    expect(s.phase).toBe('CONTEXT_READY')
    expect(s.draft.clienteId).toBe('c1')
    expect(s.draft.origen).toBe('PEDIDO')
  })

  it('CONSUMIDOR_FINAL ⇒ origen VENTA_RAPIDA', () => {
    const s = workspaceReducer(s0(), { type: 'SET_CLIENTE', clienteId: 'CONSUMIDOR_FINAL' })
    expect(s.draft.origen).toBe('VENTA_RAPIDA')
  })

  it('CONTEXT_READY → DRAFTING al agregar un item', () => {
    let s = workspaceReducer(s0(), { type: 'SET_CLIENTE', clienteId: 'c1' })
    s = workspaceReducer(s, { type: 'SET_ITEM_CANTIDAD', producto: 'PACA_AGUA', cantidad: 3 })
    expect(s.phase).toBe('DRAFTING')
  })

  it('DRAFTING + PREVIEW_RECEIVED (sin auth) → PREVIEW_READY', () => {
    let s: WorkspaceState = { ...s0(), phase: 'DRAFTING', draft: { ...EMPTY_DRAFT, clienteId: 'c1', items: [{ producto: 'PACA_AGUA', cantidad: 10 }] } }
    s = workspaceReducer(s, { type: 'PREVIEW_RECEIVED', revision: s.previewRevision, preview: previewOk() })
    expect(s.phase).toBe('PREVIEW_READY')
    expect(s.preview?.calculation.total).toBe(27000)
    expect(canCommit(s)).toBe(true)
    expect(canCommit(s, 'actualizar')).toBe(false) // el preview solo permite 'crear'
  })

  it('#925: el cambio externo de precio reinicia solo el preview, no los pagos ni el borrador', () => {
    const initial = initWorkspace({
      clienteId: 'c1',
      canal: 'PUNTO',
      items: [{ producto: 'PACA_AGUA', cantidad: 7 }],
      pagos: [{ metodo: 'NEQUI', monto: 17500 }],
    })
    const ready = workspaceReducer(initial, {
      type: 'PREVIEW_RECEIVED',
      revision: initial.previewRevision,
      preview: previewOk(),
    })
    expect(canCommit(ready)).toBe(true)

    const refresh = workspaceReducer(ready, { type: 'REVALIDATE_PREVIEW' })
    expect(refresh.phase).toBe('DRAFTING')
    expect(refresh.preview).toBeNull()
    expect(refresh.previewRevision).toBe(ready.previewRevision + 1)
    expect(refresh.draft).toEqual(ready.draft)
    expect(refresh.draft.pagos).toEqual([{ metodo: 'NEQUI', monto: 17500 }])
    expect(canCommit(refresh)).toBe(false)

    // Una respuesta vieja, de la revisión anterior, no puede habilitar commit.
    const stale = workspaceReducer(refresh, {
      type: 'PREVIEW_RECEIVED', revision: ready.previewRevision, preview: previewOk(),
    })
    expect(stale).toEqual(refresh)

    const renewed = workspaceReducer(stale, {
      type: 'PREVIEW_RECEIVED', revision: stale.previewRevision, preview: previewOk(),
    })
    expect(canCommit(renewed)).toBe(true)
    const committing = workspaceReducer(renewed, { type: 'COMMIT_START' })
    expect(workspaceReducer(committing, { type: 'REVALIDATE_PREVIEW' })).toEqual(committing)
  })

  it('#795: un preview anterior no permite confirmar después de cambiar el regalo', () => {
    const inicial = initWorkspace({ clienteId: 'c1', items: [{ producto: 'PACA_AGUA', cantidad: 60, cantidadRegalo: 3 }] })
    const autorizado = workspaceReducer(inicial, { type: 'PREVIEW_RECEIVED', revision: inicial.previewRevision, preview: previewOk() })
    expect(canCommit(autorizado)).toBe(true)
    const editado = workspaceReducer(autorizado, { type: 'SET_ITEM_REGALO', producto: 'PACA_AGUA', cantidad: 4 })
    const tardio = workspaceReducer(editado, { type: 'PREVIEW_RECEIVED', revision: autorizado.previewRevision, preview: previewOk() })
    expect(tardio.draft.items[0].cantidadRegalo).toBe(4)
    expect(canCommit(tardio)).toBe(false)
    const vigente = workspaceReducer(tardio, { type: 'PREVIEW_RECEIVED', revision: editado.previewRevision, preview: previewOk() })
    expect(canCommit(vigente)).toBe(true)
  })

  it('canCommit(state, "actualizar") — cruza con allowedActions del preview de edición', () => {
    let s: WorkspaceState = { ...s0(), phase: 'DRAFTING', draft: { ...EMPTY_DRAFT, clienteId: 'c1', items: [{ producto: 'PACA_AGUA', cantidad: 10 }] } }
    s = workspaceReducer(s, { type: 'PREVIEW_RECEIVED', revision: s.previewRevision, preview: previewOk({ allowedActions: ['actualizar'] }) })
    expect(canCommit(s, 'actualizar')).toBe(true)
    expect(canCommit(s, 'crear')).toBe(false)
  })

  it('PREVIEW_RECEIVED con requiresAuthorization → REVIEW_REQUIRED (no commiteable)', () => {
    let s: WorkspaceState = { ...s0(), phase: 'DRAFTING', draft: { ...EMPTY_DRAFT, clienteId: 'c1', items: [{ producto: 'PACA_AGUA', cantidad: 10 }] } }
    s = workspaceReducer(s, { type: 'PREVIEW_RECEIVED', revision: s.previewRevision, preview: previewOk({ requiresAuthorization: true }) })
    expect(s.phase).toBe('REVIEW_REQUIRED')
    expect(canCommit(s)).toBe(false)
  })

  it('ACKNOWLEDGE_REVIEW exige motivo; con motivo → PREVIEW_READY y guarda el motivo (trim)', () => {
    let s: WorkspaceState = { ...s0(), phase: 'REVIEW_REQUIRED', draft: { ...EMPTY_DRAFT, clienteId: 'c1', items: [{ producto: 'PACA_AGUA', cantidad: 10 }] }, preview: previewOk({ requiresAuthorization: true }) }
    // sin motivo → no-op
    expect(workspaceReducer(s, { type: 'ACKNOWLEDGE_REVIEW', motivo: '   ' }).phase).toBe('REVIEW_REQUIRED')
    s = workspaceReducer(s, { type: 'ACKNOWLEDGE_REVIEW', motivo: '  cliente mayorista habitual  ' })
    expect(s.phase).toBe('PREVIEW_READY')
    expect(s.reviewMotivo).toBe('cliente mayorista habitual')
    expect(canCommit(s)).toBe(true)
  })

  it('RETURN_TO_DRAFTING vuelve a DRAFTING desde REVIEW_REQUIRED y limpia el motivo', () => {
    let s: WorkspaceState = { ...s0(), phase: 'REVIEW_REQUIRED', reviewMotivo: 'x', draft: { ...EMPTY_DRAFT, clienteId: 'c1', items: [{ producto: 'PACA_AGUA', cantidad: 10 }] }, preview: previewOk({ requiresAuthorization: true }) }
    s = workspaceReducer(s, { type: 'RETURN_TO_DRAFTING' })
    expect(s.phase).toBe('DRAFTING')
    expect(s.reviewMotivo).toBe('')
  })

  it('un cambio de item tras acknowledge limpia el reviewMotivo', () => {
    let s: WorkspaceState = { ...s0(), phase: 'PREVIEW_READY', reviewMotivo: 'ok', draft: { ...EMPTY_DRAFT, clienteId: 'c1', items: [{ producto: 'PACA_AGUA', cantidad: 10 }] }, preview: previewOk() }
    s = workspaceReducer(s, { type: 'SET_ITEM_CANTIDAD', producto: 'PACA_AGUA', cantidad: 11 })
    expect(s.reviewMotivo).toBe('')
  })

  it('un cambio de item tras PREVIEW_READY vuelve a DRAFTING (preview stale)', () => {
    let s: WorkspaceState = { ...s0(), phase: 'PREVIEW_READY', draft: { ...EMPTY_DRAFT, clienteId: 'c1', items: [{ producto: 'PACA_AGUA', cantidad: 10 }] }, preview: previewOk() }
    s = workspaceReducer(s, { type: 'SET_ITEM_CANTIDAD', producto: 'PACA_AGUA', cantidad: 12 })
    expect(s.phase).toBe('DRAFTING')
    expect(s.preview).toBeNull()
  })

  it('COMMIT_START solo desde PREVIEW_READY/AUTHORIZATION_REQUIRED', () => {
    const drafting: WorkspaceState = { ...s0(), phase: 'DRAFTING' }
    expect(workspaceReducer(drafting, { type: 'COMMIT_START' }).phase).toBe('DRAFTING')
    const ready: WorkspaceState = { ...s0(), phase: 'PREVIEW_READY', preview: previewOk() }
    expect(workspaceReducer(ready, { type: 'COMMIT_START' }).phase).toBe('COMMITTING')
  })

  it('COMMITTING → COMMITTED / CONFLICT_ERROR', () => {
    const committing: WorkspaceState = { ...s0(), phase: 'COMMITTING', preview: previewOk() }
    expect(workspaceReducer(committing, { type: 'COMMIT_SUCCESS' }).phase).toBe('COMMITTED')
    const conflict = workspaceReducer(committing, { type: 'COMMIT_CONFLICT', message: 'cambió' })
    expect(conflict.phase).toBe('DRAFTING')
    expect(conflict.error?.kind).toBe('CONFLICT_ERROR')
  })

  it('APPLY_PROPOSAL setea varios campos + procedencia (ValueOrigin)', () => {
    let s = workspaceReducer(s0(), { type: 'SET_CLIENTE', clienteId: 'c1' })
    s = workspaceReducer(s, {
      type: 'APPLY_PROPOSAL',
      draft: { canal: 'DOMICILIO', items: [{ producto: 'PACA_AGUA', cantidad: 20 }] },
      origins: { 'item.PACA_AGUA.cantidad': 'HISTORY', canal: 'HISTORY' },
    })
    expect(s.draft.items[0].cantidad).toBe(20)
    expect(s.valueOrigins['canal']).toBe('HISTORY')
    expect(s.phase).toBe('DRAFTING')
  })

  it('CONFIRMAR_PRECIO_BAJO marca el código; cambiar el precio manual lo revierte', () => {
    let s = workspaceReducer(s0(), { type: 'SET_CLIENTE', clienteId: 'c1' })
    s = workspaceReducer(s, { type: 'SET_ITEM_CANTIDAD', producto: 'PACA_AGUA', cantidad: 3 })
    s = workspaceReducer(s, { type: 'SET_ITEM_PRECIO_MANUAL', producto: 'PACA_AGUA', precioManual: 500 })
    s = workspaceReducer(s, { type: 'CONFIRMAR_PRECIO_BAJO', producto: 'PACA_AGUA' })
    expect(s.precioBajoConfirmado['PACA_AGUA']).toBe(true)
    s = workspaceReducer(s, { type: 'SET_ITEM_PRECIO_MANUAL', producto: 'PACA_AGUA', precioManual: 400 })
    expect(s.precioBajoConfirmado['PACA_AGUA']).toBe(false)
    expect(s.valueOrigins['item.PACA_AGUA.precio']).toBe('USER')
  })

  it('el reducer NO calcula precios ni valida límites — el total solo llega por PREVIEW_RECEIVED', () => {
    let s = workspaceReducer(s0(), { type: 'SET_CLIENTE', clienteId: 'c1' })
    s = workspaceReducer(s, { type: 'SET_ITEM_CANTIDAD', producto: 'PACA_AGUA', cantidad: 100 })
    // sin preview: no hay total, no hay canCommit
    expect(s.preview).toBeNull()
    expect(canCommit(s)).toBe(false)
  })
})

// P0 (docs/pedidos/HUB_REVISION_INTEGRAL_v1.0.md): el Hub enviaba `pagos: []`
// siempre. "Pagar completo" debe producir un pago real que siga al total que
// calcula el backend.
describe('workspaceReducer — cobro (P0)', () => {
  const conItems = () => {
    let s = workspaceReducer(s0(), { type: 'SET_CLIENTE', clienteId: 'CONSUMIDOR_FINAL' })
    s = workspaceReducer(s, { type: 'SET_ITEM_CANTIDAD', producto: 'PACA_AGUA', cantidad: 3 })
    return s
  }

  it('PAGAR_COMPLETO con preview → un pago por el total del backend', () => {
    let s = workspaceReducer(conItems(), { type: 'PREVIEW_RECEIVED', revision: conItems().previewRevision, preview: previewOk() })
    s = workspaceReducer(s, { type: 'PAGAR_COMPLETO', metodo: 'EFECTIVO' })
    expect(s.draft.pagos).toEqual([{ metodo: 'EFECTIVO', monto: 27000 }])
    expect(s.draft.pagoCompleto).toBe('EFECTIVO')
    // cambió el draft → el preview anterior ya no vale
    expect(s.preview).toBeNull()
  })

  it('PAGAR_COMPLETO antes del preview → se completa al llegar el total', () => {
    let s = workspaceReducer(conItems(), { type: 'PAGAR_COMPLETO', metodo: 'NEQUI' })
    expect(s.draft.pagos).toEqual([])
    s = workspaceReducer(s, { type: 'PREVIEW_RECEIVED', revision: s.previewRevision, preview: previewOk() })
    expect(s.draft.pagos).toEqual([{ metodo: 'NEQUI', monto: 27000 }])
    expect(s.phase).toBe('DRAFTING') // espera el preview con el pago correcto
    expect(s.preview).toBeNull()
  })

  it('si cambia el total, el pago completo lo sigue; con el pago ya alineado el preview se acepta', () => {
    let s = workspaceReducer(conItems(), { type: 'PREVIEW_RECEIVED', revision: conItems().previewRevision, preview: previewOk() })
    s = workspaceReducer(s, { type: 'PAGAR_COMPLETO', metodo: 'EFECTIVO' })
    s = workspaceReducer(s, { type: 'SET_ITEM_CANTIDAD', producto: 'PACA_AGUA', cantidad: 4 })
    const total36 = previewOk({ calculation: { ...previewOk().calculation, total: 36000 } })
    s = workspaceReducer(s, { type: 'PREVIEW_RECEIVED', revision: s.previewRevision, preview: total36 })
    expect(s.draft.pagos).toEqual([{ metodo: 'EFECTIVO', monto: 36000 }])
    expect(s.preview).toBeNull()
    s = workspaceReducer(s, { type: 'PREVIEW_RECEIVED', revision: s.previewRevision, preview: total36 })
    expect(s.phase).toBe('PREVIEW_READY')
    expect(s.preview?.calculation.total).toBe(36000)
  })

  it('SET_PAGOS manual deja de seguir al total', () => {
    let s = workspaceReducer(conItems(), { type: 'PREVIEW_RECEIVED', revision: conItems().previewRevision, preview: previewOk() })
    s = workspaceReducer(s, { type: 'PAGAR_COMPLETO', metodo: 'EFECTIVO' })
    s = workspaceReducer(s, { type: 'SET_PAGOS', pagos: [{ metodo: 'EFECTIVO', monto: 10000 }] })
    expect(s.draft.pagoCompleto).toBeNull()
    s = workspaceReducer(s, { type: 'PREVIEW_RECEIVED', revision: s.previewRevision, preview: previewOk() })
    expect(s.draft.pagos).toEqual([{ metodo: 'EFECTIVO', monto: 10000 }])
    expect(s.phase).toBe('PREVIEW_READY')
  })
})


describe('B-20 — guardar sin conexión (#347)', () => {
  const conItems = () => {
    let st = initWorkspace()
    st = workspaceReducer(st, { type: 'SET_CLIENTE', clienteId: 'c1' })
    return workspaceReducer(st, { type: 'SET_ITEM_CANTIDAD', producto: 'PACA_AGUA', cantidad: 2 })
  }

  it('un fallo de RED habilita crear (pero no actualizar)', () => {
    const st = workspaceReducer(conItems(), { type: 'PREVIEW_ERROR', revision: conItems().previewRevision, kind: 'NETWORK_ERROR', message: 'Sin conexión' })
    expect(st.sinConexion).toBe(true)
    expect(canCommit(st, 'crear')).toBe(true)
    expect(canCommit(st, 'actualizar')).toBe(false)
  })

  it('una respuesta de error del servidor NO habilita el guardado', () => {
    const st = workspaceReducer(conItems(), { type: 'PREVIEW_ERROR', revision: conItems().previewRevision, kind: 'VALIDATION_ERROR', message: 'Cliente no encontrado' })
    expect(st.sinConexion).toBe(false)
    expect(canCommit(st, 'crear')).toBe(false)
  })

  it('al volver un preview válido se sale del modo sin conexión', () => {
    let st = workspaceReducer(conItems(), { type: 'PREVIEW_ERROR', revision: conItems().previewRevision, kind: 'NETWORK_ERROR', message: 'x' })
    st = workspaceReducer(st, { type: 'PREVIEW_RECEIVED', revision: st.previewRevision, preview: { requiresAuthorization: false, allowedActions: ['crear'], calculation: { total: 5000 } } as never })
    expect(st.sinConexion).toBe(false)
    expect(st.phase).toBe('PREVIEW_READY')
  })

  it('COMMIT_START funciona desde DRAFTING sin conexión y un error de guardado vuelve a DRAFTING', () => {
    let st = workspaceReducer(conItems(), { type: 'PREVIEW_ERROR', revision: conItems().previewRevision, kind: 'NETWORK_ERROR', message: 'x' })
    st = workspaceReducer(st, { type: 'COMMIT_START' })
    expect(st.phase).toBe('COMMITTING')
    st = workspaceReducer(st, { type: 'COMMIT_ERROR', message: 'no se guardó' })
    expect(st.phase).toBe('DRAFTING')
    expect(canCommit(st, 'crear')).toBe(true)
  })

  it('PAGAR_COMPLETO usa el total estimado cuando no hay preview', () => {
    const st = workspaceReducer(conItems(), { type: 'PAGAR_COMPLETO', metodo: 'EFECTIVO', total: 5000 })
    expect(st.draft.pagos).toEqual([{ metodo: 'EFECTIVO', monto: 5000 }])
  })
})


describe('P0-3 — excepción de crédito en el borrador', () => {
  const conCliente = () => workspaceReducer(initWorkspace(), { type: 'SET_CLIENTE', clienteId: 'c1' })

  it('SET_EXCEPCION guarda el id y invalida el preview (se recalcula con la excepción)', () => {
    let st = workspaceReducer(conCliente(), { type: 'SET_ITEM_CANTIDAD', producto: 'PACA_AGUA', cantidad: 1 })
    st = workspaceReducer(st, { type: 'PREVIEW_RECEIVED', revision: st.previewRevision, preview: { requiresAuthorization: false, allowedActions: [], calculation: { total: 1 } } as never })
    st = workspaceReducer(st, { type: 'SET_EXCEPCION', excepcionId: 'e1' })
    expect(st.draft.excepcionId).toBe('e1')
    expect(st.preview).toBeNull()
    expect(st.phase).toBe('DRAFTING')
  })

  it('cambiar o quitar el cliente descarta la excepción (es de UN cliente)', () => {
    const st = workspaceReducer(conCliente(), { type: 'SET_EXCEPCION', excepcionId: 'e1' })
    expect(workspaceReducer(st, { type: 'SET_CLIENTE', clienteId: 'c2' }).draft.excepcionId).toBeUndefined()
    expect(workspaceReducer(st, { type: 'CLEAR_CLIENTE' }).draft.excepcionId).toBeUndefined()
    expect(workspaceReducer(st, { type: 'SET_CLIENTE_NUEVO', clienteNuevo: { nombre: 'Z', telefono: '573015550000' } }).draft.excepcionId).toBeUndefined()
  })
})

describe('P1-4 (#419) — destino propio del pedido', () => {
  const conDestino = () => {
    let s = workspaceReducer(initWorkspace(), { type: 'SET_CLIENTE', clienteId: 'c1' })
    s = workspaceReducer(s, { type: 'SET_UBICACION', lat: 4.65, lng: -74.05 })
    return workspaceReducer(s, { type: 'SET_GUARDAR_DIRECCION_EN_CLIENTE', value: true })
  }

  it('guardar la dirección en el cliente es opt-in: el borrador nuevo no lo tiene marcado', () => {
    const s = workspaceReducer(initWorkspace(), { type: 'SET_CLIENTE', clienteId: 'c1' })
    expect(s.draft.guardarDireccionEnCliente).toBeFalsy()
  })

  it('SET_GUARDAR_DIRECCION_EN_CLIENTE marca la casilla sin invalidar el preview', () => {
    const base = workspaceReducer(initWorkspace(), { type: 'SET_CLIENTE', clienteId: 'c1' })
    const s = workspaceReducer(base, { type: 'SET_GUARDAR_DIRECCION_EN_CLIENTE', value: true })
    expect(s.draft.guardarDireccionEnCliente).toBe(true)
  })

  it('cambiar de cliente descarta la ubicación propia y la casilla (son de UN comprador)', () => {
    const s = workspaceReducer(conDestino(), { type: 'SET_CLIENTE', clienteId: 'c2' })
    expect(s.draft.entregaLat).toBeNull()
    expect(s.draft.entregaLng).toBeNull()
    expect(s.draft.guardarDireccionEnCliente).toBe(false)
  })

  it('quitar el cliente o elegir otra tienda también las descarta', () => {
    const quitado = workspaceReducer(conDestino(), { type: 'CLEAR_CLIENTE' })
    expect(quitado.draft.entregaLat).toBeNull()
    expect(quitado.draft.guardarDireccionEnCliente).toBe(false)
    const otraTienda = workspaceReducer(conDestino(), { type: 'SET_NEGOCIO', negocioId: 'n1', direccion: 'Cra 7', barrio: 'Centro' })
    expect(otraTienda.draft.entregaLat).toBeNull()
    expect(otraTienda.draft.guardarDireccionEnCliente).toBe(false)
    expect(otraTienda.draft.direccionEntrega).toBe('Cra 7')
  })

  describe('«Entregar después» (P2-2, #463)', () => {
    const conDespues = () => {
      let st = workspaceReducer(s0(), { type: 'SET_CLIENTE', clienteId: 'c1' })
      st = workspaceReducer(st, { type: 'SET_ENTREGADO', entregado: false })
      return st
    }

    it('SET_ENTREGADO(false) deja la entrega para después', () => {
      expect(conDespues().draft.entregado).toBe(false)
    })

    it('pasar a Domicilio vuelve a «entregar ahora»; seguir en Punto lo conserva', () => {
      expect(workspaceReducer(conDespues(), { type: 'SET_CANAL', canal: 'DOMICILIO' }).draft.entregado).toBe(true)
      expect(workspaceReducer(conDespues(), { type: 'SET_CANAL', canal: 'PUNTO' }).draft.entregado).toBe(false)
    })

    it('quitar al comprador vuelve a «entregar ahora»', () => {
      expect(workspaceReducer(conDespues(), { type: 'CLEAR_CLIENTE' }).draft.entregado).toBe(true)
      expect(workspaceReducer(conDespues(), { type: 'SET_CLIENTE', clienteId: 'CONSUMIDOR_FINAL' }).draft.entregado).toBe(true)
    })

    it('cambiar de un comprador a otro conserva la elección', () => {
      expect(workspaceReducer(conDespues(), { type: 'SET_CLIENTE', clienteId: 'c2' }).draft.entregado).toBe(false)
    })
  })
})

describe('#891 — identidad de preview', () => {
  const start = (canal: 'PUNTO' | 'DOMICILIO' = 'DOMICILIO') => initWorkspace({
    clienteId: 'c1', canal, items: [{ producto: 'PACA_AGUA', cantidad: 5 }],
  })
  const quantity = (s: WorkspaceState, cantidad: number) => workspaceReducer(s, { type: 'SET_ITEM_CANTIDAD', producto: 'PACA_AGUA', cantidad })
  const ready = (s: WorkspaceState) => workspaceReducer(s, { type: 'PREVIEW_RECEIVED', revision: s.previewRevision, preview: previewOk() })
  it('ignora respuesta, error y pending antiguos incluso A→B→A', () => {
    const a = start()
    const again = quantity(quantity(a, 10), 5)
    for (const action of [
      { type: 'PREVIEW_RECEIVED', revision: a.previewRevision, preview: previewOk() },
      { type: 'PREVIEW_ERROR', revision: a.previewRevision, kind: 'NETWORK_ERROR', message: 'offline anterior' },
      { type: 'PREVIEW_PENDING', revision: a.previewRevision },
    ] as const) expect(workspaceReducer(again, action)).toBe(again)
    expect(canCommit(again)).toBe(false)
    expect(canCommit(ready(again))).toBe(true)
  })
  it('vaciar productos o resetear invalida incluso el mismo cuerpo', () => {
    const a = start()
    for (const next of [quantity(a, 0), workspaceReducer(a, { type: 'RESET', draft: a.draft })]) {
      expect(workspaceReducer(next, { type: 'PREVIEW_RECEIVED', revision: a.previewRevision, preview: previewOk() })).toBe(next)
      expect(canCommit(next)).toBe(false)
    }
  })
  it('misma cantidad y dirección irrelevante en PUNTO no invalidan', () => {
    const s = ready(start('PUNTO'))
    const next = workspaceReducer(quantity(s, 5), { type: 'SET_DIRECCION', direccion: 'Otra', barrio: 'Otro' })
    expect(next.previewRevision).toBe(s.previewRevision)
    expect(next.preview).toBe(s.preview)
    expect(canCommit(next)).toBe(true)
  })
  it('edición excluye pagos del request', () => {
    const s = ready(initWorkspace(start().draft, 'p1'))
    const next = workspaceReducer(s, { type: 'SET_PAGOS', pagos: [{ metodo: 'EFECTIVO', monto: 10 }] })
    expect(next.previewRevision).toBe(s.previewRevision)
    expect(next.preview).toBe(s.preview)
  })
  it('conflicto con mismo cuerpo incrementa revisión', () => {
    const s = ready(start())
    const conflict = workspaceReducer(workspaceReducer(s, { type: 'COMMIT_START' }), { type: 'COMMIT_CONFLICT', message: 'cambió' })
    expect(conflict.previewRevision).toBe(s.previewRevision + 1)
    expect(canCommit(conflict)).toBe(false)
  })
  it('error de red previo no autoriza borrador nuevo', () => {
    const s = start()
    const offline = workspaceReducer(s, { type: 'PREVIEW_ERROR', revision: s.previewRevision, kind: 'NETWORK_ERROR', message: 'sin conexión' })
    expect(canCommit(offline)).toBe(true)
    expect(canCommit(quantity(offline, 10))).toBe(false)
  })
  it('respuesta al confirmar o después del commit se descarta', () => {
    const s = ready(start())
    const committing = workspaceReducer(s, { type: 'COMMIT_START' })
    const committed = workspaceReducer(committing, { type: 'COMMIT_SUCCESS' })
    for (const next of [committing, committed]) expect(workspaceReducer(next, { type: 'PREVIEW_RECEIVED', revision: s.previewRevision, preview: previewOk() })).toBe(next)
  })
})

describe('#891 / #347 — continuidad del pago offline', () => {
  const initial = () => initWorkspace({ clienteId: 'CONSUMIDOR_FINAL', canal: 'PUNTO', origen: 'VENTA_RAPIDA', items: [{ producto: 'PACA_AGUA', cantidad: 2 }] })
  it('permite guardar inmediatamente el mismo pedido offline después de pagar completo, incluso si se reintenta el preview', () => {
    const s = initial()
    const lost = workspaceReducer(s, { type: 'PREVIEW_ERROR', revision: s.previewRevision, kind: 'NETWORK_ERROR', message: 'offline' })
    const paid = workspaceReducer(lost, { type: 'PAGAR_COMPLETO', metodo: 'EFECTIVO', total: 5000 })
    expect(paid.draft.pagos).toEqual([{ metodo: 'EFECTIVO', monto: 5000 }])
    expect(paid.previewRevision).toBe(s.previewRevision + 1)
    expect(canCommit(paid)).toBe(true)
    const pending = workspaceReducer(paid, { type: 'PREVIEW_PENDING', revision: paid.previewRevision })
    expect(canCommit(pending)).toBe(true)
    expect(canCommit(pending, 'actualizar')).toBe(false)
    const committing = workspaceReducer(pending, { type: 'COMMIT_START' })
    expect(committing.previewPending).toBe(false)
    expect(canCommit(committing)).toBe(false)
  })
  it('una respuesta vigente del servidor cancela offline aun si corrige el pago y requiere otro preview', () => {
    const s = initial()
    const lost = workspaceReducer(s, { type: 'PREVIEW_ERROR', revision: s.previewRevision, kind: 'NETWORK_ERROR', message: 'offline' })
    const paid = workspaceReducer(lost, { type: 'PAGAR_COMPLETO', metodo: 'EFECTIVO', total: 5000 })
    const synced = workspaceReducer(paid, { type: 'PREVIEW_RECEIVED', revision: paid.previewRevision, preview: previewOk() })
    expect(synced.draft.pagos).toEqual([{ metodo: 'EFECTIVO', monto: 27000 }])
    expect(synced.sinConexion).toBe(false)
    expect(canCommit(synced)).toBe(false)
    const denied = workspaceReducer(paid, { type: 'PREVIEW_ERROR', revision: paid.previewRevision, kind: 'VALIDATION_ERROR', message: 'rechazado' })
    expect(canCommit(denied)).toBe(false)
  })
})

describe('#891 F2 — snapshot de presentación y cambio de comprador', () => {
  it('cantidad retiene entrega para presentar, nunca permiso ni total; A→B→A borra el snapshot y rechaza ubicación vieja', () => {
    const a = initWorkspace({ clienteId: 'c1', items: [{ producto: 'PACA_AGUA', cantidad: 3 }] })
    const entrega: NonNullable<PreviewPedidoResult['entrega']> = {
      estado: 'SUFICIENTE', via: 'TEXTO', direccion: 'Cra 1', barrio: 'Centro', referencia: null,
      coords: null, linkUbicacion: null, linkResoluble: null, cobertura: 'no_evaluada',
      faltaComplementario: [], faltaBloqueante: [],
    }
    const ready = workspaceReducer(a, { type: 'PREVIEW_RECEIVED', revision: a.previewRevision, preview: previewOk({ entrega }) })
    const pending = workspaceReducer(ready, { type: 'SET_ITEM_CANTIDAD', producto: 'PACA_AGUA', cantidad: 5 })
    expect(pending.entregaVisual).toEqual(entrega)
    expect(pending.preview).toBeNull()
    expect(canCommit(pending)).toBe(false)
    const b = workspaceReducer(pending, { type: 'SET_CLIENTE', clienteId: 'c2' })
    const again = workspaceReducer(b, { type: 'SET_CLIENTE', clienteId: 'c1' })
    expect(again.entregaVisual).toBeUndefined()
    expect(workspaceReducer(again, { type: 'SET_UBICACION', lat: 10.45, lng: -73.25, destinoRevision: a.destinoRevision })).toBe(again)
    expect(workspaceReducer(again, { type: 'PREVIEW_RECEIVED', revision: a.previewRevision, preview: previewOk({ entrega }) })).toBe(again)
    const failed = workspaceReducer(pending, { type: 'PREVIEW_ERROR', revision: pending.previewRevision, kind: 'VALIDATION_ERROR', message: 'error' })
    expect(failed.entregaVisual).toBeUndefined()
  })
})

describe('#1082 — las señales de riesgo no desaparecen mientras se recalcula', () => {
  const senales = [{ tipo: 'FIADO_RECURRENTE', severidad: 'MEDIA', detalle: 'Fiado recurrente' }] as PreviewPedidoResult['riskSignals']
  const aviso = [{ code: 'PRECIO_MANUAL_APLICADO', message: 'Precio manual aplicado' }] as PreviewPedidoResult['warnings']
  const listo = () => {
    const a = initWorkspace({ clienteId: 'c1', items: [{ producto: 'PACA_AGUA', cantidad: 3 }] })
    return workspaceReducer(a, { type: 'PREVIEW_RECEIVED', revision: a.previewRevision, preview: previewOk({ riskSignals: senales, warnings: aviso }) })
  }

  it('cambiar la cantidad conserva lo último solo para presentar; el preview y el commit siguen bloqueados', () => {
    const pending = workspaceReducer(listo(), { type: 'SET_ITEM_CANTIDAD', producto: 'PACA_AGUA', cantidad: 4 })
    expect(pending.riesgoVisual).toEqual({ warnings: aviso, riskSignals: senales })
    expect(pending.preview).toBeNull()
    expect(canCommit(pending)).toBe(false)
  })

  it('dos ediciones seguidas siguen conservándolo', () => {
    let s = workspaceReducer(listo(), { type: 'SET_ITEM_CANTIDAD', producto: 'PACA_AGUA', cantidad: 4 })
    s = workspaceReducer(s, { type: 'SET_ITEM_CANTIDAD', producto: 'PACA_AGUA', cantidad: 5 })
    expect(s.riesgoVisual?.riskSignals).toEqual(senales)
  })

  it('cambiar de comprador borra lo conservado (las señales son del cliente anterior)', () => {
    const otro = workspaceReducer(listo(), { type: 'SET_CLIENTE', clienteId: 'c2' })
    expect(otro.riesgoVisual).toBeUndefined()
  })

  it('un preview nuevo reemplaza lo conservado', () => {
    const pending = workspaceReducer(listo(), { type: 'SET_ITEM_CANTIDAD', producto: 'PACA_AGUA', cantidad: 4 })
    const nuevo = workspaceReducer(pending, { type: 'PREVIEW_RECEIVED', revision: pending.previewRevision, preview: previewOk({ riskSignals: [], warnings: [] }) })
    expect(nuevo.riesgoVisual).toBeUndefined()
    expect(nuevo.preview?.riskSignals).toEqual([])
  })

  it('un fallo de red lo conserva (se muestra «sin confirmar»); lo permitido sigue lo de siempre (B-20)', () => {
    const pending = workspaceReducer(listo(), { type: 'SET_ITEM_CANTIDAD', producto: 'PACA_AGUA', cantidad: 4 })
    const red = workspaceReducer(pending, { type: 'PREVIEW_ERROR', revision: pending.previewRevision, kind: 'NETWORK_ERROR', message: 'offline' })
    expect(red.riesgoVisual?.riskSignals).toEqual(senales)
    expect(red.preview).toBeNull()
  })
})


describe('#1088 — sin conexión, venta sin cliente no puede quedar con saldo', () => {
  const anonima = (pagos: { metodo: 'EFECTIVO'; monto: number }[]) => ({ ...EMPTY_DRAFT, clienteId: 'CONSUMIDOR_FINAL', pagos })

  it('recibido menor al total: hay saldo → se bloquea', () => {
    expect(ventaAnonimaConSaldo(anonima([{ metodo: 'EFECTIVO', monto: 1000 }]), 8400)).toBe(true)
  })
  it('sin ningún pago también se bloquea (el servidor exige deudor)', () => {
    expect(ventaAnonimaConSaldo(anonima([]), 8400)).toBe(true)
    expect(ventaAnonimaConSaldo(anonima([]), null)).toBe(true)
  })
  it('cobro completo (o mayor, con vuelto) no bloquea', () => {
    expect(ventaAnonimaConSaldo(anonima([{ metodo: 'EFECTIVO', monto: 8400 }]), 8400)).toBe(false)
    expect(ventaAnonimaConSaldo(anonima([{ metodo: 'EFECTIVO', monto: 10000 }]), 8400)).toBe(false)
  })
  it('con cliente elegido no aplica, aunque quede saldo (fiado)', () => {
    expect(ventaAnonimaConSaldo({ ...EMPTY_DRAFT, clienteId: 'c1', pagos: [] }, 8400)).toBe(false)
  })
  it('sin total conocido y con algún pago no se bloquea (no se puede saber el saldo)', () => {
    expect(ventaAnonimaConSaldo(anonima([{ metodo: 'EFECTIVO', monto: 1000 }]), null)).toBe(false)
  })
})
