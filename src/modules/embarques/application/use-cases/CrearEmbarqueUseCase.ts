/**
 * CrearEmbarqueUseCase.
 *
 * Creates a new embarque with stock and capacity validation.
 */

import type { IEmbarqueRepository } from '../../domain/repositories/IEmbarqueRepository'
import type { ITrabajadorEmbarqueRepository } from '../../domain/repositories/ITrabajadorEmbarqueRepository'
import type { IStockEmbarqueRepository } from '../../domain/repositories/IStockEmbarqueRepository'
import type { IEmbarqueProductoRepository } from '../../domain/repositories/IEmbarqueProductoRepository'
import { EmbarqueValidationService } from '../../domain/services/embarque-validation.service'
import { Carga, type ProductCode } from '../../domain/value-objects/Carga'
import type { CrearEmbarqueInput, EmbarqueDetalleDTO } from '../dto'
import { EmbarqueDTOMapper } from '../dto/EmbarqueDTOMapper'
import type { ITransactionManager } from '../../infrastructure/transactions/PrismaTransactionManager'
import { bloquearStockBodegaTx } from '@/lib/stock'
import { startOfDayBogota } from '@/lib/dates'

export class CrearEmbarqueUseCase {
  constructor(
    private readonly embarqueRepo: IEmbarqueRepository,
    private readonly trabajadorRepo: ITrabajadorEmbarqueRepository,
    private readonly stockRepo: IStockEmbarqueRepository,
    private readonly productoRepo: IEmbarqueProductoRepository,
    private readonly txManager: ITransactionManager,
  ) {}

  private readonly validation = new EmbarqueValidationService()

