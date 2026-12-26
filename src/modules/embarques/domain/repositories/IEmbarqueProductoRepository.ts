/**
 * IEmbarqueProductoRepository Interface.
 *
 * Port for EmbarqueProducto persistence operations.
 */

import { EmbarqueProducto } from '../entities/EmbarqueProducto'
import { ProductCode } from '../value-objects/Carga'

export interface IEmbarqueProductoRepository {
  findByEmbarqueId(embarqueId: string, tx?: unknown): Promise<EmbarqueProducto[]>
  create(data: {
    embarqueId: string
    producto: ProductCode
    cargadas: number
    devueltas: number
    cambios: number
    rotas: number
  }, tx?: unknown): Promise<EmbarqueProducto>
  update(id: string, data: Partial<{
    cargadas: number
    devueltas: number
    cambios: number
    rotas: number
  }>, tx?: unknown): Promise<EmbarqueProducto>
  /**
   * #1298: guarda el retorno del cierre (devueltas, cambios, rotas) SIN tocar
   * `cargadas`. Si el producto no se cargó (no hay fila), la crea con
   * `cargadas: 0`. La carga es un hecho de la salida: el cierre no la reescribe.
   */
  registrarRetorno(embarqueId: string, producto: ProductCode, retorno: {
    devueltas: number
    cambios: number
    rotas: number
  }, tx?: unknown): Promise<EmbarqueProducto>
}
