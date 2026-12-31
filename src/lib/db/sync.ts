import { offlineDb } from './offline'
import { logger } from '@/lib/logger'
import { AUTH_EXPIRED_EVENT } from '@/lib/auth-events'
import { resolverComandoRuta,marcarRevisionComandoRuta } from './comando-ruta'

export const SYNC_ITEM_DONE_EVENT = 'bambu:sync-item-done'

export type SyncItemDoneStatus = 'synced' | 'conflict' | 'dlq'

/**
 * Notifica a componentes montados (ej. filas optimistas de clientes/pedidos
 * creados offline) que un item de requestQueue terminó de procesarse, para
 * que puedan reconciliar su estado local sin esperar al próximo poll/refresh.
 */
function dispatchSyncItemDone(
  offlineId: string | undefined,
  localEndpoint: string,
  status: SyncItemDoneStatus,
  reason?: string,
  extra?: SyncItemDoneExtra,
): void {
  if (typeof window === 'undefined' || !offlineId) return
  window.dispatchEvent(
    new CustomEvent(SYNC_ITEM_DONE_EVENT, { detail: { offlineId, localEndpoint, status, reason, ...extra } }),
  )
}

/**
 * #1243: datos del pedido creado que la pantalla necesita para el aviso final (a qué fiados fue el pago).
 * Solo se toman de la respuesta del servidor para `crear-pedido`; cualquier otro endpoint no los lleva.
 */
export interface SyncItemDoneExtra { numero?: number; cobroFiadosAnteriores?: unknown }
function extraCrearPedido(localEndpoint: string, data: unknown): SyncItemDoneExtra | undefined {
  if (localEndpoint !== 'crear-pedido' || !data || typeof data !== 'object') return undefined
  const d = data as { pedido?: { numero?: unknown }; cobroFiadosAnteriores?: unknown }
  if (!d.cobroFiadosAnteriores) return undefined
  return { ...(typeof d.pedido?.numero === 'number' ? { numero: d.pedido.numero } : {}), cobroFiadosAnteriores: d.cobroFiadosAnteriores }
}

const BATCH_SIZE = 25 // Drain N items per batch to avoid long blocking sync
const SYNC_TIMEOUT_MS = 60_000 // 1 minuto máximo por request

// Sprint 6 (G-2): DLQ + backoff. Constantes ajustables.
const MAX_ATTEMPTS = 100 // Tras N intentos, mover a failedItems (industry: 802.3 usa 10, pero offline-first tolera más)
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000 // 7 días
const BACKOFF_BASE_MS = 200
const BACKOFF_MAX_MS = 30_000
const BACKOFF_JITTER_MS = 1000

export interface SyncResult {
  synced: number
  failed: number
  conflicts: number
  remaining: number
  drained: boolean
  failedPermanently: number
  /** @deprecated La cola no decide caducidad; se conserva para consumidores anteriores. */
  sessionExpired: boolean
  /** Un 401 de una operación no confirma que la sesión actual haya vencido. */
  sessionVerificationRequired?: boolean
  authRetryRequired?: boolean
  alreadyRunning?: boolean
}

// Mutex: evita que múltiples llamadas a syncWithServer corran en paralelo.
let syncPromise: Promise<SyncResult> | null = null

/**
 * Sprint 6 (G-2): determina si un status HTTP es retryable.
 */
export function isRetryableStatus(status: number): boolean {
  if (status === 401) return false
  if (status === 409) return false
  if (status === 429) return true
  if (status >= 400 && status < 500) return false
  if (status >= 500) return true
  return true
}

/**
 * Calcula backoff exponencial con jitter (AWS Builders Library pattern).
 */
export function calculateBackoff(attempts: number, randomFn?: () => number): number {
  const exponential = Math.min(BACKOFF_BASE_MS * Math.pow(2, attempts), BACKOFF_MAX_MS)
  const jitter = (randomFn ?? Math.random)() * BACKOFF_JITTER_MS
  return exponential + jitter
}

/**
 * Sprint 6 (G-2): determina si un item debe moverse a DLQ.
 */
