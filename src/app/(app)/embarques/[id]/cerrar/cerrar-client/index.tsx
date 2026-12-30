'use client'

import estilosResponsive from './cierre-responsive.module.css'

import { errorDeclaracionFechaVentaLibre } from '@/lib/declaracion-fecha-venta-libre-630'
import { ComisionRepartidorDetalle } from '@/components/comision-repartidor-detalle'
import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { useRouter, useParams } from 'next/navigation'
import { toast } from 'sonner'
import { useSession } from 'next-auth/react'
import { offlineDb, type FailedItem, type ComandoRutaPendiente } from '@/lib/db/offline'
import { useCierresPorRevisar, leerBorradorCierre, cuadresRestaurables, evidenciaPedidoCierre, guardarCierreObsoleto, type BorradorCierre } from './borrador-cierre'
import { useComandoRuta } from '@/hooks/use-comando-ruta'
import { conservarComandoRuta, resolverComandoRuta, resultadoInciertoRuta } from '@/lib/db/comando-ruta'
import { CorreccionPrecioPanel, type ComandoCorreccionPrecio, type CeldasPrecioInline } from '@/components/correccion-precio/correccion-precio-panel'
import { normalizarPedidoCierre, preciosDePedido, refrescarCuadresPrecio, correccionHistoricaExacta, revisionServidorPrecioVigente, actorAutorizadoPrecio } from './precio-inline'
import { fetchResilient } from '@/lib/fetch-resilient'
import { generateUUID } from '@/lib/uuid'
import { formatCurrency } from '@/lib/utils'
import { resumirGastosPorMedio, etiquetaMetodoGasto } from '@/lib/gastos-medios'
import { diferenciaCaja, montoCasoFaltanteCaja, formatMontoConciliacion } from '@/lib/embarque-caja-diferencia'
import { previewVigente, type ResultadoPreview, type PreviewCierre } from './preview-cierre'
import { UMBRAL_MINIMO_FALTANTE_CAJA } from '@/lib/constants'
import { getCapacidadInfo, calcularPesoDesdeCarga, type CargaSnapshot, emptyStock, type StockSnapshot } from '@/lib/embarque-capacidad'
import { useProductosDomicilio } from '@/hooks/use-productos-domicilio'
import type { Cliente, PagoItem, Embarque, EmbarqueAbierto, CuadrePedido, VentaLibre, ProductoRetorno, GastoItem } from './types'
import { calcularMontoPagado } from './types'
import { agruparPedidosCierre } from './tarjeta-pedido'
import { PedidoCuadre } from './pedido-cuadre'
import { ConciliacionProductos, filasConciliacionVisibles } from './conciliacion-productos'
import { PedidoCuadreV2 } from './pedido-cuadre-v2'
import { AdicionalCierre, esAdicional, claveAdicional, itemsAdicionales, preciosAdicionales, motivosAdicionales, cantidadInicialAdicional } from './adicional-cierre'
import { isConsumidorFinalCanonical } from '@/lib/cliente-canonical'
import { VentaLibreRow } from './venta-libre-row'
import { VentaLibreRowV2 } from './venta-libre-row-v2'
import { VentasRutaResumen } from './ventas-ruta-resumen'
import { cierreV2Enabled } from '@/lib/flags'
import { cantidadesNuevasIniciales, comandoEntregaCierre, lineasEntrega, cambiosPorProducto, clasificarErrorPreview, conciliar, debeEntregarEnEfectivo, entregadoAcumulado, ingresosPedidoCierre, ingresosVentaLibreCierre, pedidoEntregable, sumarSoltados, CONSUMIDOR_FINAL_ID, pedidoPrecioVentaLibre, preciosDesdeResolver, notaReduccionPendiente, regalosRegistrados, totalRecibidoConRuta, totalVentaLibre, type PreciosVentaLibre, type StockPorProducto, type SustitucionCierre } from './cierre-logic'
import { ConfirmModal } from './confirm-modal'
import type { RecibidoMision } from '@/lib/cierre-recibido-ruta'
import type { DeudasRuta } from '@/lib/cobro-entrega'
import { CambiosRegistrados } from './cambios-registrados'
import { pasoPedidosValido, pasoPedidosValidoV2, pasoVentasLibresValido, pasoFisicoValido, pasoConfirmarValido, pasoConteoEfectivoValido, type PasoValidez } from './wizard-gating'

const GASTO_CATEGORIAS = ['Gasolina', 'Alimentación', 'Peajes', 'Parqueadero', 'Mantenimiento', 'Otros']

