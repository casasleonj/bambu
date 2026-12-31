import { generateUUID } from '../uuid'
import Dexie, { type Table } from 'dexie'

export interface OfflinePedidoItem {
  producto: 'PACA_AGUA' | 'PACA_HIELO' | 'BOTELLON' | 'BOLSA_AGUA' | 'BOLSA_HIELO'
  cantidad: number
  precioManual?: number
}

export interface OfflinePedido {
  id?: number
  localId: string
  numero?: number
  clienteId: string
  negocioId?: string
  items: OfflinePedidoItem[]
  origen: 'PEDIDO' | 'VENTA_RAPIDA' | 'VENTA_LIBRE'
  canal?: 'PUNTO' | 'DOMICILIO'
  embarqueId?: string
  pagos: { metodo: 'EFECTIVO' | 'TRANSFERENCIA' | 'NEQUI' | 'DAVIPLATA' | 'BONO'; monto: number }[]
  total: number
  estado: string
  syncStatus: 'pending' | 'synced' | 'conflict'
  fotoEntrega?: string
  gpsLat?: number
  gpsLng?: number
  obs?: string
  fechaEntrega?: string
  createdAt: Date
  updatedAt: Date
}

export interface OfflineCliente {
  id?: number
  localId: string
  nombre: string
  telefono: string
  direccion?: string
  barrio?: string
  rutaId?: string
  syncStatus: 'pending' | 'synced' | 'conflict'
  createdAt: Date
  updatedAt: Date
}

export interface SyncQueueItem {
  id?: number
  operation: 'create' | 'update' | 'delete'
  table: 'pedidos' | 'clientes'
  localId: string
  createdAt: Date
}

export interface OfflineRequest {
  localDraft?: unknown
  ownerId?: string
  id?: number
  url: string
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body: string
  offlineId: string
  localEndpoint: string
  createdAt: Date
  // Sprint 6 (G-2 DLQ): tracking de reintentos para evitar loops
  // infinitos y distinguir errores retryable de errores permanentes.
  attempts?: number
  /** Rechazos de autenticación consecutivos; no son intentos de negocio. */
  authRejections?: number
  lastAttemptAt?: Date
  lastError?: string
  // "Nuevo Embarque" offline: operación compuesta crear-embarque + asignar-pedidos.
  // Cuando `localEndpoint === 'embarque-con-pedidos'`, `body` es el POST del
  // embarque y `pedidoIds` los pedidos a asignar tras obtener el id real. El
  // sync hace POST → PUT y reporta los pedidos que otro ya tomó (nunca los pisa).
  // Campo NO indexado (Dexie lo persiste igual, sin bump de versión).
  pedidoIds?: string[]
  asignacionParcial?: {reservaOperacionId:string;reservasParciales:Array<{pedidoId:string;items:Array<{itemId:string;cantidad:number;regalo:number}>}>}
}

/**
 * Sprint 6 (G-2): Failed Items (Dead Letter Queue).
 * Items que exceden 100 intentos o 7 días se mueven acá para
 * revisión manual del admin. No se reintentan automáticamente.
 */
export interface FailedItem {
  localDraft?: unknown
  ownerId?: string
  id?: number
  url: string
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body: string
  offlineId: string
  localEndpoint: string
  attempts: number
  lastError: string
  errorCode?: string
  firstAttemptAt: Date
  failedAt: Date
}

/** Comando de ruta todavía sin resultado confirmado. Solo se reenvía cuando
 * el mismo actor lo verifica deliberadamente; nunca como trabajo de otra sesión. */
export interface ComandoRutaPendiente {
  scope: string
  ownerId: string
  offlineId: string
  url: string
  body: string
  localEndpoint: string
  targetId?: string
  embarqueId?: string
  enRevisionAt?: Date
  revisionMotivo?: string
  etiqueta?: string
  createdAt: Date
}

class BambuOfflineDB extends Dexie {
  pedidos!: Table<OfflinePedido, number>
  clientes!: Table<OfflineCliente, number>
  syncQueue!: Table<SyncQueueItem, number>
  requestQueue!: Table<OfflineRequest, number>
  failedItems!: Table<FailedItem, number>
  comandosRuta!: Table<ComandoRutaPendiente, string>

