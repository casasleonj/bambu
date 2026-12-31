'use client'

import { generateUUID } from '@/lib/uuid'
import { useState, useEffect, useCallback, useRef } from 'react'
import Image from 'next/image'
import { toast } from 'sonner'
import { usePollingRefetch } from '@/hooks/use-polling-refetch'
import { useRealtimeListener } from '@/hooks/use-realtime-listener'
import { formatCurrency } from '@/lib/utils'
import { Modal } from '@/components/modal'
import { offlineDb, queuePedidoOffline, leerColaPropia, type FailedItem } from '@/lib/db/offline'
import { leerBorradorVentaLibre, mensajeFalloParaUsuario } from '@/lib/db/mensaje-fallo-usuario'
import { syncWithServer } from '@/lib/db/sync'
import { useOnlineStatus } from '@/hooks/use-online-status'
import { logger } from '@/lib/logger'
import { PRODUCTO_INFO, getProductosForCanal } from '@/lib/prices'
import { getProductoIconConfig } from '@/lib/producto-iconos'
import { fetchResilient } from '@/lib/fetch-resilient'
import { TotalPedidoRepartidor } from './total-pedido-repartidor'
import { useGpsCapture } from '@/hooks/use-gps-capture'
import { formatGPSError } from '@/lib/gps'
import { compressImage } from '@/lib/image-compress'
import { PedidoClienteDisplay } from '@/components/pedido-cliente-display'
import { DireccionIndicator } from '@/components/direccion-indicator'
import { conservarComandoRuta, resolverComandoRuta, resultadoInciertoRuta, leerComandoRuta, marcarRevisionComandoRuta } from '@/lib/db/comando-ruta'
import { useComandoRuta } from '@/hooks/use-comando-ruta'
import { ComandoRutaPendientePanel, ComandosRutaAnteriores } from '@/components/comando-ruta-pendiente-panel'
import { EntregaCobroSheet, type PedidoParaEntregar } from './entrega-cobro-sheet'
import { RecogidaBotellon } from './recogida-botellon'
import { botellonesDelPedido } from '@/modules/embarques/domain/services/botellones.service'
import type { DeudasRuta } from '@/lib/cobro-entrega'
import { etiquetaViajeJornada } from '@/lib/embarque-jornada'
import { useAhora } from '@/hooks/use-ahora'
import { ordenarPorFranja, textoTiempoRestante } from '@/lib/pedidos-franja'

interface RecogidaBotellonServidor { pedidoId: string; recogidoAt: string; enEsteEmbarque: boolean }

/** #353: recogidas de botellón de los pedidos del embarque. `null` si no se pudo leer (se reintenta al refrescar). */
async function leerRecogidasBotellon(embarqueId: string): Promise<RecogidaBotellonServidor[] | null> {
  try {
    const res = await fetch(`/api/embarques/${embarqueId}/botellones`, { credentials: 'include' })
    if (!res.ok) return null
    const data = (await res.json()) as { success?: boolean; recogidas?: RecogidaBotellonServidor[] }
    return data.success && Array.isArray(data.recogidas) ? data.recogidas : null
  } catch {
    return null
  }
}

interface RepartidorClientProps {
  trabajador: { id: string; nombre: string }
  embarque: {
    id: string
    numero: number
    numeroDia?: number
    numeroViajeDia?: number | null
    jornadaDespacho?: string | null
    estado?: string
    ruta?: { nombre: string } | null
    pacasAgua: number
    pacasHielo: number
    codigoVisita?: string | null
    // Bloque 2: orden optimizado por TSP.
    ordenVisita?: {
      pedidoIds: string[]
      distanciaKm: number
      iteraciones: number
      sinCoords: string[]
      generadoEn: string
    } | null
    optimizadoEn?: string | null
      pedidos: Array<{
        id: string
        numero: number
        clienteId: string
        negocioId?: string | null
        nombreCli: string
        apellidoCli?: string | null
        nombreNegocioCli?: string | null
        // Coords efectivas del pedido (negocio gana, fallback cliente).
        lat?: number | null
        lng?: number | null
        // Dirección de texto + link de Maps efectivos (misma prioridad
        // que lat/lng: negocio gana, fallback cliente).
        direccionTexto?: string
        barrioTexto?: string
        linkUbicacionEfectivo?: string | null
        cliente: {
          id: string
          nombre: string
          telefono: string
          direccion?: string | null
          lat?: number | null
          lng?: number | null
          linkUbicacion?: string | null
        }
        estado: string
      fechaEntrega?: string | null
      /** #836 F2b: hora acordada HH:MM (Bogotá); ordena la ruta, no restringe la entrega. */
      entregaNoAntesDe?: string | null
      estadoEntrega: string
      estadoPago: string
      promesaPagoFecha?: string | null
      /** #353: la oficina marcó la recogida del botellón donde el cliente. */
      recogerBotellon?: boolean
      origen: string
      total: number
      saldo: number
      totalPagado: number
      reservaNoVerificada?:boolean
      items: Array<{ cantidadMision?:number;regaloMision?:number;producto: string; cantPedido: number; cantEntrega: number; cantRegaloPedido?: number; cantRegaloEntrega?: number; precio: number; subtotal: number }>
      cPacaAguaPed: number
      cPacaHieloPed: number
      cBotellonFabPed: number
      cBotellonDomPed: number
      cBolsaAguaPed: number
      cBolsaHieloPed: number
    }>
  } | null
  userRole?: string
  userId?: string
  /** La config oculta precios al repartidor: no cobra desde su pantalla. */
  preciosOcultos?: boolean
  /** #1299: productos activos y si aplican a domicilio, leídos en el servidor (sin precios). */
  productosConfig?: Array<{ codigo: string; aplicaDomicilio: boolean }>
  /** #1224: otras deudas de cada cliente, por pedido, cargadas al abrir la ruta. */
  deudasRuta?: Record<string, DeudasRuta>
}

const METODOS_PAGO = ['EFECTIVO', 'TRANSFERENCIA', 'NEQUI', 'DAVIPLATA', 'BONO'] as const

const numeroFinito = (valor: unknown): number | undefined => valor == null || !Number.isFinite(Number(valor)) ? undefined : Number(valor)

export function RepartidorClient(props: RepartidorClientProps) {
  return <RutaActiva key={props.userId ?? ''} {...props} />
}

function RutaActiva(props: RepartidorClientProps) {
  const [lectura, setLectura] = useState({
    embarque: props.embarque, preciosOcultos: props.preciosOcultos ?? false, deudasRuta: props.deudasRuta ?? {},
  })
  const secuencia = useRef(0)
  const vigente = useRef(true)
  useEffect(() => {
    vigente.current = true
    // Se invalida la secuencia actual, no una referencia DOM capturada.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => { vigente.current = false; ++secuencia.current }
  }, [])
  const refrescarEmbarque = useCallback(async () => {
    const actual = ++secuencia.current
    try {
      const res = await fetch('/api/embarques?miRuta=true', { credentials: 'include', cache: 'no-store' })
      if (!vigente.current || actual !== secuencia.current) return
      if (res.ok) {
        const data = await res.json()
        if (!vigente.current || actual !== secuencia.current) return
        if (!data.success || !('embarque' in data) || typeof data.preciosOcultos !== 'boolean') return
        setLectura({
          embarque: data.embarque, preciosOcultos: data.preciosOcultos, deudasRuta: data.deudasRuta ?? {},
        })
      } else if ([401, 403, 404].includes(res.status)) {
        // No mantener datos de una ruta cuya autorización ya se revocó.
        setLectura({ embarque: null, preciosOcultos: true, deudasRuta: {} })
      }
    } catch {
      // Fallo de conexión: conservar último snapshot propio, no simular null.
    }
  }, [])
  usePollingRefetch(refrescarEmbarque, 30_000)
  useRealtimeListener(['embarque.*', 'pedido.*', 'pago.*'], () => { void refrescarEmbarque() })

  // Remontar solo al cambiar viaje/permiso, nunca arrastrar un borrador de un
  // embarque al siguiente. Los comandos ya guardados son durables por viaje.
  return <ContenidoRuta key={`${lectura.embarque?.id ?? 'sin-ruta'}:${lectura.preciosOcultos}`}
    {...props} {...lectura} refrescarEmbarque={refrescarEmbarque} />
}

