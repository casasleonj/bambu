'use client'

import { importeLineaEditable } from '@/lib/precio-formato'
import { cantidadesRegaloValidas } from '@/shared/domain/cantidades-regalo'


import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { generateUUID } from '@/lib/uuid'
import { toast } from 'sonner'
import { DEFAULT_PRICES, PRODUCTO_INFO, getProductosForCanal } from '@/lib/prices'
import { METODOS_PAGO, METODO_PAGO_ICONS } from '@/lib/metodos-pago'
import { useClienteSearch } from '@/hooks/use-cliente-search'
import type { NegocioPreseleccionado } from '@/lib/cliente-coincidencia'
import { resolveActualizarCliente } from './resolve-actualizar-cliente'
import { PedidoPricingSummary } from './pedido-pricing-summary'
import { PedidoContextPanel } from './pedido-context-panel'
import { PedidoItemEditor, type NotaPrecioMinimo } from './pedido-item-editor'
import { ProgramarEntrega } from './programar-entrega'
import { resolverProgramacion } from '@/lib/programar-entrega'
import { todayStringBogota } from '@/lib/dates'
import { usePriceSync } from '@/hooks/use-price-sync'
import { Money, calcularSaldo } from '@/shared/domain'
import type { FiadoStatus } from '@/modules/pedidos/domain/types'
import type { Cliente, Tier } from './types'
import { fetchClienteDetailFresh } from '@/lib/cliente-detail-cache'
import { tramosDelCanal } from '@/lib/precios-rangos'
import { guardadasPorProducto, precioGuardadoVigente, type LineaGuardada } from '@/lib/pedido-edicion-items'
import type { VioladorPrecioMinimo } from '@/modules/pedidos/domain/services/precio-minimo.service'
import { mensajePrecioNoResuelto } from '@/modules/pedidos/domain/services/precio-no-resuelto.service'
import { lineasSinPrecioFormulario } from './precio-no-resuelto-formulario'
import {
  evaluarPrecioMinimoFormulario,
  textoLineaBloqueada,
  textoLineaHistorica,
  TEXTO_LINEA_AUTORIZADA,
  type LineaFormularioPrecio,
  type LineaInicialPrecio,
} from './precio-minimo-formulario'

// ==================== TYPES ====================

export interface PedidoInicialCliente {
  id: string
  nombre: string
  telefono: string
  direccion?: string | null
  barrio?: string | null
}

export interface PedidoInicialItem {
  producto: string
  cantidad: number
  cantidadRegalo?: number
  precioManual?: number
  /** #1252: precio unitario y origen que la línea tiene guardados (solo al editar). */
  precio?: number
  precioOrigen?: string
}

export interface PatronConsumo {
  frecuenciaSugerida: { dias: number; label: string } | null
  productosSugeridos: Array<{ codigo: string; nombre: string; frecuencia: number; cantidadPromedio: number }>
}

export interface PedidoInicial {
  id: string
  canal: 'PUNTO' | 'DOMICILIO'
  cliente?: PedidoInicialCliente | null
  negocioId?: string | null
  /** Dirección/barrio del NEGOCIO (no del cliente) cuando negocioId está seteado —
   * necesarios para que el selector no muestre la dirección del cliente al abrir
   * un pedido a negocio para editar. */
  negocioDireccion?: string | null
  negocioBarrio?: string | null
  /** Ubicación propia ya guardada en el pedido (para editarla). */
  entregaLat?: number | null
  entregaLng?: number | null
  items: PedidoInicialItem[]
  obs?: string | null
  // Patrón de consumo del cliente (frecuencia/productos habituales, calculado
  // server-side en GET /api/clientes/[id]). Vive en PedidoInicial, no en
  // PedidoInicialCliente: `clienteSeleccionado` se castea a `Cliente` de
  // ./types (línea ~272) y ese tipo no debe cargar estos campos transitorios.
  frecuenciaSugerida?: { dias: number; label: string } | null
  productosSugeridos?: Array<{ codigo: string; nombre: string; frecuencia: number; cantidadPromedio: number }>
}

export interface PedidoFormUnifiedProps {
  puedeAutorizarRegalos?: boolean
  /** #1057: ¿puede poner precios a mano? (se lee de la base; el servidor lo vuelve a exigir). */
  puedeModificarPrecios?: boolean
  puedeAutorizarPrecioBajoMinimo?: boolean
  contexto: 'PUNTO' | 'DOMICILIO'
  clientes: Cliente[]
  onSubmit: (data: PedidoUnifiedData) => void | Promise<boolean>
  onClose?: () => void
  pedidoInicial?: PedidoInicial
  /**
   * #1205 (E8): el servidor rechazó el último guardado por precio bajo el mínimo. El formulario
   * sigue abierto con lo escrito y muestra el mínimo que devolvió el servidor.
   */
  rechazoServidorMinimo?: VioladorPrecioMinimo[]
}

export interface PedidoUnifiedData {
  clienteId?: string
  negocioId?: string
  canal: 'PUNTO' | 'DOMICILIO'
  items: Array<{ producto: string; cantidad: number; precioManual?: number; cantidadRegalo?: number }>
  preciosManuales: Record<string, number>
  /** #925: precio visible que el backend debe conciliar antes de crear. */
  precioEsperado?: number
  /** Las líneas visibles se verifican además del total, sin cambiar la UI. */
  preciosEsperados?: Array<{ producto: string; precio: number; origen: string }>
  pagos: Array<{ metodo: string; monto: number }>
  obs?: string
  /** #836 F2b: programación opcional al crear (ISO del día prometido y HH:MM acordada). */
  fechaEntrega?: string
  entregaNoAntesDe?: string
  clienteNuevo?: { nombre: string; apellido?: string; telefono: string; direccion: string; barrio?: string; fuente?: string }
  actualizarCliente?: { direccion: string; barrio: string }
  /**
   * Snapshot de dirección puntual del pedido — se envía siempre que el
   * canal sea DOMICILIO (independientemente del checkbox "solo para este
   * pedido"). El servidor decide si difiere de la dirección resuelta en
   * vivo (negocio gana, fallback cliente) y solo entonces la persiste
   * como override propio del pedido (Pedido.direccionEntrega/barrioEntrega).
   */
  direccionEntrega?: string
  barrioEntrega?: string
  entregaLat?: number | null
  entregaLng?: number | null
  /**
   * G6/ventaRapida→origen (decisión PO 2026-09-06): `origen` responde CÓMO
   * se originó la operación, independiente de `canal` (cómo se entrega).
   * `VENTA_RAPIDA` = ausencia de cliente real (CONSUMIDOR_FINAL), no
   * "canal === PUNTO" — antes se derivaba de canal, lo que clasificaba mal
   * un pedido normal de un cliente real recogido en mostrador. Ver el
   * cálculo en `handleSubmit`.
   */
  origen: 'PEDIDO' | 'VENTA_RAPIDA'
  /**
   * ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001: solo para venta rápida. `false` =
   * "entregar después" (el cliente paga ahora y retira/recibe luego) → el
   * pedido queda PENDIENTE + ANTICIPADO. `undefined` = comportamiento
   * histórico (venta rápida entrega en el acto). Gated por
   * `NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR` en la UI y en el route.
   */
  entregado?: boolean
  isEdit?: boolean
  pedidoId?: string
  /** #353: recoger el botellón donde el cliente (solo domicilio con botellón; lo marca la oficina). */
  recogerBotellon?: boolean
  /** G11.B — "nueva demanda": este Pedido nace de una operación existente. */
  pedidoOrigenId?: string
  /** Clave de idempotencia del borrador (creación). Ver `use-crear-pedido`. */
  offlineId?: string
  /** P0-3 (#357): excepción de crédito autorizada que se consume al crear. */
  excepcionId?: string
  /** TEMPORAL-SIN-EMBARQUE(#535): repartidor que vendió en la calle (solo «venta en ruta»). */
  vendidoPorId?: string
  /** Fecha (YYYY-MM-DD) hasta la que promete pagar el cliente real que queda debiendo. */
  promesaPagoFecha?: string
  /** #408: el usuario confirmó que esta venta es distinta de la que el aviso de venta repetida mostró. */
  ventaRepetidaConfirmada?: boolean
  /** #426: guardar también la ubicación del pedido en la tienda/cliente. `reemplazar` solo si ya había otra y se eligió cambiarla. */
  guardarUbicacion?: { reemplazar?: boolean }
}

// ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001: el toggle "entregar después" de la
// venta rápida solo aparece con este flag. Con el flag OFF la UI no cambia.
const VENTA_RUTA_ENTREGA_POSTERIOR_ON =
  process.env.NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR === 'true'

// `productosSugeridos[].codigo` (de GET /api/clientes/[id]) usa los nombres
// de columna legacy de Pedido, no el ProductCode canónico de PRODUCTO_INFO.
// BOTELLON tiene dos columnas legacy (Fab/Dom) que mapean al mismo ProductCode.
const LEGACY_CODIGO_TO_PRODUCT_CODE: Record<string, string> = {
  cPacaAguaPed: 'PACA_AGUA',
  cPacaHieloPed: 'PACA_HIELO',
  cBotellonFabPed: 'BOTELLON',
  cBotellonDomPed: 'BOTELLON',
  cBolsaAguaPed: 'BOLSA_AGUA',
  cBolsaHieloPed: 'BOLSA_HIELO',
}

function mapLegacyCodigoToProdId(legacyCodigo: string): string | undefined {
  const productCode = LEGACY_CODIGO_TO_PRODUCT_CODE[legacyCodigo]
  if (!productCode) return undefined
  return Object.keys(PRODUCTO_INFO).find(k => PRODUCTO_INFO[k].codigo === productCode)
}

// ==================== COMPONENTE ====================