  constructor() {
    super('BambuOfflineDB')
    this.version(3).stores({
      pedidos: '++id, localId, numero, clienteId, syncStatus, createdAt, origen, embarqueId',
      clientes: '++id, localId, nombre, syncStatus, createdAt',
      syncQueue: '++id, table, operation, createdAt',
    })
    this.version(4).stores({
      pedidos: '++id, localId, numero, clienteId, syncStatus, createdAt, origen, embarqueId',
      clientes: '++id, localId, nombre, syncStatus, createdAt',
      syncQueue: '++id, table, operation, createdAt',
      requestQueue: '++id, offlineId, localEndpoint, createdAt',
    })
    // v5 (Sprint 6 §G-2): agrega índices para DLQ y tracking de reintentos.
    this.version(5).stores({
      pedidos: '++id, localId, numero, clienteId, syncStatus, createdAt, origen, embarqueId',
      clientes: '++id, localId, nombre, syncStatus, createdAt',
      syncQueue: '++id, table, operation, createdAt',
      requestQueue: '++id, offlineId, localEndpoint, createdAt, lastAttemptAt',
      failedItems: '++id, offlineId, localEndpoint, failedAt, attempts',
    })
    this.version(6).stores({
      comandosRuta: 'scope, ownerId, offlineId',
    })
  }
}

export const offlineDb = new BambuOfflineDB()

/** #1362: una sesión de ruta solo ve operaciones atribuidas a su actor.
 * No se adjudican registros legados sin autor al usuario actual. */
export async function leerColaPropia(actorId?: string): Promise<{ pending: number; failed: FailedItem[] }> {
  if (!actorId) return { pending: 0, failed: [] }
  const propio = (row: { ownerId?: string }) => row.ownerId === actorId
  const [pending, failed] = await Promise.all([
    offlineDb.requestQueue.filter(propio).count(),
    offlineDb.failedItems.filter(propio).toArray(),
  ])
  return { pending, failed }
}

export async function queuePedidoOffline(data: Omit<OfflinePedido, 'id' | 'localId' | 'syncStatus' | 'createdAt' | 'updatedAt'>, ownerId?:string, captura?: { offlineId: string; instante: string }) {
  const localId = captura?.offlineId ?? generateUUID()
  const now = captura ? new Date(captura.instante) : new Date()

  const pedido: OfflinePedido = {
    ...data,
    localId,
    syncStatus: 'pending',
    createdAt: now,
    updatedAt: now,
  }

  const body = {
    clienteId: data.clienteId,
    items: data.items,
    pagos: data.pagos,
    embarqueId: data.embarqueId,
    obs: data.obs,
    fotoEntrega: data.fotoEntrega,
    gpsLat: data.gpsLat,
    gpsLng: data.gpsLng,
    offlineId: localId,
    // El mismo instante local viaja a requestQueue; nunca la fecha del sync.
    occurredAt: now.toISOString(),
    capturedAt: now.toISOString(),
  }

  const serializado = JSON.stringify(body)
  await offlineDb.transaction('rw', offlineDb.pedidos, offlineDb.requestQueue, async () => {
    if (captura) {
      const anterior = await offlineDb.requestQueue.where('offlineId').equals(localId).first()
      if (anterior) {
        if (anterior.ownerId !== ownerId || anterior.body !== serializado)
          throw new Error('Ya existe otra versión de esta venta pendiente de verificar.')
        return
      }
      const previa = await offlineDb.pedidos.where('localId').equals(localId).first()
      if (previa) throw new Error('La venta ya fue capturada. Verifica su estado antes de repetirla.')
    }
    await offlineDb.pedidos.add(pedido)
    await offlineDb.requestQueue.add({
      url: '/api/pedidos/venta-libre',
      method: 'POST',
      body: serializado,
      offlineId: localId,
      localEndpoint: 'venta-libre',
      ownerId,
      createdAt: now,
    })
  })

  return localId
}