export function shouldMoveToDLQ(item: { attempts?: number; createdAt: Date }): boolean {
  const attempts = item.attempts ?? 0
  const ageMs = Date.now() - item.createdAt.getTime()
  return attempts >= MAX_ATTEMPTS || ageMs >= MAX_AGE_MS
}

/**
 * Sprint 6 (G-2): mover un item a la tabla failedItems (DLQ).
 */
async function moveToDLQ(
  req: {
    id?: number
    localDraft?: unknown
    ownerId?: string
    url: string
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'
    body: string
    offlineId: string
    localEndpoint: string
    createdAt: Date
    attempts?: number
    lastAttemptAt?: Date
    lastError?: string
  },
  error: string,
  errorCode?: string,
): Promise<void> {
  await offlineDb.transaction('rw', offlineDb.failedItems, offlineDb.requestQueue, async () => {
    await offlineDb.failedItems.add({
      ownerId: req.ownerId,
      localDraft: req.localDraft,
      url: req.url,
      method: req.method,
      body: req.body,
      offlineId: req.offlineId,
      localEndpoint: req.localEndpoint,
      attempts: req.attempts ?? 0,
      lastError: error,
      ...(errorCode ? { errorCode } : {}),
      firstAttemptAt: req.createdAt,
      failedAt: new Date(),
    })
    await offlineDb.requestQueue.delete(req.id!)
  })
  logger.error(
    {
      localId: req.offlineId,
      endpoint: req.localEndpoint,
      attempts: req.attempts,
      error,
    },
    'Sync: item movido a DLQ (failedItems)',
  )
}

export async function syncWithServer(actorId?: string, retryAuthBlocked = false, soloPropios = false): Promise<SyncResult> {
  if (syncPromise) {
    return { synced: 0, failed: 0, conflicts: 0, remaining: 0, drained: false, failedPermanently: 0, sessionExpired: false, alreadyRunning: true }
  }
  syncPromise = doSyncWithServer(actorId, retryAuthBlocked, soloPropios).finally(() => {
    syncPromise = null
  })
  return syncPromise
}