export function PedidoFormUnified({ contexto, clientes, puedeAutorizarRegalos = false, puedeModificarPrecios = false, puedeAutorizarPrecioBajoMinimo = false, onSubmit, pedidoInicial, rechazoServidorMinimo }: PedidoFormUnifiedProps) {
  const [canal, setCanal] = useState<'PUNTO' | 'DOMICILIO'>(contexto)
  const [cantidades, setCantidades] = useState<Record<string, number>>({})
  const [regalos, setRegalos] = useState<Record<string, number>>({})
  const [searchTerm, setSearchTerm] = useState('')
  const [clienteSeleccionado, setClienteSeleccionado] = useState<Cliente | null>(null)
  const [negocioSeleccionado, setNegocioSeleccionado] = useState<string | null>(null)
  const [negocioData, setNegocioData] = useState<{ direccion: string | null; barrio: string | null } | null>(null)
  const [mostrarNuevo, setMostrarNuevo] = useState(false)
  const [nuevoCliente, setNuevoCliente] = useState({ nombre: '', apellido: '', telefono: '', direccion: '', barrio: '', fuente: '' })
  const [pagos, setPagos] = useState<{ metodo: string; monto: number }[]>([])
  const [modoPagoActivo, setModoPagoActivo] = useState<string | null>(null)
  const [montoInput, setMontoInput] = useState('')
  const [submitting, setSubmitting] = useState(false)
  // Clave de idempotencia del borrador (plan de integridad v1.2 §5.B): se reusa
  // si el usuario vuelve a enviar este mismo formulario tras un error.
  const [claveBorrador] = useState(generateUUID)
  const [preciosResueltos, setPreciosResueltos] = useState<Record<string, number>>({})
  const [preciosOrigen, setPreciosOrigen] = useState<Record<string, string>>({})
  const [tablaPrecios, setTablaPrecios] = useState<Record<string, Tier[]>>({})
  const [preciosManuales, setPreciosManuales] = useState<Record<string, number>>({})
  const [preciosLoading, setPreciosLoading] = useState(false)
  const [observaciones, setObservaciones] = useState('')
  const [editDireccion, setEditDireccion] = useState('')
  const [editBarrio, setEditBarrio] = useState('')
  const [entregaLat, setEntregaLat] = useState<number | null>(pedidoInicial?.entregaLat ?? null)
  const [entregaLng, setEntregaLng] = useState<number | null>(pedidoInicial?.entregaLng ?? null)
  // Default false preserva el comportamiento actual: toda edición de la
  // dirección del domicilio principal se guarda. Marcarlo es el opt-out
  // explícito para "solo por esta vez, no toques el dato guardado".
  const [soloParaEstePedido, setSoloParaEstePedido] = useState(false)
  // ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001: toggle "entregar después" para venta
  // rápida. Solo visible con el flag activo; default = entregar en el acto.
  const [entregarDespues, setEntregarDespues] = useState(false)
  // #836 F2b: programación opcional (fecha y/u hora acordada). Vacío = comportamiento de siempre.
  const [progFecha, setProgFecha] = useState('')
  const [progHora, setProgHora] = useState('')
  const [progError, setProgError] = useState<string | null>(null)
  const resolverTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [productosConfig, setProductosConfig] = useState<Array<{ codigo: string; aplicaDomicilio: boolean; sobreCostoDomicilio: number }>>([])
  const [fiadosStatus, setFiadosStatus] = useState<FiadoStatus | null>(null)
  const [precioBajoConfirmado, setPrecioBajoConfirmado] = useState<Record<string, boolean>>({})
  // Patrón de consumo (guía): banner de solo lectura + botón opt-in para
  // aplicar cantidades sugeridas. Nunca se auto-aplica — este es un ERP con
  // dinero y despachos reales; pre-llenar cantidades sin acción explícita
  // del operador puede terminar en un pedido/cobro que el cliente no pidió.
  const [sugerenciaConsumo, setSugerenciaConsumo] = useState<PatronConsumo | null>(null)
  const [sugerenciaLoading, setSugerenciaLoading] = useState(false)
  const [sugerenciaAplicada, setSugerenciaAplicada] = useState(false)
  const cantidadesRef = useRef(cantidades)
  const canalRef = useRef(canal)
  const clienteIdRef = useRef<string | null>(null)

  useEffect(() => { cantidadesRef.current = cantidades }, [cantidades])
  useEffect(() => { canalRef.current = canal }, [canal])

  const productosActuales = useMemo(
    () => getProductosForCanal(canal, productosConfig),
    [canal, productosConfig]
  )

  useEffect(() => {
    fetch(`/api/productos/configs`)
      .then(r => r.json())
      .then(d => { if (d.success && d.productos) setProductosConfig(d.productos) })
      .catch(() => {})
  }, [])

  useEffect(() => {
    fetch(`/api/precios/tabla`)
      .then(r => r.json())
      .then(d => { if (d.tabla) setTablaPrecios(d.tabla) })
      .catch(() => {})
  }, [])

  const resolverSeqRef = useRef(0)

  // Nota sobre clienteSeleccionado?.id en las deps de resolverPrecios/
  // handlePriceRefresh/resolverPreciosCliente y en el efecto de sync de
  // editDireccion/editBarrio más abajo: clienteSeleccionado es state local,
  // pero la revalidación silenciosa de contacto (más abajo, "Revalidación
  // silenciosa de campos de despacho") reemplaza el objeto completo vía
  // setClienteSeleccionado(prev => ({...prev, telefono, direccion, barrio}))
  // preservando el mismo `.id` -- a propósito, para NO disparar estos
  // callbacks/efectos en cada revalidación de background (evitaría un
  // fetch redundante a /api/precios/resolver). React Compiler infiere que
  // debería depender del objeto completo porque en otras partes del
  // componente sí se lee clienteSeleccionado.direccion/.barrio, pero ese
  // sync ya se hace explícitamente aparte (setEditDireccion/setEditBarrio
  // en la revalidación silenciosa) -- seguir la sugerencia del compiler acá
  // reintroduciría el fetch redundante que este narrowing evita.
  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- ver nota arriba
  const resolverPrecios = useCallback(async (prods: Record<string, number>, canalVal: 'PUNTO' | 'DOMICILIO', clienteId?: string, negocioId?: string | null) => {
    const items = productosActuales
      .filter(id => (prods[id] || 0) > 0)
      .map(id => ({ codigo: PRODUCTO_INFO[id].codigo, cantidad: prods[id] || 0 }))

    if (items.length === 0) {
      // Invalida cualquier fetch anterior todavía en vuelo para que su
      // respuesta tardía no pise este estado vacío con precios stale.
      resolverSeqRef.current++
      setPreciosResueltos({})
      setPreciosOrigen({})
      setPreciosLoading(false)
      return
    }
    setPreciosLoading(true)
    const seq = ++resolverSeqRef.current
    try {
      const res = await fetch('/api/precios/resolver', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items,
          canal: canalVal,
          clienteId: clienteId || clienteSeleccionado?.id,
          negocioId: negocioId ?? negocioSeleccionado ?? undefined,
        }),
      })
      if (res.ok) {
        const data = await res.json()
        if (data.precios && resolverSeqRef.current === seq) {
          const nuevosPrecios: Record<string, number> = {}
          const nuevosOrigen: Record<string, string> = {}
          for (const [codigo, info] of Object.entries(data.precios)) {
            nuevosPrecios[codigo] = (info as { precio: number }).precio
            nuevosOrigen[codigo] = (info as { origen?: string }).origen || 'base'
          }
          setPreciosResueltos(nuevosPrecios)
          setPreciosOrigen(nuevosOrigen)
        }
      }
    } catch (error) {
      console.error('Error resolviendo precios:', error)
    } finally {
      if (resolverSeqRef.current === seq) {
        setPreciosLoading(false)
      }
    }
  }, [productosActuales, clienteSeleccionado?.id, negocioSeleccionado])

  // Price sync: detectar cambios de precios via polling
  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- ver nota arriba de resolverPrecios
  const handlePriceRefresh = useCallback(async () => {
    try {
      const res = await fetch('/api/precios/tabla')
      const data = await res.json()
      if (data.tabla) {
        setTablaPrecios(data.tabla)
        // Re-resolver precios si hay cantidades cargadas
        if (Object.values(cantidadesRef.current).some(c => c > 0)) {
          resolverPrecios(cantidadesRef.current, canalRef.current, clienteSeleccionado?.id, negocioSeleccionado)
        }
      }
    } catch (error) {
      console.error('Error refreshing prices:', error)
    }
  }, [resolverPrecios, clienteSeleccionado?.id, negocioSeleccionado])

  const { stale: preciosStale, refresh: refreshPrecios } = usePriceSync(handlePriceRefresh)

  // FIX B9: resolver precios para todos los productos visibles (cantidad 1)
  // inmediatamente al seleccionar un cliente o cambiar de canal. Esto garantiza
  // que se muestre el precio especial desde el primer render,
  // sin esperar a que el usuario modifique la cantidad.
  // En edición usamos las cantidades actuales del pedido para no perder
  // la resolución por volumen que ya tenía.
  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- ver nota arriba de resolverPrecios
  const resolverPreciosCliente = useCallback(() => {
    if (productosConfig.length === 0) return
    if (!clienteSeleccionado?.id) {
      setPreciosResueltos({})
      setPreciosOrigen({})
      return
    }
    const allProducts: Record<string, number> = {}
    const isEdit = Boolean(pedidoInicial?.id)
    for (const id of productosActuales) {
      const actual = cantidadesRef.current[id] || 0
      allProducts[id] = isEdit && actual > 0 ? actual : 1
    }
    resolverPrecios(allProducts, canalRef.current, clienteSeleccionado.id, negocioSeleccionado)
  }, [productosConfig, clienteSeleccionado?.id, productosActuales, resolverPrecios, pedidoInicial?.id, negocioSeleccionado])

  useEffect(() => {
    // Resuelve precios reales via API — side effect de red, no derivable
    // durante el render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    resolverPreciosCliente()
  }, [resolverPreciosCliente])

  // Sync direccion/barrio when negocio selection changes.
  // Use clienteSeleccionado?.id to avoid re-running when the parent
  // passes a fresh object reference on every render -- ver nota arriba de
  // resolverPrecios: la revalidación silenciosa de contacto reemplaza el
  // objeto preservando el `.id` a propósito, y ya sincroniza
  // editDireccion/editBarrio directamente en ese mismo flujo (líneas
  // 363-364 más abajo), así que este efecto no necesita re-ejecutarse ahí.
  useEffect(() => {
    if (!clienteSeleccionado) return
    /* eslint-disable react-hooks/set-state-in-effect -- ver nota arriba:
       keyed deliberadamente en clienteSeleccionado?.id, no en el objeto
       completo, para no re-ejecutar en cambios de referencia sin cambio
       de contenido real. */
    if (negocioData) {
      // Use negocio's address if it has one, otherwise fall back to client's
      setEditDireccion(negocioData.direccion || clienteSeleccionado.direccion || '')
      setEditBarrio(negocioData.barrio || clienteSeleccionado.barrio || '')
    } else {
      // No negocio selected — use client's address
      setEditDireccion(clienteSeleccionado.direccion || '')
      setEditBarrio(clienteSeleccionado.barrio || '')
    }
    /* eslint-enable react-hooks/set-state-in-effect */
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ver nota arriba
  }, [negocioData, clienteSeleccionado?.id])

  useEffect(() => {
    if (!clienteSeleccionado?.id) {
      // Parte del mismo efecto de fetch abortable (fiado-status) que
      // sigue abajo — no aislable de forma segura al render.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFiadosStatus(null)
      return
    }

    const capturedId = clienteSeleccionado.id
    const controller = new AbortController()
    clienteIdRef.current = capturedId

    fetch(`/api/clientes/${capturedId}/fiado-status`, {
      signal: controller.signal,
      cache: 'no-store',
    })
      .then(r => r.json())
      .then(d => {
        if (controller.signal.aborted) return
        if (clienteIdRef.current !== capturedId) return
        if (d?.success && d.status) {
          setFiadosStatus(d.status)
        } else {
          setFiadosStatus(null)
        }
      })
      .catch(err => {
        if (err?.name === 'AbortError') return
        setFiadosStatus(null)
      })

    return () => controller.abort()
  }, [clienteSeleccionado?.id])

  useEffect(() => {
    if (!pedidoInicial) return
    /* eslint-disable react-hooks/set-state-in-effect */
    setCanal(pedidoInicial.canal)
    setObservaciones(pedidoInicial.obs || '')
    setSoloParaEstePedido(false)
    if (pedidoInicial.cliente) {
      setClienteSeleccionado(pedidoInicial.cliente as Cliente)
    }
    /* eslint-enable react-hooks/set-state-in-effect */
    // Puebla el form desde pedidoInicial (keyed en .id, ver revalidación
    // con red más abajo en este mismo efecto).
    // Revalidación silenciosa de campos de despacho para pedido NUEVO con
    // cliente pre-seleccionado (deep-link ?new=1&clienteId=... desde
    // /clientes). El cliente pudo venir de un caché de hasta 60s
    // (cliente-detail-cache.ts) — dirección/barrio/teléfono no deben
    // depender de eso para un despacho real. Se hace acá (no en el padre)
    // porque tanto este efecto como el de sync de editDireccion/editBarrio
    // están keyed en `.id` (no en el contenido), así que mutar el prop
    // `pedidoInicial` después de este primer render no dispararía ningún
    // re-render que lo propague — hay que actualizar el state derivado
    // directamente.
    if (!pedidoInicial.id && pedidoInicial.cliente?.id) {
      const capturedId = pedidoInicial.cliente.id
      const cachedTelefono = pedidoInicial.cliente.telefono
      const cachedDireccion = pedidoInicial.cliente.direccion ?? null
      const cachedBarrio = pedidoInicial.cliente.barrio ?? null
      fetchClienteDetailFresh<{ id: string; telefono: string; direccion?: string | null; barrio?: string | null }>(capturedId)
        .then(fresh => {
          if (!fresh.ok) return
          const f = fresh.cliente
          const changed =
            f.telefono !== cachedTelefono ||
            (f.direccion ?? null) !== cachedDireccion ||
            (f.barrio ?? null) !== cachedBarrio
          if (!changed) return
          // Solo corrige si sigue siendo el mismo cliente (no cambió a mitad
          // de la revalidación) y solo pisa editDireccion/editBarrio si el
          // operador no los tocó todavía (siguen igual al valor con el que
          // se sembraron desde el caché).
          setClienteSeleccionado(prev =>
            prev && prev.id === capturedId
              ? { ...prev, telefono: f.telefono, direccion: f.direccion ?? undefined, barrio: f.barrio ?? undefined }
              : prev
          )
          setEditDireccion(prev => (prev === (cachedDireccion || '') ? (f.direccion || '') : prev))
          setEditBarrio(prev => (prev === (cachedBarrio || '') ? (f.barrio || '') : prev))
        })
    }
    // Patrón de consumo: viene gratis en la misma respuesta que ya resolvió
    // el cliente (GET /api/clientes/[id]) — no dispara un fetch adicional.
    // Solo lectura hasta que el usuario haga clic en "Aplicar sugerencia".
    setSugerenciaConsumo(
      pedidoInicial.frecuenciaSugerida || (pedidoInicial.productosSugeridos && pedidoInicial.productosSugeridos.length > 0)
        ? {
            frecuenciaSugerida: pedidoInicial.frecuenciaSugerida ?? null,
            productosSugeridos: pedidoInicial.productosSugeridos ?? [],
          }
        : null
    )
    setSugerenciaAplicada(false)
    setNegocioSeleccionado(pedidoInicial.negocioId ?? null)
    // FIX: negocioData nunca se inicializaba al editar un pedido a negocio —
    // solo se setea vía el click del usuario dentro de NegocioSelector. El
    // efecto de sync de dirección (más abajo) dependía de negocioData, no de
    // negocioSeleccionado, así que en el primer render tomaba la rama "sin
    // negocio" y prellenaba con la dirección del cliente en vez de la del
    // negocio.
    if (pedidoInicial.negocioId && (pedidoInicial.negocioDireccion || pedidoInicial.negocioBarrio)) {
      setNegocioData({
        direccion: pedidoInicial.negocioDireccion ?? null,
        barrio: pedidoInicial.negocioBarrio ?? null,
      })
    } else {
      setNegocioData(null)
    }
    const items = pedidoInicial.items
    const cantidadesIniciales: Record<string, number> = {}
    const regalosIniciales: Record<string, number> = {}
    const manuales: Record<string, number> = {}
    for (const item of items) {
      const prodId = Object.keys(PRODUCTO_INFO).find(k => PRODUCTO_INFO[k].codigo === item.producto)
      if (prodId) {
        cantidadesIniciales[prodId] = item.cantidad
        regalosIniciales[prodId] = item.cantidadRegalo ?? 0
        if (item.precioManual) manuales[PRODUCTO_INFO[prodId].codigo] = item.precioManual
      }
    }
    setCantidades(cantidadesIniciales)
    setRegalos(regalosIniciales)
    setPreciosManuales(manuales)
    // Price resolution is handled by the useEffect at line 191
    // which triggers when clienteSeleccionado changes.
    // No need to call resolverPrecios here — it would be redundant
    // and causes a re-initialization loop when resolverPrecios reference changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pedidoInicial?.id])

  const getPrecioBase = (codigo: string): number => {
    if (preciosResueltos[codigo]) return preciosResueltos[codigo]
    // #1245: el servidor respondió que este producto no tiene precio. Se muestra $0 (con su
    // aviso) en vez de un precio de respaldo que el servidor no cobraría.
    if (Object.prototype.hasOwnProperty.call(preciosResueltos, codigo)) return 0
    const tiers = tramosDelCanal(tablaPrecios[codigo], canal)
    const hayTramo = tiers.length > 0
    let precio = hayTramo ? tiers[0].precio : (DEFAULT_PRICES[codigo] || 0)
    // El precio por volumen es final; solo el precio base lleva recargo (#493).
    if (canal === 'DOMICILIO' && !hayTramo) {
      const prod = productosConfig.find(p => p.codigo === codigo)
      if (prod?.aplicaDomicilio) {
        precio += Number(prod.sobreCostoDomicilio)
      }
    }
    return precio
  }

  // #1252: al editar, las líneas guardadas con su precio. Una línea sin cambio se muestra (y se suma)
  // con ese precio, igual que lo guarda el servidor (`lineaSinCambio`); las demás, con el de hoy.
  const guardadas = useMemo(() => guardadasPorProducto(pedidoInicial?.id
    ? pedidoInicial.items.flatMap((i): LineaGuardada[] => i.precio !== undefined && i.precioOrigen !== undefined
      ? [{ producto: i.producto, cantidad: i.cantidad, precio: i.precio, precioOrigen: i.precioOrigen }]
      : [])
    : undefined), [pedidoInicial])
  const cantidadDe = (codigo: string): number => {
    const prodId = Object.keys(PRODUCTO_INFO).find(k => PRODUCTO_INFO[k].codigo === codigo)
    return prodId ? cantidades[prodId] || 0 : 0
  }
  const precioGuardadoDe = (codigo: string) =>
    precioGuardadoVigente(guardadas.get(codigo), { cantidad: cantidadDe(codigo), precioManual: preciosManuales[codigo] })

  const getPrecio = (codigo: string) => {
    if (preciosManuales[codigo] !== undefined) return preciosManuales[codigo]
    const guardado = precioGuardadoDe(codigo)
    if (guardado) return guardado.precio
    return getPrecioBase(codigo)
  }



  const calcularTotal = () => {
    return productosActuales.reduce((sum, prodId) => {
      const cant = cantidades[prodId] || 0
      if (cant <= 0) return sum
      const info = PRODUCTO_INFO[prodId]
      return sum + Math.round(importeLineaEditable(getPrecio(info.codigo), cant) * 100)
    }, 0) / 100
  }

  const total = calcularTotal()
  const totalPagado = pagos.reduce((sum, p) => sum + (p.monto || 0), 0)
  const saldoPendiente = calcularSaldo(
    Money.fromDecimal(total),
    Money.fromDecimal(totalPagado)
  ).toDecimal()
  // "Entregar después" crea un pedido PENDIENTE que hay que poder atribuir a
  // alguien cuando se cumple (ruta o mostrador) — igual que DOMICILIO, exige
  // cliente (uno nuevo rápido con solo nombre/teléfono sirve).
  const requiereCliente =
    canal === 'DOMICILIO' || saldoPendiente > 0 || (canal === 'PUNTO' && entregarDespues)

  // Ruta única para aplicar un nuevo objeto `cantidades` (cambio manual de
  // un input O aplicar la sugerencia de patrón de consumo). Centralizada a
  // propósito: marca preciosLoading=true ANTES de esperar el debounce, no
  // solo durante el fetch. Sin esto había una ventana de hasta 400ms donde
  // preciosLoading seguía en false pero la cantidad ya había cambiado,
  // dejando que el usuario cobrara/enviara con el precio previo (stale).
  // Cualquier nuevo call site que modifique `cantidades` en bloque debe
  // pasar por acá, no reimplementar el debounce+guard.
  const applyCantidadesUpdate = (next: Record<string, number>) => {
    setCantidades(next)
    if (resolverTimeoutRef.current) {
      clearTimeout(resolverTimeoutRef.current)
    }
    if (Object.values(next).some(c => c > 0)) {
      setPreciosLoading(true)
    }
    resolverTimeoutRef.current = setTimeout(() => {
      resolverTimeoutRef.current = null
      resolverPrecios(next, canalRef.current, clienteSeleccionado?.id, negocioSeleccionado)
    }, 400)
  }

  const handleCantidadChange = (id: string, value: string) => {
    const cant = parseInt(value) || 0
    applyCantidadesUpdate({ ...cantidades, [id]: cant })
  }

  const aplicarSugerenciaConsumo = () => {
    if (!sugerenciaConsumo?.productosSugeridos.length) return
    const next = { ...cantidades }
    for (const sugerido of sugerenciaConsumo.productosSugeridos) {
      const prodId = mapLegacyCodigoToProdId(sugerido.codigo)
      if (prodId) next[prodId] = sugerido.cantidadPromedio
    }
    applyCantidadesUpdate(next)
    setSugerenciaAplicada(true)
  }

  const verPatronConsumo = () => {
    if (!clienteSeleccionado?.id || sugerenciaLoading || sugerenciaConsumo) return
    const capturedId = clienteSeleccionado.id
    setSugerenciaLoading(true)
    fetchClienteDetailFresh<{
      frecuenciaSugerida?: { dias: number; label: string } | null
      productosSugeridos?: Array<{ codigo: string; nombre: string; frecuencia: number; cantidadPromedio: number }>
    }>(capturedId).then(result => {
      // Guard anti-carrera: si el usuario ya cambió de cliente mientras este
      // fetch estaba en vuelo, no pisar el estado del cliente actual con la
      // respuesta tardía del cliente anterior (mismo patrón que el efecto de
      // fiado-status un poco más abajo, con el mismo clienteIdRef).
      if (clienteIdRef.current !== capturedId) return
      setSugerenciaLoading(false)
      if (result.ok) {
        setSugerenciaConsumo({
          frecuenciaSugerida: result.cliente.frecuenciaSugerida ?? null,
          productosSugeridos: result.cliente.productosSugeridos ?? [],
        })
      }
    })
  }

  const increment = (id: string) => handleCantidadChange(id, String((cantidades[id] || 0) + 1))
  const decrement = (id: string) => handleCantidadChange(id, String(Math.max(0, (cantidades[id] || 0) - 1)))

  const metodosUsados = new Set(pagos.map(p => p.metodo))

  const seleccionarChip = (metodoId: string) => {
    if (metodosUsados.has(metodoId)) return
    setModoPagoActivo(metodoId)
    setMontoInput('')
  }

  const confirmarMonto = () => {
    if (!modoPagoActivo) return
    const monto = parseFloat(montoInput) || 0
    if (monto <= 0) { setModoPagoActivo(null); setMontoInput(''); return }
    setPagos(prev => [...prev, { metodo: modoPagoActivo, monto }])
    setModoPagoActivo(null)
    setMontoInput('')
  }

  const cancelarMonto = () => { setModoPagoActivo(null); setMontoInput('') }
  const eliminarPago = (idx: number) => { setPagos(prev => prev.filter((_, i) => i !== idx)) }
  const pagarCompleto = () => { if (total > 0) setPagos([{ metodo: 'EFECTIVO', monto: total }]) }

  const {
    resultados: filteredClientes,
    buscando: buscandoCliente,
    error: errorBusquedaCliente,
    reintentar: reintentarBusquedaCliente,
  } = useClienteSearch(searchTerm, clientes)

  const handleSelectCliente = (cliente: Cliente, negocio?: NegocioPreseleccionado | null) => {
    setClienteSeleccionado(cliente)
    setNegocioSeleccionado(negocio?.id ?? null)
    setNegocioData(negocio ? { direccion: negocio.direccion, barrio: negocio.barrio } : null)
    setSearchTerm('')
    setMostrarNuevo(false)
    setSoloParaEstePedido(false)
    // Selección manual: a diferencia del deep-link desde /clientes, acá NO
    // se dispara un fetch automático de patrón de consumo (ver
    // verPatronConsumo) — el proyecto es offline-first para 2G/3G y la
    // selección de cliente ya dispara fiado-status + negocios.
    setSugerenciaConsumo(null)
    setSugerenciaLoading(false)
    setSugerenciaAplicada(false)
  }
  const handleCrearNuevo = () => { setMostrarNuevo(true); setClienteSeleccionado(null); setNuevoCliente(prev => ({ ...prev, nombre: searchTerm })) }

  // Extraído del onClick inline del botón "Quitar cliente" (Fase 3b,
  // PedidoContextPanel) — mismo reset exacto, sin cambio de comportamiento.
  const handleQuitarCliente = () => {
    setClienteSeleccionado(null)
    setSearchTerm('')
    setNegocioSeleccionado(null)
    setNegocioData(null)
    setFiadosStatus(null)
    setPreciosResueltos({})
    setEditDireccion('')
    setEditBarrio('')
    setSoloParaEstePedido(false)
    setSugerenciaConsumo(null)
    setSugerenciaLoading(false)
    setSugerenciaAplicada(false)
  }

  const handleToggleCanal = (nuevoCanal: 'PUNTO' | 'DOMICILIO') => {
    if (nuevoCanal === canal) return
    const productosNuevoCanal = getProductosForCanal(nuevoCanal, productosConfig)
    const nuevasCantidades: Record<string, number> = {}
    for (const id of productosNuevoCanal) {
      if (cantidades[id] > 0) nuevasCantidades[id] = cantidades[id]
    }
    setCantidades(nuevasCantidades)
    setCanal(nuevoCanal)
    // El toggle "entregar después" es exclusivo de venta rápida (PUNTO).
    if (nuevoCanal !== 'PUNTO') setEntregarDespues(false)
    if (!pedidoInicial?.id) {
      setPreciosResueltos({})
      setPreciosOrigen({})
      setPreciosManuales({})
    }
    // FIX B9: resolver precios para todos los productos del nuevo canal
    // (cantidad 1 o la cantidad real en edición) para que los precios especiales
    // aparezcan inmediatamente, sin esperar a modificar cantidades.
    if (productosNuevoCanal.length > 0) {
      setPreciosLoading(true)
    }
    setTimeout(() => {
      const allProducts: Record<string, number> = {}
      const isEdit = Boolean(pedidoInicial?.id)
      for (const id of productosNuevoCanal) {
        const actual = cantidadesRef.current[id] || 0
        allProducts[id] = isEdit && actual > 0 ? actual : 1
      }
      resolverPrecios(allProducts, nuevoCanal, clienteSeleccionado?.id, negocioSeleccionado)
    }, 0)
  }

  const setPrecioManual = (codigo: string, valor: number) => {
    if (valor <= 0 || valor === getPrecioBase(codigo)) {
      setPreciosManuales(prev => {
        const next = { ...prev }
        delete next[codigo]
        return next
      })
      setPrecioBajoConfirmado(prev => {
        const next = { ...prev }
        delete next[codigo]
        return next
      })
    } else {
      setPreciosManuales(prev => ({ ...prev, [codigo]: valor }))
      if (valor >= getPrecioBase(codigo) * 0.5) {
        setPrecioBajoConfirmado(prev => {
          const next = { ...prev }
          delete next[codigo]
          return next
        })
      }
    }
  }

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (productosActuales.some(id => !cantidadesRegaloValidas(cantidades[id] || 0, regalos[id] ?? 0))) {
      toast.error('Revisa las unidades de regalo: usa cantidades enteras y conserva las unidades con precio.')
      return
    }
    if (!Number.isFinite(total)) { toast.error('Revisa las cantidades y los precios: se admiten hasta 6 decimales.'); return }
    // Bloquear el submit mientras el precio real todavía se está resolviendo
    // (debounce + fetch a /api/precios/resolver). El total/precio autoritativo
    // lo calcula el servidor de todas formas, pero si se cobra/factura con un
    // total desactualizado en pantalla, lo cobrado no cuadra con lo registrado
    // y el pedido queda con saldo pendiente o saldo a favor sin que nadie se
    // entere. Ver también: disabled del botón de submit más abajo.
    if (preciosLoading) {
      toast.info('Espera a que se actualicen los precios...')
      return
    }
    if (!Number.isFinite(total) || total <= 0) { toast.error('Agrega al menos un producto'); return }
    if (requiereCliente && !clienteSeleccionado && !mostrarNuevo) {
      toast.error(
        canal === 'DOMICILIO'
          ? 'Selecciona un cliente para el envío'
          : entregarDespues
            ? 'Selecciona un cliente para la entrega posterior'
            : 'Selecciona un cliente para registrar el fiado',
      )
      return
    }
    // #836 F2b: solo al crear (no al editar) y solo si la entrega queda pendiente.
    const programable = !pedidoInicial?.id && (canal === 'DOMICILIO' || (canal === 'PUNTO' && entregarDespues))
    const programacion = programable ? resolverProgramacion(progFecha, progHora, todayStringBogota()) : {}
    if (programacion.error) { setProgError(programacion.error); toast.error(programacion.error); return }
    setProgError(null)
    if (mostrarNuevo && (!nuevoCliente.nombre || !nuevoCliente.telefono)) {
      toast.error('Nombre y teléfono son obligatorios')
      return
    }
    // Suficiencia de la información de entrega: la autoridad es el dominio
    // (`resolverEntrega`, re-validado en POST /api/pedidos → 422
    // ENTREGA_INSUFICIENTE con mensaje accionable). Este form NO re-implementa
    // la regla ni exige "dirección + barrio": un cliente/negocio con ubicación
    // utilizable (coords o link resoluble) ya es suficiente. Única excepción —
    // el alta de cliente nuevo desde acá no tiene campo de ubicación, así que
    // pide una dirección escrita (Vía B); el barrio sigue siendo complementario.
    if (canal === 'DOMICILIO' && mostrarNuevo && !nuevoCliente.direccion) {
      toast.error('Escribe una dirección para el envío a domicilio del cliente nuevo')
      return
    }

    setSubmitting(true)

    let clienteId = 'CONSUMIDOR_FINAL'
    let clienteNuevoData: { nombre: string; apellido?: string; telefono: string; direccion: string; barrio?: string; fuente?: string } | undefined

    if (clienteSeleccionado) {
      clienteId = clienteSeleccionado.id
    } else if (mostrarNuevo) {
      clienteNuevoData = { nombre: nuevoCliente.nombre, apellido: nuevoCliente.apellido || undefined, telefono: nuevoCliente.telefono, direccion: nuevoCliente.direccion, barrio: nuevoCliente.barrio || undefined, fuente: nuevoCliente.fuente || undefined }
    }

    const items = productosActuales
      .filter(id => (cantidades[id] || 0) > 0 || (regalos[id] ?? 0) > 0)
      .map(id => ({
        producto: PRODUCTO_INFO[id].codigo,
        cantidad: cantidades[id] || 0,
        cantidadRegalo: regalos[id],
        precioManual: preciosManuales[PRODUCTO_INFO[id].codigo],
      }))

    const actualizarCliente = resolveActualizarCliente({
      clienteSeleccionado,
      canal,
      negocioSeleccionado,
      editDireccion,
      editBarrio,
      soloParaEstePedido,
    })

    const data: PedidoUnifiedData = {
      clienteId,
      negocioId: negocioSeleccionado || undefined,
      canal,
      items,
      preciosManuales,
      pagos: pagos.filter(p => p.monto > 0),
      obs: observaciones || undefined,
      fechaEntrega: programacion.fechaEntrega,
      entregaNoAntesDe: programacion.entregaNoAntesDe,
      clienteNuevo: clienteNuevoData,
      actualizarCliente,
      direccionEntrega: canal === 'DOMICILIO' ? editDireccion || undefined : undefined,
      barrioEntrega: canal === 'DOMICILIO' ? editBarrio || undefined : undefined,
      entregaLat: canal === 'DOMICILIO' ? entregaLat : undefined,
      entregaLng: canal === 'DOMICILIO' ? entregaLng : undefined,
      // G6/ventaRapida→origen (decisión PO 2026-09-06): origen responde a si
      // hay un cliente real detrás de la operación (seleccionado o nuevo),
      // NUNCA a canal. Antes `ventaRapida: canal === 'PUNTO'` clasificaba
      // como venta rápida a un cliente real que recoge en mostrador.
      origen: (clienteSeleccionado || mostrarNuevo) ? 'PEDIDO' : 'VENTA_RAPIDA',
      // Solo se envía `false` explícito (entregar después); `undefined` deja el
      // comportamiento histórico. El route lo ignora sin el flag activo.
      // - "entregar después" (flag) → false.
      // - Modal "Venta Rápida" en Punto de Venta, entregar ahora → true: la venta
      //   del mostrador pagada en el momento nace ENTREGADA, con o sin cliente.
      // - Cualquier otro caso (Nuevo Pedido, domicilio) → sin enviar: nace PENDIENTE.
      entregado:
        VENTA_RUTA_ENTREGA_POSTERIOR_ON && canal === 'PUNTO' && entregarDespues
          ? false
          : (contexto === 'PUNTO' && canal === 'PUNTO' && !pedidoInicial?.id ? true : undefined),
      isEdit: !!pedidoInicial?.id,
      pedidoId: pedidoInicial?.id,
      offlineId: pedidoInicial?.id ? undefined : claveBorrador,
    }

    await onSubmit(data)
    setSubmitting(false)
  }

  // #1180 / #1205: precio bajo el mínimo del tramo, misma regla que el servidor (ver
  // `precio-minimo-formulario`). Al editar solo bloquean las líneas que cambian. Sin tabla
  // cargada o sin precio no se evalúa (el servidor valida igual).
  const lineasInicialesMinimo: Record<string, LineaInicialPrecio> | undefined = pedidoInicial?.id
    ? Object.fromEntries(pedidoInicial.items.map((i) => [i.producto, { cantidad: i.cantidad, precioManual: i.precioManual || undefined }]))
    : undefined
  const evaluacionMinimo = evaluarPrecioMinimoFormulario({
    lineas: productosActuales.map((prodId): LineaFormularioPrecio => {
      const codigo = PRODUCTO_INFO[prodId].codigo
      return {
        codigo,
        cantidad: cantidades[prodId] || 0,
        precio: getPrecio(codigo),
        precioManual: preciosManuales[codigo],
        origenResuelto: precioGuardadoDe(codigo)?.precioOrigen ?? preciosOrigen[codigo],
      }
    }),
    iniciales: lineasInicialesMinimo,
    canal,
    tabla: tablaPrecios,
    permiteManualValido: puedeAutorizarPrecioBajoMinimo && puedeModificarPrecios,
    rechazoServidor: rechazoServidorMinimo,
  })
  const violacionesMinimo: VioladorPrecioMinimo[] = evaluacionMinimo.bloquean
  const rechazadoPorServidor = violacionesMinimo.some((v) => rechazoServidorMinimo?.some((r) => r.codigo === v.codigo))
  const prodIdDe = (codigo: string) => productosActuales.find(p => PRODUCTO_INFO[p].codigo === codigo)
  const alertasPrecioMinimo: Record<string, string> = {}
  for (const v of violacionesMinimo) {
    const prodId = prodIdDe(v.codigo)
    if (prodId) alertasPrecioMinimo[prodId] = textoLineaBloqueada(v)
  }
  // #1245: producto sin precio configurado (misma regla del servidor; al editar, solo lo que cambia).
  const sinPrecio = lineasSinPrecioFormulario({
    lineas: productosActuales.map((prodId) => {
      const codigo = PRODUCTO_INFO[prodId].codigo
      return { codigo, cantidad: cantidades[prodId] || 0, precioResuelto: preciosResueltos[codigo], precioManual: preciosManuales[codigo] }
    }),
    iniciales: lineasInicialesMinimo,
  })
  const mensajeSinPrecio = sinPrecio.length > 0
    ? mensajePrecioNoResuelto(sinPrecio, Object.fromEntries(Object.values(PRODUCTO_INFO).map((p) => [p.codigo, p.nombre])), 'pedido')
    : null
  for (const codigo of sinPrecio) {
    const prodId = prodIdDe(codigo)
    if (prodId && !alertasPrecioMinimo[prodId]) alertasPrecioMinimo[prodId] = 'Sin precio configurado. Configúralo en Productos o quita este producto.'
  }
  const notasPrecioMinimo: Record<string, NotaPrecioMinimo> = {}
  for (const v of evaluacionMinimo.historicas) {
    const prodId = prodIdDe(v.codigo)
    if (prodId) notasPrecioMinimo[prodId] = { tono: 'historica', texto: textoLineaHistorica(v) }
  }
  for (const v of evaluacionMinimo.autorizadas) {
    const prodId = prodIdDe(v.codigo)
    if (prodId) notasPrecioMinimo[prodId] = { tono: 'autorizada', texto: TEXTO_LINEA_AUTORIZADA }
  }
  const primeraViolacion = violacionesMinimo[0]
  const nombrePrimeraViolacion = primeraViolacion
    ? (Object.values(PRODUCTO_INFO).find(p => p.codigo === primeraViolacion.codigo)?.nombre ?? primeraViolacion.codigo)
    : null

  // ==================== RENDER ====================

  return (
    <form onSubmit={handleSubmit} className="lg:grid lg:grid-cols-[1fr_360px] lg:gap-6 h-full">
      {/* COLUMNA IZQUIERDA */}
      <div className="space-y-4 overflow-y-auto lg:max-h-[calc(90vh-2rem)] pr-1">
        {/* #1180: aviso arriba del formulario, para que no se pierda al final ni desaparezca solo */}
        {violacionesMinimo.length > 0 && (
          <div role="alert" data-testid="aviso-precio-minimo" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 flex gap-2">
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
        {mensajeSinPrecio && (
          <div role="alert" data-testid="aviso-sin-precio" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 flex gap-2">
            <span aria-hidden="true">⚠️</span>
            <span><strong>No se puede guardar:</strong> {mensajeSinPrecio} Lo que escribiste sigue aquí.</span>
          </div>
        )}
        {/* Edición: el canal comercial es histórico e inmutable (ADR-PEDIDO-ORIGEN-CANAL-001).
            Ofrecer el toggle aquí prometía un cambio que el servidor no guarda. */}
        {pedidoInicial?.id && (
          <div data-testid="canal-fijo-edicion" className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm">
            <div className="font-medium text-gray-800">
              {canal === 'PUNTO' ? '🏪 Punto de Venta' : '🚚 Domicilio'}
              <span className="ml-2 text-xs font-normal text-gray-500">(canal registrado)</span>
            </div>
            <p className="mt-0.5 text-xs text-gray-500">
              El canal no se cambia al editar. Si se registró por error, o si cambió cómo se entrega, pida la corrección formal a un administrador.
            </p>
          </div>
        )}

        {/* Canal toggle (solo si contexto lo permite y se está CREANDO) */}
        {contexto === 'PUNTO' && !pedidoInicial?.id && (
          <div className="flex bg-gray-100 rounded-lg p-1">
            <button
              type="button"
              onClick={() => handleToggleCanal('PUNTO')}
              className={`flex-1 py-2 rounded-md text-sm font-medium transition ${canal === 'PUNTO' ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
            >
              🏪 Punto de Venta
            </button>
            <button
              type="button"
              onClick={() => handleToggleCanal('DOMICILIO')}
              className={`flex-1 py-2 rounded-md text-sm font-medium transition ${canal === 'DOMICILIO' ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
            >
              🚚 Domicilio
            </button>
          </div>
        )}

        {/* Banner de precios desactualizados */}
        {preciosStale && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm text-amber-800">
              <svg className="w-5 h-5 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
              </svg>
              <span className="font-medium">Precios actualizados disponibles</span>
            </div>
            <button
              type="button"
              onClick={refreshPrecios}
              className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-sm font-medium rounded-md transition"
            >
              Actualizar
            </button>
          </div>
        )}

        {/* Cliente (extraído a PedidoContextPanel, ALS §5 — Fase 3b) */}
        <PedidoContextPanel
          canal={canal}
          pedidoInicialId={pedidoInicial?.id}
          clienteSeleccionado={clienteSeleccionado}
          onQuitarCliente={handleQuitarCliente}
          fiadosStatus={fiadosStatus}
          sugerenciaConsumo={sugerenciaConsumo}
          sugerenciaLoading={sugerenciaLoading}
          sugerenciaAplicada={sugerenciaAplicada}
          aplicarSugerenciaDisabled={productosConfig.length === 0}
          onAplicarSugerencia={aplicarSugerenciaConsumo}
          onVerPatronConsumo={verPatronConsumo}
          negocioSeleccionado={negocioSeleccionado}
          onNegocioSelected={(id, data) => { setNegocioSeleccionado(id); setNegocioData(data) }}
          editDireccion={editDireccion}
          onEditDireccionChange={setEditDireccion}
          editBarrio={editBarrio}
          onEditBarrioChange={setEditBarrio}
          entregaLat={entregaLat}
          entregaLng={entregaLng}
          onUbicacionChange={(la, ln) => { setEntregaLat(la); setEntregaLng(ln) }}
          soloParaEstePedido={soloParaEstePedido}
          onSoloParaEstePedidoChange={setSoloParaEstePedido}
          searchTerm={searchTerm}
          onSearchTermChange={setSearchTerm}
          clientesCargando={clientes.length === 0}
          filteredClientes={filteredClientes}
          buscandoCliente={buscandoCliente}
          errorBusquedaCliente={errorBusquedaCliente}
          onReintentarBusqueda={reintentarBusquedaCliente}
          onSelectCliente={handleSelectCliente}
          onCrearNuevo={handleCrearNuevo}
          mostrarNuevo={mostrarNuevo}
          onCerrarNuevo={() => setMostrarNuevo(false)}
          nuevoCliente={nuevoCliente}
          onNuevoClienteChange={setNuevoCliente}
        />

        {/* Productos (extraído a PedidoItemEditor, ALS §5 — Fase 3c) */}
        <PedidoItemEditor
          items={productosActuales.map(prodId => {
            const info = PRODUCTO_INFO[prodId]
            return {
              prodId,
              cantidad: cantidades[prodId] || 0,
              cantidadRegalo: regalos[prodId],
              precio: getPrecio(info.codigo),
              precioBase: getPrecioBase(info.codigo),
              precioManual: preciosManuales[info.codigo],
              precioOrigen: precioGuardadoDe(info.codigo)?.precioOrigen ?? preciosOrigen[info.codigo],
              tiers: tramosDelCanal(tablaPrecios[info.codigo], canal),
              precioBajoConfirmado: Boolean(precioBajoConfirmado[info.codigo]),
              // #1252: nota de la maqueta aprobada. «Hoy» solo cuando el servidor ya resolvió el precio
              // de hoy (sin respaldo por defecto, que no es el de producción).
              ...(precioGuardadoDe(info.codigo)
                ? { precioGuardado: { hoy: Object.prototype.hasOwnProperty.call(preciosResueltos, info.codigo) ? preciosResueltos[info.codigo] : undefined } }
                : guardadas.get(info.codigo) && guardadas.get(info.codigo)!.precioOrigen !== 'manual'
                  ? { precioAntes: guardadas.get(info.codigo)!.precio }
                  : {}),
            }
          })}
          preciosLoading={preciosLoading}
          puedeAutorizarRegalos={puedeAutorizarRegalos}
          puedeModificarPrecios={puedeModificarPrecios}
          onCantidadRegaloChange={(prodId, value) => setRegalos(prev => ({ ...prev, [prodId]: Number(value) }))}
          onIncrement={increment}
          onDecrement={decrement}
          onCantidadChange={handleCantidadChange}
          onPrecioManualChange={setPrecioManual}
          onConfirmarPrecioBajo={(codigo) => setPrecioBajoConfirmado(prev => ({ ...prev, [codigo]: true }))}
          alertasPrecioMinimo={alertasPrecioMinimo}
          notasPrecioMinimo={notasPrecioMinimo}
        />

        {/* #836 F2b: programar entrega (cerrado por defecto) */}
        {!pedidoInicial?.id && (canal === 'DOMICILIO' || (canal === 'PUNTO' && entregarDespues)) && (
          <ProgramarEntrega fecha={progFecha} hora={progHora} onFecha={(v) => { setProgFecha(v); setProgError(null) }} onHora={(v) => { setProgHora(v); setProgError(null) }} error={progError} hoyBogota={todayStringBogota()} />
        )}

        {/* Observaciones */}
        <div className="bg-white border rounded-xl p-4">
          <h3 className="font-semibold text-gray-700 text-sm mb-2">Observaciones</h3>
          <textarea
            value={observaciones}
            onChange={(e) => setObservaciones(e.target.value)}
            placeholder="Notas adicionales..."
            rows={2}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm resize-none"
          />
        </div>
      </div>

      {/* COLUMNA DERECHA - STICKY */}
      <div className="lg:sticky lg:top-0 lg:h-fit space-y-4 mt-4 lg:mt-0">
        {/* Ticket / Resumen (extraído a PedidoPricingSummary, ALS §5 — Fase 3) */}
        <PedidoPricingSummary
          lineas={productosActuales.map(id => ({ prodId: id, cantidad: cantidades[id] || 0, precio: getPrecio(PRODUCTO_INFO[id].codigo) }))}
          total={total}
          totalPagado={totalPagado}
          saldoPendiente={saldoPendiente}
        />

        {/* Pagos */}
        <div className="bg-white border rounded-xl p-4 shadow-sm">
          <div className="flex justify-between items-center mb-3">
            <h3 className="font-semibold text-gray-700 text-sm">💳 Pagos</h3>
            {total > 0 && (
              <button
                type="button"
                onClick={pagarCompleto}
                disabled={preciosLoading}
                title={preciosLoading ? 'Esperando precio actualizado...' : undefined}
                className="text-xs text-green-600 hover:text-green-700 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Pagar completo
              </button>
            )}
          </div>

          {modoPagoActivo ? (
            <div className="flex items-center gap-2 bg-blue-50 border border-blue-200 rounded-lg p-2">
              <span className="text-lg">{METODO_PAGO_ICONS[modoPagoActivo]}</span>
              <span className="text-sm font-medium">{METODOS_PAGO.find(m => m.id === modoPagoActivo)?.nombre}</span>
              <div className="flex-1 flex items-center gap-1 ml-2">
                <span className="text-xs text-gray-400">$</span>
                <input
                  type="number"
                  min="0"
                  autoFocus
                  value={montoInput}
                  onChange={(e) => setMontoInput(e.target.value)}
                  onBlur={confirmarMonto}
                  onKeyDown={(e) => { if (e.key === 'Enter') confirmarMonto(); if (e.key === 'Escape') cancelarMonto() }}
                  className="flex-1 border border-blue-300 rounded px-2 py-1 text-sm text-right"
                  placeholder="0"
                />
              </div>
              <button type="button" onClick={cancelarMonto} className="text-gray-400 hover:text-red-500 p-1">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {METODOS_PAGO.map(m => {
                const usado = metodosUsados.has(m.id)
                const pagoExistente = pagos.find(p => p.metodo === m.id)
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => seleccionarChip(m.id)}
                    disabled={usado}
                    className={`flex items-center gap-1 px-3 py-1.5 rounded-full border text-sm transition ${usado ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed' : 'bg-white hover:bg-gray-50 cursor-pointer'}`}
                  >
                    <span>{m.emoji}</span>
                    <span>{m.nombre}</span>
                    {usado && pagoExistente && <span className="text-xs ml-1">✅ ${pagoExistente.monto.toLocaleString()}</span>}
                  </button>
                )
              })}
            </div>
          )}

          {pagos.length > 0 && (
            <div className="space-y-1.5 mt-3">
              {pagos.map((pago, idx) => (
                <div key={idx} className="flex items-center justify-between bg-gray-50 rounded-lg px-3 py-2">
                  <div className="flex items-center gap-2">
                    <span className="text-lg">{METODO_PAGO_ICONS[pago.metodo] || '💳'}</span>
                    <span className="text-sm text-gray-600">{METODOS_PAGO.find(m => m.id === pago.metodo)?.nombre}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-sm">${pago.monto.toLocaleString()}</span>
                    <button type="button" onClick={() => eliminarPago(idx)} className="text-gray-400 hover:text-red-500 p-0.5">
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001: entrega diferida para venta
            rápida (el cliente paga ahora y retira/recibe después). */}
        {VENTA_RUTA_ENTREGA_POSTERIOR_ON && canal === 'PUNTO' && !pedidoInicial?.id && (
          <div className="bg-white border rounded-xl p-4 shadow-sm">
            <h3 className="font-semibold text-gray-700 text-sm mb-2">📦 Entrega</h3>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setEntregarDespues(false)}
                data-testid="entrega-ahora"
                className={`flex-1 py-2 rounded-lg border text-sm transition ${!entregarDespues ? 'bg-green-600 text-white border-green-600' : 'bg-white hover:bg-gray-50'}`}
              >
                Entregar ahora
              </button>
              <button
                type="button"
                onClick={() => setEntregarDespues(true)}
                data-testid="entrega-despues"
                className={`flex-1 py-2 rounded-lg border text-sm transition ${entregarDespues ? 'bg-amber-500 text-white border-amber-500' : 'bg-white hover:bg-gray-50'}`}
              >
                Entregar después
              </button>
            </div>
            {entregarDespues && (
              <p className="text-xs text-amber-700 mt-2">
                El pedido queda <strong>pendiente</strong>{saldoPendiente <= 0 ? ' y anticipado (pagado)' : ''}. Se entrega o se retira en una visita posterior.
              </p>
            )}
          </div>
        )}

        {/* #1180: motivo del bloqueo junto al botón, en lugar de solo un aviso que desaparece */}
        {nombrePrimeraViolacion && (
          <p data-testid="motivo-bloqueo-precio-minimo" className="text-center text-sm font-medium text-red-700">
            Corrige el precio de {nombrePrimeraViolacion} para guardar.
          </p>
        )}

        {/* Botón Submit */}
        <button
          type="button"
          onClick={() => handleSubmit()}
          data-testid="submit-pedido"
          disabled={submitting || preciosLoading || !Number.isFinite(total) || total <= 0 || (fiadosStatus?.nivel === 'limite' && saldoPendiente > 0) || sinPrecio.length > 0 || violacionesMinimo.length > 0}
          className={`w-full py-3 rounded-xl text-white font-bold text-lg shadow-lg transition ${
            canal === 'PUNTO'
              ? 'bg-green-600 hover:bg-green-700'
              : 'bg-blue-600 hover:bg-blue-700'
          } disabled:opacity-50 disabled:cursor-not-allowed`}
        >
          {submitting
            ? 'Procesando...'
            : preciosLoading
              ? 'Actualizando precios...'
              : pedidoInicial?.id ? `📝 Actualizar Pedido $${total.toLocaleString()}` : canal === 'PUNTO' ? `💰 Cobrar $${total.toLocaleString()}` : `📦 Crear Pedido $${total.toLocaleString()}`}
        </button>
      </div>
    </form>
  )
}


