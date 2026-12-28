'use client'

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { generateUUID } from '@/lib/uuid'
import { cantidadesRegaloValidas } from '@/shared/domain/cantidades-regalo'
import { PRODUCTO_INFO, getProductosForCanal } from '@/lib/prices'
import type { VioladorPrecioMinimo } from '@/modules/pedidos/domain/services/precio-minimo.service'
import {
  evaluarPrecioMinimoFormulario,
  textoLineaBloqueada,
  textoLineaHistorica,
  TEXTO_LINEA_AUTORIZADA,
  type LineaInicialPrecio,
} from '@/components/pedido-form-unified/precio-minimo-formulario'
import { useClienteSearch } from '@/hooks/use-cliente-search'
import type { NegocioPreseleccionado } from '@/lib/cliente-coincidencia'
import { PedidoPricingSummary } from '@/components/pedido-form-unified/pedido-pricing-summary'
import { PedidoRiskSignals } from './pedido-risk-signals'
import { PedidoCreditoPanel } from './pedido-credito-panel'
import { CobroFiadosReparto, CobroFiadosConflicto } from './cobro-fiados-reparto'
import { cifrasPedidoNuevo, conflictoEntreRepartos, type RepartoVisto } from './reparto-workspace'
import { fechaCortaFiado } from './cobro-aviso'
import { useExcepcionCredito } from './use-excepcion-credito'
import { PedidoProposal } from './pedido-proposal'
import { PedidoReview } from './pedido-review'
import { PedidoVentaRepetida } from './pedido-venta-repetida'
import { WorkspaceGuardarUbicacion } from './workspace-guardar-ubicacion'
import { useUbicacionGuardada, hayOtraUbicacion } from './use-ubicacion-guardada'
import { aPuntoGeo } from '@/lib/geo/misma-ubicacion'
import { PedidoCommitBar } from './pedido-commit-bar'
import { WorkspaceEntrega } from './workspace-entrega'
import { WorkspaceComprador } from './workspace-comprador'
import { WorkspaceDinero } from './workspace-dinero'
import { WorkspaceEntregaMomento } from './workspace-entrega-momento'
import { WorkspaceObservaciones } from './workspace-observaciones'
import type { AyudaCaja } from './cobro-aviso'
import { WorkspaceVentaEnRuta, type RepartidorVentaRuta } from './workspace-venta-en-ruta'
import { getTodayString, todayStringBogota } from '@/lib/dates'
import { ProgramarEntrega } from '@/components/pedido-form-unified/programar-entrega'
import { resolverProgramacion } from '@/lib/programar-entrega'
import { estadoEntregaAlCrear } from '@/modules/pedidos/domain/services/entrega-politica.service'
import { ventaRutaEntregaPosteriorEnabled } from '@/lib/flags'
import { PedidoItemEditor, type PedidoItemEditorItem, type NotaPrecioMinimo } from '@/components/pedido-form-unified/pedido-item-editor'
import { PedidoContextPanel, type NuevoClienteForm } from '@/components/pedido-form-unified/pedido-context-panel'
import { resolveActualizarCliente } from '@/components/pedido-form-unified/resolve-actualizar-cliente'
import { workspaceReducer, initWorkspace, canCommit, ventaAnonimaConSaldo, EMPTY_DRAFT } from './workspace-reducer'
import { usePreview } from './use-preview'
import { estimarTotalOffline, precioUnitarioReferencia } from './estimar-total'
import { tramosDelCanal } from '@/lib/precios-rangos'
import { useItemPricing } from './use-item-pricing'
import { usePricingSnapshot } from './use-pricing-snapshot'
import { PRODUCTO_CON_RECOGIDA, resolverPreciosPedido, resolverPrecioUnitario } from '@/modules/pedidos/domain/services/pricing-algorithm.service'
import { guardadasPorProducto, precioGuardadoVigente, type LineaGuardada } from '@/lib/pedido-edicion-items'
import { esOrigenPrecio } from '@/components/pedido-form-unified/precio-minimo-formulario'
import { importeLinea } from '@/shared/domain/unit-price'
import { useClienteContext } from './use-cliente-context'
import { usePedidoPropuesta } from './use-pedido-propuesta'
import type { Propuesta } from './build-propuestas'
import type { ValueOrigin } from './types'
import type { DraftClienteNuevo, DraftPedido, ProductoCodigo, WorkspaceErrorKind } from './types'
import { recogerBotellonEfectivo } from './preview-request'
import { RecogerBotellonCasilla } from './workspace-recoger-botellon'
import type { PreviewPedidoResult } from '@/modules/pedidos/application/dto'
import type { PedidoUnifiedData } from '@/components/pedido-form-unified'
import type { Cliente } from '@/components/pedido-form-unified/types'
import type { NegocioComprador } from '@/lib/comprador-opciones'

const CODIGO_TO_PRODID: Record<string, string> = Object.fromEntries(
  Object.entries(PRODUCTO_INFO).map(([prodId, info]) => [info.codigo, prodId]),
)

const CANONICAL_CODIGOS = new Set(Object.values(PRODUCTO_INFO).map((i) => i.codigo))
const LEGACY_CODIGO_TO_CODIGO: Record<string, string> = {
  cPacaAguaPed: 'PACA_AGUA',
  cPacaHieloPed: 'PACA_HIELO',
  cBotellonFabPed: 'BOTELLON',
  cBotellonDomPed: 'BOTELLON',
  cBolsaAguaPed: 'BOLSA_AGUA',
  cBolsaHieloPed: 'BOLSA_HIELO',
}

/** un `codigo` de patrón de consumo puede venir canónico o en la forma legacy. */
function toCodigo(codigo: string): ProductoCodigo | null {
  if (CANONICAL_CODIGOS.has(codigo)) return codigo as ProductoCodigo
  const mapped = LEGACY_CODIGO_TO_CODIGO[codigo]
  return mapped ? (mapped as ProductoCodigo) : null
}

/** El formulario cuenta como cliente nuevo cuando ya tiene lo mínimo (nombre y teléfono), igual que el formulario antiguo. */
function toDraftClienteNuevo(f: NuevoClienteForm): DraftClienteNuevo | undefined {
  const nombre = f.nombre.trim()
  const telefono = f.telefono.trim()
  if (!nombre || !telefono) return undefined
  return {
    nombre,
    apellido: f.apellido.trim() || undefined,
    telefono,
    direccion: f.direccion.trim() || undefined,
    barrio: f.barrio.trim() || undefined,
    fuente: f.fuente || undefined,
  }
}

const EMPTY_NUEVO_CLIENTE: NuevoClienteForm = {
  nombre: '', apellido: '', telefono: '', direccion: '', barrio: '', fuente: '',
}

/** Pedido existente para el modo edición (Composición C4). Subconjunto de `pedidoEditando`. */
export interface WorkspacePedidoInicial {
  id: string
  numero?: number
  clienteId: string
  clienteNombre: string
  clienteTelefono?: string
  clienteDireccion?: string | null
  clienteBarrio?: string | null
  negocioId?: string | null
  /** dirección/barrio del NEGOCIO cuando `negocioId` está seteado (ya resueltos por el caller). */
  negocioDireccion?: string | null
  negocioBarrio?: string | null
  /** ubicación propia ya guardada en el pedido */
  entregaLat?: number | null
  entregaLng?: number | null
  canal: 'PUNTO' | 'DOMICILIO'
  /**
   * Origen PERSISTIDO del pedido — se usa tal cual, NUNCA se re-deriva del
   * cliente (origen y canal son independientes; CONSUMIDOR_FINAL = ausencia
   * de cliente real, no un tipo comercial — decisión PO G6/ventaRapida→origen).
   * El caller solo debe montar el workspace de edición para `PEDIDO`/`VENTA_RAPIDA`
   * (VENTA_LIBRE/RECURRENTE siguen en el form legacy — §8.3 PENDIENTE).
   */
  origen: 'PEDIDO' | 'VENTA_RAPIDA'
  /** #1252: `precio`/`precioOrigen` = lo que la línea tiene guardado; se muestra mientras no cambie. */
  items: Array<{ producto: ProductoCodigo; cantidad: number; precioManual?: number; cantidadRegalo?: number; precio?: number; precioOrigen?: string }>
  obs?: string | null
  /** #353: el pedido ya tiene marcada la recogida del botellón. */
  recogerBotellon?: boolean
}

export interface PedidosWorkspaceProps {
  puedeAutorizarRegalos?: boolean
  /** #1057: ¿puede poner precios a mano? (se lee de la base; el servidor lo vuelve a exigir). */
  puedeModificarPrecios?: boolean
  puedeAutorizarPrecioBajoMinimo?: boolean
  /**
   * #1216 (E8): rechazo 422 `PRECIO_BAJO_MINIMO` del último guardado de esta edición. Su mínimo es el
   * vigente: el aviso queda fijo hasta que el precio llegue a él (igual que el formulario clásico, #1205).
   */
  rechazoServidorMinimo?: ReadonlyArray<VioladorPrecioMinimo>
  clientes: Cliente[]
  /** intención inicial — determina el origen del draft. */
  intent?: 'pedido' | 'venta-rapida'
  /**
   * TEMPORAL-SIN-EMBARQUE(#535): «venta en ruta». Venta rápida a domicilio que nace entregada y
   * exige elegir al repartidor que la vendió. Solo la monta el ADMIN con la gestión directa
   * encendida; el servidor lo vuelve a exigir.
   */
  ventaEnRuta?: { repartidores: RepartidorVentaRuta[] }
  initialDraft?: Partial<DraftPedido>
  /** Comprador precargado desde Clientes, incluso fuera de la lista inicial. */
  clientePrecargado?: Cliente
  /** modo edición: pedido existente a editar (cliente/negocio/canal inmutables). */
  pedidoInicial?: WorkspacePedidoInicial
  /**
   * `nueva-demanda` (G11.B): el cliente, el negocio y el canal vienen del pedido origen
   * y son **inmutables**; los items nacen en blanco. `initialDraft` debe
   * traer `clienteId`, `negocioId`, `canal` y `pedidoOrigenId`.
   */
  modo?: 'crear' | 'nueva-demanda'
  /**
   * Corrección de un pedido offline rechazado (422): reusa la clave de
   * idempotencia ORIGINAL para que reenviarlo no cree un segundo pedido ni
   * un segundo cobro.
   */
  offlineIdInicial?: string
  /** número del pedido origen — sólo para el encabezado en modo nueva-demanda. */
  pedidoOrigenNumero?: number
  pedidoOrigenNombreNegocio?: string | null
  pedidoOrigenNombreTitular?: string
  /**
   * mismo contrato que `PedidoFormUnified.onSubmit` — reusa `handlePedidoSubmit`
   * de pedidos-client. `false` = no se guardó: el workspace sale de COMMITTING
   * para reintentar el mismo borrador (misma clave de idempotencia).
   */
  onSubmit: (data: PedidoUnifiedData, ayudaCaja?: AyudaCaja) => void | Promise<boolean>
  onCancel?: () => void
}