function ContenidoRuta({ trabajador, embarque, userRole, userId = '', preciosOcultos = false, productosConfig = [], deudasRuta = {}, refrescarEmbarque }: RepartidorClientProps & { refrescarEmbarque: () => Promise<void> }) {
  const [showVentaLibre, setShowVentaLibre] = useState(false)
  const [entregando, setEntregando] = useState<PedidoParaEntregar | null>(null)
  // #836 F2b: reloj para ordenar por tiempo restante hasta la hora acordada (se refresca cada minuto).
  const ahora = useAhora()
  const [syncing, setSyncing] = useState(false)
  const [pendingCount, setPendingCount] = useState(0)
  const online = useOnlineStatus()
  // Bloque 2: optimizando ruta
  const [optimizando, setOptimizando] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Venta libre form state
  const [clienteId, setClienteId] = useState('CONSUMIDOR_FINAL')
  const [extraOrigen, setExtraOrigen] = useState<{ id: string; numero: number; nombre: string; negocioId: string | null } | null>(null)
  const [extraCotizacion, setExtraCotizacion] = useState<{ huella: string; libre: boolean; total: number | null; faltantes: { producto: string; cantidad: number }[]; opcionesReasignacion: { id: string; numero: number; nombre: string }[]; sugerido: string | null } | null>(null)
  const [extraPosterior, setExtraPosterior] = useState(false)
  const [recargaNoViable, setRecargaNoViable] = useState(false)
  const [otraFechaNoAceptada, setOtraFechaNoAceptada] = useState(false)
  const [candidatoEscasez, setCandidatoEscasez] = useState('')
  const [fechaExtra, setFechaExtra] = useState('')
  const [horaExtra, setHoraExtra] = useState('')
  const ventaOfflineId = useRef(generateUUID())
  const ventaInstanteRef = useRef<string | null>(null)
  const ventaEnviando = useRef(false)
  const ventaInciertaRef = useRef<unknown>(null)
  const [ventaIncierta, setVentaIncierta] = useState(false)

  const [cantidades, setCantidades] = useState<Record<string, number>>({})
  const [pagos, setPagos] = useState<{ metodo: string; monto: number }[]>([])
  const [fotoBase64, setFotoBase64] = useState<string | null>(null)
  const [obs, setObs] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [showPagoInput, setShowPagoInput] = useState(false)
  const [pagoMetodo, setPagoMetodo] = useState<string | null>(null)
  const [pagoMonto, setPagoMonto] = useState('')
  // Ventas sin conexión que el servidor rechazó, y el id de la que se está corrigiendo ahora.
  const [ventasFallidas, setVentasFallidas] = useState<FailedItem[]>([])
  const corrigiendoFallidoIdRef = useRef<number | null>(null)

  const productosDomicilioIds = getProductosForCanal('DOMICILIO', productosConfig)
  const productosDomicilio = new Set(productosDomicilioIds.map(id => PRODUCTO_INFO[id].codigo))

  const updatePendingCount = useCallback(async () => {
    const { pending, failed } = await leerColaPropia(userId)
    setPendingCount(pending)
    setVentasFallidas(failed.filter(v => v.localEndpoint === 'venta-libre'))
  }, [userId])

  useEffect(() => {
    // Lectura de IndexedDB (Dexie) al montar — side effect real, no
    // derivable durante el render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    updatePendingCount()
    const interval = setInterval(updatePendingCount, 5000)
    return () => clearInterval(interval)
  }, [updatePendingCount])

  const {lectura: lecturaVenta} = useComandoRuta(userId, embarque?.id ?? '', 'venta-libre', showVentaLibre,extraOrigen?.id)
  const ventaGuardada = lecturaVenta.estado === 'propio' ? lecturaVenta.comando : null
  const ventaPendiente = ventaIncierta || Boolean(ventaGuardada)
  const ventaAjena = lecturaVenta.estado === 'ajeno'

  // #353: recogidas de botellón de los pedidos de este embarque (en este o en uno anterior).
  const [recogidas, setRecogidas] = useState<Map<string, { recogidoAt: string; enEsteEmbarque: boolean }>>(new Map())
  const [recogidasOffline, setRecogidasOffline] = useState<Set<string>>(new Set())

  const secuenciaRecogidas = useRef(0)
  const refrescarRecogidas = useCallback(async () => {
    if (!embarque) return
    const actual = ++secuenciaRecogidas.current
    const lista = await leerRecogidasBotellon(embarque.id)
    if (!lista || actual !== secuenciaRecogidas.current) return
    setRecogidas(new Map(lista.map((r) => [r.pedidoId, { recogidoAt: r.recogidoAt, enEsteEmbarque: r.enEsteEmbarque }])))
    const llegadas = new Set(lista.map((r) => r.pedidoId))
    setRecogidasOffline((prev) => (prev.size === 0 ? prev : new Set([...prev].filter((pid) => !llegadas.has(pid)))))
  }, [embarque, setRecogidas, setRecogidasOffline])

  useEffect(() => {
    void refrescarRecogidas()
    // Invalidar cualquier lectura en vuelo de la misión anterior.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => { ++secuenciaRecogidas.current }
  }, [refrescarRecogidas])

  // `enviadosOffline`: entregas guardadas sin señal que aún no confirmó el
  // servidor (se muestran como «pendiente de enviar»).
  const [enviadosOffline, setEnviadosOffline] = useState<Set<string>>(new Set())

  const handleSync = async () => {
    if (!online) {
      toast.error('Sin conexión. Conéctate para sincronizar.')
      return
    }
    setSyncing(true)
    try {
      const result = await syncWithServer(userId, false, true)
      toast.success(`Sincronizado: ${result.synced} ok, ${result.conflicts} conflictos, ${result.failed} fallos`)
      updatePendingCount()
    } catch (e) {
      logger.error({ err: e }, 'Sync error')
      toast.error('Error sincronizando')
    } finally {
      setSyncing(false)
    }
  }

  const { coordinates, error: gpsError, loading: gpsLoading, capture: captureGPS, reset: resetGps } = useGpsCapture()

  useEffect(() => {
    if (gpsError) {
      toast.error(formatGPSError(gpsError.code))
    }
  }, [gpsError])

  const handleFotoCapture = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const compressed = await compressImage(file, { maxDimension: 1280, quality: 0.8 })
      setFotoBase64(compressed)
      toast.success('Foto capturada')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo procesar la foto')
    }
  }

  // #1075: esta pantalla no calcula dinero. El repartidor no lee la tabla de precios (C-SEC-6b) y antes el total
  // salía de precios de respaldo fijos que no son los cobrados. El total real lo calcula el servidor al confirmar.
  const hayProductos = Object.values(cantidades).some((cant) => cant > 0)
  const huellaExtra = JSON.stringify(cantidades)
  const cotizacionVigente = extraCotizacion?.huella === huellaExtra ? extraCotizacion : null
  const puedeReasignar = Boolean(cotizacionVigente && recargaNoViable && otraFechaNoAceptada && candidatoEscasez &&
    cotizacionVigente.opcionesReasignacion.some(c => c.id === candidatoEscasez))
  const cotizarExtra = async () => {
    if (!extraOrigen || !embarque || !hayProductos || !online) return
    setExtraCotizacion(null)
    setRecargaNoViable(false)
    setOtraFechaNoAceptada(false)
    setCandidatoEscasez('')
    const huella = huellaExtra
    try {
      const r = await fetch(`/api/pedidos/${extraOrigen.id}/extra-ruta/preview`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ embarqueId: embarque.id, items: Object.entries(cantidades).filter(([, v]) => v > 0).map(([producto, cantidad]) => ({ producto, cantidad })) }),
      })
      const d = await r.json()
      if (!r.ok || !d.success) { toast.error(d.error?.message || 'No se pudo consultar la disponibilidad'); return }
      if (d.negocioId !== extraOrigen.negocioId) { toast.error('Cambió el destino de este pedido. Actualiza la ruta antes de continuar.'); return }
      setExtraCotizacion({ ...d, huella })
      setCandidatoEscasez(d.sugerido ?? '')
    } catch { toast.error('No se pudo consultar la ruta. No prometas mercancía todavía.') }
  }

  const handleVentaLibreSubmit = async () => {
    if (ventaGuardada?.enRevisionAt || ventaAjena || lecturaVenta.estado === 'cargando' || lecturaVenta.estado === 'error') { toast.error('Verifica la operación pendiente o vuelve a abrir la venta.'); return }
    if (!ventaGuardada && !hayProductos) {
      toast.error('Agrega al menos un producto')
      return
    }
    if (!embarque) {
      toast.error('No tienes un embarque abierto')
      return
    }
    if (!ventaGuardada && extraOrigen && (!online || (!ventaInciertaRef.current && (!cotizacionVigente || (!extraPosterior && !cotizacionVigente.libre && !puedeReasignar))))) {
      toast.error('Consulta el precio y la disponibilidad antes de ofrecer el adicional.')
      return
    }
    if (!ventaGuardada && (!extraOrigen || !extraPosterior) && !fotoBase64) {
      toast.error('Toma una foto de la entrega')
      return
    }
    if (!ventaGuardada && !coordinates) {
      toast.error('Captura el GPS')
      return
    }

    if (ventaGuardada && !online) { toast.info('Sigue pendiente de verificar. Puedes salir y volver cuando haya señal.'); return }
    if (ventaEnviando.current) return
    ventaEnviando.current = true
    setSubmitting(true)

    // #630 B1a: hora capturada en el momento de confirmar la venta.
    const instanteCaptura = ventaInstanteRef.current ?? new Date().toISOString()
    ventaInstanteRef.current = instanteCaptura
    const items = Object.entries(cantidades)
      .filter(([, cant]) => cant > 0)
      .map(([producto, cantidad]) => ({ producto, cantidad }))

    try {
      if (online) {
        // Online: usa fetchResilient para manejar fallos transitorios de red.
        // Si la red cae durante la request, encola automáticamente y retorna status='offline'.
        const payload = ventaGuardada ? JSON.parse(ventaGuardada.body) : (ventaInciertaRef.current ?? {
              clienteId,
              items,
              pagos,
              embarqueId: embarque.id,
              obs,
              fotoEntrega: extraOrigen && extraPosterior ? undefined : fotoBase64 ?? undefined,
              gpsLat: coordinates?.lat,
              gpsLng: coordinates?.lng,
              offlineId: ventaOfflineId.current,
              ...(extraOrigen ? {
                pedidoOrigenId: extraOrigen.id, negocioOrigenEsperado: extraOrigen.negocioId, totalEsperado: cotizacionVigente?.total ?? undefined,
                ...(puedeReasignar && !extraPosterior && !cotizacionVigente?.libre ? { reasignacionEscasez: { candidatoId: candidatoEscasez, recargaNoViable: true, otraFechaNoAceptada: true } } : {}),
                entregado: !extraPosterior, fechaExtra: extraPosterior && fechaExtra ? fechaExtra : undefined,
                horaExtra: extraPosterior && fechaExtra && horaExtra ? horaExtra : undefined,
              } : {}),
              occurredAt: instanteCaptura,
              capturedAt: instanteCaptura,
        })
        const registro = ventaGuardada ?? await conservarComandoRuta({ownerId:userId,embarqueId:embarque.id,accion:'venta-libre',url:'/api/pedidos/venta-libre',body:payload,offlineId:ventaOfflineId.current,targetId:extraOrigen?.id,etiqueta:(extraOrigen?'Venta adicional':'Venta libre')+' · Embarque #'+embarque.numero})
        ventaInciertaRef.current = payload
        const result = await fetchResilient<{ success: boolean; error?: { message?: string } }>(
          '/api/pedidos/venta-libre',
          { method: 'POST', body: payload, ownerId:userId,
            localEndpoint: 'venta-libre',
          }
        )

        if (result.status === 'ok') {
          if (!result.data?.success) {setVentaIncierta(true);toast.error('No se pudo confirmar la venta.');return}
          await resolverComandoRuta(registro)
          await liberarVentaCorregida()
          toast.success(ventaGuardada ? 'Venta verificada; no se volvió a registrar.' : extraOrigen && extraPosterior ? (fechaExtra ? 'Adicional programado' : 'Adicional pendiente de programación') : 'Venta registrada')
          setShowVentaLibre(false)
          resetForm()
          return
        }

        if (result.status === 'offline') {
          // El flujo anónimo puede registrar otra venta independiente: la cola
          // durable ya conserva actor, mismo ID y cuerpo exacto. El extra
          // vinculado mantiene su comando por origen hasta confirmarse.
          if(!registro.targetId) await resolverComandoRuta(registro)
          await liberarVentaCorregida()
          toast.info(extraOrigen ? 'Sin conexión. Solicitud encolada; no confirmes mercancía ni horario hasta que se valide.' : 'Sin conexión. Venta encolada, se enviará al recuperar la red.')
          setShowVentaLibre(false)
          resetForm()
          return
        }

        // Error de transporte/5xx: preservar el comando, no se conoce el resultado.
        if (ventaPendiente && !resultadoInciertoRuta(result.statusCode)) await marcarRevisionComandoRuta(registro,'Venta pendiente de revisión; no repitas el mismo cobro.')
        else if (ventaPendiente || resultadoInciertoRuta(result.statusCode)) setVentaIncierta(true)
        else { await resolverComandoRuta(registro); ventaInciertaRef.current = null; ventaOfflineId.current=generateUUID(); ventaInstanteRef.current=null }
        toast.error(result.error || 'Error registrando venta')
        return
      } else {
        // Offline: queue in Dexie
        await queuePedidoOffline({
          clienteId,
          items: items as { producto: 'PACA_AGUA' | 'PACA_HIELO' | 'BOTELLON' | 'BOLSA_AGUA' | 'BOLSA_HIELO'; cantidad: number }[],
          origen: 'VENTA_LIBRE',
          canal: 'DOMICILIO',
          embarqueId: embarque.id,
          pagos: pagos as { metodo: 'EFECTIVO' | 'TRANSFERENCIA' | 'NEQUI' | 'DAVIPLATA' | 'BONO'; monto: number }[],
          // #1075: solo informativo en el dispositivo; el servidor calcula el total al sincronizar.
          total: 0,
          estado: 'ENTREGADO',
          fotoEntrega: fotoBase64 ?? undefined,
          gpsLat: coordinates?.lat,
          gpsLng: coordinates?.lng,
          obs,
        },userId,{offlineId:ventaOfflineId.current,instante:instanteCaptura})
        await liberarVentaCorregida()
        toast.success('Venta guardada offline. Se sincronizará al recuperar conexión.')
        setShowVentaLibre(false)
        resetForm()
        updatePendingCount()
      }
    } catch (e) {
      if (ventaInciertaRef.current) setVentaIncierta(true)
      logger.error({ err: e }, 'Error venta libre')
      toast.error('Error registrando venta')
    } finally {
      ventaEnviando.current = false
      setSubmitting(false)
    }
  }

  // Al guardar una venta corregida, quita la versión rechazada de la lista de fallidas.
  const liberarVentaCorregida = async () => {
    const id = corrigiendoFallidoIdRef.current
    if (id === null) return
    corrigiendoFallidoIdRef.current = null
    await offlineDb.failedItems.delete(id)
  }

  const corregirVentaFallida = async (venta: FailedItem) => {
    if (venta.ownerId) { toast.error('Esta venta está en revisión. No vuelvas a registrar el mismo cobro.'); return }
    if (embarque && (await leerComandoRuta(userId,embarque.id,'venta-libre')).estado !== 'libre') { toast.error('Verifica primero la venta pendiente.'); return }
    const borrador = leerBorradorVentaLibre(venta.body)
    if (!borrador || venta.id === undefined) {
      toast.error('No se pudo abrir esta venta para corregirla.')
      return
    }
    resetForm()
    setClienteId(borrador.clienteId)
    setCantidades(borrador.cantidades)
    setPagos(borrador.pagos)
    setObs(borrador.obs)
    setFotoBase64(borrador.fotoEntrega)
    corrigiendoFallidoIdRef.current = venta.id
    setShowVentaLibre(true)
    toast.info('Revisa la venta, cobra el total y vuelve a capturar el GPS para guardarla.')
  }

  const descartarVentaFallida = async (venta: FailedItem) => {
    if (venta.ownerId) { toast.error('Esta venta está en revisión. No vuelvas a registrar el mismo cobro.'); return }
    if (embarque && (await leerComandoRuta(userId,embarque.id,'venta-libre')).estado !== 'libre') { toast.error('La operación sigue sin verificación. No se descarta.'); return }
    if (venta.id === undefined) return
    if (!window.confirm('¿Descartar esta venta? No se guardará y no se puede recuperar.')) return
    await offlineDb.failedItems.delete(venta.id)
    toast.success('Venta descartada')
    updatePendingCount()
  }

  const resetForm = () => {
    // Cerrar el formulario sin guardar abandona la corrección: la venta rechazada se conserva.
    corrigiendoFallidoIdRef.current = null
    setClienteId('CONSUMIDOR_FINAL')
    ventaOfflineId.current = generateUUID()
    ventaInstanteRef.current = null
    ventaInciertaRef.current = null
    setVentaIncierta(false)
    setExtraOrigen(null)
    setExtraCotizacion(null)
    setExtraPosterior(false)
    setRecargaNoViable(false)
    setOtraFechaNoAceptada(false)
    setCandidatoEscasez('')
    setFechaExtra('')
    setHoraExtra('')
    setCantidades({})
    setPagos([])
    setFotoBase64(null)
    setObs('')
    setPagoMonto('')
    setPagoMetodo(null)
    setShowPagoInput(false)
    resetGps()
  }

  const openPagoInput = (metodo: string) => {
    setPagoMetodo(metodo)
    setPagoMonto('')
    setShowPagoInput(true)
  }

  const confirmPago = () => {
    const monto = parseFloat(pagoMonto)
    if (!pagoMetodo || Number.isNaN(monto) || monto <= 0) {
      toast.error('Ingresa un monto válido')
      return
    }
    addPago(pagoMetodo, monto)
    setShowPagoInput(false)
    setPagoMonto('')
    setPagoMetodo(null)
  }

  const addPago = (metodo: string, monto: number) => {
    setPagos(prev => [...prev, { metodo, monto }])
  }

  const removePago = (idx: number) => {
    setPagos(prev => prev.filter((_, i) => i !== idx))
  }

  const getItemsFromPedido = (pedido: NonNullable<RepartidorClientProps['embarque']>['pedidos'][number]) => {
    if (pedido.items && pedido.items.length > 0) {
      if(pedido.items.some(i=>i.cantidadMision!==undefined))return pedido.items.map(i=>({...i,cantPedido:i.cantidadMision??0,cantRegaloPedido:i.regaloMision??0})).filter(i=>i.cantPedido+(i.cantRegaloPedido??0)>0)
      return pedido.items.filter(i => i.cantPedido > 0)
    }
    const legacy: { producto: string; cantPedido: number; cantRegaloPedido?: number }[] = []
    if (pedido.cPacaAguaPed > 0) legacy.push({ producto: 'PACA_AGUA', cantPedido: pedido.cPacaAguaPed })
    if (pedido.cPacaHieloPed > 0) legacy.push({ producto: 'PACA_HIELO', cantPedido: pedido.cPacaHieloPed })
    const botellonTotal = (pedido.cBotellonFabPed || 0) + (pedido.cBotellonDomPed || 0)
    if (botellonTotal > 0) legacy.push({ producto: 'BOTELLON', cantPedido: botellonTotal })
    if (pedido.cBolsaAguaPed > 0) legacy.push({ producto: 'BOLSA_AGUA', cantPedido: pedido.cBolsaAguaPed })
    if (pedido.cBolsaHieloPed > 0) legacy.push({ producto: 'BOLSA_HIELO', cantPedido: pedido.cBolsaHieloPed })
    return legacy
  }

  // Bloque 2: optimiza el orden de visita del embarque via TSP heurístico.
  // Recarga la página al terminar para que el server component
  // re-fetchee con el nuevo ordenVisita.
  const optimizarOrdenEmbarque = async () => {
    if (!embarque) return
    setOptimizando(true)
    try {
      const r = await fetch(`/api/embarques/${embarque.id}/optimizar-orden`, { method: 'POST' })
      const data = await r.json()
      if (data.success) {
        toast.success(data.mensaje || 'Ruta optimizada')
        // Re-fetch del server component
        window.location.reload()
      } else {
        toast.error(data.error?.message || 'No se pudo optimizar')
      }
    } catch {
      toast.error('Error de red')
    } finally {
      setOptimizando(false)
    }
  }

  // Bloque 2: genera la Universal URL de Google Maps Directions con todos
  // los pedidos del embarque en el orden optimizado. Gratis, sin API key.
  // Docs: https://developers.google.com/maps/documentation/urls/get-started
  //
  // FIX BAMBU-LOG-009: antes reconstruía la lista de waypoints filtrando
  // por `embarque.ordenVisita.pedidoIds` — un pedido agregado al embarque
  // DESPUÉS de optimizar no está en esa lista y quedaba fuera de la
  // navegación real de Maps (aunque sí aparecía en la lista en pantalla,
  // vía `pedidosOrdenados`). El repartidor podía terminar su recorrido de
  // Maps creyendo que entregó todo y dejar un pedido sin hacer. Ahora usa
  // `pedidosOrdenados`, que ya incluye ese fallback (pedidos fuera del
  // orden optimizado van al final).
  const openRutaEnGoogleMaps = () => {
    if (!embarque) return
    const waypoints = pedidosOrdenados
      .map(p => {
        // Coords efectivas: top-level (negocio gana) con fallback a cliente.
        const lat = p.lat ?? p.cliente.lat
        const lng = p.lng ?? p.cliente.lng
        if (lat == null || lng == null) return null
        return `${lat.toFixed(6)},${lng.toFixed(6)}`
      })
      .filter((w): w is string => w != null)
    if (waypoints.length === 0) {
      toast.warning('Ningún pedido tiene coordenadas')
      return
    }
    // Universal URL. Android/iOS abre la app de Maps, desktop abre web.
    const url = `https://www.google.com/maps/dir/?api=1&travelmode=driving&waypoints=${waypoints.map(encodeURIComponent).join('%7C')}`
    window.open(url, '_blank', 'noopener,noreferrer')
  }

  // Bloque 2: si hay orden optimizado, reordenar la lista de pedidos
  // para iterar en el orden TSP. Los pedidos sin coords (no incluidos
  // en el orden) van al final.
  const pedidosBase = (() => {
    if (!embarque) return []
    const ordenIds = embarque.ordenVisita?.pedidoIds
    if (!ordenIds || ordenIds.length === 0) return embarque.pedidos
    const byId = new Map(embarque.pedidos.map(p => [p.id, p]))
    const ordenados: typeof embarque.pedidos = []
    for (const id of ordenIds) {
      const p = byId.get(id)
      if (p) ordenados.push(p)
    }
    // Los que no están en el orden (ej. sin coords) al final
    for (const p of embarque.pedidos) {
      if (!ordenIds.includes(p.id)) ordenados.push(p)
    }
    return ordenados
  })()
  // #836 F2b: encima del orden geográfico, SOLO se mueven los pedidos con hora acordada: «ya toca» (≤ 1 h)
  // al frente y los que faltan más de 3 h al final; el resto conserva su orden de ruta. Nunca se oculta nada.
  const pedidosOrdenados = ordenarPorFranja(pedidosBase, ahora, (p) => p)

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-gray-800">Mi Ruta</h1>
          <p className="text-sm text-gray-500">{trabajador.nombre}</p>
        </div>
        <div className="flex items-center gap-2">
          <span className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium ${online ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
            <span className={`w-2 h-2 rounded-full ${online ? 'bg-green-500' : 'bg-red-500'}`} />
            {online ? 'En línea' : 'Offline'}
          </span>
          {pendingCount > 0 && (
            <span className="px-2 py-1 rounded-full text-xs font-medium bg-amber-100 text-amber-700">
              {pendingCount} pendiente{pendingCount > 1 ? 's' : ''}
            </span>
          )}
        </div>
      </div>

      <ComandosRutaAnteriores ownerId={userId} embarqueActual={embarque?.id} onDone={()=>void refrescarEmbarque()}/>
      {embarque && <><ComandoRutaPendientePanel ownerId={userId} embarqueId={embarque.id} accion="venta-libre" onDone={()=>void refrescarEmbarque()} /></>}
      {/* Embarque info */}
      {embarque ? (
        <div className="bg-white rounded-xl shadow p-4">
          <div className="flex justify-between items-start mb-3">
            <div>
              <div className="text-sm text-gray-500">{etiquetaViajeJornada(embarque)}</div>
              <div className="text-[10px] text-gray-400">ID #{embarque.numero}</div>
              <div className="text-lg font-bold text-gray-800">{embarque.ruta?.nombre || 'Sin ruta'}</div>
            </div>
            <span data-testid="estado-viaje-activo" className="px-2 py-1 rounded-full text-xs font-medium bg-green-100 text-green-700">{embarque.estado === 'EN_RUTA' ? 'EN RUTA' : 'ABIERTO'}</span>
          </div>
          <div className="grid grid-cols-3 gap-3 text-center">
            <div className="bg-blue-50 rounded-lg p-2">
              <div className="text-lg font-bold text-blue-700">{embarque.pacasAgua}</div>
              <div className="text-xs text-blue-600">Pacas Agua</div>
            </div>
            <div className="bg-cyan-50 rounded-lg p-2">
              <div className="text-lg font-bold text-cyan-700">{embarque.pacasHielo}</div>
              <div className="text-xs text-cyan-600">Pacas Hielo</div>
            </div>
            <div className="bg-purple-50 rounded-lg p-2">
              <div className="text-lg font-bold text-purple-700">{embarque.pedidos.length}</div>
              <div className="text-xs text-purple-600">Pedidos</div>
            </div>
          </div>
          {embarque.codigoVisita && (
            <div className="mt-3 p-2 bg-yellow-50 border border-yellow-200 rounded-lg text-center">
              <span className="text-xs text-yellow-700 font-medium uppercase tracking-wider">Código de visita</span>
              <div className="text-xl font-bold text-yellow-800 tracking-widest">{embarque.codigoVisita}</div>
            </div>
          )}
          {/* Bloque 2: estado de optimización + botones */}
          <div className="mt-3 pt-3 border-t border-gray-100 flex flex-col gap-2">
            {embarque.ordenVisita ? (
              <div className="flex items-center justify-between text-xs">
                <span className="text-emerald-700 font-medium flex items-center gap-1.5">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7" />
                  </svg>
                  Ruta optimizada · {embarque.ordenVisita.distanciaKm.toFixed(1)} km
                </span>
                <button
                  onClick={openRutaEnGoogleMaps}
                  className="inline-flex items-center gap-1 px-2 py-1 bg-emerald-50 text-emerald-700 rounded text-xs font-medium hover:bg-emerald-100 transition"
                  data-testid="btn-abrir-ruta-maps"
                >
                  🗺️ Abrir ruta en Maps
                </button>
              </div>
            ) : (
              <button
                onClick={optimizarOrdenEmbarque}
                disabled={optimizando || embarque.pedidos.length < 2}
                className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-lg text-sm font-medium hover:bg-indigo-100 transition disabled:opacity-50 disabled:cursor-not-allowed"
                data-testid="btn-optimizar-orden"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7" />
                </svg>
                {optimizando ? 'Optimizando…' : 'Optimizar orden de visita'}
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="bg-white rounded-xl shadow p-6 text-center">
          <svg className="w-12 h-12 text-gray-300 mx-auto mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13 16V6a1 1 0 00-1-1H4a1 1 0 00-1 1v10a1 1 0 001 1h1m8-1a1 1 0 01-1 1H9m4-1V8a1 1 0 011-1h2.586a1 1 0 01.707.293l3.414 3.414a1 1 0 01.293.707V16a1 1 0 01-1 1h-1m-6-1a1 1 0 001 1h1M5 17a2 2 0 104 0m0 0a2 2 0 104 0m0 0a2 2 0 104 0" />
          </svg>
          <h3 className="text-lg font-medium text-gray-900">Sin embarque abierto</h3>
          <p className="text-sm text-gray-500 mt-1">No tienes un embarque abierto actualmente.</p>
        </div>
      )}

      {/* Action buttons */}
      <div className="grid grid-cols-2 gap-3">
        <button
          onClick={() => setShowVentaLibre(true)}
          disabled={embarque?.estado !== 'EN_RUTA'}
          data-testid="btn-venta-libre"
          className="flex items-center justify-center gap-2 px-4 py-3 bg-rose-600 text-white rounded-xl font-medium hover:bg-rose-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" /></svg>
          Venta Libre
        </button>
        <button
          onClick={handleSync}
          disabled={syncing || !online || pendingCount === 0}
          data-testid="btn-sync-repartidor"
          className="flex items-center justify-center gap-2 px-4 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
          {syncing ? 'Sincronizando...' : 'Sincronizar'}
        </button>
      </div>

      {/* Ventas sin conexión rechazadas por el servidor */}
      {ventasFallidas.length > 0 && (
        <section className="max-w-7xl mx-auto space-y-2" data-testid="ventas-no-guardadas">
          <h2 className="font-semibold text-gray-800">Ventas pendientes de revisión</h2>
          {ventasFallidas.map((venta) => (
            <div key={venta.id} className="rounded-xl border border-red-200 bg-red-50 p-3" data-testid={`venta-no-guardada-${venta.id}`}>
              <p className="text-sm text-red-900">{mensajeFalloParaUsuario(venta.lastError)}</p>
              {venta.ownerId ? <p className="mt-2 text-sm">Consulta a la oficina con esta referencia. No repitas el cobro. Ref. {venta.offlineId}</p> : <div className="mt-3 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void corregirVentaFallida(venta)}
                  data-testid={`corregir-venta-${venta.id}`}
                  className="px-3 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700"
                >
                  Corregir venta
                </button>
                <button
                  type="button"
                  onClick={() => void descartarVentaFallida(venta)}
                  data-testid={`descartar-venta-${venta.id}`}
                  className="px-3 py-2 rounded-lg bg-white border border-gray-300 text-gray-700 text-sm font-medium hover:bg-gray-50"
                >
                  Descartar
                </button>
              </div>}
            </div>
          ))}
        </section>
      )}

      {/* Pedidos list */}
      {embarque && embarque.pedidos && embarque.pedidos.length > 0 && (
        <div className="max-w-7xl mx-auto">
          <div className="px-4 py-3 border-b bg-transparent">
            <h2 className="font-semibold text-gray-800">Pedidos asignados</h2>
          </div>
          <div className="space-y-3">
            {pedidosOrdenados.map((pedido, idx) => {
              const items = getItemsFromPedido(pedido)
              const saldo = Number(pedido.saldo)
              return (
                <div key={pedido.id} className={`p-4 bg-white border border-gray-200 rounded-lg shadow-sm hover:shadow-md transition ${pedido._franja.franja === 'mas_tarde' ? 'opacity-60' : ''}`} data-franja={pedido._franja.franja}>
                  <div className="flex justify-between items-start mb-1">
                    <div>
                      {/* Bloque 2: badge de orden de visita si está optimizado */}
                      {embarque.ordenVisita && idx < embarque.ordenVisita.pedidoIds.length && (
                        <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-emerald-100 text-emerald-700 text-xs font-bold mb-1" data-testid={`orden-${idx + 1}`}>
                          {idx + 1}
                        </span>
                      )}
                      <span className="text-xs text-gray-400 font-medium ml-2">#{pedido.numero}</span>
                      {pedido.entregaNoAntesDe && pedido._franja.minutosFaltantes !== null && (
                        <span className="ml-2 inline-block rounded-full bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-800" data-testid={`hora-acordada-${pedido.numero}`}>
                          🕐 {pedido._franja.franja === 'mas_tarde' ? `Desde ${pedido.entregaNoAntesDe}` : `Hora ${pedido.entregaNoAntesDe}`} · {textoTiempoRestante(pedido._franja.minutosFaltantes)}
                        </span>
                      )}
                      <PedidoClienteDisplay
                        clienteId={pedido.clienteId}
                        nombreCli={pedido.nombreCli}
                        apellidoCli={pedido.apellidoCli}
                        negocioId={pedido.negocioId}
                        nombreNegocioCli={pedido.nombreNegocioCli}
                        variant="card"
                        showBadge
                      />
                      <p className="text-xs text-gray-400">{pedido.cliente.telefono}</p>
                      {/* FIX: antes no se mostraba NINGÚN texto de dirección —
                          el repartidor solo tenía el botón de ruta completa
                          basado en coords. Si el destino no tiene dirección en
                          texto pero sí un link de Maps pegado, se ofrece como
                          respaldo en vez de mostrar nada. */}
                      {(pedido.direccionTexto || pedido.barrioTexto) ? (
                        <p className="text-xs text-gray-500">
                          {[pedido.direccionTexto, pedido.barrioTexto].filter(Boolean).join(' — ')}
                        </p>
                      ) : (
                        <DireccionIndicator
                          direccion={pedido.direccionTexto}
                          barrio={pedido.barrioTexto}
                          linkUbicacion={pedido.linkUbicacionEfectivo}
                        />
                      )}
                    </div>
                    <div>{pedido.items.some(i=>i.cantidadMision!==undefined)&&<p className="text-right text-xs text-gray-500">Pedido completo</p>}<TotalPedidoRepartidor total={Number(pedido.total)} saldo={saldo} userRole={userRole} preciosOcultos={preciosOcultos} /></div>
                  </div>
                  {pedido.items.some(i=>i.cantidadMision!==undefined)&&<p className="text-xs font-medium text-amber-800">Asignación parcial. El resto queda pendiente para otro embarque.</p>}
                  <div className="flex gap-1 flex-wrap mt-2">
                    {items.map((item) => {
                      const meta = getProductoIconConfig(item.producto)
                      const Icon = meta.Icon
                      return (
                        <span key={item.producto} className="inline-flex items-center gap-1 bg-blue-50 text-blue-700 text-xs px-2 py-0.5 rounded-full">
                          <Icon size={14} /> {item.cantPedido + (item.cantRegaloPedido ?? 0)}{item.cantRegaloPedido ? ` (${item.cantRegaloPedido} de regalo)` : ''}
                        </span>
                      )
                    })}
                  </div>
                  <div className="flex gap-1 mt-2">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${pedido.estadoEntrega === 'ENTREGADO' ? 'bg-green-100 text-green-700' : pedido.estadoEntrega === 'EN_RUTA' ? 'bg-sky-100 text-sky-700' : 'bg-yellow-100 text-yellow-700'}`}>
                      {pedido.estadoEntrega.replace('_', ' ')}
                    </span>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${
                      pedido.estadoPago === 'PAGADO' || pedido.estadoPago === 'ANTICIPADO'
                        ? 'bg-green-100 text-green-700'
                        : pedido.estadoPago === 'PARCIAL'
                        ? 'bg-amber-100 text-amber-700'
                        : pedido.estadoPago === 'ANULADO'
                        ? 'bg-gray-100 text-gray-500'
                        : 'bg-red-100 text-red-700'
                    }`}>
                      {pedido.estadoPago === 'ANTICIPADO' ? 'Anticipado' : pedido.estadoPago}
                    </span>
                    {enviadosOffline.has(pedido.id) && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-violet-100 text-violet-700" data-testid={`pendiente-envio-${pedido.id}`}>
                        Pendiente de enviar
                      </span>
                    )}
                  </div>
                  <RecogidaBotellon
                    embarqueId={embarque.id}
                    userId={userId}
                    enRuta={embarque.estado === 'EN_RUTA'}
                    pedido={{
                      id: pedido.id,
                      numero: pedido.numero,
                      cliente: pedido.nombreNegocioCli || [pedido.nombreCli, pedido.apellidoCli].filter(Boolean).join(' ') || 'el cliente',
                      botellones: botellonesDelPedido(pedido),
                      estadoEntrega: pedido.estadoEntrega,
                      recogerBotellon: pedido.recogerBotellon === true,
                      precioBotellon: (() => { const l = pedido.items.find((i) => i.producto === 'BOTELLON'); return l ? Number(l.precio) : null })(),
                    }}
                    userRole={userRole}
                    preciosOcultos={preciosOcultos}
                    recogida={recogidas.get(pedido.id) ?? null}
                    pendienteEnvio={recogidasOffline.has(pedido.id)}
                    onRegistrada={({ pedidoId, offline }) => {
                      if (offline) setRecogidasOffline(prev => new Set(prev).add(pedidoId))
                      else void refrescarRecogidas()
                    }}
                  />
                  {embarque.estado === 'EN_RUTA' && pedido.estadoEntrega !== 'CANCELADO' && pedido.estadoEntrega !== 'ANULADO' && pedido.clienteId !== 'CONSUMIDOR_FINAL' && (
                    <button type="button" className="mt-2 w-full rounded-lg border py-2 text-sm" data-testid={`btn-mas-${pedido.id}`} onClick={() => {
                      resetForm()
                      setClienteId(pedido.clienteId)
                      setExtraOrigen({ id: pedido.id, numero: pedido.numero, negocioId: pedido.negocioId ?? null, nombre: pedido.nombreNegocioCli || [pedido.nombreCli, pedido.apellidoCli].filter(Boolean).join(' ') })
                      setShowVentaLibre(true)
                    }}>El cliente pide más</button>
                  )}
                  {pedido.estadoEntrega !== 'ENTREGADO' && pedido.estadoEntrega !== 'CANCELADO' && !enviadosOffline.has(pedido.id)
                    && !recogidas.get(pedido.id)?.enEsteEmbarque && !recogidasOffline.has(pedido.id) && (
                    embarque.estado === 'EN_RUTA' ? (
                      <button
                        type="button"
                        data-testid={`btn-entregar-${pedido.id}`}
                        onClick={() => setEntregando({
                          id: pedido.id,
                          numero: pedido.numero,
                          clienteId: pedido.clienteId,
                          nombre: pedido.nombreNegocioCli || [pedido.nombreCli, pedido.apellidoCli].filter(Boolean).join(' '),
                          saldo: Number(pedido.saldo),
                          totalPagado: numeroFinito(pedido.totalPagado),
                          promesaPagoFecha: pedido.promesaPagoFecha ?? null,
                          deudas: deudasRuta[pedido.id] ?? null,
                          reservaNoVerificada:pedido.reservaNoVerificada,
                          items: pedido.items.map(i => ({ producto: i.producto, cantPedido: i.cantPedido, cantEntrega: i.cantEntrega, cantidadMision:i.cantidadMision, regaloMision:i.regaloMision,
                            cantRegaloPedido: i.cantRegaloPedido, cantRegaloEntrega: i.cantRegaloEntrega, precio: numeroFinito(i.precio) })),
                        })}
                        className="mt-3 w-full py-3 rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 transition"
                      >
                        Entregado
                      </button>
                    ) : (
                      <p className="mt-3 text-xs text-gray-500">Marca la salida a ruta para poder entregar.</p>
                    )
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {embarque && (
        <EntregaCobroSheet
          userId={userId}
          pedido={entregando}
          embarque={{ id: embarque.id, estado: embarque.estado ?? '', numero: embarque.numeroViajeDia ?? undefined }}
          recibidoPor={trabajador.nombre}
          preciosOcultos={preciosOcultos}
          onClose={() => setEntregando(null)}
          onDone={({ pedidoId, offline }) => {
            setEntregando(null)
            if (offline) setEnviadosOffline(prev => new Set(prev).add(pedidoId))
            else void refrescarEmbarque()
          }}
        />
      )}

      {/* Modal Venta Libre */}
      <Modal open={showVentaLibre} onClose={() => { if (!ventaPendiente && !submitting) { setShowVentaLibre(false); resetForm() } }} className="bg-white rounded-xl shadow-xl max-w-md w-full max-h-[90vh] overflow-y-auto">
        <div className="p-4 border-b flex justify-between items-center bg-rose-50">
          <h2 className="text-lg font-bold text-rose-800">{extraOrigen ? 'Unidades adicionales' : 'Venta Libre'}</h2>
          {extraOrigen && <p className="text-xs text-rose-800">{extraOrigen.nombre} · Pedido #{extraOrigen.numero}</p>}
          <button disabled={ventaPendiente || submitting} onClick={() => { setShowVentaLibre(false); resetForm() }} className="text-gray-500 hover:text-gray-700 p-1 rounded-lg hover:bg-gray-100 transition">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>
        <div className="p-4 space-y-4">
          {ventaGuardada?.enRevisionAt && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-sm">Venta en revisión. Sal y revisa el registro pendiente con la oficina; no repitas el mismo cobro.</p>}
          {ventaPendiente && !ventaGuardada?.enRevisionAt && <p role="status" className="rounded-lg bg-amber-50 p-2 text-sm">Resultado sin confirmar. Verifica la misma venta sin cambiar los datos; no registres otra.</p>}
          {lecturaVenta.estado==='error' && <p role="alert" className="text-sm text-red-700">No se pudo comprobar el registro guardado en este dispositivo. Cierra y vuelve a abrir antes de registrar.</p>}
          {ventaAjena && <p role="alert" className="text-sm text-amber-800">Otra sesión tiene una venta pendiente. Debe verificarla antes de registrar otra.</p>}
          <fieldset disabled={ventaPendiente || ventaAjena || submitting} className="space-y-4 min-w-0">
          {/* Productos */}
          <div>
            <h3 className="text-sm font-semibold text-gray-700 mb-2">Productos</h3>
            <div className="space-y-2">
              {Object.entries(PRODUCTO_INFO)
                .filter(([, info]) => productosDomicilio.has(info.codigo))
                .map(([id, info]) => {
                  const iconCfg = getProductoIconConfig(info.codigo)
                  const Icon = iconCfg.Icon
                  return (
                    <div key={id} data-testid={`producto-${info.codigo}`} className="flex items-center justify-between bg-gray-50 rounded-lg px-3 py-2">
                      <div className="flex items-center gap-2">
                        <Icon size={20} />
                        <span className="text-sm font-medium text-gray-700">{info.nombre}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => setCantidades(prev => ({ ...prev, [info.codigo]: Math.max(0, (prev[info.codigo] || 0) - 1) }))}
                          data-testid={`producto-${info.codigo}-menos`}
                          className="w-8 h-8 flex items-center justify-center bg-white border rounded-lg text-gray-600 hover:bg-gray-100"
                        >-</button>
                        <span data-testid={`cantidad-${info.codigo}`} className="w-8 text-center text-sm font-semibold">{cantidades[info.codigo] || 0}</span>
                        <button
                          onClick={() => setCantidades(prev => ({ ...prev, [info.codigo]: (prev[info.codigo] || 0) + 1 }))}
                          data-testid={`producto-${info.codigo}-mas`}
                          className="w-8 h-8 flex items-center justify-center bg-white border rounded-lg text-gray-600 hover:bg-gray-100"
                        >+</button>
                      </div>
                    </div>
                  )
                })}
            </div>
          </div>

          {/* Total */}
          <div className="flex justify-between items-center bg-gray-100 rounded-lg px-4 py-3">
            <span className="text-sm font-medium text-gray-600">Total</span>
            <span className="text-sm font-semibold text-gray-600" data-testid="venta-libre-total-pendiente">{cotizacionVigente?.total != null ? formatCurrency(cotizacionVigente.total) : hayProductos ? 'Se calcula al confirmar' : '—'}</span>
          </div>

          {extraOrigen && <section className="space-y-2 text-sm">
            <button type="button" className="w-full rounded-lg border px-3 py-2" onClick={cotizarExtra} disabled={!hayProductos || !online}>Consultar disponibilidad y precio</button>
            {cotizacionVigente && <>
              {cotizacionVigente.total !== null && <p>El precio se verifica al guardar.</p>}
              <p className={cotizacionVigente.libre ? 'text-emerald-700' : 'text-amber-700'}>{cotizacionVigente.libre ? 'Hay mercancía libre en este viaje.' : 'No hay suficientes unidades libres. Consulta con la oficina una recarga o acuerda otra entrega.'}</p>
              {!cotizacionVigente.libre && <ul>{cotizacionVigente.faltantes.map(i => <li key={i.producto}>{i.producto.replaceAll('_', ' ').toLowerCase()}: faltan {i.cantidad}</li>)}</ul>}
              <label className="flex items-center gap-2"><input type="checkbox" checked={extraPosterior} onChange={e => setExtraPosterior(e.target.checked)} /> Entregar después</label>
              {!cotizacionVigente.libre && !extraPosterior && <fieldset className="space-y-2 rounded-lg border p-3">
                <legend>Última opción: usar mercancía de otro pedido</legend>
                <label className="flex items-start gap-2"><input type="checkbox" checked={recargaNoViable} onChange={e => setRecargaNoViable(e.target.checked)} /> La oficina confirmó que no hay una recarga viable.</label>
                <label className="flex items-start gap-2"><input type="checkbox" checked={otraFechaNoAceptada} onChange={e => setOtraFechaNoAceptada(e.target.checked)} /> El cliente no acepta otra entrega.</label>
                {recargaNoViable && otraFechaNoAceptada && (cotizacionVigente.opcionesReasignacion.length > 0 ? <>
                  <label className="block">Pedido a recuperar primero
                    <select value={candidatoEscasez} onChange={e => setCandidatoEscasez(e.target.value)} className="w-full rounded-lg border p-2">
                      <option value="">Selecciona un pedido elegible</option>
                      {cotizacionVigente.opcionesReasignacion.map(c => <option key={c.id} value={c.id}>#{c.numero} · {c.nombre}{c.id === cotizacionVigente.sugerido ? ' (sugerido)' : ''}</option>)}
                    </select>
                  </label>
                  <p>Ese pedido no se cancela ni cambia de valor. Queda con prioridad para la siguiente visita. Se permite afectar solo un cliente por embarque.</p>
                </> : <p>No hay un pedido elegible que cubra exactamente lo que falta. No prometas la entrega; deja el adicional pendiente para la oficina.</p>)}
              </fieldset>}
              {extraPosterior && <div className="space-y-2">
                <label className="block">Fecha acordada (opcional)<input type="date" value={fechaExtra} onChange={e => { setFechaExtra(e.target.value); if (!e.target.value) setHoraExtra('') }} className="w-full rounded-lg border p-2" /></label>
                {fechaExtra && <label className="block">Hora acordada (opcional)<input type="time" value={horaExtra} onChange={e => setHoraExtra(e.target.value)} className="w-full rounded-lg border p-2" /></label>}
                {!fechaExtra && <p>Se deja pendiente para que la oficina programe. No hay fecha prometida.</p>}
              </div>}
            </>}
          </section>}

          {/* Pagos */}
          <div>
            <h3 className="text-sm font-semibold text-gray-700 mb-2">Pagos</h3>
            <p className="text-xs text-gray-500 mb-2" data-testid="venta-libre-pagos-ayuda">Anota lo que recibiste. El sistema calcula el total y el saldo al guardar.</p>
            {pagos.length > 0 && (
              <div className="space-y-1 mb-2">
                {pagos.map((p, idx) => (
                  <div key={idx} className="flex justify-between items-center bg-green-50 rounded-lg px-3 py-2">
                    <span className="text-sm text-green-700 font-medium">{p.metodo}</span>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-green-800">{formatCurrency(p.monto)}</span>
                      <button onClick={() => removePago(idx)} className="text-red-500 hover:text-red-700 text-xs">✕</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              {METODOS_PAGO.map((metodo) => {
                const usado = pagos.some(p => p.metodo === metodo)
                return (
                  <button
                    key={metodo}
                    onClick={() => openPagoInput(metodo)}
                    disabled={usado}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition ${usado ? 'bg-gray-100 text-gray-400 cursor-not-allowed' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}
                  >
                    + {metodo}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Foto */}
          {(!extraOrigen || !extraPosterior) && <div>
            <h3 className="text-sm font-semibold text-gray-700 mb-2">Foto de entrega</h3>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handleFotoCapture}
              className="hidden"
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              className={`w-full py-3 rounded-lg border-2 border-dashed text-sm font-medium transition ${fotoBase64 ? 'border-green-300 bg-green-50 text-green-700' : 'border-gray-300 bg-gray-50 text-gray-600 hover:border-gray-400'}`}
            >
              {fotoBase64 ? '📷 Foto capturada' : '📷 Toma una foto'}
            </button>
            {fotoBase64 && (
              <div className="relative mt-2 w-full h-32 rounded-lg overflow-hidden">
                <Image src={fotoBase64} alt="Entrega" fill unoptimized className="object-cover" />
              </div>
            )}
          </div>

          }
          {/* GPS */}
          <div>
            <h3 className="text-sm font-semibold text-gray-700 mb-2">Ubicación GPS</h3>
            <button
              onClick={captureGPS}
              disabled={gpsLoading}
              className={`w-full py-3 rounded-lg border-2 border-dashed text-sm font-medium transition ${coordinates ? 'border-green-300 bg-green-50 text-green-700' : 'border-gray-300 bg-gray-50 text-gray-600 hover:border-gray-400'} disabled:opacity-50 disabled:cursor-not-allowed`}
            >
              {gpsLoading ? 'Obteniendo ubicación...' : coordinates ? `📍 ${coordinates.lat.toFixed(4)}, ${coordinates.lng.toFixed(4)}` : '📍 Capturar GPS'}
            </button>
          </div>

          {/* Observaciones */}
          <div>
            <h3 className="text-sm font-semibold text-gray-700 mb-2">Observaciones</h3>
            <textarea
              value={obs}
              onChange={(e) => setObs(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
              rows={2}
              placeholder="Notas opcionales..."
            />
          </div>

          </fieldset>
          {/* Submit */}
          <button
            onClick={handleVentaLibreSubmit}
            disabled={submitting || Boolean(ventaGuardada?.enRevisionAt) || ventaAjena || lecturaVenta.estado === 'cargando' || lecturaVenta.estado === 'error' || (ventaPendiente && !online) || Boolean(!ventaPendiente && extraOrigen && (!online || !cotizacionVigente || (!extraPosterior && !cotizacionVigente.libre && !puedeReasignar)))}
            data-testid="btn-guardar-venta-libre"
            className="w-full py-3 bg-rose-600 text-white rounded-xl font-medium hover:bg-rose-700 transition disabled:opacity-50"
          >
            {submitting ? 'Guardando...' : ventaPendiente ? 'Verificar la misma venta' : online ? 'Registrar Venta' : 'Guardar Offline'}
          </button>
          {ventaPendiente && <button type="button" disabled={submitting} className="w-full rounded-lg border p-2 text-sm" onClick={()=>{setShowVentaLibre(false);resetForm()}}>Salir y verificar después (se conserva la venta)</button>}
        </div>
      </Modal>

      {/* Modal para ingresar monto de pago (reemplaza window.prompt) */}
      <Modal
        open={showPagoInput}
        onClose={() => { setShowPagoInput(false); setPagoMonto(''); setPagoMetodo(null) }}
        title={`Monto ${pagoMetodo || ''}`}
      >
        <div className="space-y-4">
          <label htmlFor="pago-monto" className="block text-sm font-medium text-gray-700">
            Monto a pagar
          </label>
          <input
            id="pago-monto"
            type="number"
            inputMode="decimal"
            value={pagoMonto}
            onChange={(e) => setPagoMonto(e.target.value)}
            placeholder="0"
            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
            autoFocus
          />
          <div className="flex gap-2">
            <button
              onClick={() => { setShowPagoInput(false); setPagoMonto(''); setPagoMetodo(null) }}
              className="flex-1 px-4 py-2 bg-gray-100 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-200 transition"
            >
              Cancelar
            </button>
            <button
              onClick={confirmPago}
              className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition"
            >
              Agregar
            </button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
