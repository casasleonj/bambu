'use client'

import Link from 'next/link'
import { useSession } from 'next-auth/react'
import { useCierresPorRevisar, leerBorradorCierre } from '../[id]/cerrar/cerrar-client/borrador-cierre'

import { useState, useEffect, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { useConfirm } from '@/components/confirm-modal'
import { ErrorState } from '@/components/error-state'
import { SkeletonPage } from '@/components/skeleton'
import { Tooltip, InfoBanner } from '@/components/tooltip'
import { DateRangeFilter } from '@/components/date-range-filter'
import { Modal } from '@/components/modal'
import type { Embarque, Trabajador, Ruta } from './types'
import { CommandCenter } from './command-center'
import { NuevoEmbarqueWizard } from './nuevo-embarque'
import { StatsTab } from './stats-tab'
import { BotellonesEnPlantaCard } from './botellones-en-planta-card'
import { usePollingRefetch } from '@/hooks/use-polling-refetch'
import { useRepartidoresYRutas } from '@/hooks/use-repartidores-y-rutas'
import { useRealtimeListener } from '@/hooks/use-realtime-listener'
import { useShallowSearchParams } from '@/hooks/use-shallow-search-params'
import { getFechaOffset, getTodayString } from '@/lib/dates'

interface InitialData {
  embarques: Embarque[]
  total?: number
  repartidoresRango?: Array<{ id: string; nombre: string }>
  trabajadores: Trabajador[]
  rutas: Ruta[]
  stockEstimado: { agua: number; hielo: number; botellon: number } | null
  stockBajo: boolean
}

interface EmbarquesClientProps {
  initialData?: InitialData
  isAdmin?: boolean
  /** #353: la oficina (ADMIN y ASISTENTE) ve los botellones de clientes que siguen en la planta. */
  verBotellonesEnPlanta?: boolean
  /** #444: ADMIN o ASISTENTE ven el acceso a «Casos por revisar». */
  puedeRevisarCasos?: boolean
}

export default function EmbarquesClient({ initialData, isAdmin = false, verBotellonesEnPlanta = false, puedeRevisarCasos = false }: EmbarquesClientProps) {
  const actorId = useSession().data?.user?.id ?? undefined
  const cierresRevisables = useCierresPorRevisar(puedeRevisarCasos ? actorId : undefined)
  const [embarques, setEmbarques] = useState<Embarque[]>(initialData?.embarques || [])
  const [total, setTotal] = useState(initialData?.total ?? initialData?.embarques.length ?? 0)
  const [repartidoresRango, setRepartidoresRango] = useState(initialData?.repartidoresRango ?? [])
  const [repartidorId, setRepartidorId] = useState('')
  const [pagina, setPagina] = useState(1)
  const [claveLeida, setClaveLeida] = useState<string | null>(initialData ? JSON.stringify([null,null,'',1]) : null)
  const [rangoLeido, setRangoLeido] = useState<string | null>(initialData ? JSON.stringify([null,null]) : null)
  const [refrescando, setRefrescando] = useState(false)
  const secuenciaFetch = useRef(0)
  const router = useRouter()
  const shallowParams = useShallowSearchParams()

  // Deep link: la notificación push de cierre apunta a
  // /embarques?openEmbarque={id}. Navegamos al detalle con replace para no
  // dejar el param en el historial (evita re-abrir al volver atrás).
  const openEmbarqueParam = shallowParams.get('openEmbarque')
  useEffect(() => {
    if (!openEmbarqueParam) return
    router.replace(`/embarques/${openEmbarqueParam}`)
  }, [openEmbarqueParam, router])

  const { trabajadores, rutas } = useRepartidoresYRutas(
    initialData ? { trabajadores: initialData.trabajadores, rutas: initialData.rutas } : undefined
  )
  const [loading, setLoading] = useState(!initialData)
  const [showWizard, setShowWizard] = useState(false)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [dateRange, setDateRange] = useState<{ desde: string | null; hasta: string | null }>(() => ({ desde: shallowParams.get('desde') || null, hasta: shallowParams.get('hasta') || null }))
  const rangoElegido = useRef(dateRange)
  const claveRango = JSON.stringify([dateRange.desde,dateRange.hasta])
  const claveConsulta = JSON.stringify([dateRange.desde,dateRange.hasta,repartidorId,pagina])
  const claveSolicitada = useRef(claveConsulta)
  const [activeTab, setActiveTab] = useState<'embarques' | 'stats'>('embarques')
  const [stockEstimado, setStockEstimado] = useState<{ agua: number; hielo: number; botellon: number } | null>(initialData?.stockEstimado || null)
  const [showStockModal, setShowStockModal] = useState(false)
  const [estimadoAgua, setEstimadoAgua] = useState("")
  const [estimadoHielo, setEstimadoHielo] = useState("")
  const [estimadoBotellon, setEstimadoBotellon] = useState("")
  const [guardandoEstimado, setGuardandoEstimado] = useState(false)
  const [bannerDismissed, setBannerDismissed] = useState(false)
  const [stockBajo, setStockBajo] = useState(initialData?.stockBajo || false)
  const { confirm, modal } = useConfirm()
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isFirstRun = useRef(true)

  const fetchData = useCallback(async () => {
    if (claveSolicitada.current !== claveConsulta) return
    const secuencia = ++secuenciaFetch.current
    setRefrescando(true)
    setFetchError(null)
    try {
      const params = new URLSearchParams({ resumenFisico: 'true', pagina: String(pagina) })
      if (dateRange.desde) params.set('desde', dateRange.desde)
      if (dateRange.hasta) params.set('hasta', dateRange.hasta)
      if (repartidorId) params.set('trabajadorId', repartidorId)
      const showStock = !dateRange.desde && !dateRange.hasta
      if (showStock) params.set('incluirStock', 'true')
      const [embarquesJson, stockJson] = await Promise.all([
        fetch(`/api/embarques?${params.toString()}`, { credentials: 'include' }).then(r => {
          if (!r.ok) throw new Error('Error cargando embarques')
          return r.json()
        }),
        fetch('/api/stock-estimado', { credentials: 'include' }).then(r => r.json()).catch(() => null),
      ])
      if (secuencia !== secuenciaFetch.current) return
      if (!embarquesJson.success || !Array.isArray(embarquesJson.embarques) ||
          !Number.isSafeInteger(embarquesJson.total) || !Array.isArray(embarquesJson.repartidoresRango)) {
        throw new Error('Respuesta de embarques incompleta')
      }
      const ultimaPagina = Math.max(1, Math.ceil(embarquesJson.total / 100))
      if (pagina > ultimaPagina) {
        claveSolicitada.current = JSON.stringify([dateRange.desde,dateRange.hasta,repartidorId,ultimaPagina])
        setPagina(ultimaPagina); return
      }
      if (repartidorId && !embarquesJson.repartidoresRango.some((r: { id: string }) => r.id === repartidorId)) {
        claveSolicitada.current = JSON.stringify([dateRange.desde,dateRange.hasta,'',1])
        setRepartidorId(''); setPagina(1); return
      }
      setEmbarques(embarquesJson.embarques)
      setTotal(embarquesJson.total)
      setRepartidoresRango(embarquesJson.repartidoresRango)
      setClaveLeida(claveConsulta)
      setRangoLeido(claveRango)
      if (embarquesJson.stock) {
        const totalStock = (embarquesJson.stock.PACA_AGUA || 0) + (embarquesJson.stock.PACA_HIELO || 0)
        setStockBajo(totalStock < 50)
      }
      if (stockJson?.data?.estimado) {
        setStockEstimado(stockJson.data.estimado)
        setBannerDismissed(false)
      }
    } catch {
      if (secuencia === secuenciaFetch.current) setFetchError('No se pudieron cargar los embarques')
    } finally {
      if (secuencia === secuenciaFetch.current) { setLoading(false); setRefrescando(false) }
    }
  }, [dateRange, repartidorId, pagina, claveConsulta, claveRango])

  useEffect(() => {
    if (isFirstRun.current) {
      isFirstRun.current = false
      if (initialData && claveSolicitada.current === JSON.stringify([null,null,'',1])) return
    }
    void fetchData()
  }, [fetchData, initialData])

  // Polling: refresh embarques every 60s.
  usePollingRefetch(fetchData, 60_000)

  // Wire-up de realtime (aditivo sobre el polling de 60s, que queda intacto
  // como fallback para cuando SSE está apagado: 2G, circuit breaker, tab
  // oculta, offline). Mismo patrón que clientes-client/pedidos-client.
  // La tarjeta también depende de pedidos, pagos y gastos que pueden
  // cambiar desde oficina sin mutar el embarque. El hook agrupa eventos
  // en 500 ms; no filtramos por la muestra truncada de 50 pedidos.
  useRealtimeListener(['embarque.*', 'pedido.*', 'pago.*', 'gasto.*'], () => {
    fetchData()
  })

  // ADR-PLANIFICADOR-003 §3: la distribución del día se planifica en /rutas
  // (el plan propone los grupos y al confirmar crea los embarques).
  const handleAutoGenerate = () => router.push('/rutas')

  const handleDateChange = useCallback((desde: string | null, hasta: string | null) => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      if (rangoElegido.current.desde === desde && rangoElegido.current.hasta === hasta) return
      rangoElegido.current = { desde, hasta }
      claveSolicitada.current = JSON.stringify([desde,hasta,'',1])
      ++secuenciaFetch.current
      setRepartidorId(''); setPagina(1)
      setDateRange({ desde, hasta })
    }, 300)
  }, [])

  // Sin esto, un día sin embarques nuevos deja la pantalla vacía sin ninguna
  // pista de que hay historial: el backend cae a "solo hoy" cuando no se manda
  // desde/hasta/all (src/app/api/embarques/route.ts), y a diferencia de
  // /pedidos acá no hay un preset "Todos" que amplíe la fecha. Reutiliza
  // dateRange (mismo filtro ya soportado, sin costo extra de query) en vez de
  // pedir all=true, que en este endpoint no tiene límite de resultados.
  const handleVerUltimosDias = useCallback((dias: number) => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    ++secuenciaFetch.current
    setRepartidorId(''); setPagina(1)
    const rango = { desde: getFechaOffset(-dias), hasta: getTodayString() }
    rangoElegido.current = rango
    claveSolicitada.current = JSON.stringify([rango.desde,rango.hasta,'',1])
    setDateRange(rango)
  }, [])

  const openStockModal = () => {
    setEstimadoAgua(stockEstimado?.agua ? String(stockEstimado.agua) : "")
    setEstimadoHielo(stockEstimado?.hielo ? String(stockEstimado.hielo) : "")
    setEstimadoBotellon(stockEstimado?.botellon ? String(stockEstimado.botellon) : "")
    setShowStockModal(true)
  }

  const handleSaveStock = async () => {
    setGuardandoEstimado(true)
    try {
      const res = await fetch('/api/stock-estimado', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          agua: Number(estimadoAgua) || 0,
          hielo: Number(estimadoHielo) || 0,
          botellon: Number(estimadoBotellon) || 0,
        }),
      })
      const data = await res.json()
      if (data.success) {
        setStockEstimado({
          agua: Number(estimadoAgua) || 0,
          hielo: Number(estimadoHielo) || 0,
          botellon: Number(estimadoBotellon) || 0,
        })
        setBannerDismissed(false)
        setShowStockModal(false)
        toast.success('Stock estimado actualizado')
      } else {
        toast.error(data.error?.message || 'Error guardando stock estimado')
      }
    } catch {
      toast.error('Error guardando stock estimado')
    } finally {
      setGuardandoEstimado(false)
    }
  }

  const handleDeleteStock = async () => {
    const ok = await confirm({
      title: 'Eliminar stock estimado',
      message: '¿Eliminar el stock estimado? Esto puede afectar la creación de embarques.',
      variant: 'warning',
      confirmLabel: 'Eliminar',
      cancelLabel: 'Cancelar',
    })
    if (!ok) return
    try {
      const res = await fetch('/api/stock-estimado', { method: 'DELETE', credentials: 'include' })
      const data = await res.json()
      if (data.success) {
        setStockEstimado(null)
        toast.success('Stock estimado eliminado')
      } else {
        toast.error(data.error?.message || 'Error eliminando stock estimado')
      }
    } catch {
      toast.error('Error eliminando stock estimado')
    }
  }

  if (fetchError && claveLeida === null) {
    return (
      <ErrorState
        title="No se pudieron cargar los embarques"
        message={fetchError}
        errorCode="FETCH_EMBARQUES_ERROR"
        onRetry={() => { setLoading(true); fetchData(); }}
      />
    )
  }

  if (loading) {
    return <SkeletonPage hasStats={false} hasFilters cardCount={3} />
  }

  return (
    <div>
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-6">
        <h1 className="text-2xl font-bold text-gray-800">Embarques del Día</h1>
        <div className="flex flex-wrap gap-2">
          {puedeRevisarCasos && (
            <Link href="/embarques/revisar" className="px-3 py-2 min-h-[40px] md:min-h-0 rounded-lg bg-gray-100 text-gray-700 hover:bg-gray-200 text-sm font-medium flex items-center">
              Casos por revisar
            </Link>
          )}
          {isAdmin && (
            <Tooltip content="Ajustar stock temporal para embarques de hoy" title="Stock Estimado" position="bottom">
              <button
                onClick={openStockModal}
                className={`px-3 py-2 min-h-[40px] md:min-h-0 rounded-lg transition flex items-center gap-1.5 ${
                  stockEstimado
                    ? 'bg-amber-100 text-amber-700 hover:bg-amber-200 border border-amber-300'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                <span className="text-sm">📋</span>
                <span className="text-sm font-medium hidden sm:inline">
                  {stockEstimado ? `Stock: ${stockEstimado.agua}/${stockEstimado.hielo}/${stockEstimado.botellon || 0}` : 'Stock Estimado'}
                </span>
              </button>
            </Tooltip>
          )}
          <Tooltip content="Planificá la distribución del día: el sistema propone los grupos y al confirmar crea los embarques" title="Planificar día" position="bottom">
            <button
              onClick={handleAutoGenerate}
              className="px-4 py-2 min-h-[40px] md:min-h-0 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition"
            >
              Planificar día
            </button>
          </Tooltip>
          <Tooltip content="Crea un embarque manual seleccionando repartidor y ruta" title="Nuevo Embarque" position="bottom">
            <button
              onClick={() => setShowWizard(true)}
              className="px-4 py-2 min-h-[40px] md:min-h-0 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition"
            >
              + Nuevo Embarque
            </button>
          </Tooltip>
        </div>
      </div>

      <div className="bg-white p-4 rounded-xl shadow mb-4">
        <div className="flex items-center gap-2 flex-wrap">
          <DateRangeFilter onDateChange={handleDateChange} />
          <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
            Repartidor
            <select aria-label="Filtrar por repartidor" value={repartidorId} disabled={rangoLeido !== claveRango}
              onChange={e => { claveSolicitada.current = JSON.stringify([dateRange.desde,dateRange.hasta,e.target.value,1]); ++secuenciaFetch.current; setRepartidorId(e.target.value); setPagina(1) }}
              className="min-h-10 rounded-lg border bg-white px-2 py-1 text-sm disabled:opacity-50">
              <option value="">Todos</option>
              {rangoLeido === claveRango && repartidoresRango.map(r => <option key={r.id} value={r.id}>{r.nombre}</option>)}
            </select>
          </label>
          {!dateRange.desde && !dateRange.hasta && (
            <>
              {/* FIX UX: sin un rango explícito, la vista muestra "hoy" por
                  default — pero nada en pantalla lo decía, así que un embarque
                  de ayer parecía "perdido". Hace explícito el rango implícito. */}
              <span
                data-testid="mostrando-hoy-badge"
                className="text-sm text-gray-500 font-medium px-2 py-1 bg-gray-100 rounded-full"
              >
                Mostrando: Hoy
              </span>
              <button
                data-testid="ver-ultimos-30-dias"
                onClick={() => handleVerUltimosDias(30)}
                className="text-sm text-blue-600 hover:text-blue-800 font-medium px-2 py-1"
              >
                Ver últimos 30 días
              </button>
            </>
          )}
        </div>
      </div>

      {/* Tabs: Embarques / Estadísticas */}
      <div className="flex border-b border-gray-200 mb-4">
        <button
          onClick={() => setActiveTab('embarques')}
          className={`px-5 py-2.5 min-h-[40px] md:min-h-0 text-sm font-medium border-b-2 transition ${
            activeTab === 'embarques'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
          }`}
        >
          📦 Embarques
        </button>
        <button
          onClick={() => setActiveTab('stats')}
          className={`px-5 py-2.5 min-h-[40px] md:min-h-0 text-sm font-medium border-b-2 transition ${
            activeTab === 'stats'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
          }`}
        >
          📊 Estadísticas
        </button>
      </div>

      {activeTab === 'embarques' ? (
      <>
      {/* Stock estimado banner — only shows if already set or stock is low */}
      {!bannerDismissed && (stockEstimado || stockBajo) && (stockEstimado ? (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 mb-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-lg">📋</span>
              <div>
                <p className="text-sm font-semibold text-amber-800">Stock estimado activo</p>
                <p className="text-xs text-amber-700">
                  Agua: {stockEstimado.agua} pacas · Hielo: {stockEstimado.hielo} pacas · Botellón: {stockEstimado.botellon || 0}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3">
              {isAdmin && (
                <>
                  <button
                    onClick={() => { setEstimadoAgua(String(stockEstimado.agua)); setEstimadoHielo(String(stockEstimado.hielo)); setEstimadoBotellon(stockEstimado.botellon ? String(stockEstimado.botellon) : ""); setShowStockModal(true) }}
                    className="text-xs text-amber-600 hover:text-amber-800 font-medium"
                  >
                    Editar
                  </button>
                  <button
                    onClick={handleDeleteStock}
                    className="text-xs text-red-600 hover:text-red-800 font-medium"
                  >
                    Eliminar
                  </button>
                </>
              )}
              <button
                onClick={() => setBannerDismissed(true)}
                className="text-gray-400 hover:text-gray-600"
              >
                ✕
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 mb-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-lg">⚠️</span>
              <div>
                <p className="text-sm font-semibold text-amber-800">Stock registrado bajo</p>
                <p className="text-xs text-amber-700">¿Cuántas pacas hay físicamente en zona de embarque?</p>
              </div>
            </div>
            <button
              onClick={() => setBannerDismissed(true)}
              className="text-gray-400 hover:text-gray-600"
            >
              ✕
            </button>
          </div>
          {isAdmin && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3 items-end">
              <div>
                <label className="text-xs text-amber-700">Pacas Agua</label>
                <input
                  type="number"
                  min={0}
                  value={estimadoAgua}
                  onChange={(e) => setEstimadoAgua(e.target.value)}
                  placeholder="0"
                  className="w-full px-2 py-1 border border-amber-300 rounded text-sm"
                />
              </div>
              <div>
                <label className="text-xs text-amber-700">Pacas Hielo</label>
                <input
                  type="number"
                  min={0}
                  value={estimadoHielo}
                  onChange={(e) => setEstimadoHielo(e.target.value)}
                  placeholder="0"
                  className="w-full px-2 py-1 border border-amber-300 rounded text-sm"
                />
              </div>
              <div>
                <label className="text-xs text-amber-700">Botellones</label>
                <input
                  type="number"
                  min={0}
                  value={estimadoBotellon}
                  onChange={(e) => setEstimadoBotellon(e.target.value)}
                  placeholder="0"
                  className="w-full px-2 py-1 border border-amber-300 rounded text-sm"
                />
              </div>
              <button
                onClick={handleSaveStock}
                disabled={guardandoEstimado}
                className="px-3 py-1 bg-amber-600 text-white rounded text-sm hover:bg-amber-700 disabled:opacity-50"
              >
                Guardar
              </button>
            </div>
          )}
        </div>
      ))}

      <InfoBanner type="info" className="mb-4">
        <p><strong>Capacidad máxima:</strong> el límite de unidades se ajusta en Configuración. Los colores indican el nivel de carga según la capacidad de peso:</p>
        <div className="flex flex-wrap gap-3 mt-2">
          <span className="text-xs">🟢 ≤75% Ideal</span>
          <span className="text-xs">🟡 75-87% Pesado</span>
          <span className="text-xs">🔴 87-100% Máximo</span>
          <span className="text-xs">⛔ {'>'}100% Excedido</span>
        </div>
      </InfoBanner>

      {verBotellonesEnPlanta && <BotellonesEnPlantaCard />}

      {cierresRevisables.length>0 && <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 mb-3 text-sm" data-testid="cierres-por-revisar">
        <p className="font-semibold">Cierres por revisar en este dispositivo</p>
        {cierresRevisables.map(item=><Link key={item.id} className="block min-h-11 py-2 underline" href={item.url.replace(/^\/api/,'')}>Revisar cierre{leerBorradorCierre(item)?.numero ? ` del embarque #${leerBorradorCierre(item)?.numero}` : ''}</Link>)}
      </div>}
      {fetchError && <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
        {claveLeida === claveConsulta ? 'No se pudo actualizar · última lectura' : fetchError}
        <button className="font-medium underline" onClick={() => void fetchData()}>Reintentar</button>
      </div>}
      {claveLeida === claveConsulta ? <>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm text-gray-600" aria-live="polite">
          <span>{total === 0 ? '0 embarques' : `Mostrando ${(pagina - 1) * 100 + 1}–${(pagina - 1) * 100 + embarques.length} de ${total} embarques`}</span>
          {refrescando && <span>Actualizando…</span>}
        </div>
        {total > 100 && <p className="text-xs font-medium text-gray-500 mb-2">Indicadores de esta página</p>}
        <CommandCenter embarques={embarques} onNuevo={() => setShowWizard(true)} />
        {total > 100 && <nav aria-label="Páginas de embarques" className="my-4 flex items-center justify-center gap-3 text-sm">
          <button disabled={pagina === 1} onClick={() => { claveSolicitada.current = JSON.stringify([dateRange.desde,dateRange.hasta,repartidorId,pagina - 1]); ++secuenciaFetch.current; setPagina(pagina - 1) }} className="rounded-lg border px-3 py-2 disabled:opacity-40">Anterior</button>
          <span>Página {pagina} de {Math.ceil(total / 100)}</span>
          <button disabled={pagina * 100 >= total} onClick={() => { claveSolicitada.current = JSON.stringify([dateRange.desde,dateRange.hasta,repartidorId,pagina + 1]); ++secuenciaFetch.current; setPagina(pagina + 1) }} className="rounded-lg border px-3 py-2 disabled:opacity-40">Siguiente</button>
        </nav>}
      </> : !fetchError && <p role="status" className="rounded-lg bg-white p-4 text-sm text-gray-600">Cargando embarques del filtro seleccionado…</p>}
      </>
      ) : (
        <StatsTab dateRange={dateRange} />
      )}

      <NuevoEmbarqueWizard
        open={showWizard}
        onClose={() => setShowWizard(false)}
        onCreated={fetchData}
        trabajadores={trabajadores}
        rutas={rutas}
      />

      {/* Stock Estimado Modal */}
      {isAdmin && (
        <Modal open={showStockModal} onClose={() => setShowStockModal(false)} className="bg-white rounded-xl p-6 w-full max-w-md">
          <h2 className="text-xl font-bold mb-4">📋 Stock Estimado</h2>
          <p className="text-sm text-gray-600 mb-4">
            {stockEstimado
              ? 'Edita el stock temporal para hoy. Este valor se usa como respaldo si el stock real es bajo.'
              : 'Crea un stock temporal para hoy. Se usa como respaldo si el stock registrado es bajo.'}
          </p>
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Pacas de Agua</label>
              <input
                type="number"
                min={0}
                value={estimadoAgua}
                onChange={(e) => setEstimadoAgua(e.target.value)}
                placeholder="0"
                className="w-full px-3 py-2 border rounded-lg"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Pacas de Hielo</label>
              <input
                type="number"
                min={0}
                value={estimadoHielo}
                onChange={(e) => setEstimadoHielo(e.target.value)}
                placeholder="0"
                className="w-full px-3 py-2 border rounded-lg"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Botellones</label>
              <input
                type="number"
                min={0}
                value={estimadoBotellon}
                onChange={(e) => setEstimadoBotellon(e.target.value)}
                placeholder="0"
                className="w-full px-3 py-2 border rounded-lg"
              />
            </div>
          </div>
          <div className="flex gap-3 mt-6">
            <button onClick={() => setShowStockModal(false)} className="flex-1 px-4 py-2 border rounded-lg hover:bg-gray-50">Cancelar</button>
            {stockEstimado && (
              <button
                onClick={() => { handleDeleteStock(); setShowStockModal(false) }}
                className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700"
              >
                Eliminar
              </button>
            )}
            <button
              onClick={handleSaveStock}
              disabled={guardandoEstimado}
              className="flex-1 px-4 py-2 bg-amber-600 text-white rounded-lg hover:bg-amber-700 disabled:opacity-50"
            >
              {guardandoEstimado ? 'Guardando...' : (stockEstimado ? 'Actualizar' : 'Crear')}
            </button>
          </div>
        </Modal>
      )}

      {modal}
    </div>
  )
}