/**
 * PedidosWorkspace (blueprint §3.2) — la captura como **workspace adaptativo**,
 * no un formulario. Zonas que aparecen por `state.phase`. El cálculo, el
 * riesgo y las acciones permitidas vienen del backend (`POST /api/pedidos/preview`,
 * vía `usePreview`) — este componente **muestra y compone**, no recalcula.
 *
 * Composición (fase C1 + C1b): reusa las piezas canónicas del monolito
 * (`PedidoContextPanel`, `PedidoItemEditor`, `PedidoPricingSummary`) con el
 * estado efímero en `workspaceReducer` y el cálculo autoritativo del preview.
 * El estado transitorio de captura de cliente (búsqueda, "cliente nuevo",
 * "aplicada" del patrón) vive como `useState` local — igual que en el
 * monolito, no es parte del "draft" que se envía.
 */
export function PedidosWorkspace({ clientes, puedeAutorizarRegalos = false, puedeModificarPrecios = false, puedeAutorizarPrecioBajoMinimo = false, rechazoServidorMinimo, intent, ventaEnRuta, initialDraft, clientePrecargado, pedidoInicial, modo = 'crear', pedidoOrigenNumero, pedidoOrigenNombreNegocio, pedidoOrigenNombreTitular, offlineIdInicial, onSubmit, onCancel }: PedidosWorkspaceProps) {
  const modoEdicion = Boolean(pedidoInicial)
  const esNuevaDemanda = modo === 'nueva-demanda'
  // Clave de idempotencia del borrador (plan de integridad v1.2 §5.B): nace al
  // abrir el workspace y se reusa en cada reintento de este mismo borrador.
  const [claveBorrador] = useState(() => offlineIdInicial ?? generateUUID())

  const [state, dispatch] = useReducer(
    workspaceReducer,
    pedidoInicial
      ? {
          ...EMPTY_DRAFT,
          // origen PERSISTIDO — no se re-deriva del cliente (G6/ventaRapida→origen).
          origen: pedidoInicial.origen,
          clienteId: pedidoInicial.clienteId,
          negocioId: pedidoInicial.negocioId ?? null,
          canal: pedidoInicial.canal,
          items: pedidoInicial.items.map((i) => ({ producto: i.producto, cantidad: i.cantidad, precioManual: i.precioManual, cantidadRegalo: i.cantidadRegalo })),
          obs: pedidoInicial.obs ?? undefined,
          direccionEntrega: (pedidoInicial.negocioId ? pedidoInicial.negocioDireccion : pedidoInicial.clienteDireccion) ?? '',
          barrioEntrega: (pedidoInicial.negocioId ? pedidoInicial.negocioBarrio : pedidoInicial.clienteBarrio) ?? '',
          entregaLat: pedidoInicial.entregaLat ?? null,
          entregaLng: pedidoInicial.entregaLng ?? null,
          recogerBotellon: pedidoInicial.recogerBotellon === true,
        }
      : intent === 'venta-rapida'
        // venta rápida = entrega inmediata: el preview proyecta lo mismo que el
        // commit (ENTREGADO), así el estado de pago mostrado coincide.
        // venta rápida: nace en PUNTO (mostrador), como el formulario antiguo; DOMICILIO
        // es una elección explícita y exige dirección (P1-2).
        ? { ...EMPTY_DRAFT, origen: 'VENTA_RAPIDA' as const, canal: ventaEnRuta ? 'DOMICILIO' as const : 'PUNTO' as const, clienteId: 'CONSUMIDOR_FINAL', entregado: true, ...(ventaEnRuta ? { ventaEnRuta: true } : {}), ...initialDraft }
        : { ...EMPTY_DRAFT, origen: 'PEDIDO' as const, ...initialDraft },
    (draft) => initWorkspace(draft, pedidoInicial?.id),
  )

  const [searchTerm, setSearchTerm] = useState('')
  // Clientes elegidos de la búsqueda al servidor (#376) que pueden no estar en la
  // lista precargada `clientes`; `clienteSeleccionado` los necesita para resolverse.
  const [clientesEncontrados, setClientesEncontrados] = useState<Cliente[]>(() => clientePrecargado ? [clientePrecargado] : [])
  const [programacionError, setProgramacionError] = useState<string | null>(null)
  const [mostrarNuevo, setMostrarNuevo] = useState(false)
  const [nuevoCliente, setNuevoCliente] = useState<NuevoClienteForm>(EMPTY_NUEVO_CLIENTE)
  const [sugerenciaAplicada, setSugerenciaAplicada] = useState(false)
  const [reviewMotivo, setReviewMotivo] = useState('')
  // Venta en ruta (#535): quién vendió y hasta cuándo promete pagar quien queda debiendo.
  const [vendidoPorId, setVendidoPorId] = useState('')
  const [promesaPagoFecha, setPromesaPagoFecha] = useState('')
  const [intentoRegistrar, setIntentoRegistrar] = useState(false)
  // «Recibido en efectivo» (ayuda de caja, #828): se eleva para el aviso de cobro; NO se envía ni se guarda.
  const [recibidoEfectivo, setRecibidoEfectivo] = useState('')

  const onPending = useCallback((revision: number) => dispatch({ type: 'PREVIEW_PENDING', revision }), [])
  const onReceived = useCallback((preview: PreviewPedidoResult, revision: number) => dispatch({ type: 'PREVIEW_RECEIVED', preview, revision }), [])
  const onError = useCallback((kind: WorkspaceErrorKind, message: string, revision: number) => dispatch({ type: 'PREVIEW_ERROR', kind, message, revision }), [])

  usePreview(state.draft, { onPending, onReceived, onError }, { pedidoId: pedidoInicial?.id, borradorId: modoEdicion ? undefined : claveBorrador, revision: state.previewRevision, enabled: !state.sinConexion || (state.phase !== 'COMMITTING' && state.phase !== 'COMMITTED') })

  // #408: aviso (no bloqueo) de venta repetida. Se confirma por venta señalada; si cambia el aviso, hay que volver a marcar.
  const ventaRepetida = !modoEdicion ? state.preview?.ventaRepetida : undefined
  const [otraVentaDe, setOtraVentaDe] = useState<string | null>(null)
  const otraVentaConfirmada = ventaRepetida != null && otraVentaDe === ventaRepetida.id

  // #426: «Guardar también la ubicación» (apagada por defecto). La elección es de ESTE destino: si cambia el
  // cliente o la tienda, vuelve a empezar.
  const [ubicGuardar, setUbicGuardar] = useState<{ key: string; guardar: boolean; reemplazar: boolean | null }>({ key: '', guardar: false, reemplazar: null })

  const { tabla, configs, loading: pricingLoading, precioBaseFor } = useItemPricing()
  const pricingSnapshot = usePricingSnapshot(state.draft)
  const { fiadoStatus, patron, patronLoading, loadPatron } = useClienteContext(state.draft.clienteId)
  const propuesta = usePedidoPropuesta()
  // P0-3 (#357): excepción de crédito del cliente seleccionado (solo clientes reales).
  const excepcionCredito = useExcepcionCredito(state.draft.clienteId, {
    onAutorizada: (excepcionId) => dispatch({ type: 'SET_EXCEPCION', excepcionId }),
  })

  const esVentaRapida = state.draft.origen === 'VENTA_RAPIDA'

  const clienteSeleccionado: Cliente | null = useMemo(() => {
    const id = state.draft.clienteId
    if (!id || id === 'CONSUMIDOR_FINAL') return null
    const enLista = (clientePrecargado?.id === id ? clientesEncontrados.find(c => c.id === id) : undefined)
      ?? clientes.find((c) => c.id === id) ?? clientesEncontrados.find((c) => c.id === id)
    if (enLista) return enLista
    // modo edición: si el cliente no está en la lista, sintetizarlo del pedido.
    if (pedidoInicial && pedidoInicial.clienteId === id) {
      return {
        id,
        nombre: pedidoInicial.clienteNombre,
        telefono: pedidoInicial.clienteTelefono ?? '',
        direccion: pedidoInicial.clienteDireccion ?? undefined,
        barrio: pedidoInicial.clienteBarrio ?? undefined,
      }
    }
    return null
  }, [state.draft.clienteId, clientes, clientesEncontrados, clientePrecargado, pedidoInicial])

  const {
    resultados: filteredClientes,
    buscando: buscandoCliente,
    error: errorBusquedaCliente,
    reintentar: reintentarBusquedaCliente,
  } = useClienteSearch(searchTerm, clientes)

  const calc = state.preview?.calculation
  // #1243: si entre dos vistas previas la deuda del mismo cliente bajó, otro usuario le cobró mientras se armaba el pedido.
  const [conflictoReparto, setConflictoReparto] = useState(false)
  const repartoVisto = useRef<RepartoVisto | null>(null)
  useEffect(() => {
    if (!state.preview) return // sin vista previa vigente (recalculando, sin conexión) no hay nada que comparar
    const r = state.preview.repartoFiados
    const clienteId = state.draft.clienteId ?? ''
    const previo = repartoVisto.current
    if (conflictoEntreRepartos(previo, r, { clienteId })) setConflictoReparto(true)
    if (previo && previo.clienteId !== clienteId) setConflictoReparto(false)
    if (r) repartoVisto.current = { clienteId, deudaAntes: r.deudaAntes, version: r.version }
  }, [state.preview, state.draft.clienteId])
  // #1243 (QA): al volver a esta pestaña o ventana, si el cliente debía, se vuelve a pedir la vista previa: si otro
  // usuario le cobró mientras tanto, el aviso de conflicto sale antes de guardar, sin tener que editar nada.
  const hayRepartoVisible = Boolean(state.preview?.repartoFiados) && !state.sinConexion
  useEffect(() => {
    if (!hayRepartoVisible) return
    const revalidar = () => { if (document.visibilityState === 'visible') dispatch({ type: 'REVALIDATE_PREVIEW' }) }
    window.addEventListener('focus', revalidar)
    document.addEventListener('visibilitychange', revalidar)
    return () => { window.removeEventListener('focus', revalidar); document.removeEventListener('visibilitychange', revalidar) }
  }, [hayRepartoVisible])
  const repartoRef = useRef<HTMLDivElement | null>(null)
  // #1082: avisos de riesgo a mostrar; los últimos conocidos del mismo comprador mientras no hay preview vigente.
  const riesgoMostrado = state.preview ?? state.riesgoVisual
  const pagadoBorrador = state.draft.pagos.reduce((s, p) => s + (p.monto || 0), 0)
  // #1104: total de REFERENCIA con la tabla general del canal mientras no hay precio exacto (sin comprador).
  // #1252: al editar, una línea sin cambio vale lo que el pedido tiene guardado (misma regla que el
  // guardado, `lineaSinCambio`); solo las líneas nuevas o cambiadas llevan el precio de hoy.
  const guardadas = useMemo(() => guardadasPorProducto(pedidoInicial?.items.flatMap((i): LineaGuardada[] =>
    i.precio !== undefined && i.precioOrigen !== undefined
      ? [{ producto: i.producto, cantidad: i.cantidad, precio: i.precio, precioOrigen: i.precioOrigen }]
      : [])), [pedidoInicial])
  // #353: recogida efectiva (domicilio + botellón + marca de la oficina).
  const recogerEfectivo = recogerBotellonEfectivo(state.draft)
  // #353: al editar, marcar o quitar la recogida recalcula el botellón al guardar aunque la línea no cambie.
  const recogidaCambia = Boolean(pedidoInicial) && recogerEfectivo !== (pedidoInicial?.recogerBotellon === true)
  const precioGuardadoDe = useCallback(
    (i: { producto: string; cantidad: number; precioManual?: number } | undefined) =>
      i ? precioGuardadoVigente(guardadas.get(i.producto), { cantidad: i.cantidad, precioManual: i.precioManual }, { recogidaCambia }) : null,
    [guardadas, recogidaCambia],
  )
  const totalReferencia = useMemo(
    () => estimarTotalOffline(state.draft.items, state.draft.canal, tabla, configs, (i) => precioGuardadoDe(i)?.precio ?? null),
    [state.draft.items, state.draft.canal, tabla, configs, precioGuardadoDe],
  )
  // #925: el precio se calcula en memoria usando EXACTAMENTE el algoritmo
  // compartido con el backend. La revisión del servidor sigue habilitando
  // (o bloqueando) el registro del pedido, sin esperar para mostrar el total.
  const preciosHoy = useMemo(() => {
    if (!pricingSnapshot.data) return null
    try {
      return resolverPreciosPedido({
        items: state.draft.items.map((i) => ({
          codigo: i.producto,
          cantidad: i.cantidad,
          precioManual: i.precioManual,
        })),
        canal: state.draft.canal,
        clienteOverrides: pricingSnapshot.data.pricing.clienteOverrides,
        tiersByCode: pricingSnapshot.data.pricing.tiersByCode,
        productosByCode: pricingSnapshot.data.pricing.productosByCode,
        recogerBotellon: recogerEfectivo,
      })
    } catch {
      // Cantidad insegura o precio inválido: no romper el render ni fabricar
      // un importe. El preview remoto y el commit siguen siendo obligatorios.
      return null
    }
  }, [pricingSnapshot.data, state.draft.items, state.draft.canal, recogerEfectivo])
  const preciosLocales = useMemo(() => preciosHoy?.map((r) => {
    const g = precioGuardadoDe(state.draft.items.find((i) => i.producto === r.producto))
    if (!g || !esOrigenPrecio(g.precioOrigen)) return r
    return { ...r, precio: g.precio, origen: g.precioOrigen, subtotal: importeLinea(g.precio, r.cantidad) }
  }) ?? null, [preciosHoy, precioGuardadoDe, state.draft.items])
  const totalLocal = useMemo(() =>
    preciosLocales === null ? null :
      preciosLocales.reduce((sum, i) => sum + Math.round(i.subtotal * 100), 0) / 100,
    [preciosLocales],
  )
  const precioDesactualizado = preciosLocales !== null && calc !== undefined && (
    Math.round((totalLocal ?? 0) * 100) !== Math.round(calc.total * 100) ||
    preciosLocales.length !== calc.items.length ||
    preciosLocales.some((linea) => {
      const remoto = calc.items.find((r) => r.producto === linea.producto)
      return !remoto ||
        remoto.cantidad !== linea.cantidad ||
        Math.round(remoto.precioUnitario * 1_000_000) !== Math.round(linea.precio * 1_000_000) ||
        remoto.precioOrigen !== linea.origen
    })
  )
  const ultimaInvalidacionPrecio = useRef<string | null>(null)
  const pricingSnapshotData = pricingSnapshot.data
  const reloadPricing = pricingSnapshot.reload
  // Una regla comercial puede cambiar mientras el formulario permanece
  // abierto. No basta recargar la tabla: también hay que renovar el preview
  // remoto para evitar dejar el botón de confirmar bloqueado indefinidamente.
  // La clave excluye previewRevision para impedir ciclos de reintentos cuando
  // un desfase es persistente (p. ej., configuración incompleta).
  const identidadCotizacion = pricingSnapshotData
    ? JSON.stringify([
        pricingSnapshotData.version,
        state.draft.clienteId,
        state.draft.negocioId,
        state.draft.canal,
        state.draft.items,
        recogerEfectivo,
      ])
    : null
  useEffect(() => {
    if (!precioDesactualizado || !pricingSnapshotData || !identidadCotizacion) return
    if (state.phase === 'COMMITTING' || state.phase === 'COMMITTED') return
    if (ultimaInvalidacionPrecio.current === identidadCotizacion) return
    ultimaInvalidacionPrecio.current = identidadCotizacion
    // Diferir fuera de la ejecución del effect evita actualizaciones de
    // estado síncronas en cascada. El cleanup cancela previews obsoletos.
    let active = true
    void Promise.resolve().then(() => {
      if (!active) return
      reloadPricing()
      dispatch({ type: 'REVALIDATE_PREVIEW' })
    })
    return () => { active = false }
  }, [precioDesactualizado, pricingSnapshotData, identidadCotizacion, reloadPricing, state.phase])

  const cantOf = useCallback(
    (codigo: ProductoCodigo) => state.draft.items.find((i) => i.producto === codigo)?.cantidad ?? 0,
    [state.draft.items],
  )

  const editorItems: PedidoItemEditorItem[] = useMemo(() => {
    const prodIds = getProductosForCanal(state.draft.canal, configs)
    return prodIds.map((prodId) => {
      const codigo = PRODUCTO_INFO[prodId].codigo as ProductoCodigo
      const draftItem = state.draft.items.find((i) => i.producto === codigo)
      const previewItem = calc?.items.find((c) => c.producto === codigo)
      const localItem = preciosLocales?.find((c) => c.producto === codigo)
      const guardado = precioGuardadoDe(draftItem)
      const guardada = guardadas.get(codigo)
      // #1104: sin comprador no hay carga de precios exactos; mientras tanto se usa la tabla del canal.
      // #1075: con cantidad 0 se muestra el precio del primer tramo (nunca «$0»).
      const referencia = precioUnitarioReferencia(
        { producto: codigo, cantidad: Math.max(1, draftItem?.cantidad ?? 0), precioManual: draftItem?.precioManual },
        state.draft.canal, tabla,
      )
      // El precio de referencia (placeholder/tachado) también corresponde
      // al tramo ACTUAL, nunca al primero de la lista de volumen.
      const precioBase = (() => {
        if (!pricingSnapshot.data) {
          // #1075: sin tabla no se inventan precios de respaldo (DEFAULT_PRICES no es el de producción).
          return (tabla[codigo]?.length ?? 0) > 0 ? precioBaseFor(codigo, state.draft.canal) : 0
        }
        try {
          return resolverPrecioUnitario(
            codigo, draftItem?.cantidad ?? 0, state.draft.canal, null, undefined,
            pricingSnapshot.data.pricing.tiersByCode[codigo] ?? [],
            pricingSnapshot.data.pricing.productosByCode[codigo],
            recogerEfectivo,
          ).precio
        } catch {
          return 0 // la validación remota informará el error sin tumbar la vista
        }
      })()
      return {
        prodId,
        cantidad: draftItem?.cantidad ?? 0,
        cantidadRegalo: draftItem?.cantidadRegalo,
        precio: guardado?.precio ?? localItem?.precio ?? previewItem?.precioUnitario ?? draftItem?.precioManual ?? referencia,
        precioBase,
        precioManual: draftItem?.precioManual,
        precioOrigen: guardado?.precioOrigen ?? localItem?.origen ?? previewItem?.precioOrigen,
        // #1252: nota de la maqueta aprobada; «hoy» sale del cálculo local con el precio de hoy.
        ...(guardado
          ? { precioGuardado: { hoy: preciosHoy?.find((c) => c.producto === codigo)?.precio } }
          : guardada && guardada.precioOrigen !== 'manual'
            ? {
                precioAntes: guardada.precio,
                // #353: misma cantidad y la recogida cambió → el motivo es la recogida, no la cantidad.
                ...(recogidaCambia && codigo === PRODUCTO_CON_RECOGIDA && draftItem?.cantidad === guardada.cantidad
                  ? { motivoCambio: 'recogida' as const }
                  : {}),
              }
            : {}),
        // #1104: solo los tramos del canal elegido (antes salían los de ambos y se resaltaban dos).
        tiers: tramosDelCanal(tabla[codigo], state.draft.canal),
        precioBajoConfirmado: Boolean(state.precioBajoConfirmado[codigo]),
      }
    })
  }, [state.draft.canal, state.draft.items, state.precioBajoConfirmado, calc, preciosLocales, preciosHoy, pricingSnapshot.data, configs, tabla, precioBaseFor, precioGuardadoDe, guardadas, recogerEfectivo, recogidaCambia])

  const setCantidad = useCallback((prodId: string, cantidad: number) => {
    const codigo = PRODUCTO_INFO[prodId].codigo as ProductoCodigo
    dispatch({ type: 'SET_ITEM_CANTIDAD', producto: codigo, cantidad })
  }, [])

  const pricingLineas = useMemo(
    () => state.draft.items
      .filter((i) => i.cantidad > 0)
      .map((i) => {
        const previewItem = calc?.items.find((c) => c.producto === i.producto)
        const localItem = preciosLocales?.find((c) => c.producto === i.producto)
        return {
          prodId: CODIGO_TO_PRODID[i.producto] ?? i.producto,
          cantidad: i.cantidad,
          precio: precioGuardadoDe(i)?.precio ?? localItem?.precio ?? previewItem?.precioUnitario
            ?? precioUnitarioReferencia(i, state.draft.canal, tabla),
        }
      }),
    [state.draft.items, state.draft.canal, calc, preciosLocales, tabla, precioGuardadoDe],
  )

  // D5 (#1060) / #1216: precio por debajo del mínimo del tramo, con la misma regla que el formulario
  // clásico (#1205): un precio escrito a mano cuenta como `manual`; al editar solo bloquean las líneas
  // que cambian (las viejas sin tocar se anotan); el admin autorizado ve una nota y puede guardar; y el
  // rechazo del servidor (E8) manda. Sin tabla cargada o sin precio no se evalúa (el servidor valida igual).
  const lineasInicialesMinimo = useMemo<Record<string, LineaInicialPrecio> | undefined>(
    () => pedidoInicial
      ? Object.fromEntries(pedidoInicial.items.map((i) => [i.producto, { cantidad: i.cantidad, precioManual: i.precioManual || undefined }]))
      : undefined,
    [pedidoInicial],
  )
  const evaluacionMinimo = useMemo(() => evaluarPrecioMinimoFormulario({
    lineas: state.draft.items
      .filter((i) => i.cantidad > 0)
      .map((i) => {
        const previewItem = calc?.items.find((c) => c.producto === i.producto)
        const localItem = preciosLocales?.find((c) => c.producto === i.producto)
        return {
          codigo: i.producto,
          cantidad: i.cantidad,
          // El precio escrito manda: es el que se ve en la línea y el que guarda el servidor, aunque la
          // vista previa todavía no lo haya recalculado.
          precio: i.precioManual ?? localItem?.precio ?? previewItem?.precioUnitario ?? 0,
          precioManual: i.precioManual,
          origenResuelto: localItem?.origen ?? previewItem?.precioOrigen,
        }
      }),
    iniciales: lineasInicialesMinimo,
    canal: state.draft.canal,
    tabla,
    permiteManualValido: puedeAutorizarPrecioBajoMinimo && puedeModificarPrecios,
    rechazoServidor: rechazoServidorMinimo,
  }), [state.draft.items, state.draft.canal, calc, preciosLocales, tabla, lineasInicialesMinimo, puedeAutorizarPrecioBajoMinimo, puedeModificarPrecios, rechazoServidorMinimo])
  const violacionesMinimo = evaluacionMinimo.bloquean
  const rechazadoPorServidor = violacionesMinimo.some((v) => rechazoServidorMinimo?.some((r) => r.codigo === v.codigo))
  const { alertasPrecioMinimo, notasPrecioMinimo } = useMemo(() => {
    const alertas: Record<string, string> = {}
    const notas: Record<string, NotaPrecioMinimo> = {}
    const prodIdDe = (codigo: string) => CODIGO_TO_PRODID[codigo]
    for (const v of evaluacionMinimo.historicas) {
      const prodId = prodIdDe(v.codigo)
      if (prodId) notas[prodId] = { tono: 'historica', texto: textoLineaHistorica(v) }
    }
    for (const v of evaluacionMinimo.autorizadas) {
      const prodId = prodIdDe(v.codigo)
      if (prodId) notas[prodId] = { tono: 'autorizada', texto: TEXTO_LINEA_AUTORIZADA }
    }
    for (const v of evaluacionMinimo.bloquean) {
      const prodId = prodIdDe(v.codigo)
      if (prodId) alertas[prodId] = textoLineaBloqueada(v)
    }
    return { alertasPrecioMinimo: alertas, notasPrecioMinimo: notas }
  }, [evaluacionMinimo])
  // Motivo junto al botón (maqueta aprobada 12/12 y 13/12), con el nombre del primer producto.
  const avisoMinimoBoton = (() => {
    const v = violacionesMinimo[0]
    if (!v) return null
    const nombre = Object.values(PRODUCTO_INFO).find((p) => p.codigo === v.codigo)?.nombre ?? v.codigo
    return `Corrige el precio de ${nombre} para guardar.`
  })()

  const handleSelectCliente = (c: Cliente, negocio?: NegocioPreseleccionado | null) => {
    setClientesEncontrados((prev) => (prev.some((x) => x.id === c.id) ? prev : [...prev, c]))
    dispatch({ type: 'SET_CLIENTE', clienteId: c.id })
    dispatch({ type: 'SET_DIRECCION', direccion: c.direccion ?? '', barrio: c.barrio ?? '' })
    if (negocio) {
      dispatch({ type: 'SET_NEGOCIO', negocioId: negocio.id, direccion: negocio.direccion ?? c.direccion ?? '', barrio: negocio.barrio ?? c.barrio ?? '' })
    }
    setSearchTerm('')
    setMostrarNuevo(false)
    setNuevoCliente(EMPTY_NUEVO_CLIENTE)
    setSugerenciaAplicada(false)
    propuesta.clear()
  }

  // P1-3 (#394): el comprador se elige de una vez (tienda o persona); nada queda preseleccionado.
  const handleSeleccionarComprador = (c: Cliente, negocio: NegocioComprador | null) => {
    setClientesEncontrados((prev) => (prev.some((x) => x.id === c.id) ? prev : [...prev, c]))
    dispatch({ type: 'SET_CLIENTE', clienteId: c.id })
    if (negocio) {
      dispatch({ type: 'SET_NEGOCIO', negocioId: negocio.id, direccion: negocio.direccion ?? '', barrio: negocio.barrio ?? '' })
    } else {
      dispatch({ type: 'SET_DIRECCION', direccion: c.direccion ?? '', barrio: c.barrio ?? '' })
    }
    setSearchTerm('')
    setMostrarNuevo(false)
    setNuevoCliente(EMPTY_NUEVO_CLIENTE)
    setSugerenciaAplicada(false)
    propuesta.clear()
  }

  // venta rápida: quitar al comprador devuelve la venta a «Sin identificar» (CONSUMIDOR_FINAL).
  const handleVolverASinIdentificar = () => {
    dispatch({ type: 'SET_CLIENTE', clienteId: 'CONSUMIDOR_FINAL' })
    dispatch({ type: 'SET_DIRECCION', direccion: '', barrio: '' })
    setSearchTerm('')
    setMostrarNuevo(false)
    setNuevoCliente(EMPTY_NUEVO_CLIENTE)
    setSugerenciaAplicada(false)
    propuesta.clear()
  }

  const handleNuevoClienteChange = (updater: (prev: NuevoClienteForm) => NuevoClienteForm) => {
    const next = updater(nuevoCliente)
    setNuevoCliente(next)
    dispatch({ type: 'SET_CLIENTE_NUEVO', clienteNuevo: toDraftClienteNuevo(next) })
  }

  const handleCerrarNuevo = () => {
    setMostrarNuevo(false)
    dispatch({ type: 'SET_CLIENTE_NUEVO', clienteNuevo: undefined })
  }

  const handleQuitarCliente = () => {
    dispatch({ type: 'CLEAR_CLIENTE' })
    setSearchTerm('')
    setMostrarNuevo(false)
    setSugerenciaAplicada(false)
    propuesta.clear()
  }

  const handleUsarPropuesta = (p: Propuesta) => {
    const origins: Record<string, ValueOrigin> = {}
    for (const l of p.lineas) origins[`item.${l.producto}.cantidad`] = p.origin
    if (p.canal) origins['canal'] = p.origin
    dispatch({
      type: 'APPLY_PROPOSAL',
      draft: {
        items: p.lineas.map((l) => ({ producto: l.producto, cantidad: l.cantidad })),
        canal: p.canal ?? state.draft.canal,
      },
      origins,
    })
    propuesta.clear()
  }

  const handleAplicarSugerencia = () => {
    if (!patron?.productosSugeridos.length) return
    for (const sugerido of patron.productosSugeridos) {
      const codigo = toCodigo(sugerido.codigo)
      if (codigo) dispatch({ type: 'SET_ITEM_CANTIDAD', producto: codigo, cantidad: sugerido.cantidadPromedio })
    }
    setSugerenciaAplicada(true)
  }

  const accionCommit = modoEdicion ? 'actualizar' : 'crear'
  const hasDraftItems = state.draft.items.some((i) => i.cantidad > 0)
  const sinConexion = state.sinConexion && !modoEdicion
  // P2-2 (#463): «Entregar después» solo en venta rápida a Punto, al crear y con el flag activo.
  const entregaPosterior = ventaRutaEntregaPosteriorEnabled() && !modoEdicion && intent === 'venta-rapida' && state.draft.canal === 'PUNTO'
  const entregarDespues = entregaPosterior && state.draft.entregado === false
  const tieneComprador = Boolean(clienteSeleccionado) || Boolean(state.draft.clienteNuevo)
  const compradorSinResolver = Boolean(state.draft.clienteId && state.draft.clienteId !== 'CONSUMIDOR_FINAL' && !clienteSeleccionado)
  const origenCreacion = ventaEnRuta ? 'VENTA_RAPIDA' : (esNuevaDemanda || tieneComprador ? 'PEDIDO' : 'VENTA_RAPIDA')
  const sinCompradorEnPedidoNuevo = intent !== 'venta-rapida' && !state.draft.clienteId && !state.draft.clienteNuevo
  // Misma elegibilidad de #871, preservando la autoridad de la política de entrega.
  const programable = !modoEdicion && !ventaEnRuta
    && (state.draft.canal === 'DOMICILIO' || entregarDespues)
    && estadoEntregaAlCrear({ origen: sinCompradorEnPedidoNuevo ? 'PEDIDO' : origenCreacion, canal: state.draft.canal, entregado: state.draft.entregado }) === 'PENDIENTE'
  // Venta en ruta: la promesa solo se pide si un cliente REAL queda debiendo.
  const pideFechaRuta = Boolean(ventaEnRuta) && tieneComprador && (calc?.saldoProyectado ?? 0) > 0
  const faltanDatosRuta = Boolean(ventaEnRuta) && (!vendidoPorId || (pideFechaRuta && !promesaPagoFecha))
  const faltaCompradorParaDespues = entregarDespues && !tieneComprador
  // #1243: el pago abona primero los fiados más antiguos del cliente (solo al crear, con conexión y si el cliente debe).
  const repartoFiados = !modoEdicion && !sinConexion ? state.preview?.repartoFiados : undefined
  // #1243 (QA): «Pagado», «Saldo», «Cobrar» y «anticipado (pagado)» hablan del pedido nuevo, no del dinero que fue a otros.
  const cifrasNuevo = cifrasPedidoNuevo(calc, repartoFiados)
  const pagadoCompleto = cifrasNuevo.quedaPagado
  // #425: «Cobrar» solo si hay dinero aplicado y el preview del servidor proyecta saldo cero.
  const cobrado = pagadoCompleto && (calc?.total ?? 0) > 0 && state.draft.pagos.some((p) => p.monto > 0)
  // #426: la casilla solo existe al crear, a domicilio, con comprador real y un punto propio del pedido.
  const puntoPedido = state.draft.canal === 'DOMICILIO' ? aPuntoGeo(state.draft.entregaLat, state.draft.entregaLng) : null
  const ubicDestinoKey = `${state.draft.clienteId ?? ''}|${state.draft.negocioId ?? ''}`
  const ofreceGuardarUbicacion = !modoEdicion && Boolean(clienteSeleccionado) && puntoPedido != null
  const ubicEleccion = ubicGuardar.key === ubicDestinoKey ? ubicGuardar : { key: ubicDestinoKey, guardar: false, reemplazar: null }
  const guardarUbic = ofreceGuardarUbicacion && ubicEleccion.guardar
  const ubicacionDestino = useUbicacionGuardada(clienteSeleccionado?.id ?? null, state.draft.negocioId ?? null, guardarUbic)
  const nombreTiendaUbic = state.draft.negocioId
    ? (clienteSeleccionado?.negocios?.find((n) => n.id === state.draft.negocioId)?.nombre ?? 'seleccionada')
    : null
  // No se pisa en silencio: con otra ubicación ya guardada hay que elegir; mientras se revisa, se espera.
  const faltaElegirUbicacion = guardarUbic && (ubicacionDestino.estado === 'cargando' || (hayOtraUbicacion(ubicacionDestino, puntoPedido) && ubicEleccion.reemplazar === null))
  // B-20/#925: si existe un estimado offline, transmitirlo para reconciliar
  // con el precio real al sincronizar; sin estimado se conserva la cola B-20,
  // cuyo aviso advierte que el precio aún debe validarse.
  const totalEstimado = sinConexion && !calc
    ? (totalLocal ?? estimarTotalOffline(state.draft.items, state.draft.canal, tabla, configs))
    : null
  // #1088: sin conexión no se guarda una venta sin cliente que quedaría con saldo.
  const anonimaConSaldoOffline = sinConexion && !modoEdicion && ventaAnonimaConSaldo(state.draft, totalLocal ?? totalEstimado)
  const nombreClienteReparto = clienteSeleccionado
    ? [clienteSeleccionado.nombre, clienteSeleccionado.apellido].filter(Boolean).join(' ')
    : ''
  const repartidorReparto = ventaEnRuta ? (ventaEnRuta.repartidores.find((r) => r.id === vendidoPorId)?.nombre ?? null) : null
  const entregaDespuesReparto = calc?.estadoEntregaProyectado === 'PENDIENTE'
    ? textoEntregaDespues(state.draft.programacionFecha ?? null, todayStringBogota())
    : null
  // #1245: el preview del servidor avisa si un producto cobrado no tiene precio configurado.
  const avisoSinPrecio = state.preview?.warnings.find((w) => w.code === 'PRECIO_NO_RESUELTO')
  const commitEnabled = !precioDesactualizado && !anonimaConSaldoOffline && violacionesMinimo.length === 0 && canCommit(state, accionCommit)
    && !conflictoReparto
    && (state.phase === 'PREVIEW_READY' || (sinConexion && state.phase === 'DRAFTING'))
    && !faltaCompradorParaDespues
    && !compradorSinResolver
    && (!ventaRepetida || otraVentaConfirmada)
    && !faltaElegirUbicacion
  const blockedReason = precioDesactualizado
    ? 'Los precios cambiaron. Espera la actualización antes de registrar el pedido.'
    : avisoSinPrecio
    ? avisoSinPrecio.message
    : anonimaConSaldoOffline
    ? 'Con saldo pendiente hace falta elegir un cliente. Elige un cliente o cobra el total.'
    : compradorSinResolver
    ? 'No se ha podido cargar el comprador. Reintenta o vuelve a seleccionarlo.'
    : faltaCompradorParaDespues
    ? 'Para entregar después hay que identificar al comprador.'
    : ventaRepetida && !otraVentaConfirmada
      ? 'Marca «Es otra venta distinta» para continuar.'
      : faltaElegirUbicacion
        ? (ubicacionDestino.estado === 'cargando' ? 'Revisando la ubicación guardada…' : 'Elige qué hacer con la ubicación que ya estaba guardada.')
      : state.preview && !state.preview.allowedActions.includes(accionCommit)
      ? (state.preview.warnings[0]?.message ?? `El backend no permite ${modoEdicion ? 'guardar' : 'crear'} este pedido.`)
      : null

  const handleConfirmReview = () => {
    dispatch({ type: 'ACKNOWLEDGE_REVIEW', motivo: reviewMotivo })
  }

  const titularNuevaDemanda = pedidoOrigenNombreTitular || [clienteSeleccionado?.nombre, clienteSeleccionado?.apellido].filter(Boolean).join(' ')
  const nombreNuevaDemanda = state.draft.negocioId
    ? pedidoOrigenNombreNegocio || clienteSeleccionado?.negocios?.find(n => n.id === state.draft.negocioId)?.nombre || 'negocio del pedido original'
    : titularNuevaDemanda

  // P1-4 (#419): lo guardado del comprador (no cambia al escribir otro destino)
  // y si el pedido lleva un destino propio (texto distinto o ubicación propia).
  const destinoGuardado = useMemo(() => {
    if (!clienteSeleccionado) return null
    const negocio = state.draft.negocioId
      ? clienteSeleccionado.negocios?.find((n) => n.id === state.draft.negocioId)
      : undefined
    // Si la lista de clientes aún no contiene ese negocio, no se ofrece la
    // casa del titular como dirección guardada de la nueva demanda.
    if (esNuevaDemanda && state.draft.negocioId && !negocio) return null
    const fuente = negocio ?? clienteSeleccionado
    const direccion = (negocio ? negocio.direccion ?? clienteSeleccionado.direccion : fuente.direccion) ?? ''
    const barrio = (negocio ? negocio.barrio ?? clienteSeleccionado.barrio : fuente.barrio) ?? ''
    return {
      origen: negocio ? ('negocio' as const) : ('cliente' as const),
      direccion,
      barrio,
      texto: [direccion, barrio].filter(Boolean).join(' · '),
    }
  }, [clienteSeleccionado, state.draft.negocioId, esNuevaDemanda])
  const textoDestinoCambiado = destinoGuardado
    ? (state.draft.direccionEntrega ?? '') !== destinoGuardado.direccion || (state.draft.barrioEntrega ?? '') !== destinoGuardado.barrio
    : false
  const destinoPropio = textoDestinoCambiado || state.draft.entregaLat != null

  const handleVolverAGuardada = () => {
    dispatch({ type: 'SET_DIRECCION', direccion: destinoGuardado?.direccion ?? '', barrio: destinoGuardado?.barrio ?? '' })
    dispatch({ type: 'SET_UBICACION', lat: null, lng: null })
    dispatch({ type: 'SET_GUARDAR_DIRECCION_EN_CLIENTE', value: false })
  }

  const handleCommit = async () => {
    // Nunca degradar un comprador identificado a consumidor final por falta de carga.
    if (compradorSinResolver || !commitEnabled) return
    const hoy = todayStringBogota()
    const programacion = programable ? resolverProgramacion(state.draft.programacionFecha ?? '', state.draft.programacionHora ?? '', hoy) : {}
    if (programacion.error) { setProgramacionError(programacion.error); return }
    if (state.draft.items.some(i => !cantidadesRegaloValidas(i.cantidad, i.cantidadRegalo ?? 0))) {
      dispatch({ type: 'COMMIT_ERROR', message: 'Revisa las unidades de regalo: usa cantidades enteras y conserva las unidades con precio.' })
      return
    }
    if (faltanDatosRuta) {
      // No se envía nada: se marcan los campos que faltan para que el usuario los complete.
      setIntentoRegistrar(true)
      return
    }
    setProgramacionError(null)
    // Fijar la fecha de una hora sola en el primer intento; no desplazarla
    // silenciosamente a mañana si se reintenta tras medianoche.
    if (programable && programacion.entregaNoAntesDe && !state.draft.programacionFecha) {
      dispatch({ type: 'SET_PROGRAMACION', fecha: hoy, hora: state.draft.programacionHora ?? '' })
    }
    dispatch({ type: 'COMMIT_START' })
    const clienteNuevo = clienteSeleccionado ? undefined : state.draft.clienteNuevo

    const actualizarCliente = resolveActualizarCliente({
      clienteSeleccionado,
      canal: state.draft.canal,
      negocioSeleccionado: state.draft.negocioId,
      editDireccion: state.draft.direccionEntrega ?? '',
      editBarrio: state.draft.barrioEntrega ?? '',
      // P1-4 (#419): lo escrito es SOLO del pedido salvo que el usuario marque la casilla.
      soloParaEstePedido: !state.draft.guardarDireccionEnCliente,
    })

    // Ayuda de caja (#828): solo viaja si el operador anotó el efectivo recibido; nunca se guarda.
    const ayudaCaja = Number(recibidoEfectivo) > 0 ? { recibidoEfectivo: Number(recibidoEfectivo) } : undefined
    const enviar = (datos: PedidoUnifiedData) => (ayudaCaja ? onSubmit(datos, ayudaCaja) : onSubmit(datos))
    const guardado = await enviar({
      // Contrato de POST /api/pedidos (PedidoCreateSchema exige clienteId): con
      // cliente nuevo viaja el canónico como marcador y el servidor resuelve el
      // cliente real por `clienteNuevo` (igual que el formulario antiguo).
      clienteId: clienteSeleccionado ? clienteSeleccionado.id : 'CONSUMIDOR_FINAL',
      negocioId: state.draft.negocioId ?? undefined,
      canal: state.draft.canal,
      // edición: origen persistido (inmutable). nueva-demanda: siempre PEDIDO.
      // creación normal: derivado de si hay cliente real.
      origen: modoEdicion ? state.draft.origen : origenCreacion,
      pedidoOrigenId: state.draft.pedidoOrigenId,
      precioEsperado: calc?.total ?? totalLocal ?? totalEstimado ?? undefined,
      preciosEsperados: calc?.items.map((i) => ({ producto: i.producto, precio: i.precioUnitario, origen: i.precioOrigen }))
        ?? preciosLocales?.map((i) => ({ producto: i.producto, precio: i.precio, origen: i.origen })),
      items: state.draft.items
        .filter((i) => i.cantidad > 0 || (i.cantidadRegalo ?? 0) > 0)
        .map((i) => ({ producto: i.producto, cantidad: i.cantidad, precioManual: i.precioManual, cantidadRegalo: i.cantidadRegalo })),
      preciosManuales: Object.fromEntries(
        state.draft.items.filter((i) => i.precioManual).map((i) => [i.producto, i.precioManual as number]),
      ),
      // solo el dinero APLICADO (recibido/cambio son ayuda de caja, no se envían).
      pagos: state.draft.pagos.filter((p) => p.monto > 0),
      // el motivo de revisión (flujo de acción sensible) se persiste en obs
      // hasta que el commit acepte un campo dedicado (política PENDIENTE DE NEGOCIO).
      obs: state.reviewMotivo
        ? `[Revisión: ${state.reviewMotivo}]${state.draft.obs ? ` ${state.draft.obs}` : ''}`
        : state.draft.obs,
      entregado: state.draft.entregado,
      ...(programacion.fechaEntrega ? { fechaEntrega: programacion.fechaEntrega, entregaNoAntesDe: programacion.entregaNoAntesDe } : {}),
      excepcionId: state.draft.excepcionId,
      // #353: al editar viaja siempre (para poder quitar la marca); al crear, solo si aplica.
      ...(modoEdicion || recogerEfectivo ? { recogerBotellon: recogerEfectivo } : {}),
      ...(ventaRepetida && otraVentaConfirmada ? { ventaRepetidaConfirmada: true } : {}),
      ...(guardarUbic ? { guardarUbicacion: ubicEleccion.reemplazar === true ? { reemplazar: true } : {} } : {}),
      ...(ventaEnRuta ? { vendidoPorId, promesaPagoFecha: pideFechaRuta ? promesaPagoFecha : undefined } : {}),
      clienteNuevo: clienteNuevo ? { ...clienteNuevo, direccion: clienteNuevo.direccion ?? '' } : undefined,
      actualizarCliente,
      direccionEntrega: state.draft.canal === 'DOMICILIO' ? (state.draft.direccionEntrega || undefined) : undefined,
      barrioEntrega: state.draft.canal === 'DOMICILIO' ? (state.draft.barrioEntrega || undefined) : undefined,
      entregaLat: state.draft.canal === 'DOMICILIO' ? (state.draft.entregaLat ?? undefined) : undefined,
      entregaLng: state.draft.canal === 'DOMICILIO' ? (state.draft.entregaLng ?? undefined) : undefined,
      // modo edición: el PUT /api/pedidos/[id] (handlePedidoSubmit bifurca en isEdit).
      ...(modoEdicion ? { isEdit: true, pedidoId: pedidoInicial!.id } : { offlineId: claveBorrador }),
    })
    if (guardado === false) {
      dispatch({
        type: 'COMMIT_ERROR',
        message: 'No se pudo confirmar el guardado. Al reintentar se usa este mismo pedido: no se duplica.',
      })
      // #925: ante un rechazo del commit (incluido 409 por cambio de precios),
      // volver a consultar las reglas del comprador. Solo se hace cuando el
      // guardado falla, no cada vez que se escribe una cantidad. Si el precio
      // cambió, el efecto de divergencia renovará también el preview.
      // Se conserva el borrador y el offlineId para no duplicar pedidos.
      if (!modoEdicion) pricingSnapshot.reload()
    } else if (guardado === true) {
      dispatch({ type: 'COMMIT_SUCCESS' })
    }
  }

  return (
    <div className="space-y-4" data-testid="pedidos-workspace">
      {/* #1216: aviso arriba del formulario, igual que el formulario clásico (#1180/#1205). */}
      {violacionesMinimo.length > 0 && (
        <div role="alert" data-testid="workspace-aviso-precio-minimo" className="flex gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
          <span aria-hidden="true">⚠️</span>
          {rechazadoPorServidor ? (
            <span>
              <strong>No se guardó:</strong>{' '}
              el servidor rechazó {violacionesMinimo.length === 1 ? '1 precio porque está' : `${violacionesMinimo.length} precios porque están`} por debajo del mínimo vigente. Corrige el precio y vuelve a guardar. Lo que escribiste sigue aquí.
            </span>
          ) : (
            <span>
              <strong>No se puede guardar:</strong>{' '}
              {violacionesMinimo.length === 1 ? '1 precio está' : `${violacionesMinimo.length} precios están`} por debajo del mínimo. Corrige el precio para guardar el pedido.
            </span>
          )}
        </div>
      )}
      {avisoSinPrecio && (
        <div role="alert" data-testid="workspace-aviso-sin-precio" className="flex gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
          <span aria-hidden="true">⚠️</span>
          <span><strong>No se puede guardar:</strong> {avisoSinPrecio.message} Lo que escribiste sigue aquí.</span>
        </div>
      )}
      {ventaEnRuta && (
        <WorkspaceVentaEnRuta
          repartidores={ventaEnRuta.repartidores}
          vendidoPorId={vendidoPorId}
          onVendidoPorChange={setVendidoPorId}
          pideFecha={pideFechaRuta}
          promesaPagoFecha={promesaPagoFecha}
          onPromesaChange={setPromesaPagoFecha}
          hoy={getTodayString()}
          disabled={state.phase === 'COMMITTING' || state.phase === 'COMMITTED'}
          mostrarErrores={intentoRegistrar}
        />
      )}

      {/* ── Zona: Contexto ── */}
      <section data-testid="workspace-contexto" className="space-y-2">
        {esNuevaDemanda ? (
          <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm" data-testid="workspace-nueva-demanda">
            <div className="font-medium text-blue-900">
              Nueva demanda{nombreNuevaDemanda ? ` de ${nombreNuevaDemanda}` : ''}
            </div>
            <div className="text-[11px] text-blue-700">
              {pedidoOrigenNumero != null && <>Pedido origen #{pedidoOrigenNumero} · </>}
              {state.draft.negocioId && titularNuevaDemanda && <>Titular: {titularNuevaDemanda} · </>}
              Cliente{state.draft.negocioId ? ', negocio' : ''} y canal ({state.draft.canal === 'DOMICILIO' ? 'Domicilio' : 'Punto'}) vienen del pedido original y no se cambian acá. Es un pedido nuevo e independiente.
            </div>
          </div>
        ) : modoEdicion && esVentaRapida ? (
          <div className="rounded-lg bg-gray-50 border px-3 py-2 text-sm text-gray-600" data-testid="workspace-venta-rapida">
            Venta rápida — sin identificar
          </div>
        ) : modoEdicion ? (
          <PedidoContextPanel
            readOnly={modoEdicion}
            ocultarInputsEntrega
            pedidoInicialId={pedidoInicial?.id}
            canal={state.draft.canal}
            clienteSeleccionado={clienteSeleccionado}
            onQuitarCliente={handleQuitarCliente}
            fiadosStatus={fiadoStatus}
            sugerenciaConsumo={patron}
            sugerenciaLoading={patronLoading}
            sugerenciaAplicada={sugerenciaAplicada}
            aplicarSugerenciaDisabled={false}
            onAplicarSugerencia={handleAplicarSugerencia}
            onVerPatronConsumo={loadPatron}
            negocioSeleccionado={state.draft.negocioId}
            onNegocioSelected={(id, data) =>
              dispatch({ type: 'SET_NEGOCIO', negocioId: id, direccion: data?.direccion, barrio: data?.barrio })
            }
            editDireccion={state.draft.direccionEntrega ?? ''}
            onEditDireccionChange={(v) =>
              dispatch({ type: 'SET_DIRECCION', direccion: v, barrio: state.draft.barrioEntrega ?? '' })
            }
            editBarrio={state.draft.barrioEntrega ?? ''}
            onEditBarrioChange={(v) =>
              dispatch({ type: 'SET_DIRECCION', direccion: state.draft.direccionEntrega ?? '', barrio: v })
            }
            soloParaEstePedido={state.draft.soloParaEstePedido ?? false}
            onSoloParaEstePedidoChange={(v) => dispatch({ type: 'SET_SOLO_PARA_ESTE_PEDIDO', value: v })}
            searchTerm={searchTerm}
            onSearchTermChange={setSearchTerm}
            clientesCargando={false}
            filteredClientes={filteredClientes}
            buscandoCliente={buscandoCliente}
            errorBusquedaCliente={errorBusquedaCliente}
            onReintentarBusqueda={reintentarBusquedaCliente}
            onSelectCliente={handleSelectCliente}
            onCrearNuevo={() => setMostrarNuevo(true)}
            mostrarNuevo={mostrarNuevo}
            onCerrarNuevo={handleCerrarNuevo}
            nuevoCliente={nuevoCliente}
            onNuevoClienteChange={handleNuevoClienteChange}
          />
        ) : (
          <WorkspaceComprador
            capturaRapida={intent === 'venta-rapida'}
            canal={state.draft.canal}
            clienteSeleccionado={clienteSeleccionado}
            negocioId={state.draft.negocioId ?? null}
            searchTerm={searchTerm}
            onSearchTermChange={setSearchTerm}
            resultados={filteredClientes}
            buscando={buscandoCliente}
            errorBusqueda={errorBusquedaCliente}
            onReintentar={reintentarBusquedaCliente}
            onSeleccionar={handleSeleccionarComprador}
            onQuitar={intent === 'venta-rapida' ? handleVolverASinIdentificar : handleQuitarCliente}
            fiadosStatus={fiadoStatus}
            patron={patron}
            patronLoading={patronLoading}
            patronAplicado={sugerenciaAplicada}
            onAplicarPatron={handleAplicarSugerencia}
            onVerPatron={loadPatron}
            onCrearNuevo={() => setMostrarNuevo(true)}
            mostrarNuevo={mostrarNuevo}
            onCerrarNuevo={intent === 'venta-rapida' ? handleVolverASinIdentificar : handleCerrarNuevo}
            nuevoCliente={nuevoCliente}
            onNuevoClienteChange={handleNuevoClienteChange}
          />
        )}
        {/* canal: inmutable en edición (el PUT no lo cambia); en nueva-demanda
            viene del pedido origen y ya se muestra en el banner. */}
        {modoEdicion ? (
          <p className="text-xs text-gray-400" data-testid="workspace-canal-fijo">
            {state.draft.canal === 'DOMICILIO' ? '🚚 Domicilio' : '🏪 Punto'} · el canal no se cambia al editar; si fue un error de registro o cambió la entrega, pida la corrección formal a un administrador
          </p>
        ) : esNuevaDemanda || ventaEnRuta ? null : (
          <div className="flex gap-2">
            {(['DOMICILIO', 'PUNTO'] as const).map((ch) => (
              <button
                key={ch}
                type="button"
                data-testid={`workspace-canal-${ch}`}
                onClick={() => { dispatch({ type: 'SET_CANAL', canal: ch }); setProgramacionError(null) }}
                className={`rounded-lg border px-3 py-1.5 text-xs ${state.draft.canal === ch ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-gray-200'}`}
              >
                {ch === 'DOMICILIO' ? '🚚 Domicilio' : '🏪 Punto'}
              </button>
            ))}
          </div>
        )}
      </section>

      {/* ── Zona: Entrega (adaptativa por suficiencia — F-ENTREGA-i) ── */}
      {(!esVentaRapida || state.draft.canal === 'DOMICILIO') && (
        <WorkspaceEntrega
          key={state.destinoRevision}
          entrega={state.preview?.entrega}
          entregaAnterior={!state.preview && !state.error ? state.entregaVisual : undefined}
          canal={state.draft.canal}
          direccionEntrega={state.draft.direccionEntrega ?? ''}
          barrioEntrega={state.draft.barrioEntrega ?? ''}
          onDireccionChange={(v) => dispatch({ type: 'SET_DIRECCION', direccion: v, barrio: state.draft.barrioEntrega ?? '' })}
          onBarrioChange={(v) => dispatch({ type: 'SET_DIRECCION', direccion: state.draft.direccionEntrega ?? '', barrio: v })}
          entregaLat={state.draft.entregaLat ?? null}
          entregaLng={state.draft.entregaLng ?? null}
          onUbicacionChange={(lat, lng) => dispatch({ type: 'SET_UBICACION', lat, lng, destinoRevision: state.destinoRevision })}
          previewPending={state.previewPending}
          ventaRapida={esVentaRapida}
          opcional={Boolean(ventaEnRuta)}
          onQuitarDestino={() => {
            dispatch({ type: 'SET_DIRECCION', direccion: '', barrio: '' })
            dispatch({ type: 'SET_UBICACION', lat: null, lng: null })
          }}
          guardada={destinoGuardado ? { texto: destinoGuardado.texto, origen: destinoGuardado.origen } : null}
          destinoPropio={Boolean(destinoGuardado) && destinoPropio}
          puedeGuardarEnCliente={Boolean(destinoGuardado) && destinoGuardado?.origen === 'cliente' && textoDestinoCambiado}
          guardarEnCliente={state.draft.guardarDireccionEnCliente ?? false}
          onGuardarEnClienteChange={(v) => dispatch({ type: 'SET_GUARDAR_DIRECCION_EN_CLIENTE', value: v })}
          onVolverAGuardada={handleVolverAGuardada}
        />
      )}

      {ofreceGuardarUbicacion && puntoPedido && (
        <WorkspaceGuardarUbicacion
          nueva={puntoPedido}
          nombreTienda={nombreTiendaUbic}
          ubicacion={ubicacionDestino}
          guardar={ubicEleccion.guardar}
          onGuardarChange={(v) => setUbicGuardar({ key: ubicDestinoKey, guardar: v, reemplazar: null })}
          reemplazar={ubicEleccion.reemplazar}
          onReemplazarChange={(v) => setUbicGuardar({ key: ubicDestinoKey, guardar: true, reemplazar: v })}
          disabled={state.phase === 'COMMITTING' || state.phase === 'COMMITTED'}
        />
      )}

      {/* ── Zona: Operación ── */}
      <section data-testid="workspace-operacion" className="space-y-2">
        {/* "Repetir" (blueprint §3) — solo al crear, con cliente real y sin items aún */}
        {!modoEdicion && !esVentaRapida && clienteSeleccionado && !hasDraftItems && (
          <PedidoProposal
            propuestas={propuesta.propuestas}
            loading={propuesta.loading}
            cargado={propuesta.cargado}
            onPedir={() => state.draft.clienteId && propuesta.load(state.draft.clienteId)}
            onUsar={handleUsarPropuesta}
            onDescartar={propuesta.clear}
          />
        )}
        <PedidoItemEditor
          testIdPrefix="workspace"
          items={editorItems}
          puedeAutorizarRegalos={puedeAutorizarRegalos}
          puedeModificarPrecios={puedeModificarPrecios}
          canal={state.draft.canal}
          alertasPrecioMinimo={alertasPrecioMinimo}
          notasPrecioMinimo={notasPrecioMinimo}
          onCantidadRegaloChange={(prodId, value) => dispatch({ type: 'SET_ITEM_REGALO',
            producto: PRODUCTO_INFO[prodId].codigo as ProductoCodigo, cantidad: Number(value),
          })}
          preciosLoading={!pricingSnapshot.data && !calc && (pricingSnapshot.loading || pricingLoading)}
          onIncrement={(prodId) => setCantidad(prodId, cantOf(PRODUCTO_INFO[prodId].codigo as ProductoCodigo) + 1)}
          onDecrement={(prodId) => setCantidad(prodId, cantOf(PRODUCTO_INFO[prodId].codigo as ProductoCodigo) - 1)}
          onCantidadChange={(prodId, value) => {
            const n = parseInt(value, 10)
            setCantidad(prodId, Number.isNaN(n) ? 0 : n)
          }}
          onPrecioManualChange={(codigo, valor) =>
            dispatch({
              type: 'SET_ITEM_PRECIO_MANUAL',
              producto: codigo as ProductoCodigo,
              precioManual: valor > 0 ? valor : undefined,
            })
          }
          onConfirmarPrecioBajo={(codigo) => dispatch({ type: 'CONFIRMAR_PRECIO_BAJO', producto: codigo as ProductoCodigo })}
        />
        {state.draft.canal === 'DOMICILIO' && cantOf('BOTELLON') > 0 && (
          <RecogerBotellonCasilla
            marcada={state.draft.recogerBotellon === true}
            precioLinea={preciosLocales?.find((i) => i.producto === 'BOTELLON')?.precio
              ?? calc?.items.find((i) => i.producto === 'BOTELLON')?.precioUnitario ?? null}
            precioConfigurado={pricingSnapshot.data
              ? (pricingSnapshot.data.pricing.productosByCode.BOTELLON?.precioRecogidaDomicilio ?? null)
              : undefined}
            onChange={(recoger) => dispatch({ type: 'SET_RECOGER_BOTELLON', recoger })}
          />
        )}
      </section>

      {/* ── Zona: Cálculo (del backend) ── */}
      <section data-testid="workspace-calculo">
        <PedidoPricingSummary
          lineas={pricingLineas}
          total={totalLocal ?? calc?.total ?? totalReferencia ?? (pricingLineas.length === 0 ? 0 : null)}
          // #1082: mientras el servidor recalcula se usa lo aplicado en el borrador, para que
          // las filas «Pagado»/«Saldo» no aparezcan y desaparezcan en cada edición.
          totalPagado={cifrasNuevo.totalPagado ?? pagadoBorrador}
          saldoPendiente={cifrasNuevo.saldoPendiente ?? Math.max(0, (totalLocal ?? totalReferencia ?? 0) - pagadoBorrador)}
        />
        {/* Franja de estado con alto fijo (#1082): «Calculando…» no empuja el formulario. */}
        <div className="mt-1 h-4" aria-live="polite">
          {state.previewPending && <p className="text-xs text-gray-400" data-testid="workspace-preview-pending">Calculando…</p>}
        </div>
        {/* #1216 (E8): el rechazo por precio mínimo ya se explica en el aviso de arriba. */}
        {state.error && !rechazadoPorServidor && (
          <p className="mt-1 text-xs text-amber-700" data-testid="workspace-error">{state.error.message}</p>
        )}
      </section>

      {/* ── Zona: Dinero (P0 — HUB_REVISION_INTEGRAL). En edición el PUT
          conserva los pagos existentes; el cobro posterior va por pagar-fiado. ── */}
      {!modoEdicion && (
        <WorkspaceDinero
          total={totalLocal ?? calc?.total ?? totalEstimado}
          totalEstimado={!calc && (totalLocal !== null || totalEstimado != null)}
          saldoProyectado={calc?.saldoProyectado ?? null}
          pagos={state.draft.pagos}
          pagoCompleto={state.draft.pagoCompleto ?? null}
          esAnonima={state.draft.clienteId === 'CONSUMIDOR_FINAL' && !state.draft.clienteNuevo}
          disabled={state.phase === 'COMMITTING' || state.phase === 'COMMITTED'}
          onPagarCompleto={(metodo) => dispatch({ type: 'PAGAR_COMPLETO', metodo, total: totalLocal ?? totalEstimado ?? undefined })}
          onSetPagos={(pagos) => dispatch({ type: 'SET_PAGOS', pagos })}
          recibido={recibidoEfectivo}
          onRecibidoChange={setRecibidoEfectivo}
          saldoTrasReparto={repartoFiados ? repartoFiados.saldoPedido : undefined}
        >
          {conflictoReparto && repartoFiados && (
            <CobroFiadosConflicto clienteNombre={nombreClienteReparto}
              onVer={() => { setConflictoReparto(false); repartoRef.current?.scrollIntoView({ block: 'center' }) }} />
          )}
          {repartoFiados && (
            <div ref={repartoRef}>
              <CobroFiadosReparto reparto={repartoFiados} clienteNombre={repartoFiados.grupoNombre || nombreClienteReparto}
                entregaDespues={entregaDespuesReparto} repartidorNombre={repartidorReparto} />
            </div>
          )}
        </WorkspaceDinero>
      )}

      {entregaPosterior && (
        <WorkspaceEntregaMomento
          entregarDespues={entregarDespues}
          onChange={(despues) => { dispatch({ type: 'SET_ENTREGADO', entregado: !despues }); setProgramacionError(null) }}
          tieneComprador={tieneComprador}
          pagadoCompleto={pagadoCompleto}
          disabled={state.phase === 'COMMITTING' || state.phase === 'COMMITTED'}
        />
      )}

      {programable && (
        <ProgramarEntrega
          fecha={state.draft.programacionFecha ?? ''}
          hora={state.draft.programacionHora ?? ''}
          onFecha={(fecha) => { dispatch({ type: 'SET_PROGRAMACION', fecha, hora: state.draft.programacionHora ?? '' }); setProgramacionError(null) }}
          onHora={(hora) => { dispatch({ type: 'SET_PROGRAMACION', fecha: state.draft.programacionFecha ?? '', hora }); setProgramacionError(null) }}
          error={programacionError}
          hoyBogota={todayStringBogota()}
          disabled={state.phase === 'COMMITTING' || state.phase === 'COMMITTED'}
        />
      )}

      {intent !== 'venta-rapida' && (
        <WorkspaceObservaciones
          value={state.draft.obs ?? ''}
          onChange={(obs) => dispatch({ type: 'SET_OBS', obs })}
          disabled={state.phase === 'COMMITTING' || state.phase === 'COMMITTED'}
        />
      )}

      {sinConexion && (
        <p role="status" data-testid="workspace-offline-aviso" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Sin conexión: el pedido se guarda en este equipo y se envía solo al reconectar. El total, los precios especiales y los límites de crédito se confirman al sincronizar.
          {tieneComprador && state.draft.pagos.some((p) => p.monto > 0) && (
            <> Si el cliente debe otros pedidos, el reparto entre los fiados lo hace el servidor al sincronizar; el aviso final dirá a qué pedidos fue.</>
          )}
        </p>
      )}

      {/* ── Zona: Límite de crédito (P0-3, maqueta 1) — solo al crear, con cliente real ── */}
      {!modoEdicion && (
        <PedidoCreditoPanel
          credito={state.preview?.credito}
          conReparto={Boolean(repartoFiados)}
          excepcionAplicada={Boolean(state.preview?.excepcionAplicada)}
          excepcionNoAplica={state.preview?.excepcionNoAplica}
          vista={excepcionCredito.excepcion}
          solicitando={excepcionCredito.solicitando}
          error={excepcionCredito.error}
          total={calc?.total ?? 0}
          onSolicitar={(motivo, nota) => void excepcionCredito.solicitar({
            motivo, nota, total: calc?.total ?? 0, totalPagado: calc?.totalPagado ?? 0,
          })}
          onReiniciar={() => {
            excepcionCredito.reiniciar()
            dispatch({ type: 'SET_EXCEPCION', excepcionId: undefined })
          }}
          onCobrarAhora={() => document.querySelector('[data-testid="workspace-dinero"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
        />
      )}

      {/* ── Zona: Señales de riesgo (blueprint §5.3) ── */}
      <PedidoRiskSignals
        // el panel de crédito ya explica el límite; no se repite el aviso rojo
        warnings={(riesgoMostrado?.warnings ?? []).filter((w) => !(w.code === 'FIADO_SOBRE_LIMITE' && state.preview?.credito) && w.code !== 'VENTA_POSIBLE_DUPLICADA')}
        riskSignals={riesgoMostrado?.riskSignals ?? []}
        // #1082: mientras se recalcula se conserva lo último (atenuado) en vez de quitarlo y ponerlo.
        estado={state.preview ? 'vigente' : (state.error ? 'sin-confirmar' : 'actualizando')}
      />

      {ventaRepetida && (
        <PedidoVentaRepetida
          aviso={ventaRepetida}
          confirmada={otraVentaConfirmada}
          onConfirmadaChange={(v) => setOtraVentaDe(v ? ventaRepetida.id : null)}
          disabled={state.phase === 'COMMITTING' || state.phase === 'COMMITTED'}
        />
      )}

      {/* ── Zona: Revisión (acción sensible, ALS §10) ── */}
      {state.phase === 'REVIEW_REQUIRED' && state.preview && (
        <PedidoReview
          preview={state.preview}
          motivo={reviewMotivo}
          onMotivoChange={setReviewMotivo}
          onConfirm={handleConfirmReview}
          onVolver={() => { setReviewMotivo(''); dispatch({ type: 'RETURN_TO_DRAFTING' }) }}
        />
      )}

      {/* ── Zona: Commit (adaptativo) ── */}
      <PedidoCommitBar
        phase={state.phase}
        total={totalLocal ?? calc?.total ?? null}
        previewPending={state.previewPending}
        canCommit={commitEnabled}
        blockedReason={blockedReason}
        avisoMinimo={avisoMinimoBoton}
        modoEdicion={modoEdicion}
        sinConexion={sinConexion}
        etiquetaCrear={entregarDespues ? (pagadoCompleto ? 'Registrar venta pagada' : 'Registrar venta') : undefined}
        cobrado={cobrado}
        onCommit={handleCommit}
        onCancel={onCancel}
      />
    </div>
  )
}

/** #1243: «entrega mañana», «entrega 18 dic» o «por entregar» para el pedido nuevo que aún no se entrega. */
function textoEntregaDespues(fecha: string | null, hoy: string): string {
  if (!fecha) return 'por entregar'
  const manana = new Date(`${hoy}T12:00:00-05:00`)
  manana.setUTCDate(manana.getUTCDate() + 1)
  if (fecha === manana.toISOString().slice(0, 10)) return 'entrega mañana'
  if (fecha === hoy) return 'entrega hoy'
  return `entrega ${fechaCortaFiado(`${fecha}T12:00:00-05:00`)}`
}
