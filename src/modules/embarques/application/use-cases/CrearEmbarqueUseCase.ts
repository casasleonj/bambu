import { exigirTrabajadorAptoReparto } from '@/lib/trabajador-reparto'
/**
 * CrearEmbarqueUseCase.
 *
 * Creates a new embarque with stock and capacity validation.
 */

import { claveAltaEmbarque, PREFIJO_ALTA_EMBARQUE, type IEmbarqueRepository } from '../../domain/repositories/IEmbarqueRepository'
import type { ITrabajadorEmbarqueRepository } from '../../domain/repositories/ITrabajadorEmbarqueRepository'
import type { IStockEmbarqueRepository } from '../../domain/repositories/IStockEmbarqueRepository'
import type { IEmbarqueProductoRepository } from '../../domain/repositories/IEmbarqueProductoRepository'
import { EmbarqueValidationService } from '../../domain/services/embarque-validation.service'
import { Carga, type ProductCode } from '../../domain/value-objects/Carga'
import type { CrearEmbarqueInput, EmbarqueDetalleDTO } from '../dto'
import { EmbarqueDTOMapper } from '../dto/EmbarqueDTOMapper'
import type { ITransactionManager } from '../../infrastructure/transactions/PrismaTransactionManager'
import { bloquearStockBodegaTx } from '@/lib/stock'
import { acquireAdvisoryLockTx } from '@/lib/locks'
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
    // FASE 0 (ADR-CONCURRENCIA-001, §6): lock por trabajador-día.
    // Conserva el lock de altas/reintentos y la bodega compartida.
    // numeroDia es el folio legado de creación; numeroViajeDia se asigna al despacho.
    const offlineId = input.offlineId?.trim() || undefined
    if (offlineId?.startsWith(PREFIJO_ALTA_EMBARQUE)) throw new Error('EMBARQUE_REFERENCIA_DISTINTA')
    if (input.versionAlta === 2 && !offlineId) throw new Error('EMBARQUE_CLAVE_ALTA_REQUERIDA')
    const fechaStr = startOfDayBogota().toISOString().slice(0, 10)
    return this.txManager.executeWithLock('EMBARQUE_CARGA', `${input.trabajadorId}:${fechaStr}`, async (tx) => {
      // 0. Dedup offline-first (ADR-OFFLINE-001): si ya existe un embarque
      // creado con el mismo offlineId (replay tras reconexión), devolvemos el
      // existente en vez de crear un duplicado.
      if (offlineId) {
        // También serializa una referencia repetida entre fechas o repartidores.
        await acquireAdvisoryLockTx(tx, 'EMBARQUE_CARGA', claveAltaEmbarque(offlineId))
        const existente = await this.embarqueRepo.findByOfflineId(offlineId, tx, { soloAlta: input.versionAlta === 2, carga: input.carga })
        if (existente) {
          if (existente.trabajadorId !== input.trabajadorId) throw new Error('EMBARQUE_REFERENCIA_DISTINTA')
          return EmbarqueDTOMapper.toDetalle(existente)
        }
      }

      // 1. Validate worker has moto
      const trabajador = await this.trabajadorRepo.findById(input.trabajadorId, tx)
      if (!trabajador) {
        throw new Error('TRABAJADOR_NOT_FOUND')
      }

      exigirTrabajadorAptoReparto(trabajador)

      // 2. Build carga
      const carga = new Carga(input.carga)

      // 3. Validate max units
      const unitsValidation = this.validation.validarMaxUnidades(carga, input.maxUnidades)
      if (!unitsValidation.valid) {
        throw new Error(unitsValidation.errors.join(', '))
      }

      // 4. Validate weight capacity
      const capacidadKg = trabajador.capacidadKg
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

      // Decisión PO 2026-12-28: se pueden preparar varias cargas independientes
      // de un mismo repartidor, incluso mientras una anterior esté en ruta.
      // La creación sigue validando/reservando bodega y capacidad individual.
      // El límite de UNA misión EN_RUTA lo aplica exclusivamente el despacho
      // transaccional (prepararDespachoJornada); crear ABIERTO no es despachar.

      // Compatibilidad: una cola anterior a este cambio puede conservar una
      // referencia de alta ya sobrescrita por un despacho. No inferimos que
      // es una preparación nueva: mantenemos el guard anterior para v1.
      // Solo la UI nueva declara v2 con clave estable; el planificador conserva
      // versión legada por sus reintentos históricos.
      if (input.versionAlta !== 2 && await this.embarqueRepo.findByTrabajadorAndFecha(input.trabajadorId, startOfDayBogota(), tx)) {
        throw new Error('EMBARQUE_CLAVE_ALTA_REQUERIDA')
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
          offlineId,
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
          ...(offlineId ? { offlineId: claveAltaEmbarque(offlineId) } : {}),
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