async function doSyncWithServer(actorId?: string, retryAuthBlocked = false, soloPropios = false): Promise<SyncResult> {
  const elegible = (req: { ownerId?: string; localEndpoint: string }) => {
    if (req.ownerId) return req.ownerId === actorId
    // La ruta jamás adopta trabajo sin autor. Una recogida antigua sin autor
    // se conserva para revisión manual, nunca se envía con otra cookie.
    return !soloPropios && req.localEndpoint !== 'crear-cliente'
      && (req.localEndpoint !== 'embarque-botellones' || !!actorId)
  }
  const contarRestantes = async () => soloPropios
    ? offlineDb.requestQueue.filter(elegible).count()
    : (await offlineDb.requestQueue.count()) + (await offlineDb.syncQueue.count())
  // Early return: si ambas colas están vacías, salir sin procesar.
  // syncWithServer() corre cada 30s desde connectivity-indicator aunque
  // no haya datos offline. Este early return evita el bucle de procesamiento
  // (null-safe: iterar array vacío es inmediato y no requiere guard).
  // SyncQueueItem (legacy) no contiene ownerId: no hay forma segura de
  // atribuir esas filas a un repartidor. queuePedidoOffline actual escribirá
  // directamente requestQueue con dueño; su fila pedidos es un espejo local,
  // no una segunda operación. No contarla ni enviarla dos veces.
  const legacyQueue = soloPropios ? [] : await offlineDb.syncQueue.orderBy('createdAt').limit(BATCH_SIZE).toArray()
  const requestQueue = await offlineDb.requestQueue.orderBy('createdAt').filter(elegible).limit(BATCH_SIZE).toArray()
  if (legacyQueue.length === 0 && requestQueue.length === 0) {
    const remaining = await contarRestantes()
    return { synced: 0, failed: 0, conflicts: 0, remaining, drained: remaining === 0, failedPermanently: 0, sessionExpired: false }
  }

  let synced = 0
  let failed = 0
  let conflicts = 0
  let failedPermanently = 0
  const sessionExpired = false
  // #760: solo SessionExpiryGuard puede decidir si la credencial actual
  // está revocada/expirada. Una respuesta 401 tardía o intermedia no basta.
  const pausarPor401 = async (req: { id?: number; attempts?: number; authRejections?: number; url: string }) => {
    const authRejections = (req.authRejections ?? 0) + 1
    await offlineDb.requestQueue.update(req.id!, {
      attempts: req.attempts ?? 0,
      authRejections,
      lastError: authRejections >= 2 ? 'Autenticación rechazada nuevamente. Reintenta la sincronización manualmente.' : 'Sesión por verificar',
    })
    const remaining = await contarRestantes()
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT, { detail: { statusCode: 401, url: req.url } }))
    }
    return { synced, failed, conflicts, remaining, drained: false, failedPermanently, sessionExpired, sessionVerificationRequired: true, ...(authRejections >= 2 ? { authRetryRequired: true } : {}) }
  }

  // 1) Migrar syncQueue legacy a requestQueue (una sola vez, luego se borra).
  for (const item of legacyQueue) {
    try {
      if (item.table === 'pedidos' && item.operation === 'create') {
        const pedido = await offlineDb.pedidos.where('localId').equals(item.localId).first()
        if (!pedido || pedido.syncStatus !== 'pending') {
          await offlineDb.syncQueue.delete(item.id!)
          continue
        }

        const isVentaLibre = pedido.origen === 'VENTA_LIBRE'
        const body = isVentaLibre
          ? {
              clienteId: pedido.clienteId,
              items: pedido.items,
              pagos: pedido.pagos,
              embarqueId: pedido.embarqueId,
              obs: pedido.obs,
              fotoEntrega: pedido.fotoEntrega,
              gpsLat: pedido.gpsLat,
              gpsLng: pedido.gpsLng,
              offlineId: pedido.localId,
            }
          : {
              clienteId: pedido.clienteId,
              negocioId: pedido.negocioId,
              items: pedido.items,
              pagos: pedido.pagos,
              canal: pedido.canal || 'DOMICILIO',
              origen: pedido.origen || 'PEDIDO',
              obs: pedido.obs,
              fechaEntrega: pedido.fechaEntrega,
            }

        await offlineDb.requestQueue.add({
          url: isVentaLibre ? '/api/pedidos/venta-libre' : '/api/pedidos',
          method: 'POST',
          body: JSON.stringify(body),
          offlineId: pedido.localId,
          localEndpoint: isVentaLibre ? 'venta-libre' : 'pedido',
          createdAt: item.createdAt,
        })
        await offlineDb.syncQueue.delete(item.id!)
      } else if (item.table === 'clientes' && item.operation === 'create') {
        const cliente = await offlineDb.clientes.where('localId').equals(item.localId).first()
        if (!cliente || cliente.syncStatus !== 'pending') {
          await offlineDb.syncQueue.delete(item.id!)
          continue
        }

        await offlineDb.requestQueue.add({
          url: '/api/clientes',
          method: 'POST',
          body: JSON.stringify({
            nombre: cliente.nombre,
            telefono: cliente.telefono,
            direccion: cliente.direccion,
            barrio: cliente.barrio,
            rutaId: cliente.rutaId,
          }),
          offlineId: cliente.localId,
          localEndpoint: 'cliente',
          createdAt: item.createdAt,
        })
        await offlineDb.syncQueue.delete(item.id!)
      } else {
        // syncQueue legacy no soportado: eliminar para no bloquear.
        await offlineDb.syncQueue.delete(item.id!)
      }
    } catch (e) {
      logger.error({ err: e instanceof Error ? e.message : 'Unknown', id: item.id }, 'Sync: failed to migrate legacy syncQueue item')
    }
  }

  // 2) Procesar requestQueue con timeout, retry, DLQ y 401 sin purge.
  for (const req of requestQueue) {
    // Un dispositivo compartido no puede enviar altas de otro usuario.
    // Los comandos legados sin autor quedan conservados para revisión.
    if (!elegible(req)) continue
    if (!req.ownerId && req.localEndpoint === 'embarque-botellones') {
      const motivo = 'Recogida antigua sin autor verificable. Requiere revisión de la evidencia.'
      await moveToDLQ(req, motivo, 'AUTOR_OFFLINE_NO_VERIFICADO')
      dispatchSyncItemDone(req.offlineId, req.localEndpoint, 'dlq', motivo)
      failedPermanently++
      continue
    }
    // Si el mismo comando volvió a dar 401, dejarlo pendiente y ofrecer
    // reintento explícito. No saltar una operación que puede ser dependencia
    // de la siguiente ni reintentar automáticamente sin límite.
    if ((req.authRejections ?? 0) >= 2 && !retryAuthBlocked) {
      const remaining = await contarRestantes()
      return { synced, failed, conflicts, remaining, drained: false, failedPermanently, sessionExpired, authRetryRequired: true }
    }
    const esComandoRuta = !!req.ownerId && ['venta-libre','entregar-pedido','recarga'].includes(req.localEndpoint)
    if (esComandoRuta) {
      const c=await offlineDb.comandosRuta.where('offlineId').equals(req.offlineId).first()
      if(c?.enRevisionAt && c.ownerId===req.ownerId && c.url===req.url && c.body===req.body){
        const reason=c.revisionMotivo||'Operación de ruta en revisión; no reenviar automáticamente.'
        await moveToDLQ(req,reason)
        dispatchSyncItemDone(req.offlineId,req.localEndpoint,'dlq',reason)
        failedPermanently++
        continue
      }
    }
    const newAttempts = (req.attempts ?? 0) + 1
    await offlineDb.requestQueue.update(req.id!, {
      attempts: newAttempts,
      lastAttemptAt: new Date(),
    })

    if (shouldMoveToDLQ({ ...req, attempts: newAttempts })) {
      await moveToDLQ(req, 'Excedido MAX_ATTEMPTS o MAX_AGE')
      await markOfflineItemConflict(req.offlineId)
      dispatchSyncItemDone(req.offlineId, req.localEndpoint, 'dlq', 'Excedido el número de reintentos')
      failedPermanently++
      continue
    }

    // "Nuevo Embarque" offline: operación compuesta crear-embarque + asignar-pedidos.
    // El replay HTTP crudo no puede encadenar POST→PUT, así que se procesa aparte:
    // POST embarque → PUT pedidoIds → reportar los que otro ya tomó (nunca pisar).
    if (req.localEndpoint === 'embarque-con-pedidos') {
      if (soloPropios) {
        const motivo = 'La planificación de embarques requiere revisión de oficina.'
        await moveToDLQ({ ...req, attempts: newAttempts, lastAttemptAt: new Date() }, motivo, 'RUTA_NO_PERMITIDA_ROL')
        dispatchSyncItemDone(req.offlineId, req.localEndpoint, 'dlq', motivo)
        failedPermanently++
        continue
      }
      const r = await procesarEmbarqueConPedidos(req)
      if (r.outcome === 'sessionVerificationRequired') {
        logger.warn({ localId: req.offlineId }, 'Sync: 401 en embarque-con-pedidos, comprobación de sesión pendiente')
        return pausarPor401(req)
      }
      if (r.outcome === 'synced') {
        await finalizeRequestQueueItem(req, {}, 'synced')
        dispatchSyncItemDone(req.offlineId, req.localEndpoint, 'synced', r.reason)
        synced++
      } else if (r.outcome === 'conflict') {
        await finalizeRequestQueueItem(req, {}, 'synced')
        dispatchSyncItemDone(req.offlineId, req.localEndpoint, 'conflict', r.reason)
        conflicts++
      } else if (r.outcome === 'dlq') {
        await moveToDLQ({ ...req, attempts: newAttempts, lastAttemptAt: new Date() }, r.reason ?? 'error', r.errorCode)
        await markOfflineItemConflict(req.offlineId)
        dispatchSyncItemDone(req.offlineId, req.localEndpoint, 'dlq', r.reason)
        failedPermanently++
      } else {
        await offlineDb.requestQueue.update(req.id!, { lastError: r.reason ?? 'retry', ...(req.authRejections && r.reason?.startsWith('HTTP ') ? { authRejections: 0 } : {}) })
        failed++
      }
      continue
    }

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS)

    try {
      const res = await fetch(req.url, {
        method: req.method,
        // #1057: le dice al servidor que es un reenvío de la cola sin conexión (la venta ya ocurrió).
        headers: { 'Content-Type': 'application/json', 'X-Bambu-Replay': 'offline', ...(req.ownerId ? {'X-Bambu-Owner-Id':req.ownerId}: {}) },
        credentials: 'include',
        body: req.body,
        signal: controller.signal,
      })
      clearTimeout(timeoutId)

      // No purgar ni forzar login; detener el lote conservando la operación
      // exacta y solicitar al guard central comprobar la sesión vigente.
      if (res.status === 401) {
        logger.warn(
          { localId: req.offlineId, endpoint: req.localEndpoint },
          'Sync: 401 recibido, comprobación de sesión pendiente — cola conservada',
        )
        return pausarPor401(req)
      }
      if (req.authRejections && !res.ok) {
        // Solo cuentan rechazos de autenticación consecutivos; otro status
        // abre el régimen normal de reintentos/revisión de ese comando.
        await offlineDb.requestQueue.update(req.id!, { authRejections: 0 })
      }

      const revisarRuta=async(motivo:string)=>{
        if(!esComandoRuta)return
        const c=await offlineDb.comandosRuta.where('offlineId').equals(req.offlineId).first()
        if(c && c.ownerId===req.ownerId && c.url===req.url && c.body===req.body)await marcarRevisionComandoRuta(c,motivo)
      }
      if (res.ok) {
        const data = await res.json().catch(() => ({}))
        if (esComandoRuta && (data.success !== true || data.pagosNoAplicados)) {
          const reason = 'La operación de ruta requiere revisar el resultado y el cobro antes de continuar.'
          await revisarRuta(reason)
          await moveToDLQ({ ...req, attempts:newAttempts, lastAttemptAt:new Date() },reason)
          dispatchSyncItemDone(req.offlineId, req.localEndpoint, 'dlq', reason)
          failedPermanently++
          continue
        }
        if (esComandoRuta) {
          const c=await offlineDb.comandosRuta.where('offlineId').equals(req.offlineId).first()
          if(c && c.ownerId===req.ownerId && c.url===req.url && c.body===req.body) await resolverComandoRuta(c)
        }
        await finalizeRequestQueueItem(req, data, 'synced')
        dispatchSyncItemDone(req.offlineId, req.localEndpoint, 'synced', undefined, extraCrearPedido(req.localEndpoint, data))
        synced++
        logger.info(
          { localId: req.offlineId, endpoint: req.localEndpoint, attempts: newAttempts },
          'Sync: request completada',
        )
      } else if (res.status === 403 && (esComandoRuta || (!!req.ownerId && ['cerrar-embarque','embarque-botellones','asignar-pedidos-embarque'].includes(req.localEndpoint)))) {
        const data = await res.json().catch(() => ({}))
        const code: unknown = data.error?.code
        if (typeof code === 'string' && ['RUTA_NO_PERMITIDA_ROL', 'PEDIDO_NO_PERTENECE', 'EMBARQUE_NO_PERTENECE', 'PRECIO_NO_AUTORIZADO', 'AUTOR_OFFLINE_NO_VERIFICADO'].includes(code)) {
          const reason = 'La operación requiere revisión de oficina antes de volver a enviarla.'
          await revisarRuta(reason)
          await moveToDLQ({ ...req, attempts: newAttempts, lastAttemptAt: new Date() }, reason, code)
          await markOfflineItemConflict(req.offlineId)
          dispatchSyncItemDone(req.offlineId, req.localEndpoint, 'dlq', reason)
          failedPermanently++
          continue
        }
        // Cookie distinta o 403 legado ambiguo: no consumir intentos.
        await offlineDb.requestQueue.update(req.id!, {
          attempts: req.attempts ?? 0,
          lastError: 'Verifica la sesión y los permisos antes de reenviar esta operación.',
        })
        failed++
        break
      } else if (res.status === 409) {
        const data = await res.json().catch(() => ({}))
        // #515: una revisión de deuda caducada no es un pago aplicado. Conservar
        // el cuerpo en la DLQ existente para revisión humana, no anunciar éxito.
        // Producción confirma un reintento idéntico con 200 + deduped. Un
        // 409 sin esa evidencia (incluidos los nuevos BODEGA_*) no guardó
        // el turno: preservar el cuerpo íntegro, no darlo por sincronizado.
        const esProduccion = req.url.split('?')[0].endsWith('/api/produccion')
        // Un 409 de cierre sin dedup explícito NO prueba que se haya aplicado.
        const cierreRechazado = req.localEndpoint === 'cerrar-embarque' && /^\/api\/embarques\/[^/]+\/cerrar$/.test(req.url)
        // Una creación rechazada no acredita una carga guardada.
        const altaEmbarqueRechazada = req.localEndpoint === "crear-embarque" && req.url.split("?")[0] === "/api/embarques"
        const asignacionRechazada = req.localEndpoint === 'asignar-pedidos-embarque' && /^\/api\/embarques\/[^/]+$/.test(req.url.split('?')[0])
        if ((altaEmbarqueRechazada || cierreRechazado || asignacionRechazada || esComandoRuta || req.localEndpoint === 'embarque-botellones' || req.url.split('?')[0].endsWith('/api/pedidos/pagar-fiado') || esProduccion ||
          data.error?.code === 'CLIENTE_TELEFONO_DUPLICADO' || data.error?.code === 'CLIENTE_UNIFICADO') && data.deduped !== true) {
          const reason = data.error?.message || (cierreRechazado ? 'El cierre requiere revisión antes de registrarse.' : esProduccion ? 'La producción requiere revisión antes de registrarse.' : req.localEndpoint === 'embarque-botellones' ? 'La recogida requiere revisión antes de registrarse.' : altaEmbarqueRechazada ? 'Revisa la preparación del embarque antes de registrarla.' : asignacionRechazada ? 'Revisa la asignación parcial antes de volver a enviarla.' : 'El cobro requiere revisión antes de registrarse.')
          await revisarRuta(reason)
          await moveToDLQ({ ...req, attempts: newAttempts, lastAttemptAt: new Date() }, reason, cierreRechazado ? (typeof data.error?.code === 'string' && data.error.code ? data.error.code : 'CIERRE_CONFLICTO_409') : req.localEndpoint === 'embarque-botellones' ? (typeof data.error?.code === 'string' ? data.error.code : 'RECOGIDA_CONFLICTO_409') : altaEmbarqueRechazada ? (typeof data.error?.code === 'string' ? data.error.code : 'ALTA_EMBARQUE_CONFLICTO_409') : asignacionRechazada ? (typeof data.error?.code === 'string' ? data.error.code : 'ASIGNACION_EMBARQUE_CONFLICTO_409') : undefined)
          dispatchSyncItemDone(req.offlineId, req.localEndpoint, 'dlq', reason)
          failedPermanently++
        } else {
          await finalizeRequestQueueItem(req, data, 'synced')
          dispatchSyncItemDone(req.offlineId, req.localEndpoint, 'conflict')
          conflicts++
          logger.warn({ localId: req.offlineId, endpoint: req.localEndpoint, status: 409 },
            'Sync: conflict resuelto por server (dedup)')
        }
      } else if (res.status === 429) {
        const retryAfter = Number(res.headers.get('Retry-After') || 60)
        await offlineDb.requestQueue.update(req.id!, {
          lastError: `429: retry after ${retryAfter}s`,
        })
        failed++
        logger.warn(
          { localId: req.offlineId, endpoint: req.localEndpoint, retryAfter },
          'Sync: 429 rate limit, mantener en cola con backoff',
        )
      } else if (!isRetryableStatus(res.status)) {
        // Extraer el mensaje real del servidor (ej. "El cliente ya debe...")
        // para que la UI pueda mostrar POR QUÉ se rechazó, no solo que falló.
        const data = await res.json().catch(() => ({}))
        const serverMessage =
          (data as { error?: { message?: string; formErrors?: string[] } })?.error?.message
          ?? (data as { error?: { formErrors?: string[] } })?.error?.formErrors?.[0]
        const reason = serverMessage || `HTTP ${res.status}: error de cliente`
        await revisarRuta(reason)
        await moveToDLQ(
          { ...req, attempts: newAttempts, lastAttemptAt: new Date() },
          reason,
        )
        await markOfflineItemConflict(req.offlineId)
        dispatchSyncItemDone(req.offlineId, req.localEndpoint, 'dlq', reason)
        failedPermanently++
        logger.error(
          { localId: req.offlineId, endpoint: req.localEndpoint, status: res.status, reason },
          'Sync: 4xx error de lógica, movido a DLQ',
        )
      } else {
        await offlineDb.requestQueue.update(req.id!, {
          lastError: `HTTP ${res.status}`,
        })
        failed++
        logger.warn(
          { localId: req.offlineId, endpoint: req.localEndpoint, status: res.status, attempts: newAttempts },
          'Sync: error retryable, mantener en cola',
        )
      }
    } catch (e) {
      clearTimeout(timeoutId)
      const errMsg = e instanceof Error ? e.message : 'Unknown error'
      await offlineDb.requestQueue.update(req.id!, {
        lastError: `Network: ${errMsg}`,
      })
      failed++
      logger.error(
        { err: errMsg, id: req.id, attempts: newAttempts },
        'Sync: request falló de red, se mantiene',
      )
    }

    const isLast = req === requestQueue[requestQueue.length - 1]
    if (!isLast) {
      await new Promise((r) => setTimeout(r, calculateBackoff(newAttempts)))
    }
  }

  const remaining = await contarRestantes()

  if (failedPermanently > 0) {
    logger.warn(
      { failedPermanently, synced, failed, conflicts },
      'Sync: items movidos a DLQ requieren revisión manual',
    )
  }

  return {
    synced,
    failed,
    conflicts,
    remaining,
    drained: remaining === 0,
    failedPermanently,
    sessionExpired,
  }
}

