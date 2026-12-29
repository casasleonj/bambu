'use client'

import { useSession } from 'next-auth/react'
import { useState, useEffect, useCallback, useContext, useRef } from 'react'
import { syncWithServer, isOnline } from '@/lib/db/sync'
import { fetchResilient } from '@/lib/fetch-resilient'
import { offlineDb } from '@/lib/db/offline'
import { logger } from '@/lib/logger'
import { RealtimeContext } from '@/components/realtime-provider'
import { toast } from 'sonner'

const SYNC_INTERVAL_MS = 30000
const QUEUE_POLL_MS = 5000 // Poll queue size for UI counter (cheap read)

async function getQueueCounts(actorId?: string, soloPropios = false): Promise<[number, number]> {
  if (soloPropios) {
    if (!actorId) return [0, 0]
    const propio = (row: { ownerId?: string }) => row.ownerId === actorId
    return Promise.all([offlineDb.requestQueue.filter(propio).count(), offlineDb.failedItems.filter(propio).count()])
  }
  const [requestCount, syncCount, failedCount] = await Promise.all([
    offlineDb.requestQueue.count(), offlineDb.syncQueue.count(), offlineDb.failedItems.count(),
  ])
  return [requestCount + syncCount, failedCount]
}

function useRealtimeStatus(): {
  status: 'connecting' | 'open' | 'closed' | 'paused' | 'polling'
  disabled: boolean
} {
  const ctx = useContext(RealtimeContext)
  return { status: ctx?.status ?? 'closed', disabled: ctx?.disabled ?? false }
}

export function ConnectivityIndicator() {
  const usuario = useSession().data?.user
  const actorId = usuario?.id ?? undefined
  const soloPropios = !actorId || usuario?.role === 'REPARTIDOR'
  return <IndicadorSesion key={`${actorId ?? 'sin-sesion'}:${usuario?.role ?? ''}`} actorId={actorId} soloPropios={soloPropios} />
}

