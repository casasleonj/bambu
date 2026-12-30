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

/** Clave persistente de la carga inicial, independiente de la última acción del embarque. */
export const PREFIJO_ALTA_EMBARQUE = 'alta-embarque:'
export const claveAltaEmbarque = (offlineId: string): string => PREFIJO_ALTA_EMBARQUE + offlineId

export interface IEmbarqueRepository {
  findById(id: string, tx?: unknown): Promise<Embarque | null>
  /**
   * Devuelve el embarque creado con un `offlineId` determinado (dedup
   * offline-first). Prioriza la carga inicial con clave única; mantiene
   * la lectura legada de la última acción para altas anteriores.
   */
  findByOfflineId(offlineId: string, tx?: unknown, opciones?: { soloAlta: boolean; carga: Record<string, number> }): Promise<Embarque | null>
  /**
   * Consulta legada de un embarque activo en una fecha; ignora CERRADO y CANCELADO.
   * Solo se usa para proteger solicitudes antiguas sin clave de creación.
   * Varias altas con claves diferentes están permitidas; el despacho limita EN_RUTA.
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