export default function CerrarEmbarqueClient() {
  const router = useRouter()
  const params = useParams()
  const embarqueId = params.id as string
  const v2 = cierreV2Enabled()
  const usuario = useSession().data?.user
  const actorId = usuario?.role === 'ADMIN' || usuario?.role === 'ASISTENTE' ? (usuario.id ?? undefined) : undefined
  const cierresRevisables = useCierresPorRevisar(actorId, embarqueId)
  const [borradorRestaurado, setBorradorRestaurado] = useState<{id:number;ownerId:string} | null>(null)
  const [conflictoDirecto, setConflictoDirecto] = useState<Omit<FailedItem,'id'> | null>(null)
  const { lectura: comandoPrecio } = useComandoRuta(actorId??'', embarqueId, 'corregir-precio', !!actorId)
  const [permisoPrecioActor, setPermisoPrecioActor] = useState<string|null>(null)
  const [editorPrecio, setEditorPrecio] = useState<{pedidoId:string;producto:string}|null>(null)
  const [precioEnCurso,setPrecioEnCurso] = useState(false)
  const precioEnCursoRef = useRef(false)
  const [revisarPrecio,setRevisarPrecio] = useState(false)
  const [errorPrecio,setErrorPrecio] = useState('')
  const actorPrecioRef = useRef(actorId)
  useEffect(()=>{actorPrecioRef.current=actorId},[actorId])
  const [precioRevision, setPrecioRevision] = useState<string|null>(null)
  const precioPendiente = comandoPrecio.estado==='propio' || comandoPrecio.estado==='ajeno'
  const claveRevisionPrecio=actorId+':'+embarqueId+':'+(comandoPrecio.estado==='propio'?comandoPrecio.comando.offlineId:comandoPrecio.estado)
  const soloServidorPrecio=precioPendiente && precioRevision===claveRevisionPrecio
  const precioSinRevisar=precioPendiente && !soloServidorPrecio
  const precioBloqueaCierre = precioEnCurso || precioSinRevisar || revisarPrecio || !!editorPrecio || (!!actorId && comandoPrecio.estado==='cargando')
  const puedeCorregirPrecio = !!actorId && permisoPrecioActor===actorId && usuario?.role==='ADMIN' && comandoPrecio.estado==='libre' && !precioEnCurso


  const { productos: productosDomicilio } = useProductosDomicilio()

  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [embarque, setEmbarque] = useState<Embarque | null>(null)
  const [clientes, setClientes] = useState<Cliente[]>([])
  const [embarquesAbiertos, setEmbarquesAbiertos] = useState<EmbarqueAbierto[]>([])
  const [cuadres, setCuadres] = useState<Record<string, CuadrePedido>>({})
  const [ventasLibres, setVentasLibres] = useState<VentaLibre[]>([])
  const [retornosEditables, setRetornos] = useState<Record<string, ProductoRetorno>>({})
  // V2 (#446): «cambios» = Σ sustituciones registradas; se lee del servidor, no se teclea.
  const [sustituciones, setSustituciones] = useState<SustitucionCierre[]>([])
  const [sustEstado, setSustEstado] = useState<'cargando' | 'ok' | 'error'>('cargando')
  const [sustVersion, setSustVersion] = useState(0)
  useEffect(() => {
    if (!v2) return
    let cancelled = false
    fetch(`/api/embarques/${embarqueId}/sustituciones`, { credentials: 'include' })
      .then((res) => (res.ok ? (res.json() as Promise<{ sustituciones?: SustitucionCierre[] }>) : Promise.reject(new Error(String(res.status)))))
      .then((data) => {
        if (cancelled) return
        setSustituciones(data.sustituciones ?? [])
        setSustEstado('ok')
      })
      .catch(() => {
        if (!cancelled) setSustEstado('error')
      })
    return () => {
      cancelled = true
    }
  }, [v2, embarqueId, sustVersion])
  // #1224: lo que el repartidor ya recibió en la calle (hoja «Entregar») y lo que cada cliente debía de antes. Entra
  // en «Debe entregar» para que la pantalla y la caja del servidor den lo mismo.
  const [ruta, setRuta] = useState<{ recibido: RecibidoMision; deudas: Record<string, DeudasRuta>; previas: Record<string, Partial<CuadrePedido['productosEntregados']>>; soltados: Partial<CuadrePedido['productosEntregados']> | null } | null>(null)
  const [conflictoEvidenciaRuta,setConflictoEvidenciaRuta]=useState<{embarqueId:string;mensaje:string}|null>(null)
  const rutaErrorEvidencia=conflictoEvidenciaRuta?.embarqueId===embarqueId?conflictoEvidenciaRuta.mensaje:null
  const [rutaEstado, setRutaEstado] = useState<'cargando' | 'ok' | 'error'>('cargando')
  const [rutaVersion, setRutaVersion] = useState(0)
  useEffect(() => {
    let cancelled = false
    fetch(`/api/embarques/${embarqueId}/cerrar/recibido`, { credentials: 'include' })
      .then(async res => {
        if (res.ok) return res.json() as Promise<{ recibido?: RecibidoMision; deudas?: Record<string, DeudasRuta>; previas?: Record<string, Partial<CuadrePedido['productosEntregados']>>; soltados?: Partial<CuadrePedido['productosEntregados']> }>
        if (res.status===409) {
          const data=await res.json().catch(()=>null)
          if (!cancelled && data?.error?.code==='ENTREGA_MISION_SIN_EVIDENCIA') {
            setRuta(null);setConflictoEvidenciaRuta({embarqueId,mensaje:data.error.message})
          }
        }
        throw new Error(String(res.status))
      })
      .then((data) => {
        if (cancelled) return
        setRuta(data.recibido ? { recibido: data.recibido, deudas: data.deudas ?? {}, previas: data.previas ?? {}, soltados: data.soltados ?? null } : null)
        if(data.recibido)setConflictoEvidenciaRuta(null)
        setRutaEstado('ok')
      })
      .catch(() => {
        if (!cancelled) setRutaEstado('error')
      })
    return () => {
      cancelled = true
    }
  }, [embarqueId, rutaVersion])
  const reintentarRuta = () => {
    setRutaEstado('cargando')
    setRutaVersion((n) => n + 1)
  }
  const efectivoEnRuta = ruta?.recibido.porMetodo.EFECTIVO ?? 0
  const reintentarSustituciones = () => {
    setSustEstado('cargando')
    setSustVersion((n) => n + 1)
  }
  const cambiosSust = useMemo(() => cambiosPorProducto(sustituciones), [sustituciones])
  const retornos = useMemo(() => {
    if (!v2) return retornosEditables
    const out: Record<string, ProductoRetorno> = {}
    for (const k of new Set([...Object.keys(retornosEditables), ...Object.keys(cambiosSust)])) {
      out[k] = { devueltas: retornosEditables[k]?.devueltas ?? 0, rotas: retornosEditables[k]?.rotas ?? 0, cambios: cambiosSust[k] ?? 0 }
    }
    return out
  }, [v2, retornosEditables, cambiosSust])
  const [gastos, setGastos] = useState<GastoItem[]>([])
  const [dineroEntregado, setDineroEntregado] = useState(0)
  const [efectivoAnotado, setEfectivoAnotado] = useState(false)
  const [justificacion, setJustificacion] = useState('')
  const [justificacionFaltante, setJustificacionFaltante] = useState('')
  const [obsGeneral, setObsGeneral] = useState('')
  const [confirmKey, setConfirmKey] = useState<string | null>(null)
  const [activeSection, setActiveSection] = useState(0)
  const wizardRef = useRef<HTMLDivElement>(null)
  const cabeceraRef = useRef<HTMLDivElement>(null)
  const navegarPasoRef = useRef(false)
  useEffect(() => {
    if (!navegarPasoRef.current) return
    navegarPasoRef.current = false
    wizardRef.current?.scrollIntoView?.({ block: 'start', inline: 'nearest' })
    cabeceraRef.current?.querySelector<HTMLButtonElement>('[aria-current="step"]')?.focus({ preventScroll: true })
  }, [activeSection])
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    // Android suele redimensionar el contenido; otros navegadores solo
    // reducen el viewport visual. No desplazar formularios al abrir/cerrar
    // el teclado si el control enfocado ya está visible.
    const asegurarFocoVisible = () => {
      const campo = document.activeElement
      if (!(campo instanceof HTMLInputElement || campo instanceof HTMLTextAreaElement) || !wizardRef.current?.contains(campo)) return
      if (campo instanceof HTMLInputElement && ['checkbox', 'radio', 'button', 'submit', 'hidden'].includes(campo.type)) return
      const rect = campo.getBoundingClientRect()
      const superior = viewport.offsetTop + 64 // barra global (no la del wizard)
      const inferior = viewport.offsetTop + viewport.height - 12
      if (rect.top < superior || rect.bottom > inferior)
        window.scrollBy({ top: rect.top + rect.height / 2 - (superior + inferior) / 2, behavior: 'auto' })
    }
    viewport.addEventListener('resize', asegurarFocoVisible)
    return () => viewport.removeEventListener('resize', asegurarFocoVisible)
  }, [])
  const [previewEpoch, setPreviewEpoch] = useState(0)
  const [previewResult, setPreviewResult] = useState<ResultadoPreview | null>(null)
  function irPaso(paso: number) {
    navegarPasoRef.current = paso !== activeSection
    setActiveSection(paso)
    setConfirmKey(null)
    if (paso === 3) setPreviewEpoch(n => n + 1)
  }
  const [preciosVL, setPreciosVL] = useState<Record<string, PreciosVentaLibre>>({})
  const [fallidosVL, setFallidosVL] = useState<Record<string, true>>({})
  // Resolve actual quantities plus each inactive product at quantity 1. The
  // resolver prices each product independently, just as the server does.
  const cotizacionVL = useCallback((v: VentaLibre) => {
    const actual = pedidoPrecioVentaLibre(v)
    const items = [...(actual?.items ?? [])]
    for (const p of productosDomicilio) {
      const codigo = p.codigo as keyof PreciosVentaLibre
      if (!items.some(i => i.codigo === codigo)) items.push({ codigo, cantidad: 1 })
    }
    if (!items.length) return null
    const anonima = v.anonima || v.clienteId === CONSUMIDOR_FINAL_ID || !v.clienteId
    return { items, canal: 'DOMICILIO', ...(anonima ? {} : { clienteId: v.clienteId, ...(v.negocioId ? { negocioId: v.negocioId } : {}) }) }
  }, [productosDomicilio])
  const clavesVL = useMemo(() => [...new Set(ventasLibres
    .filter(v=>!esAdicional(v) && !v.seleccionClientePendiente)
    .map(cotizacionVL).filter(Boolean).map(r => JSON.stringify(r)))], [ventasLibres, cotizacionVL])
  const pedidosVL = useRef(new Set<string>())
  const [reintentoVL, setReintentoVL] = useState(0)
  function reintentarPreciosVL() {
    for (const k of clavesVL) pedidosVL.current.delete(k)
    setPreciosVL(prev => Object.fromEntries(Object.entries(prev).filter(([k]) => !clavesVL.includes(k))))
    setFallidosVL({})
    setReintentoVL(n => n + 1)
  }
  useEffect(() => {
    if (!v2) return
    const faltan = clavesVL.filter(k => !pedidosVL.current.has(k))
    const t = setTimeout(() => {
      for (const k of faltan) {
        pedidosVL.current.add(k)
        fetch('/api/precios/resolver', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: k })
          .then(r => r.ok ? r.json() : null)
          .then((data: { precios?: Record<string, { precio: number | string }> } | null) => {
            if (!data?.precios) throw new Error('sin precios')
            const resueltos = preciosDesdeResolver(data.precios)
            setPreciosVL(prev => ({ ...prev, [k]: resueltos }))
          })
          .catch(() => setFallidosVL(prev => ({ ...prev, [k]: true })))
      }
    }, 300)
    return () => clearTimeout(t)
  }, [v2, clavesVL, reintentoVL])

  useEffect(() => {
    const alReconectar = () => {
      for (const k of Object.keys(fallidosVL)) pedidosVL.current.delete(k)
      setFallidosVL({})
      setReintentoVL(n => n + 1)
    }
    window.addEventListener('online', alReconectar)
    return () => window.removeEventListener('online', alReconectar)
  }, [fallidosVL])
  const preciosDe = useCallback((v: VentaLibre): PreciosVentaLibre => {
    if (esAdicional(v)) return preciosAdicionales(v)
    const req = cotizacionVL(v)
    return req && !v.seleccionClientePendiente ? preciosVL[JSON.stringify(req)] ?? {} : {}
  }, [cotizacionVL, preciosVL])
  const precioPendienteDe = useCallback((v: VentaLibre): boolean => {
    if (esAdicional(v)) return !v.preciosAdicionalEsperados?.length
    if (!v2) return false
    if (v.seleccionClientePendiente) return true
    const actual = pedidoPrecioVentaLibre(v)
    if (!actual) return false
    const p = preciosDe(v)
    return actual.items.some(i => !p[i.codigo])
  }, [v2, preciosDe])
  const precioErrorDe = (v: VentaLibre) => {
    const req = cotizacionVL(v)
    if (!req) return false
    const k = JSON.stringify(req)
    return !!fallidosVL[k] || (!!preciosVL[k] && pedidoPrecioVentaLibre(v)?.items.some(i => !preciosVL[k][i.codigo]))
  }

  useEffect(() => {
    async function fetchData() {
      try {
        const [embarqueRes, clientesRes, embarquesRes, profileRes] = await Promise.all([
          fetch(`/api/embarques/${embarqueId}?full=true`, { credentials: 'include' }),
          fetch('/api/clientes?all=true', { credentials: 'include' }),
          fetch('/api/embarques', { credentials: 'include' }),
          fetch('/api/auth/profile', { credentials: 'include' }),
        ])

        // FIX #13: Handle 404 — embarque not found
        if (embarqueRes.status === 404) {
          toast.error('Embarque no encontrado')
          router.push('/embarques')
          return
        }

        const embarqueData = await embarqueRes.json()
        const clientesData = await clientesRes.json()
        const embarquesData = await embarquesRes.json()
        const profileData = await profileRes.json()
        setIsAdmin(profileData.user?.rol === 'ADMIN')
        setPermisoPrecioActor(actorAutorizadoPrecio(profileData))

        if (embarqueData.embarque) {
          const emb = embarqueData.embarque
          emb.pedidos = emb.pedidos.map(normalizarPedidoCierre)
          if (emb.trabajador) {
            emb.trabajador.comPacaAgua = Number(emb.trabajador.comPacaAgua || 0)
            emb.trabajador.comPacaHielo = Number(emb.trabajador.comPacaHielo || 0)
            emb.trabajador.comBotellon = Number(emb.trabajador.comBotellon || 0)
          }
          if (emb.productos) {
            const ret: Record<string, ProductoRetorno> = {}
            for (const prod of emb.productos) {
              ret[prod.producto] = { devueltas: prod.devueltas || 0, cambios: prod.cambios || 0, rotas: prod.rotas || 0 }
            }
            setRetornos(ret)
          }
          setEmbarque(emb)

          const initialCuadres: Record<string, CuadrePedido> = {}
          for (const p of emb.pedidos) {
            // Cancelado/anulado: no se entrega ni va en el payload del cierre (ADR-CIERRE-002 §2).
            if (!pedidoEntregable(p)) continue
            initialCuadres[p.id] = {
              pedidoId: p.id,
              entregado: comandoEntregaCierre(p, lineasEntrega(p, cantidadesNuevasIniciales())).estado,
              // New delivery evidence must be recorded by the operator; prior deliveries remain visible.
              productosEntregados: cantidadesNuevasIniciales(),
              preciosReales: preciosDePedido(p),
              pagado: p.totalPagado >= p.total ? 'COMPLETO' : p.totalPagado > 0 ? 'PARCIAL' : 'NO_PAGADO',
              // PR-2 (ADR-PAGO-EMBARQUE-CAPTURA-001 §6): se retira el prellenado
              // histórico. `cuadre.pagos` representa SOLO el dinero NUEVO cobrado
              // en esta misión; el asistente lo agrega manualmente. Lo ya pagado
              // (prepago / entregas parciales previas) vive en `pedido.totalPagado`
              // y el cierre lo INCREMENTA, no lo pisa.
              pagos: [],
            }
          }
          setCuadres(initialCuadres)
        }

        setClientes(clientesData.clientes || [])

        const allEmbarques = embarquesData.embarques || []
        setEmbarquesAbiertos(
          allEmbarques
            .filter((e: EmbarqueAbierto & { estado?: string }) => e.id !== embarqueId && (e.estado === 'ABIERTO' || e.estado === 'EN_RUTA'))
            .slice(0, 10)
        )
      } catch {
        toast.error('Error cargando datos')
      } finally {
        setLoading(false)
      }
    }
    fetchData()
  }, [embarqueId, router])

  function updateCuadre(pedidoId: string, updates: Partial<CuadrePedido>) {
    setCuadres((prev) => ({ ...prev, [pedidoId]: { ...prev[pedidoId], ...updates } }))
  }

  function updateProductoEntregado(pedidoId: string, field: keyof CuadrePedido['productosEntregados'], value: number) {
    setCuadres((prev) => ({
      ...prev,
      [pedidoId]: { ...prev[pedidoId], productosEntregados: { ...prev[pedidoId].productosEntregados, [field]: value } },
    }))
  }

  function updatePrecioReal(pedidoId: string, field: keyof CuadrePedido['preciosReales'], value: number) {
    setCuadres((prev) => ({
      ...prev,
      [pedidoId]: { ...prev[pedidoId], preciosReales: { ...prev[pedidoId].preciosReales, [field]: value } },
    }))
  }

  function agregarPagoPedido(pedidoId: string) {
    setCuadres((prev) => ({
      ...prev,
      [pedidoId]: { ...prev[pedidoId], pagos: [...(prev[pedidoId].pagos || []), { metodo: 'EFECTIVO', monto: 0 }] },
    }))
  }

  function eliminarPagoPedido(pedidoId: string, index: number) {
    setCuadres((prev) => ({
      ...prev,
      [pedidoId]: { ...prev[pedidoId], pagos: prev[pedidoId].pagos.filter((_, i) => i !== index) },
    }))
  }

  function updatePagoPedido(pedidoId: string, index: number, field: keyof PagoItem, value: string | number) {
    setCuadres((prev) => {
      const pagos = [...prev[pedidoId].pagos]
      pagos[index] = { ...pagos[index], [field]: value }
      return { ...prev, [pedidoId]: { ...prev[pedidoId], pagos } }
    })
  }

  function agregarAdicional(pedido: Embarque['pedidos'][number], producto?:string) {
    setVentasLibres(prev=>prev.some(v=>esAdicional(v)&&v.pedidoOrigenId===pedido.id)?prev:[...prev,{
      clienteId:pedido.clienteId, negocioId:pedido.negocioId??undefined,pedidoOrigenId:pedido.id,
      clienteNombre:pedido.nombreNegocioCli||pedido.nombreCli,cPacaAgua:0,cPacaHielo:0,cBotellonFab:0,cBotellonDom:0,cBolsaAgua:0,cBolsaHielo:0,
      pagos:[],obs:'',preciosAdicionalEsperados:[],...cantidadInicialAdicional(producto),
    }])
  }
  function cambiarAdicional(id:string,c:Partial<VentaLibre>) {
    setVentasLibres(prev=>prev.map(v=>esAdicional(v)&&v.pedidoOrigenId===id?{...v,...c}:v))
  }
  const cotizarAdicional=useCallback((id:string,clave:string,c:Partial<VentaLibre>)=>{
    setVentasLibres(prev=>prev.map(v=>esAdicional(v)&&v.pedidoOrigenId===id&&claveAdicional(v)===clave?{...v,...c}:v))
  },[])
  function quitarAdicional(id:string) {
    setVentasLibres(prev=>prev.filter(v=>!(esAdicional(v)&&v.pedidoOrigenId===id)))
  }
  function agregarVentaLibre() {
    setVentasLibres((prev) => [
      ...prev,
      { clienteId: v2 ? CONSUMIDOR_FINAL_ID : '', clienteNombre: '', anonima: v2, cPacaAgua: 0, cPacaHielo: 0, cBotellonFab: 0, cBotellonDom: 0, cBolsaAgua: 0, cBolsaHielo: 0, pagos: v2 ? [] : [{ metodo: 'EFECTIVO', monto: 0 }], obs: '' },
    ])
  }

  function updateVentaLibre(index: number, field: keyof VentaLibre, value: unknown) {
    setVentasLibres((prev) => {
      const updated = [...prev]
      updated[index] = { ...updated[index], [field]: value }
      return updated
    })
  }

  function agregarPagoVentaLibre(ventaIndex: number) {
    setVentasLibres((prev) => {
      const updated = [...prev]
      updated[ventaIndex] = { ...updated[ventaIndex], pagos: [...updated[ventaIndex].pagos, { metodo: 'EFECTIVO', monto: 0 }] }
      return updated
    })
  }

  function eliminarPagoVentaLibre(ventaIndex: number, pagoIndex: number) {
    setVentasLibres((prev) => {
      const updated = [...prev]
      updated[ventaIndex] = { ...updated[ventaIndex], pagos: updated[ventaIndex].pagos.filter((_, i) => i !== pagoIndex) }
      return updated
    })
  }

  function updatePagoVentaLibre(ventaIndex: number, pagoIndex: number, field: keyof PagoItem, value: string | number) {
    setVentasLibres((prev) => {
      const updated = [...prev]
      const pagos = [...updated[ventaIndex].pagos]
      pagos[pagoIndex] = { ...pagos[pagoIndex], [field]: value }
      updated[ventaIndex] = { ...updated[ventaIndex], pagos }
      return updated
    })
  }

  function removeVentaLibre(index: number) {
    setVentasLibres((prev) => prev.filter((_, idx) => idx !== index))
  }

  function updateRetorno(producto: string, field: keyof ProductoRetorno, value: number) {
    setRetornos((prev) => ({
      ...prev,
      [producto]: { ...prev[producto], [field]: value },
    }))
  }

  function agregarGasto() {
    setGastos((prev) => [...prev, { categoria: 'Gasolina', monto: 0, nota: '' }])
  }

  function updateGasto(index: number, field: keyof GastoItem, value: unknown) {
    setGastos((prev) => {
      const updated = [...prev]
      updated[index] = { ...updated[index], [field]: value }
      return updated
    })
  }

  function removeGasto(index: number) {
    setGastos((prev) => prev.filter((_, idx) => idx !== index))
  }

  const ventasLibreTotal = useCallback((v: VentaLibre): number => {
    if(esAdicional(v))return totalVentaLibre(v,preciosAdicionales(v))
    if (!embarque || embarque.pedidos.length === 0) return 0
    const avgPrices = {
      pacaAgua: embarque.pedidos.reduce((sum, p) => sum + Number(p.precioPacaAgua || 0), 0) / embarque.pedidos.length,
      pacaHielo: embarque.pedidos.reduce((sum, p) => sum + Number(p.precioPacaHielo || 0), 0) / embarque.pedidos.length,
      botellonFab: embarque.pedidos.reduce((sum, p) => sum + Number(p.precioBotellonFab || 0), 0) / embarque.pedidos.length,
      botellonDom: embarque.pedidos.reduce((sum, p) => sum + Number(p.precioBotellonDom || 0), 0) / embarque.pedidos.length,
      bolsaAgua: embarque.pedidos.reduce((sum, p) => sum + Number(p.precioBolsaAgua || 0), 0) / embarque.pedidos.length,
      bolsaHielo: embarque.pedidos.reduce((sum, p) => sum + Number(p.precioBolsaHielo || 0), 0) / embarque.pedidos.length,
    }
    return (
      v.cPacaAgua * avgPrices.pacaAgua +
      v.cPacaHielo * avgPrices.pacaHielo +
      v.cBotellonFab * avgPrices.botellonFab +
      v.cBotellonDom * avgPrices.botellonDom +
      v.cBolsaAgua * avgPrices.bolsaAgua +
      v.cBolsaHielo * avgPrices.bolsaHielo
    )
  }, [embarque])

  const calcularEfectivoRecibido = useCallback((): number => {
    // #1224: el efectivo que el repartidor ya recibió en la calle es parte de lo que debe entregar.
    let total = efectivoEnRuta
    for (const cuadre of Object.values(cuadres)) {
      for (const pago of cuadre.pagos) {
        if (pago.metodo === 'EFECTIVO' && pago.monto > 0) total += pago.monto
      }
    }
    for (const v of ventasLibres) {
      for (const pago of v.pagos) {
        if (pago.metodo === 'EFECTIVO' && pago.monto > 0 && v.clienteId) total += pago.monto
      }
    }
    return total
  }, [cuadres, ventasLibres, efectivoEnRuta])

  // ─── Cálculos del preview ───
  const calculos = useMemo(() => {
    if (!embarque) return null

    const carga: StockSnapshot = emptyStock()
    for (const prod of (embarque.productos || [])) {
      const key = prod.producto as keyof StockSnapshot
      if (key in carga) carga[key] = prod.cargadas
    }
    if (!embarque.productos?.length) {
      carga.PACA_AGUA = embarque.pacasAgua || 0
      carga.PACA_HIELO = embarque.pacasHielo || 0
    }
    const totalCargado = Object.values(carga).reduce((s, v) => s + v, 0)
    const pesoKg = calcularPesoDesdeCarga(carga as CargaSnapshot)
    const capacidadKg = embarque.capacidadKg || 500

    const entregado: StockSnapshot = emptyStock()
    let totalFiado = 0
    let totalCobrado = 0
    let totalVendido = 0
    let noEntregados = 0
    let parciales = 0

    for (const pedido of embarque.pedidos) {
      const cuadre = cuadres[pedido.id]
      if (!cuadre) continue
      const noEntregado = cuadre.entregado === 'NO_ENTREGADO'
      // #437: como el servidor, la conciliación cuenta lo que el pedido ya tenía entregado (también en la calle).
      // #447: sin lo que el pedido traía de misiones anteriores (parcial reprogramado).
      const previas = ruta?.previas[pedido.id] ?? null
      const p = entregadoAcumulado(pedido, noEntregado ? { cPacaAguaEnt: 0, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 } : cuadre.productosEntregados, previas)
      entregado.PACA_AGUA += p.cPacaAguaEnt
      entregado.PACA_HIELO += p.cPacaHieloEnt
      entregado.BOTELLON += p.cBotellonFabEnt + p.cBotellonDomEnt
      entregado.BOLSA_AGUA += p.cBolsaAguaEnt
      entregado.BOLSA_HIELO += p.cBolsaHieloEnt
      if (noEntregado) { noEntregados++; continue }
      if (cuadre.entregado === 'PARCIAL') parciales++

      totalCobrado += calcularMontoPagado(cuadre.pagos)
      const ingresos = ingresosPedidoCierre(pedido, cuadre, { deudas: ruta?.deudas[pedido.id] ?? null, previas })
      totalVendido += ingresos.vendido
      totalFiado += ingresos.fiado
    }

    // QA ronda 4 (R4.2): pedidos que una entrega parcial en la calle soltó del embarque; sus unidades sí salieron.
    sumarSoltados(entregado, ruta?.soltados)

    for (const v of ventasLibres) {
      if (!v.clienteId) continue
      entregado.PACA_AGUA += v.cPacaAgua
      entregado.PACA_HIELO += v.cPacaHielo
      entregado.BOTELLON += v.cBotellonFab + v.cBotellonDom
      entregado.BOLSA_AGUA += v.cBolsaAgua
      entregado.BOLSA_HIELO += v.cBolsaHielo
      const ingresosV = ingresosVentaLibreCierre(v, preciosDe(v), ventasLibreTotal(v))
      totalCobrado += v.pagos.reduce((s, p) => s + p.monto, 0)
      totalVendido += ingresosV.vendido
      totalFiado += ingresosV.fiado
    }

    const devueltas: StockSnapshot = emptyStock()
    const cambios: StockSnapshot = emptyStock()
    const rotas: StockSnapshot = emptyStock()
    for (const [key, val] of Object.entries(retornos)) {
      const k = key as keyof StockSnapshot
      if (k in devueltas) {
        devueltas[k] = val.devueltas
        cambios[k] = val.cambios
        rotas[k] = val.rotas
      }
    }

    const totalDevueltas = Object.values(devueltas).reduce((s, v) => s + v, 0)
    const totalCambios = Object.values(cambios).reduce((s, v) => s + v, 0)
    const totalRotas = Object.values(rotas).reduce((s, v) => s + v, 0)

    // #437: misma definición que el servidor (CierreEmbarqueService): incluye
    // «cambios» y cuenta faltantes + sobrantes.
    const conc = conciliar(carga as StockPorProducto, entregado as StockPorProducto, retornos)
    const discrepancias: Record<string, number> = { ...conc.porProducto }
    const totalDiscrepancia = conc.total

    const gastosResumen = resumirGastosPorMedio([...(embarque.gastos ?? []), ...gastos])
    const totalGastos = gastosResumen.gastosCajaCalculados
    const totalEfectivoRecibido = calcularEfectivoRecibido()
    // El efectivo esperado es solo lo cobrado en efectivo; fiado y pagos
    // electrónicos no son dinero físico que el repartidor debe entregar.
    const efectivoEsperado = totalEfectivoRecibido
    const debeEntregar = debeEntregarEnEfectivo(efectivoEsperado, totalGastos, embarque.baseDinero)
    const faltanteSobrante = diferenciaCaja(dineroEntregado, debeEntregar)
    const faltanteEfectivo = faltanteSobrante < 0 ? Math.abs(faltanteSobrante) : 0
    const generaraDeuda = montoCasoFaltanteCaja(faltanteSobrante, justificacionFaltante) > 0

    const totalEntregadoUnidades = Object.values(entregado).reduce((s, v) => s + v, 0)

    const pagosPorMetodo: Record<string, number> = { ...(ruta?.recibido.porMetodo ?? {}) }
    for (const cuadre of Object.values(cuadres)) {
      for (const pago of cuadre.pagos) {
        if (pago.monto > 0) pagosPorMetodo[pago.metodo] = (pagosPorMetodo[pago.metodo] || 0) + pago.monto
      }
    }
    for (const v of ventasLibres) {
      for (const pago of v.pagos) {
        if (pago.monto > 0 && v.clienteId) pagosPorMetodo[pago.metodo] = (pagosPorMetodo[pago.metodo] || 0) + pago.monto
      }
    }

    return {
      carga, totalCargado, pesoKg, capacidadKg,
      entregado, devueltas, cambios, rotas,
      totalDevueltas, totalCambios, totalRotas,
      discrepancias, totalDiscrepancia,
      totalCobrado, totalFiado, totalVendido, totalGastos, gastosResumen,
      totalRecibido: totalRecibidoConRuta(totalCobrado, ruta?.recibido.porMetodo),
      totalEfectivoRecibido, efectivoEsperado, debeEntregar, faltanteSobrante, faltanteEfectivo, generaraDeuda,
      totalEntregadoUnidades,
      pagosPorMetodo,
      noEntregados, parciales,
    }
  }, [embarque, cuadres, ventasLibres, retornos, gastos, dineroEntregado, justificacionFaltante, ventasLibreTotal, calcularEfectivoRecibido, ruta, preciosDe])

  // A.3.4: shape del payload compartido entre el envío real y el preview
  // dry-run — evita que ambos diverjan por copy-paste.
  function buildCierrePayload() {
    const productosRetorno = Object.entries(retornos).map(([producto, val]) => ({
      producto,
      devueltas: val.devueltas,
      cambios: val.cambios,
      rotas: val.rotas,
    }))

    return {
      pedidos: Object.values(cuadres).map(({ decisionPendiente: _decision, ...c }) => ({
        ...c,
        pagos: c.pagos.filter((p) => p.monto > 0),
      })),
      ventasLibres: ventasLibres
        .filter((v) => v.clienteId)
        .map((v) => ({
          clienteId: v.clienteId,
          ...(v.negocioId ? { negocioId: v.negocioId } : {}),
          ...(esAdicional(v)?{pedidoOrigenId:v.pedidoOrigenId,preciosAdicionalEsperados:v.preciosAdicionalEsperados}:
            v2 ? { preciosVentaEsperados: (pedidoPrecioVentaLibre(v)?.items ?? []).map(i => ({ producto: i.codigo, precio: preciosDe(v)[i.codigo] ?? 0 })) } : {}),
          cPacaAgua: v.cPacaAgua,
          cPacaHielo: v.cPacaHielo,
          cBotellonFab: v.cBotellonFab,
          cBotellonDom: v.cBotellonDom,
          cBolsaAgua: v.cBolsaAgua,
          cBolsaHielo: v.cBolsaHielo,
          pagos: v.pagos.filter((p) => p.monto > 0),
          obs: v.obs,
          // #630 B1b: metadato auditado, NO fecha contable ni movimiento físico.
          fechaDeclaradaVenta: v.fechaDeclaradaVenta,
        })),
      productos: productosRetorno,
      ...(v2 ? { cambiosDesdeSustituciones: true } : {}),
      gastos: gastos.filter(g => g.monto > 0).map(g => ({
        categoria: g.categoria,
        monto: g.monto,
        nota: g.nota,
      })),
      dineroEntregado,
      justificacionDiscrepancia: justificacion || undefined,
      justificacionFaltante: justificacionFaltante || undefined,
      obs: [obsGeneral, v2 && embarque ? notaReduccionPendiente(embarque.pedidos, cuadres) : '']
        .filter((t) => t && t.trim())
        .join('\n'),
    }
  }

  // La clave cambia en el render que cambia el borrador, ANTES del debounce.
  // Al volver a Conciliación o reintentar se exige una lectura nueva aunque
  // el cuerpo sea idéntico. Solo el error de la petición vigente admite el
  // fallback offline-first existente.
  const payloadPreview = JSON.stringify(buildCierrePayload())
  const clavePreview = JSON.stringify([embarqueId, previewEpoch, rutaVersion, rutaEstado, rutaErrorEvidencia, sustVersion, sustEstado, efectivoAnotado, soloServidorPrecio, payloadPreview])
  const { preview, previewLoading, previewError, previewRechazo } = previewVigente(previewResult, clavePreview)
  const puedePedirPreview = activeSection === 3 && !!embarque && !precioBloqueaCierre
  useEffect(() => {
    if (!puedePedirPreview) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/embarques/${embarqueId}/cerrar/preview`, {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
          body: payloadPreview, signal: controller.signal,
        })
        if (res.ok) {
          const datos: PreviewCierre = await res.json()
          if (!controller.signal.aborted) setPreviewResult(typeof datos.revisionConciliacion === 'string' && /^[a-f0-9]{64}$/.test(datos.revisionConciliacion)
            ? { clave: clavePreview, estado: 'ok', datos }
            : { clave: clavePreview, estado: 'rechazo', mensaje: 'No se pudo verificar esta versión del cuadre. Vuelve a intentar.' })
        } else {
          let mensaje: string | undefined
          try {
            const body = (await res.json()) as { error?: string | { message?: string } }
            mensaje = typeof body.error === 'string' ? body.error : body.error?.message
          } catch { mensaje = undefined }
          const clase = clasificarErrorPreview(res.status, mensaje)
          if (!controller.signal.aborted) setPreviewResult(clase.tipo !== 'red'
            ? { clave: clavePreview, estado: 'rechazo', mensaje: clase.mensaje ?? (clase.tipo === 'sesion' ? 'Verifica tu sesión y permisos antes de cerrar.' : 'El servidor rechazó el cierre.') }
            : { clave: clavePreview, estado: 'error' })
        }
      } catch {
        if (!controller.signal.aborted) setPreviewResult({ clave: clavePreview, estado: 'error' })
      }
    }, 500)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [puedePedirPreview, embarqueId, payloadPreview, clavePreview])

  function borradorActualCierre(): BorradorCierre {
    return {
      version:1, numero:embarque!.numero,
      pedidoNumeros:Object.fromEntries(embarque!.pedidos.map(p=>[p.id,p.numero])),
      evidenciaPedidos:Object.fromEntries(embarque!.pedidos.flatMap(p=>{
        const evidencia=evidenciaPedidoCierre(p); return evidencia===null ? [] : [[p.id,evidencia]]
      })),
      cuadres, ventasLibres, retornos:retornosEditables, gastos, dineroEntregado, efectivoAnotado, justificacion, justificacionFaltante, obsGeneral,
    }
  }

  // Tras una corrección, la fuente sigue siendo el pedido y los cobros
  // registrados por el servidor. Nunca reconstruir pagos o stock en el cliente.
  async function refrescarDatosPrecio(objetivoId:string, resolver?:ComandoRutaPendiente, revisarSiempre=false) {
    if(!actorId||!embarque)return false
    const [misionRes,rutaRes,perfil]=await Promise.all([
      fetch(`/api/embarques/${embarqueId}?full=true`,{credentials:'include'}),
      fetch(`/api/embarques/${embarqueId}/cerrar/recibido`,{credentials:'include'}),
      // Mismo perfil canónico de Pedidos. Si no se puede leer, no ofrecer
      // modificar precios, pero no descartar un resultado económico verificado.
      fetch('/api/auth/profile',{credentials:'include'}).then(r=>r.ok?r.json():null).catch(()=>null),
    ])
    if(!misionRes.ok||!rutaRes.ok)throw new Error('Actualiza las cifras antes de continuar. La corrección sigue pendiente de verificar.')
    const mision=(await misionRes.json()).embarque as Embarque | undefined
    const recibido=await rutaRes.json() as {recibido?:RecibidoMision;deudas?:Record<string,DeudasRuta>;previas?:Record<string,Partial<CuadrePedido['productosEntregados']>>;soltados?:Partial<CuadrePedido['productosEntregados']>}
    if(!mision || !recibido.recibido || !Array.isArray(mision.pedidos))throw new Error('No se pudo verificar la información del embarque.')
    if(actorPrecioRef.current!==actorId)return false
    setPermisoPrecioActor(actorAutorizadoPrecio(perfil))
    mision.pedidos=mision.pedidos.map(normalizarPedidoCierre)
    if(mision.trabajador) {
      mision.trabajador.comPacaAgua=Number(mision.trabajador.comPacaAgua||0)
      mision.trabajador.comPacaHielo=Number(mision.trabajador.comPacaHielo||0)
      mision.trabajador.comBotellon=Number(mision.trabajador.comBotellon||0)
    }
    const actual=refrescarCuadresPrecio(embarque.pedidos,mision.pedidos,cuadres,objetivoId)
    if(actual.estado==='cambio-contexto'||mision.estado!=='EN_RUTA'){
      const borrador=borradorActualCierre()
      const id=generateUUID()
      await guardarCierreObsoleto({ownerId:actorId,url:`/api/embarques/${embarqueId}/cerrar`,method:'POST',body:JSON.stringify({...buildCierrePayload(),offlineId:id}),offlineId:id,localEndpoint:'cerrar-embarque',localDraft:borrador,attempts:0,lastError:'Cambió la información de entregas mientras corregías el precio. Revisa las anotaciones antes de continuar.',errorCode:'PRECIO_CIERRE_CAMBIO_CONTEXTO',firstAttemptAt:new Date(),failedAt:new Date()},borradorRestaurado?.id)
      if(resolver)await resolverComandoRuta(resolver)
      window.location.reload()
      return false
    }
    setEmbarque(mision);setCuadres(actual.cuadres)
    setRuta({recibido:recibido.recibido,deudas:recibido.deudas??{},previas:recibido.previas??{},soltados:recibido.soltados??null});setRutaEstado('ok')
    setRevisarPrecio(actual.revisarCobros||revisarSiempre)
    setEditorPrecio(null);setPreviewEpoch(n=>n+1);setConfirmKey(null)
    if(resolver)await resolverComandoRuta(resolver)
    return true
  }

  // Reenvío explícito del mismo comando, nunca un nuevo precio con la misma
  // referencia. Si se revocó permiso, una constancia histórica exacta sí
  // permite reconocer el resultado, sin volver a autorizar la escritura.
  async function verificarCorreccionPrecio(registro: ComandoRutaPendiente, inicial=false) {
    if(!actorId || registro.ownerId!==actorId || !embarque || precioEnCursoRef.current) return
    const destino=/^\/api\/pedidos\/([^/]+)\/corregir-precio$/.exec(registro.url)
    if(!destino || registro.localEndpoint!=='corregir-precio')return
    precioEnCursoRef.current=true
    setPrecioEnCurso(true);setErrorPrecio('');setConfirmKey(null);setPreviewEpoch(n=>n+1);setPrecioRevision(null)
    try {
      let aplicada=false, rechazoDefinitivo=false, mensaje=''
      try {
        const r=await fetch(registro.url,{method:'POST',credentials:'include',headers:{'Content-Type':'application/json','X-Bambu-Owner-Id':actorId},body:registro.body,signal:AbortSignal.timeout(15000)})
        const j=await r.json()
        aplicada=r.ok && (j.data?.estado ?? j.estado)==='APLICADA'
        const codigo=j.error?.code
        mensaje=j.error?.message??''
        // Solo en el primer envío conocido, una negativa de dominio es
        // definitiva. Tras un resultado incierto, no inferir no-aplicación.
        rechazoDefinitivo=inicial && !r.ok && !resultadoInciertoRuta(r.status) &&
          ['CORRECCION_OBSOLETA','PEDIDO_NO_CORREGIBLE','LINEA_NO_ENCONTRADA','CORRECCION_PENDIENTE','PRECIO_INVALIDO','PRECIO_SIN_CAMBIO','MOTIVO_REQUERIDO','LINEA_SIN_CANTIDAD','PRECIO_GENERARIA_SOBREPAGO','EXCEDENTE_SIN_CLIENTE','EXCEDENTE_SIN_CONFIRMAR','PEDIDO_NOT_FOUND'].includes(codigo)
      }catch { /* Resultado de transporte no acredita ni rechazo ni éxito. */ }
      if(actorPrecioRef.current!==actorId)return
      if(!aplicada && !rechazoDefinitivo){
        const h=await fetch(`/api/pedidos/${destino[1]}/correcciones-precio`,{credentials:'include',signal:AbortSignal.timeout(10000)})
        if(h.ok)aplicada=correccionHistoricaExacta(registro,destino[1],(await h.json()).correcciones)
      }
      if(!aplicada && !rechazoDefinitivo)throw new Error(mensaje||'Todavía no se confirmó la corrección. Puedes revisar los datos antes de continuar.')
      if(await refrescarDatosPrecio(destino[1],registro)){
        if(aplicada)toast.success('Precio corregido. Se actualizaron el pedido y sus cobros registrados.')
        else toast.error(mensaje||'No se aplicó la corrección. Revisa el precio actual.')
      }
    } catch(e) {
      setErrorPrecio(e instanceof Error?e.message:'No se pudo verificar la corrección.')
      setEditorPrecio(null)
    } finally {
      precioEnCursoRef.current=false;setPrecioEnCurso(false)
    }
  }

  // El operador de oficina puede continuar otra sesión sin conocer el
  // comando ajeno. Conserva el registro y exige servidor+revisión de cierre;
  // si el precio llega tarde, el cierre rechaza el hash previo atómicamente.
  async function revisarPrecioPendiente(){
    if(!actorId||!precioPendiente||precioEnCursoRef.current)return
    precioEnCursoRef.current=true
    setPrecioEnCurso(true);setErrorPrecio('');setConfirmKey(null);setPrecioRevision(null)
    try {
      if(await refrescarDatosPrecio('',undefined,true)){
        setPrecioRevision(claveRevisionPrecio)
        irPaso(0)
      }
    }catch(e){setErrorPrecio(e instanceof Error?e.message:'No se pudieron actualizar las cifras.')}
    finally{precioEnCursoRef.current=false;setPrecioEnCurso(false)}
  }

  async function enviarPrecio(pedidoId:string,comando:ComandoCorreccionPrecio) {
    const p=embarque?.pedidos.find(x=>x.id===pedidoId)
    const item=p?.items?.find(x=>x.producto===comando.producto)
    if(!puedeCorregirPrecio || !actorId || !p || !item || !item.cantPedido)return
    // Persistir antes de enviar; el ámbito único evita dos correcciones
    // concurrentes desde pestañas de la misma sesión en este embarque.
    const body={...comando,esperado:{embarqueId,precio:Number(item.precio),cantidad:item.cantPedido,total:p.total,totalPagado:p.totalPagado}}
    const registro=await conservarComandoRuta({ownerId:actorId,embarqueId,accion:'corregir-precio',url:`/api/pedidos/${pedidoId}/corregir-precio`,body,offlineId:comando.offlineId,etiqueta:`Pedido #${p.numero}`})
    setEditorPrecio(null)
    await verificarCorreccionPrecio(registro,true)
  }
  async function handleCerrar() {
    if (soloServidorPrecio && !revisionServidorPrecioVigente(preview?.revisionConciliacion)) return
    if (precioBloqueaCierre || conflictoDirecto || !embarque || !calculos || confirmKey !== clavePreview || activeSection !== 3 || !pasoValidez[3].valido || submitting) return
    setSubmitting(true)
    try {
      const payload = {
        ...buildCierrePayload(),
        ...(preview?.revisionConciliacion ? { revisionConciliacion: preview.revisionConciliacion } : {}),
        // BAMBU-LOG-006: offline-first dedup — mismo offlineId en la cola
        // y en el body para que el server deduplique un replay.
        offlineId: generateUUID(),
      }

      if (!actorId || (borradorRestaurado && borradorRestaurado.ownerId !== actorId)) { toast.error('Espera a que se confirme tu sesión antes de cerrar.'); return }
      const url = `/api/embarques/${embarqueId}/cerrar`
      const borradorActual = borradorActualCierre()
      const result = await fetchResilient<{ responsibilityCases?: Array<{ id: string; tipo: string; montoEstimado: number }> }>(
        url,
        { method: 'POST', body: payload, localEndpoint: 'cerrar-embarque', ownerId: actorId, localDraft:borradorActual, onlineOnly:soloServidorPrecio }
      )

      if ((result.status === 'ok' || result.status === 'offline') && borradorRestaurado !== null) {
        const idRecuperado = borradorRestaurado.id
        await offlineDb.failedItems.get(idRecuperado).then(previo=>{
          if (previo?.ownerId === actorId && previo?.localEndpoint === 'cerrar-embarque' && previo.url === `/api/embarques/${embarqueId}/cerrar`) return offlineDb.failedItems.delete(idRecuperado)
        }).catch(()=>{})

      }

      if (result.status === 'ok') {
        const casos = result.data.responsibilityCases || []
        if (casos.length > 0) {
          // ADR-RESPONSABILIDAD-001: el cargo económico NUNCA es automático.
          // El cierre detecta responsabilidades que quedan PENDIENTES de
          // resolución autorizada (no se crea deuda/descuento directo).
          toast.success(
            `Embarque cerrado. ${casos.length} responsabilidad(es) quedaron pendientes de resolución autorizada.`,
            { duration: 6000 }
          )
        } else {
          toast.success('Embarque cerrado correctamente')
        }
        router.push('/embarques')
      } else if (result.status === 'offline') {
        toast.info('Sin conexión. El cierre se guardó y se enviará al recuperar la red.')
        router.push('/embarques')
      } else {
        toast.error(result.error || 'Error al cerrar')
        if (result.statusCode === 409 || (soloServidorPrecio && (result.statusCode===0 || result.statusCode>=500))) {
          // No reconfirmar cantidades/cobros con hechos previos desactualizados.
          // Guardar primero el borrador exacto y recargar los datos reales.
          const item: Omit<FailedItem,'id'> = {ownerId:actorId,url,method:'POST',body:JSON.stringify(payload),offlineId:payload.offlineId,
            localEndpoint:'cerrar-embarque',localDraft:borradorActual,attempts:1,lastError:result.error || 'El cuadre cambió.',
            errorCode:result.code || (result.statusCode===409?'CIERRE_CONFLICTO_409':'CIERRE_RESULTADO_INCIERTO'),firstAttemptAt:new Date(),failedAt:new Date()}
          try { await guardarCierreObsoleto(item,borradorRestaurado?.id); window.location.reload() }
          catch { setConflictoDirecto(item); toast.error('No se pudo guardar el borrador en este dispositivo. Las anotaciones siguen en la pantalla.') }

        }
      }
    } catch {
      toast.error('Error de conexión')
    } finally {
      setSubmitting(false)
      setConfirmKey(null)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600" />
      </div>
    )
  }

  if ((borradorRestaurado && borradorRestaurado.ownerId !== actorId) || (conflictoDirecto && conflictoDirecto.ownerId !== actorId)) return <p className="p-4 text-sm">Inicia sesión como el autor del cierre pendiente.</p>

  if (!embarque || !calculos) {
    return <div className="text-center py-12 text-gray-500">Embarque no encontrado</div>
  }

  const capacidad = embarque.capacidadInfo || getCapacidadInfo(
    calculos.totalCargado,
    calculos.pesoKg,
    calculos.capacidadKg
  )

  // A.3.4: los números de decisión (cuadre de caja, deuda, discrepancia)
  // priorizan el preview autoritativo del backend cuando está disponible;
  // `calculos` (local) es solo el fallback mientras carga o si falló
  // (offline/error) — nunca la fuente de verdad final, esa es siempre el
  // POST /cerrar real.
  const faltanteSobrante = preview ? preview.caja.sobranteFaltante : calculos.faltanteSobrante
  const faltanteEfectivo = faltanteSobrante < 0 ? Math.abs(faltanteSobrante) : 0
  const authoritative = {
    debeEntregar: preview ? preview.caja.efectivoReal : calculos.debeEntregar,
    faltanteSobrante,
    faltanteEfectivo,
    generaraDeuda: montoCasoFaltanteCaja(faltanteSobrante, justificacionFaltante) > 0,
    totalDiscrepancia: preview ? preview.conciliacion.totalDiscrepancy : calculos.totalDiscrepancia,
  }

  const conteoEfectivo = pasoConteoEfectivoValido(authoritative.debeEntregar, efectivoAnotado)
  const mostrarResultadoCaja = conteoEfectivo.valido && !previewLoading && !previewRechazo
  const casosVisibles = preview?.responsibilityCases.filter(c => c.tipo !== 'FALTANTE_CAJA' || conteoEfectivo.valido) ?? []
  const filasFisicas = preview?.conciliacion.productos
  const totalCargadoVerificado = filasFisicas?.reduce((n,p)=>n+p.cargadas,0) ?? calculos.totalCargado
  const totalEntregadoVerificado = filasFisicas?.reduce((n,p)=>n+p.entregadas,0) ?? calculos.totalEntregadoUnidades
  const totalPromociones = filasFisicas?.reduce((n,p)=>n+p.promociones,0) ?? 0

  // Fase 7 (D7): wizard forzado. `pasoValidez[i].valido` controla si se puede
  // avanzar desde el paso i; la UI deshabilita "Siguiente" y muestra el motivo.
  // Ventas libres y gastos preceden al cuadre único.
  // Cómputo inline (4 llamadas puras baratas), no useMemo: vive después de los
  // early-returns de `loading`/`!embarque`, donde un hook violaría rules-of-hooks.
  // Cierre legacy V1 no aplica precios V2, pero sí debe bloquear una fecha inválida.
  // Para V2 esta misma validación ya vive en validarVentaLibre().
  const erroresFechaLegacy = ventasLibres.flatMap((v, i) => {
    const error = errorDeclaracionFechaVentaLibre(v.fechaDeclaradaVenta)
    return error ? [`Venta ${i + 1}: ${error}`] : []
  })
  const erroresAdicional=motivosAdicionales(ventasLibres)
  const bloqueoAdicional={valido:false,motivos:erroresAdicional}
  const pasoValidez: PasoValidez[] = [
    erroresAdicional.length ? bloqueoAdicional : precioBloqueaCierre ? {valido:false,motivos:['Revisa los datos actualizados antes de continuar.']} :
      v2 ? pasoPedidosValidoV2(embarque.pedidos, cuadres, ruta?.deudas) : pasoPedidosValido(cuadres),
    erroresAdicional.length ? bloqueoAdicional : v2
      ? (ventasLibres.some(precioPendienteDe)
        ? { valido: false, motivos: ['Revisa el cliente y verifica el precio de la venta libre antes de continuar.'] }
        : pasoVentasLibresValido(ventasLibres, ventasLibres.map((vl) => totalVentaLibre(vl, preciosDe(vl)))))
      : { valido: erroresFechaLegacy.length === 0, motivos: erroresFechaLegacy },
    { valido: true, motivos: [] },
    (() => {
      if(erroresAdicional.length)return bloqueoAdicional
      const fisico = pasoFisicoValido(authoritative.totalDiscrepancia, justificacion, !v2 || sustEstado === 'ok')
      if(soloServidorPrecio && !revisionServidorPrecioVigente(preview?.revisionConciliacion)) return {valido:false,motivos:['Con esta corrección pendiente, el cierre necesita una nueva revisión del servidor y no se guarda sin conexión.']}
      if (precioBloqueaCierre) return {valido:false,motivos:['Revisa los datos actualizados antes de continuar.']}
      if (conflictoDirecto) return { valido:false, motivos:['El cuadre cambió. Guarda las anotaciones y vuelve a verificar los datos.'] }
      // Un rechazo de negocio conocido no se transforma en un fallo de red
      // permisivo si el siguiente preview no pudo conectarse. El aviso sólo
      // se limpia al verificar nuevamente la lectura de la misma misión.
      const base = pasoConfirmarValido(!!preview && !previewError, previewLoading, previewError, rutaErrorEvidencia ?? previewRechazo)
      if (!fisico.valido || !conteoEfectivo.valido) return { valido: false, motivos: [...fisico.motivos, ...conteoEfectivo.motivos, ...base.motivos], advertencias: base.advertencias }

      // V2 (ADR-CIERRE-002 §5): un sobrante de caja sobre el umbral exige nota, igual que el faltante.
      if (v2 && base.valido && authoritative.faltanteSobrante >= UMBRAL_MINIMO_FALTANTE_CAJA && !justificacionFaltante.trim()) {
        return { valido: false, motivos: [`Sobran ${formatMontoConciliacion(Math.abs(authoritative.faltanteSobrante))} en caja. Agrega una nota que lo explique (por ejemplo, un cobro sin registrar).`] }
      }
      return base
    })(),
  ]

  const sections = [
    { label: 'Pedidos', count: embarque.pedidos.length },
    { label: 'Ventas Libres', count: ventasLibres.length },
    { label: 'Gastos', count: gastos.length + (embarque.gastos?.length ?? 0) },
    { label: 'Conciliación', count: null },
  ]

  return (
    <div ref={wizardRef} className={`w-full min-w-0 max-w-5xl mx-auto ${estilosResponsive.wizard}`} data-testid="cierre-wizard">
      <div ref={cabeceraRef} className={`bg-white border-b shadow-sm ${estilosResponsive.header}`} data-testid="cierre-wizard-header">
        <div className="max-w-5xl mx-auto px-3 py-2 sm:px-4 sm:py-3">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 mb-2">
            <div>
              <button onClick={() => router.push('/embarques')} className="text-sm text-blue-600 hover:underline">← Embarques</button>
              <h1 className="text-lg sm:text-xl font-bold text-gray-900">
                Cerrar embarque{embarque.numeroViajeDia != null && ` ${embarque.numeroViajeDia}`}
              </h1>
              <p className="text-sm text-gray-500">
                {embarque.trabajador.nombre} · ID #{embarque.numero}
                {embarque.ruta && ` · ${embarque.ruta.nombre}`}
                {embarque.horaSalida && ` · Salió: ${new Date(embarque.horaSalida).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}`}
              </p>
            </div>
            <div className={`px-2 py-1 rounded-md border text-xs sm:text-sm ${capacidad.color}`}>
              {capacidad.icon} {capacidad.label} · {calculos.pesoKg.toFixed(1)}kg / {calculos.capacidadKg}kg
            </div>
          </div>

          {/* Wizard steps (Fase 7): se puede retroceder, no saltar hacia adelante */}
          <div className="grid min-w-0 w-full grid-cols-4 gap-1" role="navigation" aria-label="Pasos del cierre">
            {sections.map((sec, i) => {
              const isPast = i < activeSection
              const isCurrent = i === activeSection
              return (
                <button
                  key={i}
                  data-testid={`wizard-step-${i}`}
                  onClick={() => { if (isPast) irPaso(i) }}
                  disabled={!isPast && !isCurrent}
                  aria-current={isCurrent ? "step" : undefined}
                  aria-label={sec.label === 'Conciliación' ? 'Conciliación (Conciliar)' : sec.count === null ? sec.label : `${sec.label} · ${sec.count}`}
                  className={`min-w-0 min-h-11 px-0.5 py-1.5 sm:px-1.5 sm:py-2 rounded-md text-[11px] sm:text-sm font-medium leading-tight break-words transition ${
                    isCurrent
                      ? 'bg-blue-600 text-white'
                      : isPast
                      ? 'bg-green-50 text-green-700 hover:bg-green-100'
                      : 'bg-gray-100 text-gray-400 cursor-not-allowed'
                  }`}
                >
                  {isPast && <span className="mr-1">✓</span>}
                  {sec.label === 'Conciliación' ? <><span className="min-[400px]:hidden">Conciliar</span><span className="hidden min-[400px]:inline">{sec.label}</span></> : sec.label}
                  {sec.count !== null && (
                    <span className={`mx-auto mt-0.5 block w-fit rounded-full px-1 py-0.5 text-[10px] sm:ml-1 sm:mt-0 sm:inline sm:text-xs ${
                      isCurrent ? 'bg-blue-500 text-blue-100' : 'bg-gray-200 text-gray-500'
                    }`}>
                      {sec.count}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </div>
      </div>

      <div className="min-w-0 px-3 py-3 space-y-4 sm:px-4 sm:py-6 sm:space-y-6">
        {conflictoDirecto && <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm" role="alert">
          <p className="font-semibold">El cuadre cambió. Conserva las anotaciones antes de actualizar.</p>
          <button type="button" className="mt-2 min-h-11 rounded-lg border border-red-300 bg-white px-3" onClick={()=>void guardarCierreObsoleto(conflictoDirecto,borradorRestaurado?.id).then(()=>window.location.reload()).catch(()=>toast.error('Aún no se pudo guardar; las anotaciones siguen aquí.'))}>Guardar anotaciones y actualizar</button>
        </div>}
        {cierresRevisables.filter(item=>item.id!==borradorRestaurado?.id).map(item=>{
          const d = leerBorradorCierre(item)
          return <div key={item.id} role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm" data-testid="cierre-por-revisar">
            <p className="font-semibold">Este cierre quedó por revisar, no está confirmado.</p><p className="mt-1">{item.lastError}</p>
            {d && <p className="mt-1">{d.efectivoAnotado ? `Anotaste ${formatMontoConciliacion(d.dineroEntregado)} de efectivo,` : 'Sin efectivo anotado,'} {Object.keys(d.cuadres).length} pedidos y {d.gastos.length} gastos.</p>}
            {d && actorId && cuadresRestaurables(d,cuadres,embarque.pedidos,item.errorCode) && item.id!==undefined
              ? <button type="button" className="mt-2 min-h-11 rounded-lg border border-amber-300 bg-white px-3 font-medium" onClick={()=>{
                setCuadres(actual=>({...actual,...d.cuadres}));setVentasLibres(d.ventasLibres);setRetornos(d.retornos);setGastos(d.gastos)
                setDineroEntregado(d.dineroEntregado);setEfectivoAnotado(d.efectivoAnotado);setJustificacion(d.justificacion)
                setJustificacionFaltante(d.justificacionFaltante);setObsGeneral(d.obsGeneral);setBorradorRestaurado({id:item.id!,ownerId:actorId})
                irPaso(0);setPreviewEpoch(n=>n+1)
              }}>Recuperar lo anotado y revisar</button>
              : <p className="mt-1">Se necesita revisión manual; no se puede recuperar automáticamente. La anotación se conserva; revísala antes de registrar un cierre nuevo.</p>}
            {d && !cuadresRestaurables(d,cuadres,embarque.pedidos,item.errorCode) && <details className="mt-2"><summary className="cursor-pointer font-medium">Ver cobros y cantidades anotados</summary><ul className="mt-2 space-y-1">{Object.entries(d.cuadres).map(([id,c])=><li key={id}>Pedido #{d.pedidoNumeros[id]}: {c.productosEntregados.cPacaAguaEnt} pacas de agua, {c.productosEntregados.cPacaHieloEnt} pacas de hielo, {c.productosEntregados.cBotellonFabEnt+c.productosEntregados.cBotellonDomEnt} botellones, {c.productosEntregados.cBolsaAguaEnt} bolsas de agua, {c.productosEntregados.cBolsaHieloEnt} bolsas de hielo; cobro {formatMontoConciliacion(calcularMontoPagado(c.pagos))}</li>)}{d.ventasLibres.filter(esAdicional).map((v,i)=><li key={i}>Adicional del pedido #{d.pedidoNumeros[v.pedidoOrigenId??'']}: {itemsAdicionales(v).map(x=>`${x.cantidad} ${productosDomicilio.find(p=>p.codigo===x.producto)?.nombre??x.producto}`).join(', ')}; cobro {formatMontoConciliacion(calcularMontoPagado(v.pagos))}</li>)}</ul></details>}
          </div>
        })}
        {borradorRestaurado!==null && <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">Anotaciones recuperadas. Comprueba cantidades y cobros; el cuadre se verificará de nuevo antes de cerrar.</div>}
        {(precioPendiente || precioEnCurso || errorPrecio || revisarPrecio) && <section role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm" data-testid="precio-pendiente-cierre">
          {comandoPrecio.estado==='ajeno' && <p>Hay una corrección pendiente de otra sesión. Puedes revisar los datos actuales y continuar; solo su autor puede verificarla.</p>}
          {comandoPrecio.estado==='propio' && <><p>Corrección pendiente de verificar · {comandoPrecio.comando.etiqueta}. No repitas el cambio.</p><button type="button" className="mt-2 min-h-11 rounded-lg border bg-white px-3" disabled={precioEnCurso} onClick={()=>void verificarCorreccionPrecio(comandoPrecio.comando)}>{precioEnCurso?'Verificando…':'Verificar corrección'}</button></>}
          {precioEnCurso && comandoPrecio.estado!=='propio' && <p>Actualizando el precio y los cobros…</p>}
          {errorPrecio && <p className="text-red-700">{errorPrecio}</p>}
          {precioSinRevisar && !precioEnCurso && <button type="button" className="mt-2 min-h-11 rounded-lg border bg-white px-3" data-testid="precio-revisar-continuar" onClick={()=>void revisarPrecioPendiente()}>Revisar datos y continuar</button>}
          {soloServidorPrecio && <p>La corrección sigue pendiente. El cierre solo podrá guardarse después de verificar las cifras en línea.</p>}
          {revisarPrecio && <><p>Revisa los precios, cantidades y cobros anotados con los datos actualizados antes de continuar.</p><button type="button" className="mt-2 min-h-11 rounded-lg border bg-white px-3" onClick={()=>setRevisarPrecio(false)}>Ya revisé las anotaciones</button></>}
        </section>}
        {/* Section 0: Pedidos */}
        {activeSection === 0 && (
          <fieldset disabled={precioSinRevisar || precioEnCurso} className="min-w-0 space-y-4">
            <h2 className="text-lg font-semibold">Pedidos Asignados ({embarque.pedidos.length})</h2>
            {agruparPedidosCierre(embarque.pedidos).map(grupo => <section key={grupo.clave} className="space-y-3" data-testid="grupo-pedidos-cierre">
              <h3 className="text-sm font-semibold text-gray-700">{grupo.nombre} · {grupo.pedidos.length} {grupo.pedidos.length === 1 ? 'pedido' : 'pedidos'}</h3>
              {grupo.pedidos.map((pedido) => {
              const cuadre = cuadres[pedido.id]
              if (!cuadre && !pedidoEntregable(pedido)) {
                return (
                  <div key={pedido.id} className="rounded-lg border bg-gray-50 p-4 text-sm text-gray-600" data-testid={`pedido-no-entregable-${pedido.numero}`}>
                    <b>#{pedido.numero}</b> · {pedido.nombreCli} — Cancelado, no se entrega. No hace parte de este cierre.
                  </div>
                )
              }
              if (!cuadre) return null
              const edicion = editorPrecio?.pedidoId===pedido.id && puedeCorregirPrecio ? { producto: editorPrecio.producto, render: (celdas: CeldasPrecioInline) => <CorreccionPrecioPanel
                pedidoId={pedido.id} lineas={(pedido.items??[]).filter(i=>(i.cantPedido??0)>0).map(i=>({producto:i.producto,cantPedido:i.cantPedido??0,precio:Number(i.precio)}))}
                userRole="ADMIN" corregible inline={{producto:editorPrecio.producto,celdas,onCancelar:()=>setEditorPrecio(null),onEnviar:c=>enviarPrecio(pedido.id,c)}} /> } : undefined
              const adicional = ventasLibres.find(v=>esAdicional(v)&&v.pedidoOrigenId===pedido.id)
              const admiteAdicional = !!actorId && !isConsumidorFinalCanonical(pedido.clienteId)
              const productosAdicionales = productosDomicilio.map(p=>p.codigo)
              const lineasOriginales = lineasEntrega(pedido, cuadre.productosEntregados)
              const regalos = regalosRegistrados(pedido)
              const accionFilaDisponible = v2 && admiteAdicional && !adicional && !editorPrecio &&
                lineasOriginales.some(l=>l.pidio>0 && productosAdicionales.includes(l.codigo) && !regalos.some(g=>g.producto===l.codigo))
              const originales = Object.fromEntries(lineasOriginales.map(l=>[l.codigo,l.ahora]))
              const propsPrecio={
                onEditarPrecio:puedeCorregirPrecio && !editorPrecio ? (producto:string)=>setEditorPrecio({pedidoId:pedido.id,producto}) : undefined,
                editorPrecio:edicion,
                onPedirMas:accionFilaDisponible ? (producto:string)=>agregarAdicional(pedido,producto) : undefined,
                productosAdicionales,
                editorAdicional:admiteAdicional ? <AdicionalCierre key={pedido.id} pedido={pedido} embarqueId={embarqueId}
                  venta={adicional} productos={productosDomicilio} originales={originales} accionFilaDisponible={accionFilaDisponible}
                  onAgregar={()=>agregarAdicional(pedido)} onCambiar={c=>cambiarAdicional(pedido.id,c)} onCotizar={cotizarAdicional} onQuitar={()=>quitarAdicional(pedido.id)}/> : null,
              }
              if (v2) {
                return (
                  <PedidoCuadreV2
                    key={pedido.id}
                    {...propsPrecio}
                    pedido={pedido}
                    cuadre={cuadre}
                    embarquesAbiertos={embarquesAbiertos}
                    onUpdateCuadre={updateCuadre}
                    onUpdateProductoEntregado={updateProductoEntregado}
                    onAgregarPago={agregarPagoPedido}
                    onEliminarPago={eliminarPagoPedido}
                    onUpdatePago={updatePagoPedido}
                    deudas={ruta?.deudas[pedido.id] ?? null}
                    recibidoEnRuta={ruta?.recibido.porPedido[pedido.id] ?? null}
                    repartidor={embarque.trabajador?.nombre ?? 'el repartidor'}
                    embarqueNumero={embarque.numero}
                    isAdmin={isAdmin}
                    enlacesPermitidos={!!actorId}
                    repartoVerificado={rutaEstado==='ok' && !!ruta}
                  />
                )
              }
              return (
                <PedidoCuadre
                  key={pedido.id}
                  {...propsPrecio}
                  pedido={pedido}
                  cuadre={cuadre}
                  embarquesAbiertos={embarquesAbiertos}
                  isAdmin={isAdmin}
                  enlacesPermitidos={!!actorId}
                    repartoVerificado={rutaEstado==='ok' && !!ruta}
                  deudas={ruta?.deudas[pedido.id] ?? null}
                  recibidoEnRuta={ruta?.recibido.porPedido[pedido.id] ?? null}
                  repartidor={embarque.trabajador?.nombre ?? 'el repartidor'}
                  embarqueNumero={embarque.numero}
                  onUpdateCuadre={updateCuadre}
                  onUpdateProductoEntregado={updateProductoEntregado}
                  onUpdatePrecioReal={updatePrecioReal}
                  onAgregarPago={agregarPagoPedido}
                  onEliminarPago={eliminarPagoPedido}
                  onUpdatePago={updatePagoPedido}
                />
              )
            })}</section>)}
          </fieldset>
        )}

        {/* Section 1: Ventas Libres */}
        {activeSection === 1 && (
          <div className="min-w-0 bg-white rounded-lg shadow-sm border p-3 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <h2 className="text-lg font-semibold">Ventas Libres ({ventasLibres.length + embarque.pedidos.filter(p => p.origen === 'VENTA_LIBRE').length})</h2>
              <button
                onClick={agregarVentaLibre}
                className="px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 transition"
              >
                + Agregar venta
              </button>
            </div>
            {embarque.pedidos.filter(p => p.origen === 'VENTA_LIBRE').map(pedido => <VentasRutaResumen key={pedido.id} pedido={pedido} recibido={ruta?.recibido.porPedido[pedido.id]} onGestionar={() => irPaso(0)} />)}
            {ventasLibres.length === 0 && !embarque.pedidos.some(p => p.origen === 'VENTA_LIBRE') && (
              <p className="text-gray-400 text-sm py-4 text-center">No hay ventas libres registradas</p>
            )}
            {ventasLibres.map((venta, i) => esAdicional(venta) ? <div key={venta.pedidoOrigenId} className="mb-3 rounded-lg border p-3 text-sm" data-testid="resumen-adicional-cierre">
              <p className="font-semibold">Adicional · Pedido #{embarque.pedidos.find(p=>p.id===venta.pedidoOrigenId)?.numero??'—'} · {venta.clienteNombre}</p>
              <p>{itemsAdicionales(venta).map(i=>`${i.cantidad} ${productosDomicilio.find(p=>p.codigo===i.producto)?.nombre??i.producto}`).join(', ')} · {formatCurrency(totalVentaLibre(venta,preciosAdicionales(venta)))}</p>
              <p>Cobro nuevo {formatCurrency(calcularMontoPagado(venta.pagos))}</p>
              <button type="button" onClick={()=>irPaso(0)} className="min-h-11 text-blue-700 underline">Editar en Pedidos</button>
            </div> : v2 ? (
              <VentaLibreRowV2
                key={i}
                venta={venta}
                index={i}
                clientes={clientes}
                precios={preciosDe(venta)}
                precioPendiente={precioPendienteDe(venta)}
                precioError={!!precioErrorDe(venta)}
                onReintentarPrecio={reintentarPreciosVL}
                puedeDeclararFecha={!!actorId}
                onUpdate={updateVentaLibre}
                onAgregarPago={agregarPagoVentaLibre}
                onEliminarPago={eliminarPagoVentaLibre}
                onUpdatePago={updatePagoVentaLibre}
                onRemove={removeVentaLibre}
              />
            ) : (
              <VentaLibreRow
                key={i}
                venta={venta}
                index={i}
                clientes={clientes}
                onUpdate={updateVentaLibre}
                onAgregarPago={agregarPagoVentaLibre}
                onEliminarPago={eliminarPagoVentaLibre}
                onUpdatePago={updatePagoVentaLibre}
                onRemove={removeVentaLibre}
              />
            ))}
          </div>
        )}

        {/* Section 2: Gastos */}
        {activeSection === 2 && (
          <div className="bg-white rounded-lg shadow-sm border p-4">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold">Gastos del Embarque ({gastos.length + (embarque.gastos?.length ?? 0)})</h2>
              <button
                onClick={agregarGasto}
                className="px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 transition"
              >
                + Agregar gasto
              </button>
            </div>
            {!!embarque.gastos?.length && <div className="mb-3 rounded-lg border bg-gray-50 p-3" data-testid="gastos-previos">
              <h3 className="text-sm font-semibold mb-2">Gastos ya registrados (no los vuelvas a agregar)</h3>
              <ul className="divide-y text-sm">{embarque.gastos.map(g => <li key={g.id} className="flex justify-between gap-2 py-2"><span>{g.descripcion || g.categoria}<small className="block text-gray-500">{etiquetaMetodoGasto(g.metodoPago)}</small></span><strong>{formatMontoConciliacion(Number(g.monto))}</strong></li>)}</ul>
            </div>}
            {gastos.length === 0 && !embarque.gastos?.length && (
              <p className="text-gray-400 text-sm py-4 text-center">No hay gastos registrados</p>
            )}
            {gastos.map((gasto, i) => (
              <div key={i} className="flex gap-3 items-start mb-3 p-3 bg-gray-50 rounded-lg">
                <select
                  value={gasto.categoria}
                  onChange={(e) => updateGasto(i, 'categoria', e.target.value)}
                  className="px-3 py-2 border rounded-lg text-sm"
                >
                  {GASTO_CATEGORIAS.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
                <input
                  type="number" min={0}
                  value={gasto.monto || ''}
                  onChange={(e) => updateGasto(i, 'monto', parseFloat(e.target.value) || 0)}
                  className="w-32 px-3 py-2 border rounded-lg text-sm"
                  placeholder="Monto"
                />
                <input
                  type="text"
                  value={gasto.nota}
                  onChange={(e) => updateGasto(i, 'nota', e.target.value)}
                  className="flex-1 px-3 py-2 border rounded-lg text-sm"
                  placeholder="Nota (opcional)"
                />
                <button
                  onClick={() => removeGasto(i)}
                  className="px-3 py-2 text-red-600 hover:bg-red-50 rounded-lg text-sm"
                >
                  ✕
                </button>
              </div>
            ))}
            {(gastos.length > 0 || !!embarque.gastos?.length) && (
              <div className="mt-3 p-3 bg-amber-50 border border-amber-200 rounded-lg">
                <p className="text-sm font-medium text-amber-800">Total gastos: {formatMontoConciliacion(calculos.gastosResumen.totalGastos)}</p>
                {calculos.gastosResumen.gastosDigitales > 0 && <p className="text-xs text-amber-800">Digitales: {formatMontoConciliacion(calculos.gastosResumen.gastosDigitales)} (no se restan del efectivo).</p>}
              </div>
            )}
          </div>
        )}

        {/* Section 3: Conciliación física y financiera */}
        {activeSection === 3 && calculos && (
          <div className="space-y-6">
            {previewRechazo && (
              <div className="rounded-lg border-2 border-red-400 bg-red-50 p-4" role="alert" data-testid="preview-rechazo">
                <p className="text-sm font-bold text-red-900">El servidor no puede cerrar así</p>
                <p className="mt-1 text-sm text-red-800">{previewRechazo}</p>
                <button type="button" onClick={() => irPaso(0)} className="mt-2 min-h-11 rounded-lg border border-red-300 bg-white px-4 text-sm font-medium text-red-800">
                  Revisar los pedidos
                </button>
                <button type="button" onClick={() => setPreviewEpoch(e => e + 1)} className="mt-2 ml-2 min-h-11 rounded-lg border border-red-300 bg-white px-4 text-sm font-medium text-red-800">Volver a verificar</button>
              </div>
            )}
          <div className="min-w-0 bg-white rounded-lg shadow-sm border p-3 sm:p-4">
            <h2 className="text-lg font-semibold mb-1">Conciliación de Productos</h2>
            <p className="text-xs text-gray-500 mb-3">{preview ? 'Cantidades verificadas con el servidor.' : 'Cantidades locales, pendientes de verificación.'}</p>

            <ConciliacionProductos
              filas={filasConciliacionVisibles({ productos: productosDomicilio, carga: calculos.carga,
                entregado: calculos.entregado, discrepancias: calculos.discrepancias, retornos, filasServidor: filasFisicas })}
              totales={{ cargado: totalCargadoVerificado, entregado: totalEntregadoVerificado, promociones: totalPromociones,
                devueltas: calculos.totalDevueltas, cambios: calculos.totalCambios, rotas: calculos.totalRotas, diferencia: authoritative.totalDiscrepancia }}
              v2={v2} updateRetorno={updateRetorno} />

            {v2 && (
              <CambiosRegistrados
                embarqueId={embarqueId}
                sustituciones={sustituciones}
                cargando={sustEstado === 'cargando'}
                error={sustEstado === 'error'}
                onReintentar={reintentarSustituciones}
              />
            )}

            {authoritative.totalDiscrepancia > 0 && (
              <div className="mt-4 p-3 bg-red-50 border border-red-200 rounded-lg">
                <p className="text-sm text-red-700 font-medium">⚠️ Hay {authoritative.totalDiscrepancia} unidades sin conciliar</p>
                <p className="text-xs text-red-600 mt-1">Escribe qué pasó. El cierre sigue, y la diferencia queda en Casos por revisar con tu justificación y tu nombre.</p>
                <textarea
                  data-testid="justificacion-discrepancia"
                  value={justificacion}
                  onChange={(e) => setJustificacion(e.target.value)}
                  placeholder="Justificar discrepancia..."
                  className="w-full mt-2 px-3 py-2 border rounded-lg text-sm"
                  rows={2}
                />
              </div>
            )}
            {authoritative.totalDiscrepancia === 0 && (
              <p className="mt-3 text-sm text-green-600 font-medium">{preview ? "✅ Conciliación correcta — sin discrepancias" : "Sin diferencias en la estimación local"}</p>
            )}
          </div>
            {/* Ingresos */}
            <div className="bg-white rounded-lg shadow-sm border p-4">
              <h2 className="text-lg font-semibold mb-3">Conciliación de dinero</h2>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-sm">
                <div className="p-3 bg-green-50 rounded-lg">
                  <p className="text-xs text-green-600">Total vendido</p>
                  <p className="text-xl font-bold text-green-700">{formatCurrency(calculos.totalVendido)}</p>
                </div>
                <div className="p-3 bg-blue-50 rounded-lg">
                  <p className="text-xs text-blue-600">Cobros registrados</p>
                  <p className="text-xl font-bold text-blue-700" data-testid="ingresos-recibido">{formatMontoConciliacion(preview?.caja.pagosPorMetodo?.reduce((t,p)=>t+p.total,0) ?? calculos.totalRecibido)}</p>
                </div>
                <div className="p-3 bg-amber-50 rounded-lg">
                  <p className="text-xs text-amber-600">Fiado pendiente</p>
                  <p className="text-xl font-bold text-amber-700">{formatCurrency(calculos.totalFiado)}</p>
                </div>
              </div>

              {preview?.caja.pagosPorMetodo ? (
                <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs" data-testid="pagos-por-metodo-verificado">
                  {preview.caja.pagosPorMetodo.map(p => (
                    <div key={p.metodo} className="p-2 bg-gray-50 rounded">
                      <div className="flex justify-between gap-2 font-medium"><span>{p.metodo === 'BONO' ? 'Saldo a favor aplicado' : p.metodo}</span><span>{formatMontoConciliacion(p.total)}</span></div>
                      {p.metodo !== 'EFECTIVO' && p.metodo !== 'BONO' && <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-gray-600">
                        {p.confirmado > 0 && <span>Confirmado {formatMontoConciliacion(p.confirmado)}</span>}
                        {p.reportado > 0 && <span className="text-amber-800">Por verificar {formatMontoConciliacion(p.reportado)}</span>}
                        {p.discrepante > 0 && <span className="text-red-700">Discrepante {formatMontoConciliacion(p.discrepante)}</span>}
                        {p.sinEstado > 0 && <span>Sin estado de confirmación {formatMontoConciliacion(p.sinEstado)}</span>}
                      </div>}
                    </div>
                  ))}
                </div>
              ) : Object.keys(calculos.pagosPorMetodo).length > 0 && (
                <div className="mt-3 grid grid-cols-2 gap-2 text-xs" data-testid="pagos-por-metodo-estimado">
                  {Object.entries(calculos.pagosPorMetodo).map(([metodo, monto]) => (
                    <div key={metodo} className="flex justify-between gap-1 p-2 bg-gray-50 rounded"><span>{metodo}</span><span>{formatMontoConciliacion(monto)}</span></div>
                  ))}
                  <p className="col-span-2 text-gray-500">Montos locales sin estado de confirmación verificado.</p>
                </div>
              )}

              {/* Cuadre de Caja */}
              <div className="mt-4 border-t pt-4">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-lg font-semibold">📊 Cuadre de Caja</h2>
                {previewLoading ? (
                  <span className="text-xs text-gray-400">Verificando cuadre…</span>
                ) : preview ? (
                  <span className="text-xs text-green-600">✓ Cuadre verificado</span>
                ) : previewError ? (
                  <span className="text-xs text-amber-600" title="No se pudo verificar el cuadre (sin conexión o error). Mostrando estimado local.">
                    ⚠️ Estimado local (sin verificar)
                    <button type="button" onClick={() => setPreviewEpoch(n => n + 1)} className="ml-2 min-h-11 underline">Reintentar</button>
                  </span>
                ) : null}
              </div>
              <div className="space-y-2 text-sm">
                <div className="flex justify-between py-1">
                  <span className="text-gray-600">Efectivo cobrado</span>
                  <span className="font-medium">{formatMontoConciliacion(preview?.caja.efectivoEsperado ?? calculos.totalEfectivoRecibido)}</span>
                </div>
                {efectivoEnRuta > 0 && (
                  <p className="text-xs text-gray-500" data-testid="cuadre-efectivo-en-ruta">
                    Incluye {formatCurrency(efectivoEnRuta)} que {embarque.trabajador?.nombre ?? 'el repartidor'} ya recibió en la calle y registró en su hoja.
                  </p>
                )}
                {rutaEstado === 'error' && (
                  <div className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900" data-testid="cuadre-ruta-error">
                    {rutaErrorEvidencia ?? 'No se pudo leer lo que el repartidor recibió en la calle: el efectivo cobrado puede salir menor. Al cerrar, el servidor lo suma igual.'}
                    <button type="button" onClick={reintentarRuta} className="ml-2 min-h-11 font-medium underline">Reintentar</button>
                  </div>
                )}
                <div className="flex justify-between py-1 text-red-600">
                  <span>(-) Gastos que se restan del efectivo</span>
                  <span className="font-medium">- {formatMontoConciliacion(preview?.caja.gastos ?? calculos.totalGastos)}</span>
                </div>
                {!!(preview?.caja.gastosResumen?.gastosSinMedio ?? calculos.gastosResumen.gastosSinMedio) && <p className="text-xs text-gray-500">Incluye gastos sin medio registrado, según la regla vigente.</p>}
                {!!(preview?.caja.gastosResumen?.gastosDigitales ?? calculos.gastosResumen.gastosDigitales) && <p className="text-xs text-gray-500">Gastos digitales {formatMontoConciliacion(preview?.caja.gastosResumen?.gastosDigitales ?? calculos.gastosResumen.gastosDigitales)}: no reducen el efectivo.</p>}
                <div className="flex justify-between py-1 font-medium"><span>Cobros netos de gastos</span><span>{formatMontoConciliacion(diferenciaCaja(authoritative.debeEntregar, preview?.caja.base ?? (embarque.baseDinero || 0)))}</span></div>
                <div className="flex justify-between py-1 text-blue-600">
                  <span>(+) Base para cambio</span>
                  <span className="font-medium">+ {formatMontoConciliacion(preview?.caja.base ?? (embarque.baseDinero || 0))}</span>
                </div>
                <div className="border-t pt-2 flex justify-between font-bold text-base">
                  <span>Total esperado (incluye base)</span>
                  <span>{formatMontoConciliacion(authoritative.debeEntregar)}</span>
                </div>
                <p className="text-xs text-gray-500" data-testid="cuadre-fuera-efectivo">
                  Fuera del efectivo: fiado nuevo {formatCurrency(calculos.totalFiado)} (no es dinero físico). Revisa arriba los pagos digitales.
                </p>
              </div>

              <div className="mt-4 p-3 bg-gray-50 rounded-lg">
                <label htmlFor="dinero-entregado" className="text-sm font-medium text-gray-700 block mb-2">💵 Dinero que ENTREGÓ el repartidor</label>
                <input
                  id="dinero-entregado" type="number" min={0} step="0.01"
                  value={efectivoAnotado ? dineroEntregado : ''}
                  onChange={(e) => { setEfectivoAnotado(e.target.value !== ''); setDineroEntregado(parseFloat(e.target.value) || 0) }}
                  className="w-full px-4 py-3 border-2 border-blue-300 rounded-lg text-lg font-bold text-center"
                  placeholder="$0"
                />
              </div>

              {mostrarResultadoCaja && (efectivoAnotado || authoritative.faltanteSobrante === 0) && (
                <div className={`mt-3 p-4 rounded-lg border-2 ${
                  authoritative.faltanteSobrante < 0
                    ? 'bg-red-50 border-red-300'
                    : authoritative.faltanteSobrante > 0
                    ? 'bg-green-50 border-green-300'
                    : 'bg-blue-50 border-blue-300'
                }`}>
                  <p className="text-lg font-bold text-center">
                    {authoritative.faltanteSobrante < 0
                      ? `${preview ? '⚠️ FALTANTE' : 'Faltante estimado'}: ${formatMontoConciliacion(Math.abs(authoritative.faltanteSobrante))}`
                      : authoritative.faltanteSobrante > 0
                      ? `${preview ? '✅ SOBRANTE' : 'Sobrante estimado'}: ${formatMontoConciliacion(Math.abs(authoritative.faltanteSobrante))}`
                      : (preview ? "✅ CUADRE PERFECTO" : "Sin diferencia en la estimación local")}
                  </p>
                  {authoritative.faltanteSobrante < 0 && (
                    <p className="text-xs text-red-600 text-center mt-1">
                      {authoritative.generaraDeuda
                        ? 'Se detectará una responsabilidad por faltante si no se justifica'
                        : justificacionFaltante.trim() ? 'Faltante justificado; no abre un caso de caja.' : 'Diferencia inferior a $1; no abre caso automático.'}
                    </p>
                  )}
                </div>
              )}

              {v2 && authoritative.faltanteSobrante >= UMBRAL_MINIMO_FALTANTE_CAJA && (
                <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4" data-testid="nota-sobrante">
                  <label className="block text-sm font-semibold text-amber-900" htmlFor="nota-sobrante-input">
                    Sobran {formatMontoConciliacion(Math.abs(authoritative.faltanteSobrante))} en caja: explica por qué
                  </label>
                  <textarea
                    id="nota-sobrante-input"
                    value={justificacionFaltante}
                    onChange={(e) => setJustificacionFaltante(e.target.value)}
                    placeholder="Ej: un cliente pagó un pedido de ayer que no estaba registrado"
                    className="mt-2 w-full rounded-lg border border-amber-300 px-3 py-2 text-sm"
                    rows={2}
                  />
                </div>
              )}

              {preview && preview.senales.length > 0 && (
                <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-4" data-testid="senales-cierre">
                  <p className="mb-2 text-sm font-semibold text-amber-900">
                    Para revisar <span className="font-normal text-amber-800">(avisos: no impiden cerrar)</span>
                  </p>
                  <ul className="space-y-1 text-sm text-amber-900">
                    {preview.senales.map((sn) => (
                      <li key={sn.codigo}>• {sn.mensaje}</li>
                    ))}
                  </ul>
                </div>
              )}

              {conteoEfectivo.valido && authoritative.faltanteEfectivo >= 1 && (
                <div className="mt-4 p-4 bg-amber-50 border border-amber-200 rounded-lg">
                  <div className="flex items-start gap-3">
                    <span className="text-xl shrink-0">⚠️</span>
                    <div className="flex-1">
                      <p className="text-sm font-semibold text-amber-900">
                        Faltante de {formatMontoConciliacion(authoritative.faltanteEfectivo)} — {authoritative.generaraDeuda ? "si el faltante se confirma sin justificar, queda un caso por revisar; no es una deuda automática." : "justificación anotada."}
                      </p>
                      <p className="text-xs text-amber-700 mt-1">
                        El cargo solo puede decidirse al resolver el caso con autorización.
                      </p>
                      <label className="block text-xs font-medium text-amber-800 mt-3 mb-1">
                        Justificación del faltante (opcional)
                      </label>
                      <textarea
                        value={justificacionFaltante}
                        onChange={(e) => setJustificacionFaltante(e.target.value)}
                        placeholder="Ej: pagó peaje de emergencia, billete roto, etc."
                        className="w-full px-3 py-2 border border-amber-300 rounded-lg text-sm"
                        rows={2}
                      />
                      {justificacionFaltante.trim() && (
                        <p className="text-xs text-green-700 mt-1">✅ Con esta justificación no se detectará la responsabilidad.</p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {casosVisibles.length > 0 && (
                <div className="mt-4 p-4 bg-amber-50 border border-amber-200 rounded-lg" data-testid="responsibility-cases-preview">
                  <p className="text-sm font-semibold text-amber-900 mb-2">
                    Casos que quedarán por revisar al cerrar:
                  </p>
                  <ul className="space-y-1 text-sm text-amber-800">
                    {casosVisibles.map((c) => (
                      <li key={c.id} className="flex justify-between">
                        <span>{c.tipo === 'FALTANTE_CAJA' ? 'Faltante de caja' : c.tipo}</span>
                        <span className="font-semibold">{formatMontoConciliacion(c.montoEstimado)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              </div>
            </div>

            {/* Resumen de ruta (no otro paso) */}
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
              <h2 className="text-lg font-semibold text-blue-900 mb-3">📋 Resumen Final</h2>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                <div>
                  <p className="text-gray-600">Productos</p>
                  <p className="text-lg font-bold text-blue-700">{calculos.totalCargado} cargados</p>
                  <p className="text-xs text-gray-500">{calculos.totalEntregadoUnidades} entregados</p>
                </div>
                <div>
                  <p className="text-gray-600">Pedidos</p>
                  <p className="text-lg font-bold text-blue-700">{embarque.pedidos.length}</p>
                  <p className="text-xs text-gray-500">{calculos.noEntregados} no entregados, {calculos.parciales} parciales</p>
                </div>
                <div>
                  <p className="text-gray-600">Ventas libres</p>
                  <p className="text-lg font-bold text-blue-700">{ventasLibres.filter(v => v.clienteId).length}</p>
                </div>
                <div>
                  <p className="text-gray-600">Comisión de esta ruta</p>
                  <p className="text-lg font-bold text-amber-700" aria-live="polite">{previewLoading ? 'Calculando…' : preview?.comisionDetalle ? preview.comisionDetalle.revisiones.length ? 'Por conciliar' : formatCurrency(preview.comisionDetalle.total) : 'Sin cálculo verificado'}</p>
                </div>
              </div>
              {!previewLoading && preview?.comisionDetalle && <ComisionRepartidorDetalle calculo={preview.comisionDetalle} />}
              <div className="mt-3 pt-3 border-t border-blue-200 text-xs text-blue-800 flex flex-wrap gap-x-4">
                <span>↩️ Devueltas: {calculos.totalDevueltas}</span>
                <span>🔄 Cambios: {calculos.totalCambios}</span>
                <span>💔 Filtradas: {calculos.totalRotas}</span>
                {authoritative.totalDiscrepancia > 0 && <span className="text-red-600 font-medium">⚠️ Discrepancia: {authoritative.totalDiscrepancia}</span>}
              </div>
            </div>

            {/* Observaciones */}
            <div className="bg-white rounded-lg shadow-sm border p-4">
              <h2 className="text-lg font-semibold mb-2">Observaciones</h2>
              <textarea
                value={obsGeneral}
                onChange={(e) => setObsGeneral(e.target.value)}
                className="w-full px-3 py-2 border rounded-lg text-sm"
                rows={2}
                placeholder="Notas sobre la ruta..."
              />
            </div>
          </div>
        )}

        {/* Wizard navigation (Fase 7) */}
        <div className={`flex flex-col gap-3 pb-4 bg-white border-t pt-3 ${estilosResponsive.actions}`} data-testid="cierre-wizard-actions">
          {pasoValidez[activeSection].motivos.length > 0 && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
              <p className="font-medium">Para continuar:</p>
              <ul className="list-disc pl-5 mt-1 space-y-0.5">
                {pasoValidez[activeSection].motivos.map((m, i) => <li key={i}>{m}</li>)}
              </ul>
            </div>
          )}
          {(pasoValidez[activeSection].advertencias ?? []).length > 0 && (
            <div
              data-testid="wizard-advertencia"
              className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800"
            >
              <ul className="list-disc pl-5 space-y-0.5">
                {(pasoValidez[activeSection].advertencias ?? []).map((m, i) => <li key={i}>{m}</li>)}
              </ul>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2 sm:flex sm:gap-3">
            <button
              onClick={() => router.push('/embarques')}
              className="flex-1 px-4 py-3 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition font-medium"
            >
              Cancelar
            </button>
            {activeSection > 0 && (
              <button
                onClick={() => irPaso(activeSection - 1)}
                className="flex-1 px-4 py-3 border rounded-lg hover:bg-gray-50 transition font-medium"
              >
                ← Volver
              </button>
            )}
            {activeSection < 3 ? (
              <button
                data-testid="siguiente-paso"
                onClick={() => irPaso(activeSection + 1)}
                disabled={!pasoValidez[activeSection].valido}
                className={`${activeSection > 0 ? 'col-span-2' : ''} min-w-0 min-h-11 px-3 py-3 sm:flex-1 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition font-medium disabled:opacity-50 disabled:cursor-not-allowed`}
              >
                Siguiente →
              </button>
            ) : (
              <button
                data-testid="confirmar-cierre"
                onClick={() => setConfirmKey(clavePreview)}
                disabled={submitting || !pasoValidez[3].valido}
                className="col-span-2 min-w-0 min-h-11 px-3 py-3 sm:flex-1 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition font-medium disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {submitting ? 'Cerrando...' : 'Confirmar Cierre'}
              </button>
            )}
          </div>
        </div>
      </div>

      {confirmKey === clavePreview && activeSection === 3 && pasoValidez[3].valido && (
        <ConfirmModal
          cuadres={cuadres}
          submitting={submitting}
          onClose={() => setConfirmKey(null)}
          onConfirm={handleCerrar}
          resumen={{
            totalCobrado: preview?.caja.pagosPorMetodo?.reduce((t,p)=>t+p.total,0) ?? calculos.totalRecibido,
            totalFiado: calculos?.totalFiado || 0,
            totalGastos: preview?.caja.gastos ?? calculos.totalGastos,
            noEntregados: calculos?.noEntregados || 0,
            parciales: calculos?.parciales || 0,
            faltante: authoritative.faltanteSobrante || 0,
            discrepancia: authoritative.totalDiscrepancia || 0,
            faltanteEfectivo: authoritative.faltanteEfectivo || 0,
            generaraDeuda: authoritative.generaraDeuda || false,
            nombreTrabajador: embarque?.trabajador?.nombre,
          }}
        />
      )}
    </div>
  )
}