type EmbarquePedidosOutcome = 'synced' | 'conflict' | 'failed' | 'dlq' | 'sessionVerificationRequired'

/**
 * Procesa un item `embarque-con-pedidos` de la cola: crea el embarque y asigna
 * los pedidos que sigan libres. Un pedido que otro asistente ya tomó NO se
 * pisa — se reporta. El POST del embarque deduplica por `offlineId` en el
 * server, así que un replay es seguro.
 */
async function procesarEmbarqueConPedidos(req: {
  offlineId: string
  body: string
  pedidoIds?: string[]
  asignacionParcial?: {reservaOperacionId:string;reservasParciales:Array<{pedidoId:string;items:Array<{itemId:string;cantidad:number;regalo:number}>}>}
}): Promise<{ outcome: EmbarquePedidosOutcome; reason?: string; errorCode?: string }> {
  let postRes: Response
  try {
    postRes = await fetch('/api/embarques', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: req.body,
    })
  } catch {
    return { outcome: 'failed', reason: 'error de red' }
  }
  if (postRes.status === 401) return { outcome: 'sessionVerificationRequired' }

  const postData = await postRes.json().catch(() => ({}))
  if (!postRes.ok) {
    if (isRetryableStatus(postRes.status)) return { outcome: 'failed', reason: `HTTP ${postRes.status}` }
    const err = (postData as { error?: { message?: string; code?: unknown } })?.error
    const msg = err?.message ?? `HTTP ${postRes.status}`
    return { outcome: 'dlq', reason: msg, ...(typeof err?.code === 'string' ? { errorCode: err.code } : {}) }
  }

  const embarqueId = (postData as { embarque?: { id?: string } })?.embarque?.id
  if (!embarqueId) return { outcome: 'dlq', reason: 'el servidor no devolvió el embarque' }

  const pedidoIds = req.pedidoIds ?? []
  if (pedidoIds.length === 0) return { outcome: 'synced' }

  let putRes: Response
  try {
    putRes = await fetch(`/api/embarques/${embarqueId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      // Sin `offlineId`: el POST ya lo guardó en el embarque y el PUT se tomaría
      // por un reintento (`deduped`) sin asignar los pedidos (#433).
      body: JSON.stringify({ pedidoIds, ...req.asignacionParcial }),
    })
  } catch {
    return req.asignacionParcial ? { outcome:'failed', reason:'No se confirmó la asignación parcial; se reintentará con la misma referencia.' } : { outcome: 'synced', reason: 'Embarque creado; asigná los pedidos desde el detalle.' }
  }
  if (putRes.status === 401) return { outcome: 'sessionVerificationRequired' }
  if (putRes.ok) return { outcome: 'synced' }
  if (putRes.status === 409) {
    const j = await putRes.json().catch(() => ({}))
    const m = (j as { error?: { message?: string } })?.error?.message ?? ''
    const ids = m.match(/embarque:\s*([^.]+)\./)?.[1]?.trim() ?? ''
    return {
      outcome: 'conflict',
      reason: m || `El embarque se creó, pero no se pudieron asignar los pedidos: ${ids}.`,
    }
  }
  // Otro error del PUT: el embarque YA existe — no reintentar el POST.
  return { outcome: 'synced', reason: 'Embarque creado; algunos pedidos no se asignaron, revisá el detalle.' }
}

async function finalizeRequestQueueItem(
  req: {
    id?: number
    localEndpoint?: string
    ownerId?: string
    offlineId?: string
  },
  serverData: Record<string, unknown>,
  status: 'synced' | 'conflict',
): Promise<void> {
  if (!req.offlineId) {
    await offlineDb.requestQueue.delete(req.id!)
    return
  }

  if (req.localEndpoint === 'crear-cliente' && req.ownerId) {
    await offlineDb.transaction('rw', offlineDb.failedItems, offlineDb.requestQueue, async () => {
      const anteriores = await offlineDb.failedItems.where('offlineId').equals(req.offlineId!).toArray()
      for (const item of anteriores) {
        if (item.ownerId === req.ownerId && item.localEndpoint === 'crear-cliente' && item.id !== undefined) await offlineDb.failedItems.delete(item.id)
      }
      await offlineDb.requestQueue.delete(req.id!)
    })
    return
  }

  const pedido = await offlineDb.pedidos.where('localId').equals(req.offlineId).first()
  if (pedido) {
    const serverPedido = (serverData.pedido || serverData) as { id?: string; numero?: number } | undefined
    await offlineDb.transaction('rw', offlineDb.pedidos, offlineDb.requestQueue, async () => {
      await offlineDb.pedidos.where('localId').equals(req.offlineId!).modify({
        syncStatus: status,
        numero: serverPedido?.numero ?? pedido.numero,
      })
      await offlineDb.requestQueue.delete(req.id!)
    })
    return
  }

  const cliente = await offlineDb.clientes.where('localId').equals(req.offlineId).first()
  if (cliente) {
    await offlineDb.transaction('rw', offlineDb.clientes, offlineDb.requestQueue, async () => {
      await offlineDb.clientes.where('localId').equals(req.offlineId!).modify({
        syncStatus: status,
      })
      await offlineDb.requestQueue.delete(req.id!)
    })
    return
  }

  await offlineDb.requestQueue.delete(req.id!)
}

async function markOfflineItemConflict(offlineId?: string): Promise<void> {
  if (!offlineId) return
  const pedido = await offlineDb.pedidos.where('localId').equals(offlineId).first()
  if (pedido) {
    await offlineDb.pedidos.where('localId').equals(offlineId).modify({ syncStatus: 'conflict' })
    return
  }
  const cliente = await offlineDb.clientes.where('localId').equals(offlineId).first()
  if (cliente) {
    await offlineDb.clientes.where('localId').equals(offlineId).modify({ syncStatus: 'conflict' })
  }
}

export function isOnline(): boolean {
  return navigator.onLine
}
