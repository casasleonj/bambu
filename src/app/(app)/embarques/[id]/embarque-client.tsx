'use client'
import { etiquetaViajeJornada } from '@/lib/embarque-jornada'

import { useState, useCallback, useEffect, useRef, useMemo } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { toast } from 'sonner'
import { useConfirm } from '@/components/confirm-modal'
import { useRealtimeListener } from '@/hooks/use-realtime-listener'
import { Modal } from '@/components/modal'
import { MoneyDisplay } from '@/components/money-display'
import { ClienteHistorialModal } from '@/components/cliente-historial-modal'
import { PedidoClienteDisplay } from '@/components/pedido-cliente-display'
import { DireccionIndicator } from '@/components/direccion-indicator'
import { getProductoIconConfig } from '@/lib/producto-iconos'
import { calcularEstadoPagoVisual } from '@/modules/pedidos/presentation/visual-states'
import { fetchResilient } from '@/lib/fetch-resilient'
import { generateUUID } from '@/lib/uuid'
import { AsignacionParcialEditor, calcularAsignacion, type CantidadesElegidas } from '../asignacion-parcial'
import { getCapacidadInfo, proyectarCompromisosAsignacion, pedidoParaCompromisoMision, cantidadFisicaProductoPedido, pedidoParaCargaPendiente, esEstadoAsignableEmbarque } from '@/lib/embarque-capacidad'
import { getPedidoClienteDisplay } from '@/lib/pedido-display'
import { derivarSiguientePaso, BADGES, LABELS } from '@/lib/embarque-ui-estado'
import { startOfDayBogota } from '@/lib/dates'
import { EmbarqueFormModal } from '../embarques-client/embarque-form-modal'
import { ResumenCargaFisica, type EstadoLecturaCarga } from '../embarques-client/resumen-carga-fisica'
import { useOnlineStatus } from '@/hooks/use-online-status'
import { useAhora } from '@/hooks/use-ahora'
import { agruparPedidosDetalleEmbarque } from '@/lib/barrios/agrupacion-embarque'
import { esHoraValida } from '@/lib/pedidos-franja'
import { LedgerTab } from './ledger-client/ledger-tab'
import { EstadoOperativo } from './mission-detail/estado-operativo'
import { ComandoRutaPendientePanel } from '@/components/comando-ruta-pendiente-panel'
import { RecargaModal } from './mission-detail/recarga-modal'
import { HistorialCasos } from './mission-detail/historial-casos'
import { puedeRegistrarSustitucion } from './mission-detail/sustitucion-form-modal'
import type { EmbarqueDetalle, PedidoResumen } from './types'
import type { Trabajador, Ruta, EmbarqueEditable, Pedido } from '../embarques-client/types'

/**
 * Mismo criterio que src/lib/pedidos-sin-asignar.ts (whereAtrasadosSinAsignar):
 * pendiente o no entregado, de un día anterior a hoy (Bogotá), y sin
 * otro embarque. Ambos estados y la asignación ya se filtran en loadAvailablePedidos.
 */
function esPedidoAtrasado(p: Pedido): boolean {
  if (!p.fecha) return false
  return new Date(p.fecha) < startOfDayBogota()
}

/**
 * Compara días CALENDARIO en Bogotá (no una resta de milisegundos / 24h):
 * un pedido de "anoche" (hace <24h en reloj, pero de ayer en calendario)
 * debe decir "ayer", no "hoy" — si no, contradice al chip "Atrasado".
 */
function formatAntiguedad(fechaIso: string): string {
  const bogotaDateStr = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
  const hoyStr = bogotaDateStr(new Date())
  const fechaStr = bogotaDateStr(new Date(fechaIso))
  if (fechaStr === hoyStr) return 'hoy'
  const dias = Math.round(
    (new Date(`${hoyStr}T00:00:00-05:00`).getTime() - new Date(`${fechaStr}T00:00:00-05:00`).getTime()) / 86_400_000,
  )
  if (dias === 1) return 'ayer'
  return `hace ${dias} días`
}

interface EmbarqueClientProps {
  embarque: EmbarqueDetalle
  trabajadores: Trabajador[]
  rutas: Ruta[]
  userRole?: string | null
  userId?: string | null
}