  async execute(input: CrearEmbarqueInput): Promise<EmbarqueDetalleDTO> {
    // FASE 0 (ADR-CONCURRENCIA-001, §6 "Carga activa"): lock por trabajador-día.
    // `numeroDia` se genera con getNextNumeroDia (MAX+1 por trabajador+fecha),
    // por lo que el agregado concurrente es el slot del trabajador en el día,
    // no el embarque global. Distintos trabajadores ya no se serializan entre sí.
    const fechaStr = startOfDayBogota().toISOString().slice(0, 10)
    return this.txManager.executeWithLock('EMBARQUE_CARGA', `${input.trabajadorId}:${fechaStr}`, async (tx) => {
      // 0. Dedup offline-first (ADR-OFFLINE-001): si ya existe un embarque
      // creado con el mismo offlineId (replay tras reconexión), devolvemos el
      // existente en vez de crear un duplicado.
      if (input.offlineId) {
        const existente = await this.embarqueRepo.findByOfflineId(input.offlineId, tx)
        if (existente) {
          return EmbarqueDTOMapper.toDetalle(existente)
        }
      }

      // 1. Validate worker has moto
      const trabajador = await this.trabajadorRepo.findById(input.trabajadorId, tx)
      if (!trabajador) {
        throw new Error('TRABAJADOR_NOT_FOUND')
      }

      const motoValidation = this.validation.validarTrabajadorMoto(trabajador.usaMoto)
      if (!motoValidation.valid) {
        throw new Error(motoValidation.errors.join(', '))
      }

      // 2. Build carga
      const carga = new Carga(input.carga)

      // 3. Validate max units
      const unitsValidation = this.validation.validarMaxUnidades(carga, input.maxUnidades)
      if (!unitsValidation.valid) {
        throw new Error(unitsValidation.errors.join(', '))
      }

      // 4. Validate weight capacity
      const capacidadKg = trabajador.capacidadMotoKg ?? trabajador.capacidadKg ?? 500
      const weightValidation = this.validation.validarCapacidadPeso(carga, capacidadKg)
      if (!weightValidation.valid) {
        throw new Error(weightValidation.errors.join(', '))
      }

      // 5. Serializa la bodega compartida; no serializa entregas dentro de vehículos.
      await bloquearStockBodegaTx(tx)
      // Validate stock (if requested)
      if (input.verificarStock !== false) {
        const stock = await this.stockRepo.getStockEstimado(new Date(), tx)
        const stockValidation = this.validation.validarStock(carga, stock)
        if (!stockValidation.valid) {
          throw new Error(`STOCK_INSUFFICIENT: ${stockValidation.errors.join(', ')}`)
        }
      }

      // 6. Check no duplicate embarque for worker today
      // FIX Fase 2 §3.3: antes usaba setHours(0,0,0,0) naive (UTC en Vercel).
      // Ahora usa zona Bogotá explícita.
      const today = startOfDayBogota()
      const existing = await this.embarqueRepo.findByTrabajadorAndFecha(input.trabajadorId, today, tx)
      if (existing) {
        throw new Error('El trabajador ya tiene un embarque abierto hoy')
      }

      // 7. Get next sequence number
      const numeroDia = await this.embarqueRepo.getNextNumeroDia(new Date(), tx)
      // #427: número global único (secuencia), distinto del número del día que ve el usuario.
      const numero = await this.embarqueRepo.getNextNumero(tx)

      // 8. Create embarque
      const embarque = await this.embarqueRepo.create(
        {
          trabajadorId: input.trabajadorId,
          rutaId: input.rutaId,
          carga,
          tipoMoto: input.tipoMoto,
          capacidadKg,
          baseDinero: input.baseDinero,
          horaSalida: input.horaSalida,
          codigoVisita: input.codigoVisita,
          obs: input.obs,
          createdById: input.createdById,
          numero,
          numeroDia,
          offlineId: input.offlineId,
        },
        tx,
      )

      // 9. Create EmbarqueProducto records
      for (const [producto, cargadas] of Object.entries(input.carga)) {
        if (cargadas > 0) {
          await this.productoRepo.create(
            {
              embarqueId: embarque.id.value,
              producto: producto as ProductCode,
              cargadas,
              devueltas: 0,
              cambios: 0,
              rotas: 0,
            },
            tx,
          )
        }
      }

      // FASE 8 (dual-write, ADR-STOCK-001 / ADR-FISICO-001): registrar la carga
      // en el ledger físico. EmbarqueCargaProducto.cantidad es el HECHO FÍSICO
      // de la carga; availabilityBasis es metadata de validación (§10), NO stock.
      const embarqueCarga = await tx.embarqueCarga.create({
        data: {
          embarqueId: embarque.id.value,
          // No inventar vehículo histórico (§15): el vehículo real no se
          // registra hoy; se deja null.
          vehiculo: null,
          capacidadKg,
          availabilityBasis: input.availabilityBasis ?? 'ESTIMATED',
          productos: {
            create: Object.entries(input.carga)
              .filter(([, cant]) => cant > 0)
              .map(([producto, cantidad]) => ({
                producto,
                cantidad,
              })),
          },
        },
      })

      // F5 (convergencia CARGA/RECARGA v1.1): ADR-FISICO-001 define `CARGA`
      // como uno de los 10 TipoMovimiento del ledger físico ("+ custodia del
      // vehículo/carga"); ADR-STOCK-001 dice explícitamente que el hecho de
      // carga debe quedar reflejado "posteriormente" en ese ledger, además
      // de `EmbarqueCargaProducto` (que sigue siendo el HECHO FÍSICO — esto
      // es un espejo, nunca una segunda fuente). Granularidad (un movimiento
      // por producto) y `cargaId` (auto-referenciado a esta misma carga)
      // verificados contra evidencia estructural independiente del cierre:
      // ver docs/AGUA_BAMBU_F5_CONVERGENCIA_CARGA_RECARGA_v1.0.md §4.
      // `calcularDiscrepancia()`/la conciliación de control siguen leyendo
      // exclusivamente `EmbarqueProducto`/`Carga` — esto no las toca.
      for (const [producto, cantidad] of Object.entries(input.carga)) {
        if (cantidad > 0) {
          await tx.embarqueMovimiento.create({
            data: {
              embarqueId: embarque.id.value,
              cargaId: embarqueCarga.id,
              tipo: 'CARGA',
              producto,
              cantidad,
              destino: 'VEHICULO',
            },
          })
        }
      }

      // Re-fetch embarque with productos
      const embarqueConProductos = await this.embarqueRepo.findById(embarque.id.value, tx)
      if (!embarqueConProductos) {
        throw new Error('EMBARQUE_NOT_FOUND_AFTER_CREATE')
      }

      return EmbarqueDTOMapper.toDetalle(embarqueConProductos)
    })
  }
}