function IndicadorSesion({ actorId, soloPropios }: { actorId?: string; soloPropios: boolean }) {
  const vigente = useRef(true)
  useEffect(() => {
    vigente.current = true
    return () => { vigente.current = false }
  }, [])
  const [online, setOnline] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [mounted, setMounted] = useState(false)
  const [pendingCount, setPendingCount] = useState(0)
  const [failedCount, setFailedCount] = useState(0)
  const [authRetryRequired, setAuthRetryRequired] = useState(false)
  const { status: sseStatus, disabled: realtimeDisabled } = useRealtimeStatus()

  useEffect(() => {
    // Bandera de hidratación SSR-safe: no se puede derivar durante el
    // render (el primer render de cliente debe coincidir con el del
    // servidor). navigator.onLine tampoco existe en el servidor. Ver
    // convención ya establecida en use-shallow-search-params.ts.
    /* eslint-disable-next-line react-hooks/set-state-in-effect */
    setMounted(true)
    setOnline(isOnline())
  }, [])

  // FIX Fase 1 §5.2: pedir persistent storage al boot. Sin esto, el SO
  // puede borrar la cola offline (requestQueue en IndexedDB) cuando hay
  // presión de almacenamiento. navigator.storage.persist() pide al browser
  // que marque el origin como persistente — el usuario puede negarlo, en
  // cuyo caso seguimos funcionando en best-effort como antes.
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) return
    let cancelled = false
    void navigator.storage.persisted().then(async (alreadyGranted) => {
      if (alreadyGranted || cancelled) return
      const granted = await navigator.storage.persist()
      logger.info(
        { granted, persisted: await navigator.storage.persisted() },
        'storage.persist() request',
      )
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!mounted) return
    const handle = () => setOnline(isOnline())
    window.addEventListener('online', handle)
    window.addEventListener('offline', handle)
    return () => {
      window.removeEventListener('online', handle)
      window.removeEventListener('offline', handle)
    }
  }, [mounted])

  const doSync = useCallback(async (retryAuthBlocked = false) => {
    if (!mounted || !actorId || !isOnline() || syncing) return
    setSyncing(true)
    try {
      const result = await syncWithServer(actorId, retryAuthBlocked, soloPropios)
      if (!vigente.current) return
      if (result.authRetryRequired && !authRetryRequired) {
        toast.error('La sincronización necesita un reintento. Tus cambios siguen pendientes; toca el indicador de conexión.')
      }
      setAuthRetryRequired(Boolean(result.authRetryRequired))
      logger.info({ ...result }, 'Sync result')
      // FIX: antes solo avisaba en sync manual y una única vez por sesión
      // (sessionStorage guard). Un rechazo permanente (ej. límite de fiado
      // excedido en un pedido) durante el poll automático de 30s o al
      // reconectar quedaba completamente silencioso — el usuario nunca se
      // enteraba de que algo se perdió. `failedPermanently` ya cuenta solo
      // los items recién movidos a DLQ EN ESTA corrida (no el acumulado),
      // así que avisar siempre que sea > 0 no genera toasts repetidos por
      // los mismos items.
      if (result.failedPermanently > 0) {
        toast.error(`Hay ${result.failedPermanently} cambio(s) que no se pudieron sincronizar. Revisá los detalles en la lista.`)
      }
    } finally {
      if (vigente.current) {
        setSyncing(false)
        // Update counters after sync
        const [count, failed] = await getQueueCounts(actorId, soloPropios)
        if (vigente.current) { setPendingCount(count); setFailedCount(failed) }
      }
    }
  }, [mounted, syncing, actorId, authRetryRequired, soloPropios])

  // Skip polling when in Playwright test mode (avoids networkidle timeout)
  const isPlaywright = typeof window !== 'undefined' && (window as unknown as { __PLAYWRIGHT_TEST__?: boolean }).__PLAYWRIGHT_TEST__

  // Poll queue sizes for the UI counter (one read on mount, then interval)
  useEffect(() => {
    if (!mounted) return
    const updateCount = async () => {
      try {
        const [count, failed] = await getQueueCounts(actorId, soloPropios)
        if (vigente.current) { setPendingCount(count); setFailedCount(failed) }
      } catch (e) {
        logger.error({ err: e instanceof Error ? e.message : 'Unknown' }, 'Failed to count offline queues')
      }
    }
    void updateCount()
    if (isPlaywright) return // skip polling in tests
    const id = setInterval(updateCount, QUEUE_POLL_MS)
    return () => clearInterval(id)
  }, [mounted, isPlaywright, actorId, soloPropios])

  useEffect(() => {
    if (!mounted || isPlaywright) return
    const id = setInterval(() => { void doSync() }, SYNC_INTERVAL_MS)
    return () => clearInterval(id)
  }, [mounted, doSync, isPlaywright])

  useEffect(() => {
    // Patrón de evento derivado (reaccionar a la transición offline→online
    // para disparar un sync) — no es derivable durante el render porque
    // dispara side effects de red, ver
    // https://react.dev/learn/you-might-not-need-an-effect
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (mounted && online && !isPlaywright) doSync()
  }, [online, isPlaywright]) // eslint-disable-line react-hooks/exhaustive-deps

  // Expose test helpers on window when running under Playwright.
  // Permite a los E2E tests inspeccionar y manipular la cola offline
  // sin tener que reproducir el comportamiento del usuario por la UI.
  useEffect(() => {
    if (!isPlaywright || typeof window === 'undefined') return
    ;(window as unknown as {
      __bambu: {
        fetchResilient: typeof fetchResilient
        syncWithServer: typeof syncWithServer
        getRequestQueue: () => Promise<unknown[]>
        getSyncQueue: () => Promise<unknown[]>
        clearQueues: () => Promise<void>
      }
    }).__bambu = {
      fetchResilient,
      syncWithServer,
      getRequestQueue: () => offlineDb.requestQueue.toArray(),
      getSyncQueue: () => offlineDb.syncQueue.toArray(),
      clearQueues: async () => {
        await offlineDb.requestQueue.clear()
        await offlineDb.syncQueue.clear()
      },
    }
  }, [isPlaywright])

  if (!mounted) {
    return (
      <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/10">
        <span className="w-2 h-2 rounded-full bg-white/30 animate-pulse" />
        <span className="text-xs font-medium text-white/50">...</span>
      </div>
    )
  }

  // Combine network state with realtime transport state for a single,
  // non-technical indicator.
  const isPolling = sseStatus === 'polling'
  const isConnecting = sseStatus === 'connecting'
  const isOpen = sseStatus === 'open'

  let bg: string
  let dot: string
  let text: string
  let label: string
  let tooltip: string

  if (!online) {
    bg = 'bg-red-500/20'
    dot = 'bg-red-400 shadow-red-400/60'
    text = 'text-red-100'
    label = 'Offline'
    tooltip = 'No hay internet. Tus cambios se guardan en el celular y se enviarán cuando vuelva la señal.'
  } else if (realtimeDisabled) {
    // El kill-switch env NEXT_PUBLIC_REALTIME_ENABLED=false apagó el SSE
    // intencionalmente (deploy de emergencia para frenar costos Vercel).
    // Esto NO significa "sin internet" ni "conexión rota": la app sigue
    // funcionando, solo no recibe avisos en vivo entre pestañas.
    // Etiqueta neutra, no alarmante, sin parpadeo.
    bg = 'bg-gray-500/20'
    dot = 'bg-gray-400'
    text = 'text-gray-100'
    label = 'Tiempo real en pausa'
    tooltip = 'Las actualizaciones en vivo están pausadas por el administrador. La app funciona normalmente, solo no recibís avisos automáticos entre pestañas.'
  } else if (isOpen) {
    bg = 'bg-emerald-500/20'
    dot = 'bg-emerald-400 shadow-emerald-400/60'
    text = 'text-emerald-100'
    label = syncing ? 'Sync' : 'Online'
    tooltip = 'Todo está actualizado en tiempo real.'
  } else if (isPolling) {
    bg = 'bg-amber-500/20'
    dot = 'bg-amber-400 shadow-amber-400/60 animate-pulse'
    text = 'text-amber-100'
    label = syncing ? 'Sync' : 'Sync'
    tooltip = 'La red está lenta. La app está chequeando cambios cada pocos segundos.'
  } else if (isConnecting) {
    // Network is online but SSE handshake is still in progress.
    bg = 'bg-amber-500/20'
    dot = 'bg-amber-400 shadow-amber-400/60 animate-pulse'
    text = 'text-amber-100'
    label = 'Conectando'
    tooltip = 'Hay internet, pero el canal en vivo aún no se estableció. La app seguirá intentando.'
  } else {
    // Network is online but SSE is closed or paused (e.g. background tab).
    // Do NOT show "Offline" — that confuses users who do have internet.
    bg = 'bg-amber-500/20'
    dot = 'bg-amber-400 shadow-amber-400/60 animate-pulse'
    text = 'text-amber-100'
    label = 'Conectando'
    tooltip = 'Hay internet, pero el canal en vivo aún no se estableció. La app seguirá intentando.'
  }

  if (authRetryRequired && online && !syncing && pendingCount > 0) {
    label = 'Reintentar'
    tooltip = 'La sincronización recibió un rechazo de autenticación repetido. Tus cambios siguen pendientes; toca para reintentar.'
  }
  const showPending = pendingCount > 0
  const canSync = online && !syncing && pendingCount > 0

  const handleClick = () => {
    if (canSync) void doSync(true)
  }

  // El botón es hover/clickeable SIEMPRE (aunque no haya syncing pendiente)
  // para que el usuario може explorar el tooltip y entender el estado.
  // Solo `disabled` cuando syncing=true (evita doble-click).
  const buttonDisabled = syncing

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={buttonDisabled}
      title={tooltip}
      aria-label={
        canSync
          ? `Sincronizar ${pendingCount} cambio${pendingCount === 1 ? '' : 's'} pendiente${pendingCount === 1 ? '' : 's'}`
          : `Estado de conexión: ${label}${showPending ? `. ${pendingCount} cambios pendientes.` : ''}`
      }
      data-testid="connectivity-indicator"
      data-pending-count={pendingCount}
      // FIX mobile UX: label oculto en <sm, touch target >=44px.
      className={`flex items-center gap-1.5 px-2 sm:px-2.5 py-2.5 min-h-[44px] rounded-full ${bg} transition-colors duration-300 flex-shrink-0 ${
        canSync ? 'cursor-pointer hover:brightness-110 active:scale-95' : 'cursor-pointer'
      }`}
    >
      <span className={`w-2 h-2 rounded-full ${dot} shadow-[0_0_6px_currentColor] transition-colors duration-300`} />
      <span className={`text-xs font-semibold tracking-wide ${text} transition-colors duration-300 hidden sm:inline`}>
        {label}
      </span>
      {showPending && (
        <span
          data-testid="pending-sync-counter"
          className="ml-0.5 px-1.5 py-0.5 text-[9px] sm:text-[10px] font-bold rounded-full bg-amber-400 text-amber-950 leading-none"
          title={`${pendingCount} cambio${pendingCount === 1 ? '' : 's'} pendiente${pendingCount === 1 ? '' : 's'} de sincronizar`}
        >
          {pendingCount}
        </span>
      )}
      {failedCount > 0 && (
        <span
          data-testid="failed-sync-counter"
          className="ml-0.5 w-2 h-2 rounded-full bg-red-500 animate-pulse"
          title={`${failedCount} cambio${failedCount === 1 ? '' : 's'} fallido${failedCount === 1 ? '' : 's'} de sincronizar`}
        />
      )}
      {syncing && (
        <svg className="w-3 h-3 animate-spin text-white/60" viewBox="0 0 24 24" fill="none">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
        </svg>
      )}
    </button>
  )
}