function getEstadoEntregaBadge(estado: string) {
  const styles: Record<string, string> = {
    PENDIENTE: 'bg-yellow-100 text-yellow-800',
    EN_RUTA: 'bg-sky-100 text-sky-800',
    ENTREGADO: 'bg-green-100 text-green-800',
    NO_ENTREGADO: 'bg-orange-100 text-orange-800',
    CANCELADO: 'bg-gray-100 text-gray-600',
    ANULADO: 'bg-red-100 text-red-800',
  }
  return (
    <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${styles[estado] || 'bg-gray-100 text-gray-500'}`}>
      {estado.replace('_', ' ')}
    </span>
  )
}

function PagoCell({ pedido, userRole }: { pedido: PedidoResumen; userRole?: string | null }) {
  const visual = calcularEstadoPagoVisual({
    estadoPago: pedido.estadoPago,
    estadoEntrega: pedido.estadoEntrega,
    saldo: pedido.saldo,
    total: pedido.total,
    totalPagado: pedido.totalPagado,
  })

  if (visual.key === 'FIADO') {
    return <span className="text-sm font-semibold text-red-600"><MoneyDisplay value={pedido.saldo} userRole={userRole} /></span>
  }
  if (visual.key === 'PAGADO') {
    return <span className="text-xs text-green-600 font-medium">✓</span>
  }
  if (visual.key === 'ANULADO') {
    return <span className="text-xs text-gray-500 font-medium">Anulado</span>
  }
  return <span className="text-xs text-gray-400 font-medium">—</span>
}

function PedidoItems({ pedido }: { pedido: PedidoResumen }) {
  if (pedido.reservaParcialEmbarque) {
    let comprometido:ReturnType<typeof pedidoParaCompromisoMision>|null=null
    try { comprometido=pedidoParaCompromisoMision(pedido) } catch { /* no inferir */ }
    if (!comprometido) return <span className="text-xs text-amber-800">Asignación parcial sin verificar. Actualiza.</span>
    const pendiente=pedidoParaCargaPendiente(pedido)
    const asignadas=comprometido.items
    return <div className="space-y-1" data-testid="pedido-reserva-parcial">
        <span className="text-xs font-semibold text-blue-800">Asignación parcial</span>
        {(pendiente.items??[]).filter(i=>i.cantPedido+(i.cantRegaloPedido??0)>0).map(i=>{
          const n=asignadas?.find(x=>x.producto===i.producto)
          const asignada=(n?.cantPedido??0)+(n?.cantRegaloPedido??0), restante=i.cantPedido+(i.cantRegaloPedido??0)-asignada
          const meta=getProductoIconConfig(i.producto)
          return <div key={i.producto} className="flex flex-wrap items-center gap-1 text-xs"><meta.Icon size={12}/><span>{asignada} en este embarque</span>{restante>0&&<span className="text-amber-800">· {restante} quedan pendientes</span>}</div>
        })}
      </div>
  }
  const items = []
  if (pedido.cPacaAguaPed > 0) items.push({ code: 'PACA_AGUA', cant: pedido.cPacaAguaPed })
  if (pedido.cPacaHieloPed > 0) items.push({ code: 'PACA_HIELO', cant: pedido.cPacaHieloPed })
  if (pedido.cBotellonFabPed > 0) items.push({ code: 'BOTELLON', cant: pedido.cBotellonFabPed })
  if (pedido.cBotellonDomPed > 0) items.push({ code: 'BOTELLON', cant: pedido.cBotellonDomPed })
  if (pedido.cBolsaAguaPed > 0) items.push({ code: 'BOLSA_AGUA', cant: pedido.cBolsaAguaPed })
  if (pedido.cBolsaHieloPed > 0) items.push({ code: 'BOLSA_HIELO', cant: pedido.cBolsaHieloPed })

  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((item, idx) => {
        const meta = getProductoIconConfig(item.code)
        const Icon = meta.Icon
        return (
          <span key={`${item.code}-${idx}`} className="inline-flex items-center gap-1 bg-blue-50 text-blue-700 text-xs px-2 py-0.5 rounded-full font-medium">
            <Icon size={12} />
            <span>{item.cant}</span>
          </span>
        )
      })}
    </div>
  )
}

interface ClienteResumen {
  id: string
  nombre: string
  barrio: string | null
  telefono: string | null
  pedidos: number
  total: number
  saldo: number
}

function buildClientesResumen(pedidos: PedidoResumen[]): ClienteResumen[] {
  const map = new Map<string, ClienteResumen>()
  for (const p of pedidos) {
    if (!p.cliente) continue
    const existente = map.get(p.cliente.id)
    if (existente) {
      existente.pedidos += 1
      existente.total += p.total
      existente.saldo += p.saldo
    } else {
      map.set(p.cliente.id, {
        id: p.cliente.id,
        nombre: p.cliente.nombre,
        barrio: p.cliente.barrio,
        telefono: p.cliente.telefono,
        pedidos: 1,
        total: p.total,
        saldo: p.saldo,
      })
    }
  }
  return Array.from(map.values()).sort((a, b) => a.nombre.localeCompare(b.nombre))
}

function toEmbarqueEditable(embarque: EmbarqueDetalle): EmbarqueEditable {
  return {
    id: embarque.id,
    trabajador: embarque.trabajador,
    ruta: embarque.ruta,
    horaSalida: embarque.horaSalida,
    tipoMoto: embarque.tipoMoto,
    baseDinero: embarque.baseDinero,
    obs: embarque.obs,
    productos: (embarque.productos || []).map((p) => ({
      producto: p.producto,
      cargadas: p.cargadas,
      devueltas: p.devueltas ?? 0,
      cambios: p.cambios ?? 0,
      rotas: p.rotas ?? 0,
    })),
  }
}

export function EmbarqueClient({ embarque: initialEmbarque, trabajadores, rutas, userRole, userId }: EmbarqueClientProps) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { confirm, modal } = useConfirm()
  const [embarque, setEmbarque] = useState(initialEmbarque)
  const [pedidos, setPedidos] = useState(embarque.pedidos)
  const [estadoLecturaCarga, setEstadoLecturaCarga] = useState<EstadoLecturaCarga>('actualizada')
  const secuenciaLectura = useRef(0)
  const online = useOnlineStatus()
  const onlineAnterior = useRef(online)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [submittingAction, setSubmittingAction] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<'pedidos' | 'clientes' | 'fisico'>('pedidos')
  const [showAssignModal, setShowAssignModal] = useState(false)
  const [showEditModal, setShowEditModal] = useState(false)
  const [showRecargaModal, setShowRecargaModal] = useState(false)
  const [availablePedidos, setAvailablePedidos] = useState<Pedido[]>([])
  const [selectedPedidoIds, setSelectedPedidoIds] = useState<string[]>([])
  const [cantidadesElegidas,setCantidadesElegidas]=useState<CantidadesElegidas>({})
  const [verAsignacionParcial,setVerAsignacionParcial]=useState(false)
  const [loadingAvailable, setLoadingAvailable] = useState(false)
  const [maxUnidades, setMaxUnidades] = useState(70)
  const [historialModal, setHistorialModal] = useState<{ open: boolean; clienteId: string; clienteNombre: string }>({
    open: false,
    clienteId: '',
    clienteNombre: '',
  })
  // Fix #7 (Fase 5): el menú "Más acciones" era `hidden group-hover:block`
  // (no usable en touch). Ahora es un menú controlado por estado, abierto por
  // click y cerrado con click-outside (`pointerdown` cubre mouse + touch).
  const [actionsOpen, setActionsOpen] = useState(false)
  const actionsRef = useRef<HTMLDivElement>(null)

  // A.3.5: el límite de unidades se lee de config (mismo criterio que el modal
  // de creación). El "asignar pedidos" del detalle tenía 70 hardcodeado.
  useEffect(() => {
    fetch('/api/config?keys=MAX_UNIDADES_EMBARQUE', { credentials: 'include' })
      .then((r) => r.json())
      .then((data) => {
        const n = Number(data?.MAX_UNIDADES_EMBARQUE)
        if (Number.isInteger(n) && n > 0) setMaxUnidades(n)
      })
      .catch(() => {})
  }, [])

  // Cierra el menú de acciones al hacer click/tap fuera (side effect de DOM,
  // no React state — el setState vive dentro del listener, no del effect body).
  useEffect(() => {
    function onPointerDown(e: PointerEvent) {
      if (actionsRef.current && !actionsRef.current.contains(e.target as Node)) {
        setActionsOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [])

  const canManage = userRole === 'ADMIN' || userRole === 'ASISTENTE'
  // POST /api/embarques/[id]/botellones acepta ADMIN/ASISTENTE/REPARTIDOR,
  // pero `/embarques/[id]` está bloqueado para REPARTIDOR a nivel de proxy
  // (view:embarques no está en su matriz de permisos — ver src/lib/permissions.ts).
  // REPARTIDOR nunca llega a esta página, así que el botón de botellones
  // se limita a canManage aquí. Una vista de botellones para REPARTIDOR
  // requeriría una ruta dedicada bajo /repartidor, no reusar esta página.
  const canRegisterBotellon = canManage
  const canRegisterSustitucion = puedeRegistrarSustitucion(userRole, embarque.estado)
  const isEditable = embarque.estado === 'ABIERTO' || embarque.estado === 'EN_RUTA'
  const isOpen = embarque.estado === 'ABIERTO'
  const isEnRuta = embarque.estado === 'EN_RUTA'
  const isClosed = embarque.estado === 'CERRADO'
  const clientesUnicos = buildClientesResumen(pedidos)
  const ahora = useAhora()
  const gruposPedidos = useMemo(() => agruparPedidosDetalleEmbarque(pedidos, ahora), [pedidos, ahora])

  const marcarLecturaDesactualizada = useCallback(() => {
    ++secuenciaLectura.current
    setEstadoLecturaCarga('desactualizada')
  }, [])

  const refresh = useCallback(async () => {
    const secuencia = ++secuenciaLectura.current
    setEstadoLecturaCarga('actualizando')
    try {
      const res = await fetch(`/api/embarques/${embarque.id}?full=true&resumenFisico=true`, { credentials: 'include' })
      if (!res.ok) throw new Error('Lectura no disponible')
      const data = await res.json()
      if (!data.success || !data.embarque) throw new Error('Lectura no disponible')
      if (secuencia !== secuenciaLectura.current) return
      setEmbarque(data.embarque)
      setPedidos(data.embarque.pedidos || [])
      setEstadoLecturaCarga('actualizada')
    } catch {
      if (secuencia === secuenciaLectura.current) setEstadoLecturaCarga('desactualizada')
    }
  }, [embarque.id])

  useEffect(() => {
    const seReconecto = online && !onlineAnterior.current
    onlineAnterior.current = online
    if (seReconecto) void refresh()
  }, [online, refresh])

  // Realtime en detalle (Fase 5): antes solo la lista escuchaba embarque.*.
  // El detalle refresca cuando este embarque cambia (estado, asignación, etc.)
  // o cuando un pedido suyo cambia (entrega, pago, etc. desde otra sesión).
  useRealtimeListener(['embarque.updated', 'embarque.deleted'], (event) => {
    if (event.id === embarque.id) {
      refresh()
    }
  })
  useRealtimeListener(['pedido.updated', 'pedido.created'], (event) => {
    if (pedidos.some((p) => p.id === event.id)) {
      refresh()
    }
  })

  // Preparation Flow (Fase 4): `?step=` deep-linkea a la acción del siguiente
  // paso (desde el Command Center o tras crear un embarque). Se ejecuta una
  // vez y se limpia de la URL (mismo patrón que `?openEmbarque`), así un
  // refresh no la re-dispara.
  const stepParam = searchParams.get('step')
  const [stepHandled, setStepHandled] = useState<string | null>(null)
  // Abrir el modal correspondiente es un ajuste de estado durante el render
  // (guardado por `stepHandled`), no un efecto — mismo patrón que
  // `prevShowAssignModal` más abajo.
  if (stepParam && stepParam !== stepHandled && canManage) {
    setStepHandled(stepParam)
    if (stepParam === 'asignar') setShowAssignModal(true)
    else if (stepParam === 'editar' || stepParam === 'carga') setShowEditModal(true)
  }
  useEffect(() => {
    // Efectos externos (DOM / navegación), no React state:
    if (!stepParam) return
    if (stepParam === 'cerrar') {
      router.replace(`/embarques/${embarque.id}/cerrar`)
      return
    }
    if (stepParam === 'enviar' && canManage) {
      const btn = document.querySelector<HTMLButtonElement>('[data-testid="enviar-embarque-button"]')
      btn?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      btn?.focus()
    }
    router.replace(`/embarques/${embarque.id}`)
  }, [stepParam, canManage, embarque.id, router])

  const handleRemove = useCallback(async (pedido: PedidoResumen) => {
    if (!canManage || !isEditable) return
    const ok = await confirm({
      title: 'Quitar pedido del embarque',
      message: `¿Quitar el pedido #${pedido.numero} del embarque (ID #${embarque.numero})?`,
      description: 'El pedido volverá a estado PENDIENTE y podrá asignarse a otro embarque.',
      variant: 'warning',
      confirmLabel: 'Quitar',
      cancelLabel: 'Cancelar',
    })
    if (!ok) return

    setRemovingId(pedido.id)
    const result = await fetchResilient<{ success: boolean }>(
      `/api/embarques/${embarque.id}/pedidos/${pedido.id}`,
      { method: 'DELETE', localEndpoint: 'quitar-pedido-embarque' }
    )
    if (result.status === 'offline') {
      toast.info('Sin conexión. La remoción se guardó y se aplicará al recuperar la red.')
      marcarLecturaDesactualizada()
      setPedidos((prev) => prev.filter((p) => p.id !== pedido.id))
    } else if (result.status === 'error') {
      toast.error(result.error)
    } else {
      toast.success(`Pedido #${pedido.numero} removido del embarque`)
      setPedidos((prev) => prev.filter((p) => p.id !== pedido.id))
      await refresh()
    }
    setRemovingId(null)
  }, [canManage, isEditable, confirm, embarque.id, embarque.numero, refresh, marcarLecturaDesactualizada])

  const handleEnviar = async () => {
    if (!canManage || !isOpen) return
    const tienePedidos = pedidos.length > 0
    const ok = await confirm({
      title: 'Enviar embarque en ruta',
      message: tienePedidos
        ? `¿Enviar el embarque (ID #${embarque.numero}) en ruta? Se registrará la hora de salida.`
        : 'Este embarque no tiene pedidos. ¿Enviar en ruta para venta libre?',
      variant: 'warning',
      confirmLabel: 'Enviar en Ruta',
      cancelLabel: 'Cancelar',
    })
    if (!ok) return

    setSubmittingAction('enviar')
    const result = await fetchResilient<{ success: boolean; deduped?: boolean }>(
      `/api/embarques/${embarque.id}/enviar`,
      {
        method: 'POST',
        body: { offlineId: generateUUID() },
        localEndpoint: 'enviar-embarque',
      }
    )
    if (result.status === 'offline') {
      toast.info('Sin conexión. El envío se guardó y se aplicará al recuperar la red.')
      marcarLecturaDesactualizada()
    } else if (result.status === 'error') {
      toast.error(result.error)
    } else {
      toast.success('Embarque enviado en ruta')
      await refresh()
    }
    setSubmittingAction(null)
  }

  const handleCancelar = async () => {
    if (!canManage || !isOpen) return
    const ok = await confirm({
      title: 'Cancelar embarque',
      message: `¿Cancelar el embarque (ID #${embarque.numero})?`,
      description: 'Los pedidos volverán a estado PENDIENTE. Esta acción no se puede deshacer.',
      variant: 'destructive',
      confirmLabel: 'Cancelar Embarque',
      cancelLabel: 'Volver',
    })
    if (!ok) return

    setSubmittingAction('cancelar')
    const result = await fetchResilient<{ success: boolean }>(
      `/api/embarques/${embarque.id}`,
      {
        method: 'DELETE',
        body: { offlineId: generateUUID() },
        localEndpoint: 'cancelar-embarque',
      }
    )
    if (result.status === 'offline') {
      toast.info('Sin conexión. Cancelación guardada, se aplicará al recuperar la red.')
    } else if (result.status === 'error') {
      toast.error(result.error)
    } else {
      toast.success('Embarque cancelado')
      router.push('/embarques')
    }
    setSubmittingAction(null)
  }

  const handleEditar = () => {
    if (!canManage || !isOpen) return
    setShowEditModal(true)
  }

  const loadAvailablePedidos = useCallback(async () => {
    setLoadingAvailable(true)
    try {
      const pedidosRes = await fetch('/api/pedidos?all=true&incluirItemsEmbarque=true&estadoEntrega=PENDIENTE&estadoEntrega=NO_ENTREGADO&pageSize=1000', { credentials: 'include' })
      if (!pedidosRes.ok) throw new Error('No se pudo consultar los pedidos')
      const pedidosData = await pedidosRes.json()
      const allPedidos: Pedido[] = pedidosData.pedidos || pedidosData.data || []
      const disponibles = allPedidos.filter(
        p => esEstadoAsignableEmbarque(p.estadoEntrega ?? p.estado) && p.embarqueId == null
      )
      setAvailablePedidos(disponibles)
    } catch {
      toast.error('Error cargando pedidos disponibles')
    } finally {
      setLoadingAvailable(false)
    }
  }, [])

  const [prevShowAssignModal, setPrevShowAssignModal] = useState(showAssignModal)
  // Limpia la selección al abrir el modal, durante el render en vez de en
  // el efecto.
  if (showAssignModal !== prevShowAssignModal) {
    setPrevShowAssignModal(showAssignModal)
    if (showAssignModal) { setSelectedPedidoIds([]); setCantidadesElegidas({}); setVerAsignacionParcial(false) }
  }

  useEffect(() => {
    // Fetch de pedidos disponibles al abrir el modal — side effect de red
    // real, no derivable durante el render.
    if (showAssignModal) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      loadAvailablePedidos()
    }
  }, [showAssignModal, loadAvailablePedidos])

  const capacidadKg = embarque.capacidadKg || 500
  // La carga existente es mercancía a bordo, no un compromiso adicional.
  // Proyectar la misma obligación física pendiente que valida el servidor.
  const elegidosAsignacion=availablePedidos.filter(p=>selectedPedidoIds.includes(p.id))
  const libreAsignacion=embarque.resumenFisico?.verificacion==='VERIFICADA'?embarque.resumenFisico.disponibles:null
  const asignacion=calcularAsignacion(elegidosAsignacion,cantidadesElegidas,libreAsignacion)
  let proyeccionMision:ReturnType<typeof proyectarCompromisosAsignacion>|null=null
  try { proyeccionMision=proyectarCompromisosAsignacion(pedidos,asignacion.proyectados) } catch { /* reserva obsoleta */ }
  const bloquearAsignacion=asignacion.incorrecta||asignacion.faltantes.length>0||(!libreAsignacion&&asignacion.reservasParciales.length>0)||!proyeccionMision
  const { unidades: proyectadaTotal, pesoKg: proyectadaPeso } = proyeccionMision??{unidades:0,pesoKg:0}
  const capacidadProyectada = getCapacidadInfo(proyectadaTotal, proyectadaPeso, capacidadKg)
  const excedeUnidades = proyectadaTotal > maxUnidades

  const handleAsignar = async () => {
    if (!canManage || !isEditable || selectedPedidoIds.length === 0 || bloquearAsignacion) return
    setSubmittingAction('asignar')
    const result = await fetchResilient<{ success: boolean; embarque?: EmbarqueDetalle; error?: { message?: string } }>(
      `/api/embarques/${embarque.id}`,
      {
        method: 'PUT',
        body: { pedidoIds: selectedPedidoIds, offlineId: generateUUID(), ...(asignacion.reservasParciales.length?{reservaOperacionId:generateUUID(),reservasParciales:asignacion.reservasParciales}:{}) },
        localEndpoint: 'asignar-pedidos-embarque',
      }
    )
    if (result.status === 'offline') {
      toast.info('Sin conexión. Asignación guardada, se enviará al recuperar la red.')
      marcarLecturaDesactualizada()
      setShowAssignModal(false)
    } else if (result.status === 'error') {
      toast.error(result.error)
    } else {
      toast.success('Pedidos asignados')
      setShowAssignModal(false)
      await refresh()
    }
    setSubmittingAction(null)
  }

  const normales = pedidos.filter((p) => p.origen !== 'VENTA_LIBRE')
  const libres = pedidos.filter((p) => p.origen === 'VENTA_LIBRE')

  const siguientePaso = derivarSiguientePaso({
    estado: embarque.estado,
    tienePedidos: pedidos.length > 0,
    totalUnidadesCarga:
      embarque.totalPacas ??
      (embarque.productos || []).reduce((s, p) => s + p.cargadas, 0),
  })

  const ejecutarSiguientePaso = () => {
    switch (siguientePaso.accion) {
      case 'REGISTRAR_CARGA':
        handleEditar()
        break
      case 'ASIGNAR_PEDIDOS':
        setShowAssignModal(true)
        break
      case 'ENVIAR':
        void handleEnviar()
        break
      case 'CERRAR':
        router.push(`/embarques/${embarque.id}/cerrar`)
        break
      default:
        break
    }
  }

  return (
    <div className="min-h-screen bg-gray-50 pb-10">
      <div className="max-w-6xl mx-auto p-4 md:p-6 space-y-6">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <Link
              href="/embarques"
              className="text-sm text-blue-600 hover:text-blue-800 hover:underline inline-flex items-center gap-1 mb-2"
            >
              ← Volver a embarques
            </Link>
            <div className="flex items-center gap-3 flex-wrap">
              <h1 className="text-2xl font-bold text-gray-800">
                {embarque.trabajador.nombre} · {etiquetaViajeJornada(embarque)}
              </h1>
              <span className={`px-2 py-1 rounded-full text-xs font-medium ${BADGES[siguientePaso.fase]}`}>
                {LABELS[siguientePaso.fase]}
              </span>
            </div>
            <p className="text-gray-500 mt-1">
              ID #{embarque.numero}{embarque.jornadaDespacho && ` · ${embarque.jornadaDespacho.slice(0, 10)}`}
              {embarque.ruta && <span className="text-blue-600 font-medium"> · {embarque.ruta.nombre}</span>}
              {embarque.tipoMoto && <span className="text-gray-400"> · {embarque.tipoMoto}</span>}
            </p>
          </div>
          {embarque.capacidadInfo && (
            <div className={`flex items-center gap-2 px-4 py-3 rounded-xl border ${embarque.capacidadInfo.color}`}>
              <span className="text-xl">{embarque.capacidadInfo.icon}</span>
              <div>
                <p className="text-sm font-medium">{embarque.capacidadInfo.label}</p>
                <p className="text-xs">
                  {embarque.capacidadInfo.total} u. · {embarque.capacidadInfo.pesoKg.toFixed(1)}kg / {embarque.capacidadInfo.capacidadKg}kg
                </p>
              </div>
            </div>
          )}
        </div>

        {siguientePaso.label && (
          <button
            data-testid="preparacion-siguiente-paso"
            onClick={canManage ? ejecutarSiguientePaso : undefined}
            disabled={!canManage}
            className={`flex items-center gap-2 px-4 py-3 rounded-xl border text-sm w-full text-left transition ${
              canManage
                ? 'bg-blue-50 border-blue-200 text-blue-800 hover:bg-blue-100 cursor-pointer'
                : 'bg-gray-50 border-gray-200 text-gray-600 cursor-default'
            }`}
          >
            <span aria-hidden="true">➜</span>
            <span>Siguiente paso: {siguientePaso.label}</span>
          </button>
        )}

        {/* Estado operativo (Fase 5): excepciones abiertas — recovery pendiente,
            faltante de caja, discrepancia física. Se oculta solo si no hay nada. */}
        <EstadoOperativo
          embarqueId={embarque.id}
          deudas={embarque.deudas}
          responsibilityCases={embarque.responsibilityCases}
          productos={embarque.productos}
          trabajadorId={embarque.trabajador.id}
          onGoFisico={() => setActiveTab('fisico')}
          puedeRevisarCasos={canManage}
        />

        {/* #1319: casos ya resueltos, de solo lectura (decisión del dueño: «Mostrar historial»). */}
        <HistorialCasos casos={embarque.casosResueltos} />

        {userRole === 'ADMIN' && <ComandoRutaPendientePanel ownerId={userId ?? ''} embarqueId={embarque.id} accion="recarga" onDone={()=>void refresh()} />}
        {showRecargaModal && userRole === 'ADMIN' && isEnRuta && <RecargaModal userId={userId ?? ''} embarqueId={embarque.id} onClose={() => setShowRecargaModal(false)} onDone={() => { setShowRecargaModal(false); void refresh() }} />}

        {/* Action bar */}
        {canManage && (isOpen || isEnRuta) && (
          <div className="flex items-center gap-2">
            <button
              data-testid={isOpen ? 'enviar-embarque-button' : 'cerrar-embarque-button'}
              onClick={() => { if (isOpen) void handleEnviar(); else router.push(`/embarques/${embarque.id}/cerrar`) }}
              disabled={submittingAction === 'enviar'}
              className="flex-1 md:flex-none px-5 py-2.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition font-medium disabled:opacity-50"
            >
              {submittingAction === 'enviar' ? 'Enviando...' : isOpen ? 'Enviar en Ruta →' : 'Cerrar y Cuadrar →'}
            </button>
            <div className="relative" ref={actionsRef}>
              <button
                data-testid="embarque-actions-menu"
                className="px-3 py-2.5 border rounded-lg hover:bg-gray-50 transition"
                aria-label="Más acciones"
                aria-haspopup="menu"
                aria-expanded={actionsOpen}
                onClick={() => setActionsOpen((v) => !v)}
              >
                ⋯
              </button>
              {actionsOpen && (
                <div className="absolute right-0 top-full mt-1 w-56 bg-white rounded-lg shadow-lg border py-1 z-10">
                  {isOpen && (
                    <>
                      <button
                        data-testid="asignar-pedidos-button"
                        onClick={() => {
                          setActionsOpen(false)
                          setShowAssignModal(true)
                        }}
                        className="w-full text-left px-4 py-2 text-sm hover:bg-gray-50 transition"
                      >
                        Asignar pedidos
                      </button>
                      <button
                        data-testid="editar-embarque-button"
                        onClick={() => {
                          setActionsOpen(false)
                          handleEditar()
                        }}
                        className="w-full text-left px-4 py-2 text-sm hover:bg-gray-50 transition"
                      >
                        Editar
                      </button>
                      <hr className="my-1" />
                      <button
                        data-testid="cancelar-embarque-button"
                        onClick={() => {
                          setActionsOpen(false)
                          handleCancelar()
                        }}
                        disabled={submittingAction === 'cancelar'}
                        className="w-full text-left px-4 py-2 text-sm text-red-600 hover:bg-red-50 transition disabled:opacity-50"
                      >
                        {submittingAction === 'cancelar' ? 'Cancelando...' : 'Cancelar embarque'}
                      </button>
                    </>
                  )}
                  {userRole === 'ADMIN' && isEnRuta && (
                    <button type="button" className="w-full text-left px-4 py-2 text-sm hover:bg-gray-50" onClick={() => { setActionsOpen(false); setShowRecargaModal(true) }}>Registrar recarga</button>
                  )}
                  {isEnRuta && (
                    <button
                      data-testid="asignar-pedidos-button"
                      onClick={() => {
                        setActionsOpen(false)
                        setShowAssignModal(true)
                      }}
                      className="w-full text-left px-4 py-2 text-sm hover:bg-gray-50 transition"
                    >
                      Asignar pedidos
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Closed summary */}
        {isClosed && (
          <div className="bg-white p-4 rounded-xl shadow border-l-4 border-gray-400">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-gray-800">Embarque cerrado</p>
                <p className="text-xs text-gray-500">
                  {embarque.horaLlegada
                    ? `Llegada: ${new Date(embarque.horaLlegada).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}`
                    : 'Cierre registrado'}
                  {embarque.dineroEntregado > 0 && ` · Dinero entregado: `}
                  {embarque.dineroEntregado > 0 && (
                    <MoneyDisplay value={embarque.dineroEntregado} userRole={userRole} />
                  )}
                </p>
              </div>
              <Link
                href={`/embarques/${embarque.id}/cerrar`}
                data-testid="ver-cierre-button"
                className="px-4 py-2 text-sm text-blue-600 bg-blue-50 rounded-lg hover:bg-blue-100 transition font-medium"
              >
                Ver cierre completo →
              </Link>
            </div>
            {embarque.deudas && embarque.deudas.length > 0 && (
              <div className="mt-3 pt-3 border-t space-y-2">
                {embarque.deudas.map((deuda) => (
                  <div key={deuda.id} className="flex items-center justify-between text-sm">
                    <div className="flex items-center gap-2">
                      <span className="text-amber-600">💳</span>
                      <span className="text-gray-700">Deuda generada por faltante de caja</span>
                      <span className="text-xs text-gray-400">({deuda.descripcion})</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-semibold text-gray-800"><MoneyDisplay value={deuda.montoOriginal} userRole={userRole} /></span>
                      <Link
                        href={`/trabajadores/${embarque.trabajador.id}`}
                        className="text-xs text-blue-600 hover:underline"
                      >
                        Ver trabajador →
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Meta */}
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
          <div className="bg-white p-3 rounded-xl shadow">
            <p className="text-xs text-gray-500">Pedidos</p>
            <p className="text-xl font-bold text-gray-800">{pedidos.length}</p>
          </div>
          <div className="bg-white p-3 rounded-xl shadow">
            <p className="text-xs text-gray-500">Programados</p>
            <p className="text-xl font-bold text-green-600">{normales.length}</p>
          </div>
          <div className="bg-white p-3 rounded-xl shadow">
            <p className="text-xs text-gray-500">Ventas libres</p>
            <p className="text-xl font-bold text-purple-600">{libres.length}</p>
          </div>
        </div>

        <ResumenCargaFisica resumen={embarque.resumenFisico} estadoLectura={online ? estadoLecturaCarga : 'desactualizada'} />

        {/* Tabs */}
        <div className="bg-white rounded-xl shadow overflow-hidden">
          <div className="px-4 pt-4 pb-2 border-b">
            <h2 className="text-lg font-semibold text-gray-800">Pedidos asignados</h2>
          </div>
          <div className="grid grid-cols-3 border-b">
            <button
              data-testid="tab-pedidos"
              onClick={() => setActiveTab('pedidos')}
              aria-expanded={activeTab === 'pedidos'}
              className={`min-h-11 min-w-0 px-1.5 sm:px-3 py-3 text-xs sm:text-sm font-medium text-center break-words transition border-b-2 ${
                activeTab === 'pedidos'
                  ? 'text-blue-600 border-blue-600 bg-blue-50/50'
                  : 'text-gray-500 hover:text-gray-700 hover:bg-gray-50 border-transparent'
              }`}
            >
              Pedidos ({pedidos.length})
            </button>
            <button
              data-testid="tab-clientes"
              onClick={() => setActiveTab('clientes')}
              aria-expanded={activeTab === 'clientes'}
              className={`min-h-11 min-w-0 px-1.5 sm:px-3 py-3 text-xs sm:text-sm font-medium text-center break-words transition border-b-2 ${
                activeTab === 'clientes'
                  ? 'text-blue-600 border-blue-600 bg-blue-50/50'
                  : 'text-gray-500 hover:text-gray-700 hover:bg-gray-50 border-transparent'
              }`}
            >
              Clientes ({clientesUnicos.length})
            </button>
            <button
              data-testid="tab-fisico"
              onClick={() => setActiveTab('fisico')}
              aria-expanded={activeTab === 'fisico'}
              className={`min-h-11 min-w-0 px-1.5 sm:px-3 py-3 text-xs sm:text-sm font-medium text-center break-words transition border-b-2 ${
                activeTab === 'fisico'
                  ? 'text-blue-600 border-blue-600 bg-blue-50/50'
                  : 'text-gray-500 hover:text-gray-700 hover:bg-gray-50 border-transparent'
              }`}
            >
              Físico
            </button>
          </div>

          {activeTab === 'fisico' ? (
            <LedgerTab
              embarqueId={embarque.id}
              userId={userId ?? undefined}
              canManage={canManage}
              canRegisterBotellon={canRegisterBotellon}
              canRegisterSustitucion={canRegisterSustitucion}
              pedidos={pedidos.map((p) => ({ id: p.id, numero: p.numero }))}
              pedidosBotellon={pedidos.map((p) => ({
                id: p.id,
                numero: p.numero,
                cliente: p.nombreNegocioCli || [p.nombreCli ?? p.cliente?.nombre, p.cliente?.apellido].filter(Boolean).join(' ') || 'Cliente',
                estadoEntrega: p.estadoEntrega,
                botellones: (p.cBotellonFabPed || 0) + (p.cBotellonDomPed || 0),
                botellonesEntregados: (p.cBotellonFabEnt || 0) + (p.cBotellonDomEnt || 0),
                recogerBotellon: p.recogerBotellon === true,
              }))}
            />
          ) : activeTab === 'pedidos' ? (
            <>
              {/* Desktop table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left">
                  <thead className="bg-gray-50 text-xs text-gray-500 uppercase">
                    <tr>
                      <th className="px-4 py-3">#</th>
                      <th className="px-4 py-3">Cliente</th>
                      <th className="px-4 py-3">Productos</th>
                      <th className="px-4 py-3">Total</th>
                      <th className="px-4 py-3 text-right">Pago</th>
                      <th className="px-4 py-3 text-center">Estado</th>
                      <th className="px-4 py-3 text-right">Acciones</th>
                    </tr>
                  </thead>
                  {gruposPedidos.map(grupo => (
                    <tbody key={grupo.clave} className="divide-y divide-gray-100" data-testid="grupo-barrio-pedidos-desktop">
                      <tr className="bg-slate-50">
                        <th scope="rowgroup" colSpan={7} className="px-4 py-2 text-sm font-semibold text-gray-700">
                          {grupo.nombre} · {grupo.pedidos.length} {grupo.pedidos.length === 1 ? 'pedido' : 'pedidos'}
                        </th>
                      </tr>
                    {grupo.pedidos.map((pedido) => (
                      <tr key={pedido.id} className="hover:bg-gray-50">
                        <td className="px-4 py-3 text-sm font-medium text-gray-500">#{pedido.numero}</td>
                        <td className="px-4 py-3">
                          <PedidoClienteDisplay
                            clienteId={pedido.clienteId || pedido.cliente?.id || ''}
                            nombreCli={pedido.nombreCli || pedido.cliente?.nombre || 'Sin cliente'}
                            apellidoCli={pedido.apellidoCli || pedido.cliente?.apellido}
                            negocioId={pedido.negocioId}
                            nombreNegocioCli={pedido.nombreNegocioCli}
                            variant="row"
                          />
                          {/* FIX: antes mostraba siempre pedido.cliente?.barrio, ignorando
                              negocioId — un pedido a un negocio con dirección propia mostraba
                              el barrio del cliente dueño, no el del negocio. */}
                          {pedido.direccionTexto || pedido.barrioTexto ? (
                            <p className="text-xs text-gray-400">
                              {[pedido.direccionTexto, pedido.barrioTexto].filter(Boolean).join(' — ')}
                            </p>
                          ) : (
                            <DireccionIndicator
                              direccion={pedido.direccionTexto}
                              barrio={pedido.barrioTexto}
                              linkUbicacion={pedido.linkUbicacionEfectivo}
                            />
                          )}
                          {(pedido.direccionTexto || pedido.barrioTexto) && pedido.linkUbicacionEfectivo && (
                            <a href={pedido.linkUbicacionEfectivo} target="_blank" rel="noopener noreferrer" className="inline-flex text-xs text-blue-700 underline">
                              📍 Ver ubicación en Maps
                            </a>
                          )}
                          {pedido.cliente?.telefono && (
                            <p className="text-xs text-gray-400">{pedido.cliente.telefono}</p>
                          )}
                          {esHoraValida(pedido.entregaNoAntesDe) && <p className="text-xs text-gray-600">Hora acordada: {pedido.entregaNoAntesDe}</p>}
                        </td>
                        <td className="px-4 py-3"><PedidoItems pedido={pedido} /></td>
                        <td className="px-4 py-3 text-sm font-medium text-gray-800"><MoneyDisplay value={pedido.total} userRole={userRole} /></td>
                        <td className="px-4 py-3 text-right"><PagoCell pedido={pedido} userRole={userRole} /></td>
                        <td className="px-4 py-3 text-center">{getEstadoEntregaBadge(pedido.estadoEntrega)}</td>
                        <td className="px-4 py-3 text-right">
                          <div className="flex justify-end gap-2">
                            {pedido.cliente && (
                              <button
                                onClick={() => {
                                  const { id, nombre } = pedido.cliente!
                                  setHistorialModal({ open: true, clienteId: id, clienteNombre: nombre })
                                }}
                                className="text-xs text-purple-600 hover:text-purple-800 px-2 py-1 rounded hover:bg-purple-50 transition"
                              >
                                Historial
                              </button>
                            )}
                            <Link
                              href={`/pedidos?openPedido=${pedido.id}`}
                              className="text-xs text-blue-600 hover:text-blue-800 px-2 py-1 rounded hover:bg-blue-50 transition"
                            >
                              Ver pedido
                            </Link>
                            {canManage && isEditable && (
                              <button
                                onClick={() => handleRemove(pedido)}
                                disabled={removingId === pedido.id}
                                className="text-xs text-red-600 hover:text-red-800 px-2 py-1 rounded hover:bg-red-50 transition disabled:opacity-50"
                              >
                                {removingId === pedido.id ? '...' : 'Quitar'}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                    </tbody>
                  ))}
                    {pedidos.length === 0 && (
                      <tbody><tr>
                        <td colSpan={7} className="px-4 py-8 text-center text-sm text-gray-500">
                          Sin pedidos asignados
                        </td>
                      </tr></tbody>
                    )}
                </table>
              </div>

              {/* Mobile cards */}
              <div className="md:hidden divide-y divide-gray-200">
                {gruposPedidos.map(grupo => (
                  <section key={grupo.clave} data-testid="grupo-barrio-pedidos-mobile">
                    <h3 className="bg-slate-50 px-4 py-3 text-sm font-semibold text-gray-700">
                      {grupo.nombre} · {grupo.pedidos.length} {grupo.pedidos.length === 1 ? 'pedido' : 'pedidos'}
                    </h3>
                    <div className="divide-y divide-gray-100">
                {grupo.pedidos.map((pedido) => (
                  <div key={pedido.id} className="p-4 hover:bg-gray-50">
                    <div className="flex justify-between items-start mb-2">
                      <div>
                        <p className="text-sm font-bold text-gray-800">#{pedido.numero}</p>
                        <PedidoClienteDisplay
                          clienteId={pedido.clienteId || pedido.cliente?.id || ''}
                          nombreCli={pedido.nombreCli || pedido.cliente?.nombre || 'Sin cliente'}
                          apellidoCli={pedido.apellidoCli || pedido.cliente?.apellido}
                          negocioId={pedido.negocioId}
                          nombreNegocioCli={pedido.nombreNegocioCli}
                          variant="card"
                        />
                        {pedido.direccionTexto || pedido.barrioTexto ? (
                          <p className="text-xs text-gray-400">
                            {[pedido.direccionTexto, pedido.barrioTexto].filter(Boolean).join(' — ')}
                          </p>
                        ) : (
                          <DireccionIndicator
                            direccion={pedido.direccionTexto}
                            barrio={pedido.barrioTexto}
                            linkUbicacion={pedido.linkUbicacionEfectivo}
                          />
                        )}
                        {(pedido.direccionTexto || pedido.barrioTexto) && pedido.linkUbicacionEfectivo && (
                          <a href={pedido.linkUbicacionEfectivo} target="_blank" rel="noopener noreferrer" className="inline-flex text-xs text-blue-700 underline">
                            📍 Ver ubicación en Maps
                          </a>
                        )}
                        {pedido.cliente?.telefono && (
                          <p className="text-xs text-gray-400">{pedido.cliente.telefono}</p>
                        )}
                        {esHoraValida(pedido.entregaNoAntesDe) && <p className="text-xs text-gray-600">Hora acordada: {pedido.entregaNoAntesDe}</p>}
                      </div>
                      {getEstadoEntregaBadge(pedido.estadoEntrega)}
                    </div>
                    <div className="mb-2"><PedidoItems pedido={pedido} /></div>
                    <div className="flex justify-between items-center text-sm">
                      <span className="font-medium text-gray-800"><MoneyDisplay value={pedido.total} userRole={userRole} /></span>
                      <PagoCell pedido={pedido} userRole={userRole} />
                    </div>
                    <div className="flex gap-2 mt-3">
                      {pedido.cliente && (
                        <button
                          onClick={() => {
                            const { id, nombre } = pedido.cliente!
                            setHistorialModal({ open: true, clienteId: id, clienteNombre: nombre })
                          }}
                          className="flex-1 text-center text-xs text-purple-600 hover:text-purple-800 px-2 py-2 rounded bg-purple-50 transition"
                        >
                          Historial
                        </button>
                      )}
                      <Link
                        href={`/pedidos?openPedido=${pedido.id}`}
                        className="flex-1 text-center text-xs text-blue-600 hover:text-blue-800 px-2 py-2 rounded bg-blue-50 transition"
                      >
                        Ver pedido
                      </Link>
                      {canManage && isEditable && (
                        <button
                          onClick={() => handleRemove(pedido)}
                          disabled={removingId === pedido.id}
                          className="flex-1 text-center text-xs text-red-600 hover:text-red-800 px-2 py-2 rounded bg-red-50 transition disabled:opacity-50"
                        >
                          {removingId === pedido.id ? '...' : 'Quitar'}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                    </div>
                  </section>
                ))}
                {pedidos.length === 0 && (
                  <p className="p-6 text-center text-sm text-gray-500">Sin pedidos asignados</p>
                )}
              </div>
            </>
          ) : (
            <>
              {/* Desktop clientes table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left">
                  <thead className="bg-gray-50 text-xs text-gray-500 uppercase">
                    <tr>
                      <th className="px-4 py-3">Cliente</th>
                      <th className="px-4 py-3">Pedidos</th>
                      <th className="px-4 py-3">Total</th>
                      <th className="px-4 py-3">Saldo</th>
                      <th className="px-4 py-3 text-right">Acciones</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {clientesUnicos.map((c) => (
                      <tr key={c.id} className="hover:bg-gray-50">
                        <td className="px-4 py-3">
                          <p className="text-sm font-medium text-gray-800">{c.nombre}</p>
                          <p className="text-xs text-gray-400">{c.barrio || c.telefono || ''}</p>
                        </td>
                        <td className="px-4 py-3 text-sm text-gray-700">{c.pedidos}</td>
                        <td className="px-4 py-3 text-sm font-medium text-gray-800"><MoneyDisplay value={c.total} userRole={userRole} /></td>
                        <td className="px-4 py-3 text-sm font-semibold text-red-600"><MoneyDisplay value={c.saldo} userRole={userRole} /></td>
                        <td className="px-4 py-3 text-right">
                          <button
                            data-testid="cliente-historial-button"
                            onClick={() => setHistorialModal({ open: true, clienteId: c.id, clienteNombre: c.nombre })}
                            className="text-xs text-purple-600 hover:text-purple-800 px-2 py-1 rounded hover:bg-purple-50 transition"
                          >
                            Ver historial
                          </button>
                        </td>
                      </tr>
                    ))}
                    {clientesUnicos.length === 0 && (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-sm text-gray-500">
                          Sin clientes asignados
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Mobile clientes cards */}
              <div className="md:hidden divide-y divide-gray-100">
                {clientesUnicos.map((c) => (
                  <div key={c.id} className="p-4 hover:bg-gray-50">
                    <p className="text-sm font-medium text-gray-800">{c.nombre}</p>
                    <p className="text-xs text-gray-400">{c.barrio || c.telefono || ''}</p>
                    <div className="grid grid-cols-3 gap-2 mt-2 text-sm">
                      <div>
                        <p className="text-xs text-gray-500">Pedidos</p>
                        <p className="font-medium text-gray-800">{c.pedidos}</p>
                      </div>
                      <div>
                        <p className="text-xs text-gray-500">Total</p>
                        <p className="font-medium text-gray-800"><MoneyDisplay value={c.total} userRole={userRole} /></p>
                      </div>
                      <div>
                        <p className="text-xs text-gray-500">Saldo</p>
                        <p className="font-medium text-red-600"><MoneyDisplay value={c.saldo} userRole={userRole} /></p>
                      </div>
                    </div>
                    <button
                      data-testid="mobile-cliente-historial-button"
                      onClick={() => setHistorialModal({ open: true, clienteId: c.id, clienteNombre: c.nombre })}
                      className="mt-3 w-full text-center text-xs text-purple-600 hover:text-purple-800 px-2 py-2 rounded bg-purple-50 transition"
                    >
                      Ver historial
                    </button>
                  </div>
                ))}
                {clientesUnicos.length === 0 && (
                  <p className="p-6 text-center text-sm text-gray-500">Sin clientes asignados</p>
                )}
              </div>
            </>
          )}
        </div>

        {embarque.obs && (
          <div className="bg-white p-4 rounded-xl shadow">
            <p className="text-xs text-gray-500 uppercase font-medium mb-1">Observaciones</p>
            <p className="text-sm text-gray-700">{embarque.obs}</p>
          </div>
        )}
      </div>

      {/* Assign modal */}
      <Modal open={showAssignModal} onClose={() => setShowAssignModal(false)} className="bg-white rounded-xl p-6 w-full max-w-2xl max-h-[80vh] overflow-y-auto">
        <h2 className="text-xl font-bold mb-4">Asignar pedidos</h2>
        {loadingAvailable ? (
          <p className="text-sm text-gray-500">Cargando pedidos...</p>
        ) : availablePedidos.length === 0 ? (
          <p className="text-sm text-gray-500">No hay pedidos pendientes disponibles.</p>
        ) : (
          <div className="space-y-2 max-h-96 overflow-y-auto">
            {[
              ...availablePedidos.filter(p => p.prioridadRecuperacion),
              ...availablePedidos.filter(p => !p.prioridadRecuperacion && esPedidoAtrasado(p)),
              ...availablePedidos.filter(p => !p.prioridadRecuperacion && !esPedidoAtrasado(p)),
            ].map((p) => {
              const atrasado = esPedidoAtrasado(p)
              const nombre = getPedidoClienteDisplay({
                clienteId: p.clienteId ?? p.cliente?.id ?? '',
                nombreCli: p.nombreCli ?? p.cliente?.nombre ?? '',
                apellidoCli: p.apellidoCli ?? p.cliente?.apellido,
                negocioId: p.negocioId,
                nombreNegocioCli: p.nombreNegocioCli,
              })
              const pendiente = pedidoParaCargaPendiente(p)
              const cantidades = [
                ['PACA_AGUA', 'agua'], ['PACA_HIELO', 'hielo'], ['BOTELLON', 'botellón'],
                ['BOLSA_AGUA', 'bolsa de agua'], ['BOLSA_HIELO', 'bolsa de hielo'],
              ] as const
              const detalle = cantidades.map(([producto, etiqueta]) => ({
                cantidad: cantidadFisicaProductoPedido(pendiente, producto), etiqueta,
              })).filter(linea => linea.cantidad > 0).map(linea => `${linea.cantidad} ${linea.etiqueta}`).join(' · ')
              return (
                <label key={p.id} className={`flex items-center gap-3 p-3 border rounded-lg hover:bg-gray-50 cursor-pointer ${atrasado ? 'border-amber-300 bg-amber-50/50' : ''}`}>
                  <input
                    type="checkbox"
                    checked={selectedPedidoIds.includes(p.id)}
                    onChange={(e) => {
                      setSelectedPedidoIds((prev) =>
                        e.target.checked ? [...prev, p.id] : prev.filter((id) => id !== p.id)
                      )
                    }}
                  />
                  <div className="flex-1">
                    <p className="text-sm font-medium flex items-center gap-1.5">
                      #{p.numero} — {nombre.nombrePrincipal}
                      {p.prioridadRecuperacion && <span className="text-xs rounded bg-amber-100 px-1 text-amber-800">Recuperar primero</span>}
                      {atrasado && (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-amber-100 text-amber-700">
                          Atrasado
                        </span>
                      )}
                    </p>
                    <p className="text-xs text-gray-500">
                      {nombre.subtextoPersona && <>{nombre.subtextoPersona} · </>}
                      {detalle || 'Sin unidades pendientes'}
                      {p.fecha && <> · {formatAntiguedad(p.fecha)}</>}
                    </p>
                  </div>
                </label>
              )
            })}
          </div>
        )}
        {selectedPedidoIds.length>0&&(verAsignacionParcial||bloquearAsignacion||asignacion.reservasParciales.length>0) && <AsignacionParcialEditor pedidos={elegidosAsignacion} cantidades={cantidadesElegidas} onChange={setCantidadesElegidas} libre={libreAsignacion} disabled={submittingAction==='asignar'}/>}
        {selectedPedidoIds.length>0&&!verAsignacionParcial&&!bloquearAsignacion&&asignacion.reservasParciales.length===0&&<button type="button" className="mt-3 text-sm text-blue-700 underline" onClick={()=>setVerAsignacionParcial(true)}>Asignar solo parte de un pedido</button>}
        {selectedPedidoIds.length > 0 && (
          <div className={`mt-4 p-3 rounded-lg text-sm ${capacidadProyectada.color} bg-opacity-10`}>
            <p className="font-medium">{!proyeccionMision?'Compromisos sin verificar; actualiza el embarque.':<>Compromisos pendientes: {proyectadaTotal} u. · {proyectadaPeso.toFixed(1)}kg</>}</p>
            <p className="text-xs">{capacidadProyectada.label} ({capacidadProyectada.porcentaje.toFixed(0)}%)</p>
            {excedeUnidades && <p className="text-xs text-red-600 font-medium">Excede límite operativo de {maxUnidades} unidades</p>}
          </div>
        )}
        <div className="flex gap-3 mt-6">
          <button
            onClick={() => setShowAssignModal(false)}
            className="flex-1 px-4 py-2 border rounded-lg hover:bg-gray-50"
          >
            Cancelar
          </button>
          <button
            onClick={handleAsignar}
            disabled={selectedPedidoIds.length === 0 || submittingAction === 'asignar' || excedeUnidades || bloquearAsignacion}
            className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {submittingAction === 'asignar' ? 'Asignando...' : 'Asignar'}
          </button>
        </div>
      </Modal>

      {/* Edit modal */}
      <EmbarqueFormModal
        open={showEditModal}
        onClose={() => setShowEditModal(false)}
        onSaved={async () => {
          setShowEditModal(false)
          await refresh()
        }}
        trabajadores={trabajadores}
        rutas={rutas}
        mode="edit"
        embarque={toEmbarqueEditable(embarque)}
      />

      <ClienteHistorialModal
        open={historialModal.open}
        onClose={() => setHistorialModal((prev) => ({ ...prev, open: false }))}
        clienteId={historialModal.clienteId}
        clienteNombre={historialModal.clienteNombre}
      />
      {modal}
    </div>
  )
}
