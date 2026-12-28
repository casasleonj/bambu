/**
 * IEmbarqueRepository Interface.
 *
 * Port for Embarque persistence operations.
 * Implemented by infrastructure layer (Prisma).
 */

import { Embarque } from '../entities/Embarque'
import { EstadoEmbarque, type EstadoEmbarqueValue } from '../value-objects/EstadoEmbarque'
import { Carga } from '../value-objects/Carga'

export interface EmbarqueFilter {
  fechaDesde?: Date
  fechaHasta?: Date
  estado?: EstadoEmbarqueValue
  trabajadorId?: string
  rutaId?: string
  all?: boolean
}

export interface IEmbarqueRepository {
  findById(id: string, tx?: unknown): Promise<Embarque | null>
  /**
   * Devuelve el embarque creado con un `offlineId` determinado (dedup
   * offline-first). `Embarque.offlineId` no es unique en schema, así que
   * se busca con findFirst; el caller (use case) lo invoca dentro de su lock.
   */
  findByOfflineId(offlineId: string, tx?: unknown): Promise<Embarque | null>
  /**
   * Consulta legada de un embarque activo en una fecha; ignora CERRADO y CANCELADO.
   * Ya no decide si se puede crear: varios ABIERTO son válidos, y el despacho
   * serializable es la autoridad del máximo de un EN_RUTA por repartidor.
   */
  findByTrabajadorAndFecha(trabajadorId: string, fecha: Date, tx?: unknown): Promise<Embarque | null>
  findMany(filters: EmbarqueFilter, tx?: unknown): Promise<Embarque[]>
  findWithPedidos(id: string, tx?: unknown): Promise<Embarque | null>
  findWithProductos(id: string, tx?: unknown): Promise<Embarque | null>
  findWithGastos(id: string, tx?: unknown): Promise<Embarque | null>
  create(embarque: {
    trabajadorId: string
    rutaId?: string
    carga: Carga
    tipoMoto?: string
    capacidadKg: number
    baseDinero: number
    horaSalida?: Date
    stockSnapshot?: Record<string, number>
    codigoVisita?: string
    obs?: string
    createdById?: string
    numero: number
    numeroDia: number
    offlineId?: string
  }, tx?: unknown): Promise<Embarque>
  update(id: string, data: Partial<{
    estado: EstadoEmbarque
    trabajadorId: string
    rutaId?: string
    horaSalida?: Date
    horaLlegada?: Date
    carga: Carga
    tipoMoto?: string
    baseDinero: number
    codigoVisita?: string
    obs?: string
    dineroEntregado: number
    offlineId?: string
  }>, tx?: unknown): Promise<Embarque>
  delete(id: string, tx?: unknown): Promise<void>
  getNextNumeroDia(fecha: Date, tx?: unknown): Promise<number>
  /** #427: número global del embarque, de la única secuencia `embarque_numero_seq`. */
  getNextNumero(tx?: unknown): Promise<number>
}
