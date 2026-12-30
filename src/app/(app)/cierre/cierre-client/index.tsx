'use client'

import { etiquetaMetodoGasto } from '@/lib/gastos-medios'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRealtimeListener } from '@/hooks/use-realtime-listener'
import { useReconnectHandler } from '@/hooks/use-reconnect-handler'
import { usePollingRefetch } from '@/hooks/use-polling-refetch'
import { useRouter } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { useConfirmacionCierre } from '@/components/cierre/cierre-confirmacion'
import { Button } from '@/components/ui/button'
import { cn, formatCurrency } from '@/lib/utils'
import { getTodayString, todayStringBogota } from '@/lib/dates'
import { exigeConteoFinalAlCerrar, exigeProduccionAlCerrar } from '@/lib/cierre-produccion-requerida'
import { calcularNetoCierre } from '@/lib/cierre-totales'
import { CheckCircle2, AlertTriangle, Receipt, Droplets, Snowflake, ArrowRight, Check } from 'lucide-react'
import ArqueoCaja, { type ArqueoData, DENOMINACIONES } from '@/components/arqueo-caja'
import CierreHeader from '@/components/cierre/cierre-header'
import { CierreEstadoConsulta, type ErrorConsultaCierre } from '@/components/cierre/cierre-estado-consulta'
import { CierreKpiGrid, CierreDetalleVentas } from '@/components/cierre/cierre-kpi-grid'
import { AyudaTermino } from '@/components/ui/ayuda-termino'
import { etiquetaOrigen } from '@/lib/etiquetas-cierre'
import CierreDesgloseCobros from '@/components/cierre/cierre-desglose-cobros'
import { CobrosPostCierreLista } from '@/components/cierre/cobros-post-cierre'
import { PorEntregarPorPersona } from '@/components/cierre/entrega-encargado-dialog'
import CierreEfectivoEsperado, { efectivoEsperadoDelCierre } from '@/components/cierre/cierre-efectivo-esperado'
import CierreSection from '@/components/cierre/cierre-section'
import CierreStockBlock from '@/components/cierre/cierre-stock-block'
import { ubicacionAfectada as requiereDesgloseUbicacion } from '@/lib/cierre-inventario-criterios'
import { mensajeProduccionSinVerificar } from '@/lib/foto-bodega'
import { ConciliarCargasPanel } from '@/components/cierre/conciliar-cargas-panel'
import AvisoUnidadesAproximadas, { unidadesAproximadasDe } from '@/components/cierre/aviso-unidades-aproximadas'
import CierreValidationList from '@/components/cierre/cierre-validation-list'
// #1183: conteos del Reporte Jefes y el reporte que aparece al cerrar (pantalla y PDF del mismo corte guardado).
import { ConteosReporteJefes, CONTEOS_VACIOS, validarConteosTexto, type ConteosTexto } from '@/components/cierre/conteos-reporte-jefes'
import { ReporteJefesVista } from '@/components/cierre/reporte-jefes-vista'
import { CompartirReporteJefes } from '@/components/cierre/compartir-reporte-jefes'
import type { CierreData } from './types'
import { PagosPersonal, resumenPagosPersonal } from './pagos-personal'
import { FechasPagosComision } from './fechas-pagos-comision'
import { ProduccionDelCierre, hrefProduccionDelDia } from './produccion-del-cierre'
import { useBaseCajaCierre } from './use-base-caja-cierre'
import { useArqueoBorrador } from './use-arqueo-borrador'
import { FuenteBaseCaja, AvisoBaseActualizada, BaseCajaFaltante, DialogoBaseCambio } from '@/components/cierre/base-caja-cierre'
// #740: aviso de inicial de jornada cambiado (llega como 409 STOCK_INICIAL_CAMBIO).
import { DialogoStockInicialCambio, leerCambioStockInicial, type CambioStockInicial } from '@/components/cierre/stock-inicial-cambio'
import { DiasPendientes, diaQueBloquea, etiquetaDiaLarga, type DiaPendienteUI, type EstadoPendientes } from './dias-pendientes'

const formatMoney = (val: number) => formatCurrency(val)

export default function CierreClient({ initialFecha }: { initialFecha: string | null }) {
  const router = useRouter()
  const { confirm, modal } = useConfirmacionCierre()
  const [data, setData] = useState<CierreData | null>(null)
  const [verificandoEfectivo, setVerificandoEfectivo] = useState(true)
  const [enLinea, setEnLinea] = useState(true)
  const secuenciaCierre = useRef(0)
  const [statusCierre, setStatusCierre] = useState<'COMPLETO' | 'INCOMPLETO' | null>(null)
  const lecturaUbicacionesRef=useRef<{fecha:string;activa:boolean}>({fecha:'',activa:false})
  const [embarquesPendientes, setEmbarquesPendientes] = useState<{ id: string; numero: number; repartidor?: string }[]>([])
  const [loading, setLoading] = useState(true)
  const [errorConsulta, setErrorConsulta] = useState<ErrorConsultaCierre | null>(null)
  const fetchError = errorConsulta?.message ?? null
  const [cerrando, setCerrando] = useState(false)
  const [yaCerrado, setYaCerrado] = useState(false)
  // #1183: un día cerrado se muestra en consulta («Volver a Caja») o con su Reporte Jefes. Al cerrar aquí, el reporte.
  const [vistaCerrado, setVistaCerrado] = useState<'consulta' | 'reporte'>('consulta')
  const [recienCerrado, setRecienCerrado] = useState(false)
  // #1183: tubulares y reempaques; nunca precargados (vacío no es 0).
  const [conteosTexto, setConteosTexto] = useState<ConteosTexto>(CONTEOS_VACIOS)
  // #1264: observación general del cierre (opción A: estado en CierreClient, se conserva ante fallos y refrescos
  // de la misma fecha, se limpia al cambiar de fecha y al cerrar con éxito; no se persiste al recargar).
  const [observacionCierre, setObservacionCierre] = useState('')
  // #1029 HU-03-B: por qué no cuadra el inventario; se exige solo si no cuadra.
  const [justificacionInventario, setJustificacionInventario] = useState('')
  const [mostrarFaltantesConteos, setMostrarFaltantesConteos] = useState(false)
  const [lastCierreDate, setLastCierreDate] = useState<string | null>(null)
  const [fecha, setFecha] = useState(() => {
    const today = getTodayString()
    return initialFecha ?? today
  })
  const fechaVigente = useRef(fecha)
  const [stockIniAgua, setStockIniAgua] = useState(0)
  const [stockIniHielo, setStockIniHielo] = useState(0)
  const [prodAgua, setProdAgua] = useState(0)
  const [prodHielo, setProdHielo] = useState(0)
  // #1207: `null` = la producción del día no trae conteo final; nunca se convierte en 0.
  const [stockFinAgua, setStockFinAgua] = useState<number | null>(0)
  const [stockFinHielo, setStockFinHielo] = useState<number | null>(0)
  // #618: botellones llenos (inicial: último cierre o Config; llenados: de la producción; final: el conteo)
  const [stockIniBotellon, setStockIniBotellon] = useState(0)
  const [prodBotellon, setProdBotellon] = useState(0)
  const [stockFinBotellon, setStockFinBotellon] = useState(0)
  // #645: «ese día no se produjo» (domingo, festivo): se puede cerrar sin producción.
  const [sinProduccion, setSinProduccion] = useState(false)
  // #688: la base de caja que cambió mientras se revisaba (aviso/diálogo); el valor mismo lo lee `useBaseCajaCierre`.
  const [cambioBase, setCambioBase] = useState<{ antes: number; ahora: number } | null>(null)
  // #740: inicial de la jornada que cambió mientras se revisaba. Se muestra aparte del aviso de base de caja.
  const [cambioStockInicial, setCambioStockInicial] = useState<CambioStockInicial | null>(null)
  // #644: el campo manual «Salarios» se retiró; los sueldos se pagan con «Pagar» y salen como gasto de nómina.
  const salarios = 0
  // #306: días por cerrar (con o sin movimientos). Un día con movimientos anterior al elegido bloquea el cierre.
  const [diasPendientes, setDiasPendientes] = useState<DiaPendienteUI[]>([])
  const [estadoPendientes, setEstadoPendientes] = useState<EstadoPendientes>('cargando')
  const [pendientesKey, setPendientesKey] = useState(0)
  const diaBloqueante = estadoPendientes === 'ok' ? diaQueBloquea(diasPendientes, fecha) : null
  const abortControllerRef = useRef<AbortController | null>(null)
  const cierreSolicitadoRef = useRef(false)

  const { data: session } = useSession()
  const userRole = (session?.user as { role?: string } | undefined)?.role
  const usuarioArqueo = (session?.user as { id?: string } | undefined)?.id
  const canClose = userRole === 'ADMIN' || userRole === 'ASISTENTE'
  // #499: las comisiones las calcula el servidor; el cierre resta solo lo realmente pagado.
  const comisiones = data?.comisionesAuto?.total ?? 0
  // #645: pérdidas del día (filtradas + merma + consumo interno) y producciones registradas ese día
  const perdidasAgua = (data?.produccion?.filtradasAgua ?? 0) + (data?.produccion?.rotasAgua ?? 0) + (data?.produccion?.consumoInternoAgua ?? 0)
  const perdidasHielo = (data?.produccion?.filtradasHielo ?? 0) + (data?.produccion?.rotasHielo ?? 0) + (data?.produccion?.consumoInternoHielo ?? 0)
  const hayProduccion = (data?.producciones?.length ?? 0) > 0
  // #1029 HU-03: sin producción reportada y sin «Ese día no se produjo» no se cierra (el servidor valida lo mismo).
  // Mientras falte, el conteo final de Inventario es solo consulta: no se guarda.
  const faltaProduccion = exigeProduccionAlCerrar({ fecha, hoy: todayStringBogota(), hayProduccion, sinProduccion })
  // #1207 (decisión del PO 2026-12-12): con producción, sin conteo final de agua o hielo no se cierra. Se completa en
  // Producción; el campo del cierre sigue siendo consulta (#1029). El servidor valida lo mismo.
  const faltaConteoFinal = !yaCerrado && exigeConteoFinalAlCerrar({
    fecha, hoy: todayStringBogota(), hayProduccion, faltaConteoFinal: stockFinAgua === null || stockFinHielo === null,
  })
  // #1029 HU-03-B: los ajustes de revisión que entraron este día suman a lo que debería haber.
  const ajustesAgua = data?.ajustesInventario?.agua ?? 0
  const ajustesHielo = data?.ajustesInventario?.hielo ?? 0
  const ajustesBotellon = data?.ajustesInventario?.botellon ?? 0
  const esperadoAgua = stockIniAgua + ajustesAgua + prodAgua - (data?.aguaVendida || 0) - perdidasAgua
  const esperadoHielo = stockIniHielo + ajustesHielo + prodHielo - (data?.hieloVendido || 0) - perdidasHielo
  // #618: botellones llenos (sin pérdidas): Inicial + Llenados − Vendidos (fábrica + domicilio)
  const esperadoBotellon = stockIniBotellon + ajustesBotellon + prodBotellon - (data?.botellonVendido || 0)
  // #1029 HU-03-B («cerrar y marcar»): si no cuadra, o el cálculo dio menos de cero, se cierra igual con una explicación.
  const inv = sinProduccion ? undefined : data?.inventario
  const cargaSinEvidencia = !!inv && Object.values(inv).some(p => p?.incierta)
  const produccionIncierta = data?.stockInicialSugerido?.incertidumbreProduccion
  const fechaProduccionIncierta=Object.values(produccionIncierta??{}).filter((f):f is string=>!!f).sort()[0]
  const inventarioSinEvidencia = cargaSinEvidencia || !!fechaProduccionIncierta
  const mensajeInventarioIncierto = fechaProduccionIncierta
    ? mensajeProduccionSinVerificar(fechaProduccionIncierta)+(cargaSinEvidencia?' También revisa las cargas de embarque.':'')
    : 'Hay cargas de embarque sin verificar. Revisa su historial antes de cerrar.'
  // Las cifras de ubicación y fábrica se leen de un mismo DTO al corte.
  // No reconstruir con el input local (puede ser un borrador de otro instante).
  const ubicaciones=data?.inventarioUbicaciones?.fecha===fecha&&!yaCerrado?data.inventarioUbicaciones:undefined
  const ubicacionAfectada=(p:'PACA_AGUA'|'PACA_HIELO'|'BOTELLON')=>{
    const u=ubicaciones?.porProducto[p]
    return requiereDesgloseUbicacion(u)?u:undefined
  }
  const ubicacionAgua=ubicacionAfectada('PACA_AGUA'),ubicacionHielo=ubicacionAfectada('PACA_HIELO'),ubicacionBotellon=ubicacionAfectada('BOTELLON')
  const difs={PACA_AGUA:ubicacionAgua?ubicacionAgua.diferencia:stockFinAgua===null?null:stockFinAgua-esperadoAgua,
    PACA_HIELO:ubicacionHielo?ubicacionHielo.diferencia:stockFinHielo===null?null:stockFinHielo-esperadoHielo,
    BOTELLON:ubicacionBotellon?ubicacionBotellon.diferencia:stockFinBotellon-esperadoBotellon}
  const diferenciasUbicacion=ubicaciones?Object.values(difs):undefined
  const ubicacionNoComparable=[ubicacionAgua,ubicacionHielo,ubicacionBotellon].some(u=>u?.diferencia===null)
  const inventarioPorMarcar = (!ubicaciones||statusCierre!=='INCOMPLETO') && !!inv && !inventarioSinEvidencia && (
    (inv.PACA_AGUA !== undefined && (stockFinAgua !== esperadoAgua || inv.PACA_AGUA.negativoPor > 0)) ||
    (inv.PACA_HIELO !== undefined && (stockFinHielo !== esperadoHielo || inv.PACA_HIELO.negativoPor > 0)) ||
    (inv.BOTELLON !== undefined && (stockFinBotellon !== esperadoBotellon || inv.BOTELLON.negativoPor > 0)))
  const puedePagarComision = userRole === 'ADMIN' || userRole === 'CONTADOR'
  const puedePagarSueldos = userRole === 'ADMIN'
  const diaCerrado = yaCerrado || (statusCierre as string | null) === 'CERRADO'

  // #688: el efectivo con el que empezó el día es la base de caja de la fecha. Aquí solo se LEE (se refresca al volver
  // a la pestaña, cada 60 s, al guardarla en «Caja base» y justo antes de cerrar); no hay valor por defecto ni campo.
  const base = useBaseCajaCierre(fecha, cerrando || diaCerrado)
  const refrescarBase = base.refrescar
  // Un día ya cerrado muestra la base que quedó guardada en su cierre, no la configuración de hoy.
  const baseDia = diaCerrado ? Number(data?.baseDia ?? 0) : base.valor
  const baseLista = diaCerrado || base.estado === 'ingresada'
  const sinBase = !diaCerrado && base.estado === 'faltante'
  const esHoy = fecha === getTodayString()
  const puedeEditarBase = userRole === 'ADMIN' || userRole === 'ASISTENTE'


  const checkLastCierre = useCallback(async (signal: AbortSignal) => {
    try {
      const res = await fetch('/api/cierre/last', { signal })
      if (res.ok) {
        const json = await res.json()
        if (signal.aborted) return
        if (json.cierre) {
          const cierreDate = new Date(json.cierre.fecha).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
          setLastCierreDate(cierreDate)
        } else {
          setLastCierreDate(null)
        }
      }
    } catch { /* ignore */ }
  }, [])

  const fetchCierre = useCallback(async (dateStr: string, signal: AbortSignal, silencioso = false) => {
    if (dateStr !== fechaVigente.current || signal.aborted) return
    const secuencia = ++secuenciaCierre.current
    setVerificandoEfectivo(true)
    try {
      const res = await fetch(`/api/cierre?fecha=${dateStr}`, { signal, cache: 'no-store' })
      const json = await res.json()
      if (signal.aborted || dateStr !== fechaVigente.current || secuencia !== secuenciaCierre.current) return
      if (!res.ok || !json.cierre || json.cierre.fecha !== dateStr) {
        const message = json.error?.message || 'No se pudieron cargar los datos del cierre'
        if (silencioso && (res.status >= 500 || res.status === 429)) return
        setData(null)
        setErrorConsulta({ message, code: json.error?.code, cobros: json.error?.cobrosPendientes })
        return
      }
      if (json.cierre) {
        setVerificandoEfectivo(false)
        setErrorConsulta(null)
        setData(json.cierre)
        setStatusCierre(json.status || 'COMPLETO')
        setYaCerrado(json.status === 'CERRADO')
        setEmbarquesPendientes(json.embarquesPendientes || [])
        // Mientras se localiza stock, el conteo de fábrica oficial es de solo
        // lectura y debe refrescarse incluso cuando vuelve el último vehículo.
        // Sin producción se conserva intacto el conteo manual/borrador.
        const anterior=lecturaUbicacionesRef.current
        lecturaUbicacionesRef.current={fecha:dateStr,activa:!!json.cierre.inventarioUbicaciones}
        const lecturaFisica=!!json.cierre.produccion&&(lecturaUbicacionesRef.current.activa||anterior.fecha===dateStr&&anterior.activa)
        if (silencioso && json.status !== 'CERRADO' && !lecturaFisica) return
        if (json.cierre.produccion) {
          setProdAgua(json.cierre.produccion.prodAgua || 0)
          setProdHielo(json.cierre.produccion.prodHielo || 0)
          setStockIniAgua(json.cierre.produccion.stockIniAgua || 0)
          setStockIniHielo(json.cierre.produccion.stockIniHielo || 0)
          setStockFinAgua(json.cierre.produccion.stockFinAgua ?? null)
          setStockFinHielo(json.cierre.produccion.stockFinHielo ?? null)
          setStockIniBotellon(json.cierre.produccion.stockIniBotellon || 0)
          setProdBotellon(json.cierre.produccion.botellonesLlenados || 0)
          setStockFinBotellon(json.cierre.produccion.stockFinBotellon || 0)
          // #740: en un día abierto el inicial de la jornada es el que el servidor calcula hoy (último cierre anterior),
          // no la foto guardada en el primer registro de producción: esa foto queda vieja si un cierre atrasado llegó
          // después. Sin esto, tras un 409 la pantalla releía el valor viejo y no había forma de confirmar. Un día ya
          // cerrado conserva lo que se guardó.
          const vigente = json.status === 'CERRADO' ? null : json.cierre.stockInicialSugerido
          if (vigente) {
            setStockIniAgua(vigente.stockIniAgua || 0)
            setStockIniHielo(vigente.stockIniHielo || 0)
            if (vigente.stockIniBotellon !== undefined) setStockIniBotellon(vigente.stockIniBotellon || 0)
          }
        } else if (json.cierre.stockInicialSugerido) {
          setStockIniAgua(json.cierre.stockInicialSugerido.stockIniAgua || 0)
          setStockIniHielo(json.cierre.stockInicialSugerido.stockIniHielo || 0)
          setStockIniBotellon(json.cierre.stockInicialSugerido.stockIniBotellon || 0)
        }
      }
    } catch (error) {
      if (signal.aborted || dateStr !== fechaVigente.current || secuencia !== secuenciaCierre.current) return
      if (silencioso) return // conservar la vista y el borrador, sin confirmar hasta verificar
      setData(null)
      const message = error instanceof Error ? error.message : 'No se pudieron cargar los datos del cierre'
      setErrorConsulta({ message })
      toast.error(message)
    } finally {
      if (!signal.aborted && dateStr === fechaVigente.current && secuencia === secuenciaCierre.current) setLoading(false)
    }
  }, [])

  const handleDateChange = (e: React.ChangeEvent<HTMLInputElement>) => elegirDia(e.target.value)

  function elegirDia(newFecha: string) {
    if (!newFecha || newFecha === fecha) return
    fechaVigente.current = newFecha
    abortControllerRef.current?.abort()
    setFecha(newFecha)
    setLoading(true)
    setYaCerrado(false)
    setVistaCerrado('consulta')
    setRecienCerrado(false)
    setConteosTexto(CONTEOS_VACIOS)
    setObservacionCierre('')
    setMostrarFaltantesConteos(false)
    setData(null)
    setErrorConsulta(null)
    setStatusCierre(null)
    setCambioBase(null)
    setStockIniAgua(0); setStockIniHielo(0)
    setProdAgua(0); setProdHielo(0)
    setStockFinAgua(0); setStockFinHielo(0)
    setStockIniBotellon(0); setProdBotellon(0); setStockFinBotellon(0)
    setSinProduccion(false)
  }

  const calcularNetoCaja = useCallback(() => {
    return calcularNetoCierre({
      baseDia, cobroVentasHoy: data?.cobroVentasHoy ?? 0, cobroCartera: data?.cobroCartera ?? 0,
      totalGastos: data?.totalGastos ?? 0, comisiones, salarios,
    })
  }, [data, baseDia, comisiones, salarios])

  // #601: el conteo de billetes y monedas se compara con el efectivo que debe haber, no con el neto total.
  const calcularEfectivoEsperado = useCallback(() => efectivoEsperadoDelCierre({
    baseDia, efectivoPagos: data?.efectivo ?? 0, cobroCarteraEfectivo: data?.cobroCarteraEfectivo, abonosDeudaEfectivo: data?.abonosDeudaEfectivo,
    totalGastos: data?.totalGastos ?? 0, gastosCajaCalculados: data?.gastosCajaCalculados, comisiones, salarios,
  }), [data, baseDia, comisiones, salarios])

  const efectivoEsperado = calcularEfectivoEsperado()
  const baseCoincide = data?.baseArqueo?.valor === baseDia && data?.baseArqueo?.actualizadaAt === base.actualizadaAt
  const huellaArqueo = !verificandoEfectivo && enLinea && baseCoincide ? data?.huellaEfectivo ?? null : null
  const borradorArqueo = useArqueoBorrador({
    usuarioId: usuarioArqueo, fecha, efectivoEsperado, huella: huellaArqueo,
    consulta: loading || fetchError || data?.fecha !== fecha ? 'pendiente' : diaCerrado ? 'cerrado' : 'abierto',
  })
  const { actualizar: actualizarArqueo, obtenerConfirmado, descartarAlCerrar } = borradorArqueo
  const arqueoData = borradorArqueo
  const arqueoConfirmado = borradorArqueo.confirmado
  const handleArqueoChange = useCallback((d: { arqueo: ArqueoData }) => {
    actualizarArqueo(d.arqueo)
  }, [actualizarArqueo])

  useEffect(() => {
    const ctrl = new AbortController()
    void Promise.resolve().then(async () => {
      if (ctrl.signal.aborted) return
      setEstadoPendientes('cargando')
      try {
        const res = await fetch('/api/cierre/pendientes', { signal: ctrl.signal })
        const json = res.ok ? await res.json() : null
        if (ctrl.signal.aborted) return
        if (!json || !Array.isArray(json.dias)) { setEstadoPendientes('error'); return }
        setDiasPendientes(json.dias as DiaPendienteUI[])
        setEstadoPendientes('ok')
      } catch {
        if (!ctrl.signal.aborted) setEstadoPendientes('error')
      }
    })
    return () => ctrl.abort()
  }, [pendientesKey])

  useEffect(() => {
    if (abortControllerRef.current) abortControllerRef.current.abort()
    const ctrl = new AbortController()
    abortControllerRef.current = ctrl
    // La suscripción puede desmontarse en StrictMode antes de iniciar la red.
    void Promise.resolve().then(() => {
      if (ctrl.signal.aborted) return
      void fetchCierre(fecha, ctrl.signal)
      void checkLastCierre(ctrl.signal)
    })
    return () => ctrl.abort()
  }, [fecha, fetchCierre, checkLastCierre])

  const actualizarEfectivoEnVivo = () => {
    if (yaCerrado || data?.fecha !== fecha) return
    const signal = abortControllerRef.current?.signal
    if (signal && !signal.aborted) void fetchCierre(fecha, signal, true)
  }
  useRealtimeListener(['pedido.*', 'embarque.*', 'pago.*', 'gasto.*', 'caja.*', 'cliente.*', 'config.updated'], actualizarEfectivoEnVivo, { debounceMs: 150 })
  // Suscripción aparte: un pago en la misma ráfaga no debe ocultar el cambio de base.
  useRealtimeListener(['config.updated'], () => { if (!yaCerrado) void refrescarBase() }, { debounceMs: 150 })
  useReconnectHandler(() => {
    actualizarEfectivoEnVivo()
    if (!yaCerrado) void refrescarBase()
  })
  usePollingRefetch(actualizarEfectivoEnVivo, 60_000)
  useEffect(() => {
    const desconectar = () => {
      ++secuenciaCierre.current // descarta una lectura que empezó antes de perder la red
      setVerificandoEfectivo(true)
      setEnLinea(false)
    }
    const reconectar = () => {
      // En la misma transición que recupera la red, la huella anterior sigue
      // bloqueada hasta que llegue una lectura exitosa de esta fecha.
      setVerificandoEfectivo(true)
      setEnLinea(true)
      if (yaCerrado) return
      const signal = abortControllerRef.current?.signal
      if (signal && !signal.aborted) void fetchCierre(fecha, signal, fecha === data?.fecha)
      void refrescarBase()
    }
    const alVolver = () => {
      if (!navigator.onLine || yaCerrado || data?.fecha !== fecha) return
      const signal = abortControllerRef.current?.signal
      if (signal && !signal.aborted) void fetchCierre(fecha, signal, true)
    }
    if (!navigator.onLine) desconectar()
    window.addEventListener('online', reconectar)
    window.addEventListener('offline', desconectar)
    window.addEventListener('focus', alVolver)
    return () => {
      window.removeEventListener('online', reconectar)
      window.removeEventListener('offline', desconectar)
      window.removeEventListener('focus', alVolver)
    }
  }, [fecha, yaCerrado, data?.fecha, fetchCierre, refrescarBase])

  /** #796 fase 2: «Reintentar» del fiado al corte vuelve a pedir el Cierre de la fecha consultada. */
  const reintentarFiado = () => {
    abortControllerRef.current?.abort()
    const ctrl = new AbortController()
    abortControllerRef.current = ctrl
    void fetchCierre(fecha, ctrl.signal)
  }

  // #1029 HU-03-B: lo que la confirmación dice que se guarda de inventario y si queda marcado para revisar.
  const lineasInventarioConfirmacion = () => ([
    ['Agua', 'PACA_AGUA', stockFinAgua, esperadoAgua],
    ['Hielo', 'PACA_HIELO', stockFinHielo, esperadoHielo],
    ['Botellones', 'BOTELLON', stockFinBotellon, esperadoBotellon],
  ] as const).flatMap(([nombre, clave, valor, esperado]) => {
    const c = inv?.[clave]
    if (!c || valor === null || statusCierre === 'INCOMPLETO') return []
    const dif = valor - esperado
    // El cálculo exigido por el POST permanece visible; no lo presentamos
    // como faltante físico si la ubicación/corte todavía no es comparable.
    const sinFaltanteComprobado = ubicacionAfectada(clave)?.diferencia === null
    const marca = sinFaltanteComprobado && (dif !== 0 || c.negativoPor > 0)
      ? `Diferencia del cálculo del cierre: ${dif < 0 ? `−${-dif}` : dif > 0 ? `+${dif}` : '0'}${c.negativoPor > 0 ? ` (el cálculo dio −${c.negativoPor}; se guarda 0)` : ''}`
      : c.negativoPor > 0 ? `el cálculo dio −${c.negativoPor}; se guarda 0`
        : dif === 0 ? undefined : dif < 0 ? `faltan ${-dif}` : `sobran ${dif}`
    return [{ nombre, valor, calculado: c.esCalculado, ...(marca ? { marca, ...(sinFaltanteComprobado ? { sinFaltanteComprobado: true as const } : {}) } : {}) }]
  })

  const revisionNoComprobada = lineasInventarioConfirmacion().some(l=>l.sinFaltanteComprobado)

  const handleCerrar = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (cierreSolicitadoRef.current || cerrando) return
    if (!canClose || !data || loading || fetchError || data.fecha !== fecha || diaCerrado) {
      toast.error('Carga y revisa los datos de esta fecha antes de confirmar el cierre.')
      return
    }
    if (diaBloqueante) {
      toast.error(`Antes hay que cerrar ${etiquetaDiaLarga(diaBloqueante.fecha)}: tuvo movimientos.`)
      return
    }
    if (estadoPendientes !== 'ok') {
      toast.error('No se pudo revisar qué días faltan por cerrar. Reintenta antes de cerrar.')
      return
    }
    if (statusCierre === 'INCOMPLETO') {
      toast.error(`No se puede cerrar: ${embarquesPendientes.length} embarque(s) abierto(s). Ciérralos primero.`)
      return
    }
    if (inventarioSinEvidencia) {
      toast.error(mensajeInventarioIncierto)
      return
    }
    if (!baseLista) {
      toast.error('No se puede cerrar: falta el dinero con que empezó la caja este día.')
      return
    }
    // #688: lectura nueva justo antes de pedir la confirmación. Si la base cambió, no se confirma con números viejos.
    const fresca = await base.refrescar()
    if (fresca && fresca.estado !== 'ingresada') {
      toast.error('No se puede cerrar: falta el dinero con que empezó la caja este día.')
      return
    }
    if (fecha !== fechaVigente.current) return
    if (fresca && (fresca.valor !== baseDia || fresca.actualizadaAt !== base.actualizadaAt)) {
      if (fresca.valor !== baseDia) setCambioBase({ antes: baseDia, ahora: fresca.valor })
      else toast.error('Se actualizó la base de caja. Revisa y confirma el conteo de nuevo.')
      // La consulta de Config detectó el cambio sin depender del SSE. Leer
      // también el resumen inmediatamente para obtener su nueva huella.
      actualizarEfectivoEnVivo()
      return
    }
    // #1183: sin los tres conteos no se cierra (el servidor valida lo mismo).
    const conteosCierre = validarConteosTexto(conteosTexto)
    if (!conteosCierre.ok) {
      setMostrarFaltantesConteos(true)
      toast.error(conteosCierre.mensaje)
      return
    }
    if (inventarioPorMarcar && !justificacionInventario.trim()) {
      toast.error(revisionNoComprobada?'El cierre requiere revisar el inventario de fábrica al corte: escribe la observación en la sección 2.':'El inventario no cuadra: escribe por qué en la sección 2 para cerrar.')
      document.getElementById('cierre-justificacion-inventario')?.focus()
      return
    }
    // Use ref to avoid race condition with React state batching
    const currentArqueo = obtenerConfirmado()
    if (!currentArqueo) {
      toast.error('No se puede cerrar: cuenta el efectivo antes de cerrar.')
      return
    }
    const neto = calcularNetoCaja()
    const debeHaber = calcularEfectivoEsperado()
    cierreSolicitadoRef.current = true
    setCerrando(true)
    const ok = await confirm({
      fecha, debeHaber, contado: currentArqueo.totalContado,
      diferencia: Math.round((currentArqueo.totalContado - debeHaber) * 100) / 100,
      ...(data?.desgloseCobros ? { cobrado: { efectivo: data.desgloseCobros.efectivo, digital: data.desgloseCobros.digital } } : {}),
      ...(data?.fiadosDelDia ? { fiado: { total: data.fiadosDelDia.reduce((t, f) => t + f.saldo, 0), pedidos: data.fiadosDelDia.length } } : {}),
      ...(data?.reglaVentas === 'ENTREGA' ? { entregado: data.totalVentas } : {}),
      ...(inv && hayProduccion ? { inventario: lineasInventarioConfirmacion() } : {}),
    })
    if (!ok) { cierreSolicitadoRef.current = false; setCerrando(false); return }
    setCerrando(true)
    try {
      const cierreData = {
        fecha,
        baseDia,
        efectivoEsperadoConfirmado: debeHaber,
        huellaEfectivoConfirmada: currentArqueo.huella,
        salarios,
        stockIniAgua, prodAgua, stockFinAgua,
        stockIniHielo, prodHielo, stockFinHielo,
        stockIniBotellon, prodBotellon, stockFinBotellon,
        // #740: se declara el inicial que esta pantalla cree vigente. El servidor lo contrasta con el
        // que recalcula y, si cambió (un cierre atrasado del día anterior), pide revisar en vez de cerrar
        // con un dato viejo. Sin este campo el servidor conserva el comportamiento anterior.
        stockInicialEsperado: { stockIniAgua, stockIniHielo, stockIniBotellon },
        // #1029 HU-03: el servidor no cierra sin producción reportada salvo con esta marca.
        sinProduccion,
        // #1183: conteos confirmados para el Reporte Jefes.
        conteosReporte: conteosCierre.conteos,
        // #1264: observación general opcional del cierre (texto plano, máximo 500; vacío = sin nota).
        ...(observacionCierre.trim() ? { observacion: observacionCierre.trim() } : {}),
        ...(inventarioPorMarcar && justificacionInventario.trim() ? { justificacionInventario: justificacionInventario.trim() } : {}),
        reporte: JSON.stringify({
          cobroVentasHoy: data?.cobroVentasHoy,
          cobroCartera: data?.cobroCartera,
          ventasPorOrigen: data?.ventasPorOrigen,
          facturas: data?.facturas,
          gastosPorCategoria: data?.gastosPorCategoria,
          embarques: data?.embarques,
          pedidosCanceladosCount: data?.pedidosCanceladosCount,
          pedidosCanceladosTotal: data?.pedidosCanceladosTotal,
          pedidosNoEntregadosCount: data?.pedidosNoEntregadosCount,
          pedidosNoEntregadosTotal: data?.pedidosNoEntregadosTotal,
          pedidosAnuladosCount: data?.pedidosAnuladosCount,
          pedidosAnuladosTotal: data?.pedidosAnuladosTotal,
          clientesNuevos: data?.clientesNuevos,
          descuentos: data?.descuentos,
          sinProduccion,
          arqueo: currentArqueo.arqueo,
          totalContado: currentArqueo.totalContado,
          diferencia: currentArqueo.diferencia,
        }),
      }
      const res = await fetch('/api/cierre', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cierreData),
      })
      const json = await res.json()
      if (res.status === 201 && json.cierre) {
        // El borrador deja de existir cuando el servidor confirma el cierre.
        descartarAlCerrar()
        setObservacionCierre('')
        setJustificacionInventario('')
        toast.success(Number(json.cierre.netoCaja) !== neto
          ? 'Cierre registrado con importes actualizados. Revisa el resultado guardado.'
          : 'Día cerrado correctamente')
        // #1183: al cerrar se muestra allí mismo el Reporte Jefes de la fecha.
        setVistaCerrado('reporte')
        setRecienCerrado(true)
        const ctrl = new AbortController()
        abortControllerRef.current = ctrl
        await fetchCierre(fecha, ctrl.signal)
        setPendientesKey((k) => k + 1)
        window.scrollTo({ top: 0 })
      } else if (res.status === 400 && json.error?.code === 'CONTEOS_REPORTE_INVALIDOS') {
        setMostrarFaltantesConteos(true)
        toast.error(json.error.message)
      } else if (res.status === 409 && json.error?.code === 'BASE_CAMBIO') {
        // El servidor no cierra con una base que ya no es la vigente: se actualiza y se pide revisar.
        const vigente = Number(json.error?.impacto?.baseVigente)
        setCambioBase({ antes: baseDia, ahora: Number.isFinite(vigente) ? vigente : baseDia })
        await base.refrescar()
        actualizarEfectivoEnVivo()
      } else if (res.status === 409 && json.error?.code === 'STOCK_INICIAL_CAMBIO') {
        // #740: el inicial de la jornada cambió (cierres atrasados del día anterior). No se guardó nada:
        // se muestran antes/ahora por producto, se adopta el valor nuevo en los campos que se envían y
        // se pide confirmar de nuevo. El conteo físico y las observaciones NO se tocan.
        const cambio = leerCambioStockInicial(json.error?.impacto)
        if (cambio) {
          if (cambio.agua) setStockIniAgua(cambio.agua.ahora)
          if (cambio.hielo) setStockIniHielo(cambio.hielo.ahora)
          if (cambio.botellon) setStockIniBotellon(cambio.botellon.ahora)
          setCambioStockInicial(cambio)
        } else {
          toast.error(json.error?.message || 'Cambió el inventario con que empezó este día.')
        }
        const ctrl = new AbortController()
        await fetchCierre(fecha, ctrl.signal)
      } else if (res.status === 422 && json.error?.code === 'CONTEO_FINAL_FALTANTE') {
        // #1207: la producción del día no trae conteo final; se recarga el día para mostrar qué falta.
        toast.error(json.error.message)
        const ctrl = new AbortController()
        await fetchCierre(fecha, ctrl.signal)
      } else if (res.status === 422 && json.error?.code === 'PRODUCCION_FALTANTE') {
        // #1029: la producción que veía la pantalla ya no está (o nunca se reportó): se recarga el día.
        toast.error(json.error.message)
        const ctrl = new AbortController()
        await fetchCierre(fecha, ctrl.signal)
      } else if (res.status === 422 && json.error?.code === 'JUSTIFICACION_INVENTARIO_REQUERIDA') {
        // #1029 HU-03-B: el servidor ve que no cuadra (pudo cambiar mientras revisabas): se recarga y se pide el porqué.
        toast.error(json.error.message)
        const ctrl = new AbortController()
        await fetchCierre(fecha, ctrl.signal)
        document.getElementById('cierre-justificacion-inventario')?.focus()
      } else if (res.status === 422 && json.error?.code === 'BASE_FALTANTE') {
        toast.error(json.error.message)
        await base.refrescar()
      } else if (res.status === 409) {
        toast.error(json.error?.message || 'No se pudo confirmar el cierre. Revisa los datos de esta fecha.')
        const ctrl = new AbortController()
        await fetchCierre(fecha, ctrl.signal)
      } else if (res.status === 400 && json.error?.message?.includes('embarque')) {
        toast.error(json.error.message, {
          description: 'Cierra los embarques pendientes antes de cerrar el día',
          action: { label: 'Ir a Embarques', onClick: () => router.push('/embarques') },
        })
      } else if (res.status === 400 && json.error?.message?.includes('días sin cerrar')) {
        toast.error(json.error.message)
      } else {
        toast.error(json.error?.message || 'No se pudo cerrar el día. Revisa y vuelve a intentar.')
      }
    } catch {
      toast.error('No pudimos confirmar el resultado. Consulta el cierre antes de reintentar.')
      const ctrl = new AbortController()
      await fetchCierre(fecha, ctrl.signal)
    } finally {
      cierreSolicitadoRef.current = false
      setCerrando(false)
    }
  }

  if (loading) {
    return <div className="flex items-center justify-center h-64"><div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600" /></div>
  }

  if (fetchError || !data) {
    return <CierreEstadoConsulta
      error={errorConsulta ?? { message: 'No hay datos disponibles para esta fecha.' }}
      fecha={fecha} maxFecha={getTodayString()} onFechaChange={handleDateChange}
      onRetry={() => {
        setLoading(true)
        abortControllerRef.current?.abort()
        const ctrl = new AbortController()
        abortControllerRef.current = ctrl
        void fetchCierre(fecha, ctrl.signal)
      }}
    />
  }

  if (yaCerrado && data && vistaCerrado === 'reporte') {
    const reporte = data.reporteJefes
    const fechaCorta = fecha.split('-').reverse().join('/')
    const volverACaja = () => { setVistaCerrado('consulta'); setRecienCerrado(false); window.scrollTo({ top: 0 }) }
    return (
      <div className="p-4 max-w-5xl mx-auto space-y-4 pb-32">
        {modal}
        {recienCerrado && (
          <div role="status" data-testid="reporte-recien-cerrado" className="flex items-start gap-3 rounded-xl border border-green-300 bg-green-50 p-4 text-green-900">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-green-600" />
            <p className="text-sm"><strong>Día cerrado.</strong> Este es el Reporte Jefes del {fechaCorta}. También lo encuentras al abrir esta fecha en Cierre de Caja.</p>
          </div>
        )}
        {reporte ? (
          <>
            <CompartirReporteJefes key={fecha} fecha={fecha} archivo={reporte.archivo} onVolverACaja={volverACaja} />
            <ReporteJefesVista reporte={reporte} />
            <Button type="button" variant="outline" onClick={volverACaja} className="min-h-11 w-full sm:w-auto">Volver a Caja</Button>
          </>
        ) : (
          <div className="space-y-3 rounded-xl border p-4">
            <p className="text-sm">No se pudo cargar el Reporte Jefes de esta fecha. El cierre está guardado; vuelve a intentarlo.</p>
            <Button type="button" variant="outline" onClick={volverACaja} className="min-h-11">Volver a Caja</Button>
          </div>
        )}
      </div>
    )
  }

  if (yaCerrado && data) {
    const post = data.postCierre
    // #1222: un cobro tardío sobre un pedido anterior también es un movimiento posterior.
    const hasPost = post && (post.pedidos.length > 0 || post.embarques.length > 0 || post.gastos.length > 0 || (post.cobros?.filas.length ?? 0) > 0)
    const postVentas = post?.pedidos.reduce((s, p) => s + p.total, 0) || 0
    const postGastos = post?.gastos.reduce((s, g) => s + g.monto, 0) || 0
    const horaCierreLabel = data.horaCierre
      ? new Date(data.horaCierre).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })
      : null

    return (
      <div className="p-4 max-w-5xl mx-auto space-y-6 pb-32">
        {modal}
        <div>
          <CierreHeader fecha={fecha} totalVentas={data.totalVentas} status={null} embarquesPendientes={0} paso={3} />
          <p className="text-sm text-muted-foreground mt-1">Lo que quedó guardado al cerrar el día</p>
        </div>

        <div className="bg-green-50 border border-green-300 rounded-xl p-6">
          <div className="flex items-center gap-3 mb-2">
            <CheckCircle2 className="w-8 h-8 text-green-600" />
            <div>
              <h2 className="text-xl font-bold text-green-800">Día cerrado</h2>
              {horaCierreLabel && (
                <p className="text-sm text-green-700">Cierre registrado a las {horaCierreLabel}</p>
              )}
            </div>
          </div>
          <p className="text-green-700 text-sm">El cierre para este día ya fue registrado. No se puede volver a cerrar.</p>
        </div>
        {data.observacion && (
          <section className="rounded-xl border border-violet-200 bg-violet-50 p-3" data-testid="cierre-observacion-general">
            <div className="text-xs font-semibold uppercase tracking-wide text-violet-700">Observación del cierre</div>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm text-violet-950">{data.observacion}</p>
          </section>
        )}

        <CierreKpiGrid data={data} onReintentarFiado={reintentarFiado} />
        {data.conciliacionComisiones && <FechasPagosComision pagos={data.conciliacionComisiones.pagosCaja} observaciones={data.observacionesComision}
          efectivo={data.conciliacionComisiones.actual} sinFechaVerificada={data.conciliacionComisiones.sinFechaVerificada}
          conciliacion={data.conciliacionComisiones}
          // #834: un ADMIN corrige el día real también aquí, en un día ya cerrado; el cierre guardado no cambia.
          puedeCorregir={userRole === 'ADMIN'}
          onCorregido={() => {
            const signal = abortControllerRef.current?.signal
            if (signal) void fetchCierre(fecha, signal)
          }} />}
        <CierreDesgloseCobros data={data} puedeVerGastos={userRole === 'ADMIN' || userRole === 'CONTADOR'} />
        {(post?.gastosRetroactivos?.length ?? 0) > 0 && (
          <section data-testid="cierre-gastos-retroactivos" className="rounded-xl border border-amber-300 bg-amber-50 p-4 sm:p-5">
            <h3 className="font-semibold text-amber-900">Movimientos registrados después del cierre</h3>
            <p className="mt-1 text-sm text-amber-900">
              Se anotaron salidas con fecha efectiva de esta jornada después de haberla cerrado.
              Son novedades para conciliar: <strong>el cierre guardado no cambió</strong> y
              estos valores no se suman ni se restan automáticamente del efectivo.
            </p>
            <div className="mt-3 space-y-2">
              {post?.gastosRetroactivos?.map(gasto => (
                <div key={gasto.id} className="rounded-md border border-amber-200 bg-white px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium text-slate-800">{gasto.concepto}</div>
                      <div className="mt-1 text-xs text-slate-600">
                        Origen: {gasto.origen === 'NOMINA' ? 'Nómina' : gasto.origen === 'EMBARQUES' ? 'Embarques' : 'Gastos'}
                        {' · '}Registrado: {new Date(gasto.fechaRegistro).toLocaleString('es-CO', {
                          timeZone: 'America/Bogota', day: '2-digit', month: '2-digit',
                          hour: '2-digit', minute: '2-digit',
                        })}
                      </div>
                    </div>
                    <div className="font-semibold tabular-nums text-slate-900">{formatMoney(gasto.monto)}</div>
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs text-amber-800">
              Estos registros explican diferencias entre consultas actuales y el cierre histórico.
              Los pagos del personal se administran únicamente desde Nómina.
            </p>
          </section>
        )}
        {(data.correccionesGastos?.total ?? 0) > 0 && <section className="rounded-xl border border-amber-200 bg-amber-50 p-4" data-testid="cierre-ajustes-gastos">
          <h3 className="font-semibold text-amber-950">Ajustes posteriores de gastos ({data.correccionesGastos?.total})</h3>
          <p className="mt-1 text-sm text-amber-950">El cierre guardado se conserva. Estas correcciones del registro no son entradas o salidas de la caja de hoy.</p>
          <div className="mt-3 space-y-2">{data.correccionesGastos?.filas.map(a => <div key={a.id} className="rounded-lg border border-amber-200 bg-white p-3 text-sm">
            <p className="font-semibold">{a.gasto.descripcion} · Revisión {a.revision}</p>
            <p>{new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(Number(a.montoAnterior))} → {new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(Number(a.montoNuevo))}</p>
            {a.metodoAnterior !== a.metodoNuevo && <p>{etiquetaMetodoGasto(a.metodoAnterior)} → {etiquetaMetodoGasto(a.metodoNuevo)}</p>}
            <p className="mt-1 break-words">{a.motivo}</p>
            <a className="mt-2 inline-flex min-h-11 items-center font-semibold text-blue-700 underline" href={`/gastos?openGasto=${encodeURIComponent(a.gastoId)}`}>Consultar original y ajuste</a>
          </div>)}</div>
          {data.correccionesGastos && data.correccionesGastos.total > data.correccionesGastos.filas.length && <p className="mt-2 text-sm text-amber-950">Se muestran los 50 ajustes más recientes. Consulta el historial completo desde el detalle de cada gasto.</p>}
        </section>}
        <CierreDetalleVentas data={data} />

        {/* Arqueo */}
        {data.totalContado != null && (
          <div className="bg-white rounded-xl border p-6" data-testid="cierre-conteo-cerrado">
            <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">Conteo del efectivo</h3>
            <div className="grid grid-cols-3 gap-4 text-center">
              <div>
                <div className="text-xs text-muted-foreground">Debía haber</div>
                <div className="text-lg font-bold">{formatMoney(Number(data.efectivoEsperado ?? data.netoCaja ?? 0))}</div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Contado</div>
                <div className="text-lg font-bold">{formatMoney(data.totalContado)}</div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Diferencia</div>
                <div className={`text-lg font-bold ${(data.diferenciaArqueo || 0) === 0 ? 'text-green-600' : (data.diferenciaArqueo || 0) > 0 ? 'text-blue-600' : 'text-red-600'}`}>
                  {(data.diferenciaArqueo || 0) > 0 ? '+' : (data.diferenciaArqueo || 0) < 0 ? '−' : ''}{formatMoney(Math.abs(data.diferenciaArqueo || 0))}
                  {(data.diferenciaArqueo || 0) === 0 ? ' (Cuadra)' : (data.diferenciaArqueo || 0) > 0 ? ' (Sobra)' : ' (Falta)'}
                </div>
              </div>
            </div>
            {data.efectivoEsperado == null && (data.nequi + data.transferencia + data.daviplata + data.bono) > 0 && (
              <p className="mt-3 rounded-lg bg-amber-50 p-3 text-xs leading-relaxed text-amber-900" data-testid="cierre-conteo-historico">
                Este día se cerró antes de separar el efectivo de los pagos digitales: el valor «debía haber» incluye lo que llegó por Nequi y otros medios, así que la diferencia no refleja solo el efectivo.
              </p>
            )}
          </div>
        )}

        {/* Post-cierre */}
        {hasPost && (
          <div className="bg-amber-50 border border-amber-300 rounded-xl p-6">
            <div className="flex items-center gap-2 mb-4">
              <AlertTriangle className="w-5 h-5 text-amber-600" />
              <h3 className="text-lg font-bold text-amber-800">Lo que pasó después de cerrar<AyudaTermino texto="También se llama conciliación de movimientos posteriores al cierre." /></h3>
            </div>
            <p className="text-sm text-amber-700 mb-4">
              Alguien registró movimientos cuando el día ya estaba cerrado. Revisa con quien los registró: no damos por hecho que el dinero se entregó ni que salió de la caja.
            </p>

            {/* #1222: lo cobrado sale de los cobros (cada pago una vez), no del total pagado de los pedidos nuevos. */}
            <div className="grid grid-cols-2 gap-3 mb-4">
              <div className="bg-white rounded-lg p-3 border border-amber-200">
                <div className="text-xs text-amber-700">Pedidos creados después de cerrar</div>
                <div className="text-lg font-bold text-amber-900">{formatMoney(postVentas)}</div>
              </div>
              <div className="bg-white rounded-lg p-3 border border-amber-200">
                <div className="text-xs text-amber-700">Gastos después de cerrar</div>
                <div className="text-lg font-bold text-amber-900">{formatMoney(postGastos)}</div>
              </div>
            </div>

            {post!.cobros && (
              <CobrosPostCierreLista
                cobros={post!.cobros}
                accionesEntrega={userRole === 'ADMIN' && (
                  // #1222 fase 2: tras guardar una entrega se vuelve a leer el cierre de la misma fecha.
                  <PorEntregarPorPersona fecha={data.fecha} cobros={post!.cobros} onEntregado={reintentarFiado} />
                )}
              />
            )}

            {post!.pedidos.length > 0 && (
              <div className="mb-3">
                <h4 className="text-sm font-semibold text-amber-800 mb-2">Pedidos</h4>
                <div className="space-y-1">
                  {post!.pedidos.map(p => (
                    <div key={p.id} className="flex justify-between text-sm bg-white rounded p-2 border border-amber-200">
                      <span>#{p.numero} {p.cliente || '—'} <span className="text-xs text-muted-foreground">({etiquetaOrigen(p.origen)})</span></span>
                      <span className="font-medium">{formatMoney(p.total)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {post!.gastos.length > 0 && (
              <div>
                <h4 className="text-sm font-semibold text-amber-800 mb-2">Gastos</h4>
                <div className="space-y-1">
                  {post!.gastos.map((g, i) => (
                    <div key={i} className="flex justify-between text-sm bg-white rounded p-2 border border-amber-200">
                      <span>{g.categoria}: {g.descripcion}</span>
                      <span className="font-medium">{formatMoney(g.monto)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="mt-4 pt-3 border-t border-amber-300">
              <div className="flex justify-between text-base font-bold text-amber-900">
                <span>Dinero total del día al cerrar (con lo digital)</span>
                <span>{formatMoney(Number(data.netoCaja || 0))}</span>
              </div>
            </div>
            <p className="mt-2 text-xs text-amber-800">
              No se calcula automáticamente un nuevo «total entregado»: los cobros posteriores
              pueden ser digitales, pendientes de confirmar o no haber ingresado a la caja física.
            </p>
          </div>
        )}

        {/* #1183: el Reporte Jefes del corte guardado reemplaza la vista para imprimir y el botón al Dashboard. */}
        <div className="flex flex-col gap-3 sm:flex-row">
          <Button onClick={() => { setVistaCerrado('reporte'); window.scrollTo({ top: 0 }) }} className="min-h-11 flex-1" data-testid="ver-reporte-jefes">
            Ver Reporte Jefes
          </Button>
        </div>
      </div>
    )
  }

  const todayStr = getTodayString()
  const isBackDate = fecha < todayStr && !yaCerrado

  const conteosListos = validarConteosTexto(conteosTexto).ok
  // Validation items
  const validationItems = [
    {
      label: 'Embarques cerrados',
      ok: statusCierre === 'COMPLETO',
      detail: statusCierre === 'INCOMPLETO'
        ? `${embarquesPendientes.length} embarque(s) abierto(s) — ciérralos en la página de Embarques`
        : 'Todos los embarques del día están cerrados',
    },
    {
      label: 'Base de caja del día registrada',
      ok: baseLista,
      detail: baseLista ? `Empezó con: ${formatCurrency(baseDia)}` : 'Falta la base de caja de este día (sección 1)',
    },
    {
      label: 'Efectivo físico contado',
      ok: arqueoConfirmado,
      detail: arqueoConfirmado
        ? `Contado: ${formatCurrency(arqueoData.totalContado)} — ${arqueoData.diferencia === 0 ? 'Cuadra' : arqueoData.diferencia > 0 ? `Sobra ${formatCurrency(arqueoData.diferencia)}` : `Falta ${formatCurrency(Math.abs(arqueoData.diferencia))}`}`
        : 'Cuenta el efectivo en la sección 4',
    },
    {
      label: 'Conteos del Reporte Jefes',
      ok: conteosListos,
      detail: conteosListos ? 'Tubulares y reempaques escritos' : 'Escribe tubulares de agua, de hielo y reempaques de agua (sección 5)',
    },
    {
      label: inventarioSinEvidencia || ubicacionNoComparable ? 'Inventario por verificar' : ubicaciones ? 'Inventario por ubicación' : 'Inventario cuadrado',
      ok: !inventarioSinEvidencia && (diferenciasUbicacion ? diferenciasUbicacion.every(n=>n===0) : esperadoAgua === stockFinAgua && esperadoHielo === stockFinHielo && esperadoBotellon === stockFinBotellon),
      optional: !inventarioSinEvidencia,
      detail: (() => {
        if (inventarioSinEvidencia) return mensajeInventarioIncierto
        if (stockFinAgua === null || stockFinHielo === null) return 'Falta el conteo final: se completa en Producción'
        if(ubicaciones){
          const diferencias=Object.entries(difs).filter(([,d])=>d!==null&&d!==0)
          if(ubicacionNoComparable)return 'Hay ubicaciones o un corte de inventario sin verificar; no es un faltante comprobado.'
          if(!diferencias.length)return statusCierre==='INCOMPLETO'?'Cuadra por ubicación; falta conciliar los embarques.':'Inventario localizado cuadrado.'
          const nombre={PACA_AGUA:'Agua',PACA_HIELO:'Hielo',BOTELLON:'Botellones'} as const
          return diferencias.map(([p,n])=>`${nombre[p as keyof typeof nombre]}: ${n!>0?'+':''}${n}`).join(' | ')
        }
        const diffAgua = stockFinAgua - esperadoAgua
        const diffHielo = stockFinHielo - esperadoHielo
        const diffBotellon = stockFinBotellon - esperadoBotellon
        if (diffAgua === 0 && diffHielo === 0 && diffBotellon === 0) return 'Inventario de agua, hielo y botellones cuadrado'
        const parts: string[] = []
        if (diffAgua !== 0) parts.push(`Agua: ${diffAgua > 0 ? '+' : ''}${diffAgua}`)
        if (diffHielo !== 0) parts.push(`Hielo: ${diffHielo > 0 ? '+' : ''}${diffHielo}`)
        if (diffBotellon !== 0) parts.push(`Botellones: ${diffBotellon > 0 ? '+' : ''}${diffBotellon}`)
        return parts.join(' | ')
      })(),
    },
  ]

  // Next step hint
  const getNextStep = () => {
    if (!baseLista) return { label: 'Ingresa la base de caja del día', section: 1 }
    if (!arqueoConfirmado) return { label: 'Cuenta el efectivo', section: 4 }
    if (statusCierre === 'INCOMPLETO') return { label: 'Cierra los embarques pendientes', section: 1 }
    if (inventarioSinEvidencia) return { label: fechaProduccionIncierta?'Revisa la producción pendiente':'Revisa las cargas de embarque sin verificar', section: 2 }
    if (!conteosListos) return { label: 'Escribe los conteos del Reporte Jefes', section: 5 }
    // #1029 HU-03-B (QA PR #1316, obs. 1): si el inventario no cuadra, falta escribir por qué antes de cerrar.
    if (inventarioPorMarcar && !justificacionInventario.trim()) return { label: 'Escribe por qué no cuadra el inventario', section: 2 }
    return { label: 'Listo para cerrar el día', section: 5 }
  }

  const nextStep = getNextStep()

  // #688: con la base ingresada, la ficha dice de dónde viene (y avisa si cambió); sin base, se exige ingresarla.
  const debeHaberCon = (b: number) => efectivoEsperadoDelCierre({
    baseDia: b, efectivoPagos: data?.efectivo ?? 0, cobroCarteraEfectivo: data?.cobroCarteraEfectivo, abonosDeudaEfectivo: data?.abonosDeudaEfectivo,
    totalGastos: data?.totalGastos ?? 0, gastosCajaCalculados: data?.gastosCajaCalculados, comisiones, salarios,
  })
  const pieBase = base.estado === 'ingresada' ? (
    <>
      <FuenteBaseCaja fecha={fecha} hoy={esHoy} actualizadaAt={base.actualizadaAt} puedeEditar={puedeEditarBase} diaCerrado={diaCerrado} valor={baseDia} />
      {base.aviso && (
        <AvisoBaseActualizada antes={base.aviso.antes} ahora={base.aviso.ahora}
          debeHaberAntes={debeHaberCon(base.aviso.antes)} debeHaberAhora={debeHaberCon(base.aviso.ahora)} onEntendido={base.descartarAviso} />
      )}
    </>
  ) : base.estado === 'faltante' ? (
    <BaseCajaFaltante fecha={fecha} hoy={esHoy} puedeIngresar={puedeEditarBase} />
  ) : null
  // #1029 HU-03-B (QA corta PR #1316): si el inventario no cuadra, falta la explicación; el pie no se da por listo.
  const faltaJustificacionInventario = inventarioPorMarcar && !justificacionInventario.trim()
  const pasosPreviosListos = baseLista && arqueoConfirmado && statusCierre === 'COMPLETO' && conteosListos && !inventarioSinEvidencia
  const allReady = pasosPreviosListos && !faltaJustificacionInventario

  return (
    <div className="p-4 max-w-5xl mx-auto space-y-6 pb-32">
      {modal}

      <DiasPendientes
        estado={estadoPendientes}
        dias={diasPendientes}
        fecha={fecha}
        hoy={getTodayString()}
        deshabilitado={cerrando}
        onElegir={elegirDia}
        onReintentar={() => setPendientesKey((k) => k + 1)}
      />

      {/* Backdate warning */}
      {isBackDate && lastCierreDate && !diaBloqueante && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 flex items-start gap-3">
          <AlertTriangle className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold text-amber-900">Estás cerrando un día anterior</p>
            <p className="text-sm text-amber-800 mt-1">
              Último cierre: <strong>{lastCierreDate}</strong>. Completa los datos y cierra este día para poder seguir con el siguiente.
            </p>
          </div>
        </div>
      )}

      {/* Date selector */}
      <div className="flex items-center justify-end gap-2">
        <label htmlFor="cierre-fecha" className="text-sm text-muted-foreground">Fecha del cierre:</label>
        <input
          id="cierre-fecha"
          type="date"
          disabled={cerrando}
          max={todayStr}
          value={fecha}
          onChange={handleDateChange}
          className="border rounded-md px-3 py-1.5 text-sm bg-white"
        />
      </div>

      {/* Hero Header */}
      <CierreHeader
        fecha={fecha}
        totalVentas={data?.totalVentas || 0}
        status={statusCierre}
        embarquesPendientes={embarquesPendientes.length}
      />

      {cambioStockInicial && (
        <DialogoStockInicialCambio cambio={cambioStockInicial} onRevisar={() => setCambioStockInicial(null)} />
      )}

      {cambioBase && (
        <DialogoBaseCambio antes={cambioBase.antes} ahora={cambioBase.ahora}
          debeHaberAntes={debeHaberCon(cambioBase.antes)} debeHaberAhora={debeHaberCon(cambioBase.ahora)} onRevisar={() => setCambioBase(null)} />
      )}

      {/* Section 1: Resumen Financiero */}
      <CierreSection
        number={1}
        title="Resumen del dinero del día"
        description="Revisa que las cifras del día tengan sentido. Los datos vienen del sistema; toca el «?» para saber de dónde sale cada una."
        status={data && !fetchError ? 'completo' : 'pendiente'}
      >
        <div className="mb-4">
          <CierreEfectivoEsperado
            baseDia={baseDia} sinBase={sinBase} pie={pieBase} efectivoPagos={data.efectivo ?? 0} cobroCarteraEfectivo={data.cobroCarteraEfectivo ?? 0} abonosDeudaEfectivo={data.abonosDeudaEfectivo ?? 0}
            totalGastos={data.totalGastos} gastosCajaCalculados={data.gastosCajaCalculados} gastosSinMedioOperativos={data.gastosSinMedioOperativos} comisiones={comisiones} salarios={salarios} pagosDigitales={data.cobroDigitalHoy ?? 0}
            pagosDigitalesSinConfirmar={data.cobroPorConfirmarHoy}
            efectivoEnReparto={data.efectivoEnReparto}
          />
        </div>
        <CierreKpiGrid data={data} onReintentarFiado={reintentarFiado} />
        <CierreDesgloseCobros data={data} puedeVerGastos={userRole === 'ADMIN' || userRole === 'CONTADOR'} />
        <CierreDetalleVentas data={data} />
      </CierreSection>

      {/* Section 2: Inventario */}
      <CierreSection
        number={2}
        title="Inventario"
        description="Confirma el stock de agua, hielo y botellones. El efectivo con el que empezó el día está en la sección 1."
      >
        <div className="space-y-4">
          {/* #650 (2b): unidades sin detalle por día / error de reparto */}
          <AvisoUnidadesAproximadas
            aproximadas={data?.unidadesAproximadas}
            error={data?.unidadesError}
            onReintentar={() => {
              const signal = abortControllerRef.current?.signal
              if (signal) void fetchCierre(fecha, signal)
            }}
          />

          {cargaSinEvidencia && userRole === 'ADMIN' && <ConciliarCargasPanel key={fecha} fecha={fecha} onActualizada={()=>{const signal=abortControllerRef.current?.signal;if(signal)void fetchCierre(fecha,signal)}} />}
          {ubicaciones&&<p data-testid="cierre-ubicaciones-corte" className="text-xs text-muted-foreground">Ubicaciones al corte {ubicaciones.fecha===todayStringBogota()?`de las ${new Date(ubicaciones.corte).toLocaleTimeString('es-CO',{timeZone:'America/Bogota',hour:'2-digit',minute:'2-digit'})}`:'del final de esta jornada'} (Bogotá). La cantidad de fábrica no incluye la carga del vehículo.</p>}
          {/* Stock blocks */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <CierreStockBlock
              label="Agua"
              icon={<Droplets className="w-5 h-5 text-blue-500" />}
              ini={ubicaciones ? data?.stockInicialSugerido?.stockIniAgua ?? stockIniAgua : stockIniAgua}
              prod={ubicaciones ? data?.produccion?.prodAgua ?? prodAgua : prodAgua}
              vend={data?.aguaVendida || 0}
              aproximadas={unidadesAproximadasDe(data?.unidadesAproximadas, 'agua')}
              perdidas={perdidasAgua}
              fin={stockFinAgua}
              onFinChange={hayProduccion || faltaProduccion ? undefined : setStockFinAgua}
              hayProduccion={hayProduccion}
              sinProduccion={sinProduccion}
              hrefConteoFinal={faltaConteoFinal && stockFinAgua === null ? hrefProduccionDelDia(fecha) : undefined}
              calculo={inv?.PACA_AGUA}
              ubicacion={ubicacionAgua}
              produccionInciertaDesde={produccionIncierta?.PACA_AGUA}
              ajustes={ajustesAgua}
            />
            <CierreStockBlock
              label="Hielo"
              icon={<Snowflake className="w-5 h-5 text-cyan-500" />}
              ini={ubicaciones ? data?.stockInicialSugerido?.stockIniHielo ?? stockIniHielo : stockIniHielo}
              prod={ubicaciones ? data?.produccion?.prodHielo ?? prodHielo : prodHielo}
              vend={data?.hieloVendido || 0}
              aproximadas={unidadesAproximadasDe(data?.unidadesAproximadas, 'hielo')}
              perdidas={perdidasHielo}
              fin={stockFinHielo}
              onFinChange={hayProduccion || faltaProduccion ? undefined : setStockFinHielo}
              hayProduccion={hayProduccion}
              sinProduccion={sinProduccion}
              hrefConteoFinal={faltaConteoFinal && stockFinHielo === null ? hrefProduccionDelDia(fecha) : undefined}
              calculo={inv?.PACA_HIELO}
              ubicacion={ubicacionHielo}
              produccionInciertaDesde={produccionIncierta?.PACA_HIELO}
              ajustes={ajustesHielo}
            />
            <CierreStockBlock
              label="Botellones"
              icon={<span aria-hidden>🫙</span>}
              ini={ubicaciones ? data?.stockInicialSugerido?.stockIniBotellon ?? stockIniBotellon : stockIniBotellon}
              prod={ubicaciones ? data?.produccion?.botellonesLlenados ?? prodBotellon : prodBotellon}
              vend={data?.botellonVendido || 0}
              perdidas={0}
              fin={stockFinBotellon}
              onFinChange={hayProduccion || faltaProduccion ? undefined : setStockFinBotellon}
              hayProduccion={hayProduccion}
              sinProduccion={sinProduccion}
              esBotellon
              calculo={inv?.BOTELLON}
              ubicacion={ubicacionBotellon}
              produccionInciertaDesde={produccionIncierta?.BOTELLON}
              ajustes={ajustesBotellon}
            />
          </div>

          {inventarioPorMarcar && !diaCerrado && (
            <div data-testid="cierre-justificacion-inventario-bloque">
              {lineasInventarioConfirmacion().filter(l=>l.sinFaltanteComprobado).map(l=>(
                <p key={l.nombre} data-testid="cierre-diferencia-calculo" className="mb-2 rounded-md bg-amber-50 p-2 text-xs text-amber-900">{l.nombre}: {l.marca}. No confirma un faltante físico.</p>
              ))}
              <label htmlFor="cierre-justificacion-inventario" className="mb-1 block text-xs font-semibold text-slate-700">
                {revisionNoComprobada?'Explica la revisión del inventario al corte *':'¿Por qué no cuadra? *'} <span className="font-normal text-slate-500">(queda en la lista para revisar)</span>
              </label>
              <textarea id="cierre-justificacion-inventario" rows={2} maxLength={500} value={justificacionInventario}
                onChange={(e) => setJustificacionInventario(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm" />
            </div>
          )}

          {/* #1207 (decisión del PO): solo totales; la casilla «Ese día no se produjo» queda aquí. Las producciones se
              registran y corrigen en Producción. */}
          <ProduccionDelCierre
            fecha={fecha}
            diaCerrado={diaCerrado}
            hayProduccion={hayProduccion}
            sinProduccion={sinProduccion}
            onSinProduccionChange={setSinProduccion}
          />
        </div>
      </CierreSection>

      {/* Section 3: Pagos al personal (#646): comisiones de repartidores y selladores + sueldos que tocan */}
      <CierreSection
        number={3}
        title="Pagos al personal"
        description="Paga las comisiones y los sueldos que tocan. En comisiones, confirma el día en que entregaste el dinero; solo el efectivo sale de esa caja."
        status={resumenPagosPersonal(data).pendiente > 0 ? 'actual' : 'completo'}
      >
        <PagosPersonal
          key={`${session?.user?.id}:${userRole}`}
          data={data}
          fecha={fecha}
          puedePagar={puedePagarComision}
          puedePagarSueldos={puedePagarSueldos}
          puedeCorregirFecha={userRole === 'ADMIN'}
          diaCerrado={diaCerrado}
          onPagado={() => {
            const signal = abortControllerRef.current?.signal
            if (signal) void fetchCierre(fecha, signal)
          }}
        />
      </CierreSection>

      {/* Section 4: Conteo del efectivo */}
      <CierreSection
        number={4}
        title="Conteo del efectivo"
        description="Cuenta los billetes y monedas y compáralos con el efectivo que debe haber."
      >
        <div className={`mb-4 rounded-lg p-3 border text-sm ${arqueoConfirmado ? 'bg-green-50 border-green-200 text-green-800' : 'bg-amber-50 border-amber-200 text-amber-900'}`}>
          <p className="font-semibold">{!borradorArqueo.puedeConfirmar ? (!enLinea ? 'Sin conexión' : sinBase ? 'Falta la base de caja' : 'Verificando movimientos') : borradorArqueo.desactualizado ? 'Revisa el conteo después del movimiento' : arqueoConfirmado ? 'Conteo confirmado' : 'Borrador · falta terminar el conteo'}</p>
          <p className="mt-1 text-xs">{!borradorArqueo.puedeConfirmar ? 'Puedes conservar o ajustar el borrador. Confirma cuando se verifique el efectivo.' : borradorArqueo.desactualizado ? 'Se registraron cambios en el efectivo después del conteo. Revisa los billetes y monedas; no restamos dinero por ti.' : arqueoConfirmado ? 'Si editas el conteo, debes confirmarlo de nuevo.' : 'La X conserva lo digitado; «Listo — Terminar conteo» lo confirma.'}</p>
          <p className="mt-1 text-xs">Se conserva en esta pestaña, por operador y fecha. No se comparte con otros dispositivos.</p>
        </div>
        {borradorArqueo.error && <p role="alert" className="mb-4 bg-red-50 border border-red-200 text-red-800 rounded-lg p-3 text-sm">
          {borradorArqueo.error === 'invalido'
            ? 'El borrador o las cantidades no son válidos. Revisa el conteo antes de confirmarlo.'
            : 'No se pudo conservar el borrador en esta pestaña. Tu conteo sigue aquí; si recargas, podrías perderlo.'}
        </p>}
        {borradorArqueo.ultima && (borradorArqueo.desactualizado || !borradorArqueo.puedeConfirmar) && (
          <div className="bg-white border rounded-xl p-4 mb-4 space-y-2" role="status">
            <div className="flex justify-between gap-2 flex-wrap"><span>Debe haber ahora</span><strong className="tabular-nums">{borradorArqueo.puedeConfirmar ? formatCurrency(efectivoEsperado) : 'Por verificar'}</strong></div>
            <div className="flex justify-between gap-2 flex-wrap"><span>Último conteo · {new Date(borradorArqueo.ultima.at).toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour: 'numeric', minute: '2-digit' })}</span><strong className="tabular-nums">{formatCurrency(borradorArqueo.ultima.totalContado)}</strong></div>
            <p className="rounded-lg bg-slate-50 text-slate-700 text-sm p-3 text-center font-medium">Diferencia pendiente de confirmar</p>
            <details className="text-sm"><summary className="cursor-pointer font-medium">Ver conteo anterior</summary><p>Debía haber: {formatCurrency(borradorArqueo.ultima.esperado)}. Contado: {formatCurrency(borradorArqueo.ultima.totalContado)}. No es la diferencia actual.</p></details>
          </div>
        )}
        {!borradorArqueo.restaurado ? <p role="status" className="rounded-xl border bg-slate-50 p-4 text-slate-600">Recuperando el conteo de esta fecha…</p> :
          <ArqueoCaja key={`${fecha}:${usuarioArqueo ?? 'anon'}`} initialArqueo={arqueoData.arqueo} efectivoEsperado={efectivoEsperado} onChange={handleArqueoChange} onEdit={borradorArqueo.editar} onOpen={borradorArqueo.iniciarRevision} revisar={borradorArqueo.desactualizado} comparar={!borradorArqueo.desactualizado && borradorArqueo.puedeConfirmar} puedeConfirmar={borradorArqueo.puedeConfirmar} verificando={enLinea && baseLista && !borradorArqueo.puedeConfirmar} ultimoConteo={borradorArqueo.ultimoConteoParaRevisar} onConfirm={(reconfirmado) => {
            const latest = borradorArqueo.confirmar(reconfirmado)
            if (!latest) {
              toast.error('Verifica los movimientos y revisa las cantidades antes de confirmar el conteo.')
              return false
            }
            toast.success(`Conteo confirmado: ${formatCurrency(latest.totalContado)}`, {
              description: latest.diferencia === 0 ? 'Cuadra' : latest.diferencia > 0
                ? `Sobra: ${formatCurrency(latest.diferencia)}` : `Falta: ${formatCurrency(Math.abs(latest.diferencia))}`,
            })
          }} />}
        {arqueoConfirmado && (
          <div className="bg-white border rounded-xl shadow-sm p-6 mt-4">
            {/* Header: Expected / Counted / Difference */}
            <div className="flex items-center justify-center gap-2 mb-5">
              <Receipt className="w-6 h-6 text-muted-foreground" />
              <h4 className="text-base font-bold">Tu conteo del efectivo</h4>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:text-center mb-5 [&>div]:flex [&>div]:justify-between [&>div]:gap-2 sm:[&>div]:block">
              <div>
                <div className="text-xs text-muted-foreground mb-1">Debe haber</div>
                <div className="text-lg font-bold tabular-nums">{formatCurrency(efectivoEsperado)}</div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground mb-1">Contado</div>
                <div className="text-lg font-bold tabular-nums">{formatCurrency(arqueoData.totalContado)}</div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground mb-1">Diferencia</div>
                <div className={`text-lg font-bold tabular-nums ${arqueoData.diferencia === 0 ? 'text-green-600' : arqueoData.diferencia > 0 ? 'text-blue-600' : 'text-red-600'}`}>
                  {arqueoData.diferencia >= 0 ? '+' : ''}{formatCurrency(arqueoData.diferencia)}
                </div>
              </div>
            </div>

            {/* Difference banner */}
            <div className={`mb-5 p-3 rounded-lg text-center font-semibold text-sm ${
              arqueoData.diferencia === 0 ? 'bg-green-50 text-green-700 border border-green-200' :
              arqueoData.diferencia > 0 ? 'bg-blue-50 text-blue-700 border border-blue-200' :
              'bg-red-50 text-red-700 border border-red-200'
            }`}>
              {arqueoData.diferencia === 0 ? 'Cuadra — Todo coincide' :
                arqueoData.diferencia > 0 ? `Sobra ${formatCurrency(arqueoData.diferencia)}` :
                `Falta ${formatCurrency(Math.abs(arqueoData.diferencia))}`}
            </div>

            {/* Billetes */}
            {DENOMINACIONES.some(d => d.tipo === 'BILLETE' && (arqueoData.arqueo[d.valor] || 0) > 0) && (
              <div className="mb-4">
                <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2 border-b pb-1">Billetes</div>
                <div className="space-y-1">
                  {DENOMINACIONES.filter(d => d.tipo === 'BILLETE' && (arqueoData.arqueo[d.valor] || 0) > 0).map(d => (
                    <div key={d.valor} className="flex items-center justify-between text-sm py-1">
                      <span className="w-24 font-medium">{d.label}</span>
                      <span className="w-8 text-center text-muted-foreground">×</span>
                      <span className="w-12 text-right tabular-nums font-bold">{arqueoData.arqueo[d.valor]}</span>
                      <span className="w-8 text-center text-muted-foreground">=</span>
                      <span className="w-32 text-right tabular-nums font-medium">{formatCurrency((arqueoData.arqueo[d.valor] || 0) * d.valor)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Monedas */}
            {DENOMINACIONES.some(d => d.tipo === 'MONEDA' && (arqueoData.arqueo[d.valor] || 0) > 0) && (
              <div className="mb-4">
                <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2 border-b pb-1">Monedas</div>
                <div className="space-y-1">
                  {DENOMINACIONES.filter(d => d.tipo === 'MONEDA' && (arqueoData.arqueo[d.valor] || 0) > 0).map(d => (
                    <div key={d.valor} className="flex items-center justify-between text-sm py-1">
                      <span className="w-24 font-medium">{d.label}</span>
                      <span className="w-8 text-center text-muted-foreground">×</span>
                      <span className="w-12 text-right tabular-nums font-bold">{arqueoData.arqueo[d.valor]}</span>
                      <span className="w-8 text-center text-muted-foreground">=</span>
                      <span className="w-32 text-right tabular-nums font-medium">{formatCurrency((arqueoData.arqueo[d.valor] || 0) * d.valor)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Total */}
            <div className="border-t-2 border-gray-200 pt-3 mt-4">
              <div className="flex items-center justify-between">
                <span className="font-bold text-base">Total Contado</span>
                <span className="text-xl font-bold tabular-nums">{formatCurrency(arqueoData.totalContado)}</span>
              </div>
            </div>
          </div>
        )}
      </CierreSection>

      {/* Section 5: Cerrar Día */}
      <CierreSection
        number={5}
        title="Cerrar el Día"
        description="Al cerrar, bloqueas el día permanentemente. No podrás editar pedidos ni embarques."
      >
        <div className="space-y-4">
          {/* #1183: conteos obligatorios del Reporte Jefes */}
          <ConteosReporteJefes
            valores={conteosTexto}
            onChange={(clave, valor) => setConteosTexto((t) => ({ ...t, [clave]: valor }))}
            mostrarFaltantes={mostrarFaltantesConteos}
            deshabilitado={cerrando || !canClose}
          />

          {/* #1264: observación general opcional al final, antes de «Cerrar Día». */}
          <label className="block">
            <span className="flex items-baseline justify-between gap-2 text-sm font-semibold text-slate-700">
              <span>Observaciones del cierre (opcional)</span>
              <span className="text-xs font-normal text-slate-500" data-testid="cierre-observacion-contador">{observacionCierre.length} / 500</span>
            </span>
            <textarea rows={2} maxLength={500} value={observacionCierre} onChange={(e) => setObservacionCierre(e.target.value)}
              disabled={cerrando || !canClose} data-testid="cierre-observacion"
              className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base disabled:bg-slate-100 disabled:text-slate-600" />
            <span className="mt-1 block text-xs font-normal text-slate-500">Nota interna de este día. Queda guardada con el cierre de esta fecha, solo se lee al consultar este cierre y no se copia a los pagos ni a otro día. Si recargas la página antes de cerrar, se pierde. No sale en el PDF ni en el Reporte Jefes.</span>
          </label>

          {/* Validation checklist */}
          <CierreValidationList items={validationItems} />

          {/* Quick action for open embarques */}
          {statusCierre === 'INCOMPLETO' && embarquesPendientes.length > 0 && (
            <div className="flex items-center justify-between bg-red-50 border border-red-200 rounded-lg p-3">
              <span className="text-sm text-red-700">{embarquesPendientes.length} embarque(s) abierto(s)</span>
              <Button type="button" size="sm" variant="outline" className="border-red-300 text-red-700 hover:bg-red-100" onClick={() => router.push('/embarques')}>
                Ir a Embarques →
              </Button>
            </div>
          )}

          {/* Consequences */}
          <div className="bg-gray-50 rounded-lg p-4">
            <h4 className="text-sm font-semibold mb-2">Al cerrar el día:</h4>
            <ul className="space-y-1 text-sm text-muted-foreground">
              <li>• No podrás editar pedidos, gastos ni embarques de este día</li>
              <li>• No podrás cambiar el conteo del efectivo<AyudaTermino texto="También se llama arqueo de caja." /></li>
              <li>• El reporte quedará almacenado como evidencia permanente</li>
            </ul>
          </div>

          {/* Action buttons */}
          {canClose ? (
            <form onSubmit={handleCerrar} className="space-y-2">
              {inventarioSinEvidencia && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900" data-testid="cierre-inventario-sin-evidencia">{mensajeInventarioIncierto}</p>}
              {faltaConteoFinal && (
                <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800" data-testid="cierre-falta-conteo-final">
                  Falta el conteo final de la producción de este día. Agrégalo en Producción con el botón de Inventario y vuelve aquí para cerrar.
                </p>
              )}
              {!conteosListos && (
                <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900" data-testid="cierre-faltan-conteos">
                  Para cerrar, escribe los tres conteos del Reporte Jefes. Si no hay, escribe 0.
                </p>
              )}
              {faltaProduccion && (
                <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900" data-testid="cierre-falta-produccion">
                  Para cerrar, reporta la producción del día o marca «Ese día no se produjo» en Inventario.
                </p>
              )}
              <Button
                type="submit"
                disabled={cerrando || !!diaBloqueante || estadoPendientes !== 'ok' || statusCierre === 'INCOMPLETO' || !baseLista || !arqueoConfirmado || faltaProduccion || faltaConteoFinal || inventarioSinEvidencia || !conteosListos}
                className="w-full py-6 text-lg"
              >
                {cerrando ? 'Cerrando...' : 'Cerrar Día'}
              </Button>
              <Button type="button" variant="outline" onClick={() => window.open(`/cierre/reporte?fecha=${fecha}`, '_blank', 'noopener,noreferrer')} className="w-full">
                Ver Reporte para Imprimir
              </Button>
            </form>
          ) : (
            <div className="bg-muted rounded-lg p-4 text-center text-sm text-muted-foreground">Solo los administradores y asistentes pueden cerrar el día</div>
          )}
        </div>
      </CierreSection>

      {/* Sticky Footer - Next Step */}
      <div className="fixed bottom-0 left-0 right-0 bg-white border-t shadow-lg p-3 z-50">
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className={cn(
              'w-8 h-8 rounded-full flex items-center justify-center text-white text-sm font-bold',
              allReady ? 'bg-green-500' : 'bg-blue-500'
            )}>
              {allReady ? <Check className="w-4 h-4" /> : <ArrowRight className="w-4 h-4" />}
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Próximo paso</div>
              <div className="text-sm font-semibold">{nextStep.label}</div>
            </div>
          </div>
          {allReady && (
            <Button onClick={() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' })} size="sm">
              Ir a Cerrar
            </Button>
          )}
          {pasosPreviosListos && faltaJustificacionInventario && (
            <Button size="sm" onClick={() => {
              const campo = document.getElementById('cierre-justificacion-inventario')
              campo?.scrollIntoView({ behavior: 'smooth', block: 'center' })
              campo?.focus({ preventScroll: true })
            }}>
              Escribir por qué
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}


