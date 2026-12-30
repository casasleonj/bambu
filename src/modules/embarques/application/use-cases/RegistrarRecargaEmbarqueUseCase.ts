import { bloquearTrabajadoresRepartoTx, exigirTrabajadorAptoReparto } from '@/lib/trabajador-reparto'
import { Prisma } from '@prisma/client'
import { withAdvisoryLock, acquireAdvisoryLockTx } from '@/lib/locks'
import { bloquearStockBodegaTx } from '@/lib/stock'
import { logAudit } from '@/lib/audit'
import { Carga, PRODUCT_CODES, type CargaData, type ProductCode } from '../../domain/value-objects/Carga'
import { EmbarqueValidationService } from '../../domain/services/embarque-validation.service'
import { CargaBodegaError, verificarEspejoCarga } from '../../domain/services/carga-bodega.service'
import { CompromisoFisicoError, leerCapacidadComprometida } from '../../domain/services/compromiso-fisico.service'
import { StockValidator } from '../../infrastructure/stock/StockValidator'
import { PREFIJO_ALTA_EMBARQUE } from '../../domain/repositories/IEmbarqueRepository'

export class RecargaEmbarqueError extends Error {
  constructor(readonly code: 'EMBARQUE_NO_ENCONTRADO' | 'EMBARQUE_NO_ACTIVO' | 'CAPACIDAD_INSUFICIENTE' | 'STOCK_INSUFICIENTE' | 'REFERENCIA_DISTINTA', message: string) { super(message) }
}

export interface RegistrarRecargaInput {
  embarqueId: string
  carga: CargaData
  actorId: string
  offlineId: string
  maxUnidades: number
  tipoRegistro?: 'RECARGA_FISICA' | 'CARGA_OMITIDA'
  motivoRegistro?: string
}

const lineas = (carga: CargaData) => Object.entries(carga).filter(([, cantidad]) => cantidad > 0).map(([producto, cantidad]) => ({ producto, cantidad }))
const cargaIgual = (carga: CargaData, productos: { producto: string; cantidad: number }[]) =>
  lineas(carga).length === productos.length && productos.every(p => carga[p.producto as ProductCode] === p.cantidad)

/** #452: registra una carga física adicional autorizada, nunca una promesa de pedido.
 * CIERRE antes de CARGA, para que no aparezca una recarga después de conciliar.
 * CargaProducto es la autoridad; movimiento RECARGA es el evento de custodia. */
export class RegistrarRecargaEmbarqueUseCase {
  private readonly validacion = new EmbarqueValidationService()
  private readonly stock = new StockValidator()

  async execute(input: RegistrarRecargaInput) {
    if (input.offlineId.startsWith(PREFIJO_ALTA_EMBARQUE))
      throw new RecargaEmbarqueError('REFERENCIA_DISTINTA', 'La referencia está reservada para el alta inicial.')
    const productos = lineas(input.carga)
    const motivo = input.motivoRegistro?.trim()
    if (input.tipoRegistro === 'CARGA_OMITIDA' ? !motivo || motivo.length < 3 || motivo.length > 250 : !!motivo)
      throw new RecargaEmbarqueError('REFERENCIA_DISTINTA', 'Indica el motivo de la mercancía omitida.')
    if (!input.actorId || !input.offlineId || !productos.length || Object.values(input.carga).some(n => !Number.isSafeInteger(n) || n < 0))
      throw new RecargaEmbarqueError('CAPACIDAD_INSUFICIENTE', 'Indica una cantidad de recarga válida y su referencia.')
    try {
      return await withAdvisoryLock('CIERRE', input.embarqueId, async tx => {
        await acquireAdvisoryLockTx(tx, 'EMBARQUE_CARGA', input.embarqueId)
        const previa = await tx.embarqueCarga.findUnique({ where: { offlineId: input.offlineId }, include: { productos: true, movimientos: true } })
        if (previa) {
          if (previa.embarqueId !== input.embarqueId || !cargaIgual(input.carga, previa.productos) ||
              previa.movimientos.length !== productos.length || previa.movimientos.some(m => {
                const md: Prisma.JsonObject = m.metadata && typeof m.metadata === 'object' && !Array.isArray(m.metadata) ? m.metadata : {}
                return m.tipo !== 'RECARGA' || m.userId !== input.actorId ||
                  (md.tipoRegistro ?? 'RECARGA_FISICA') !== (input.tipoRegistro ?? 'RECARGA_FISICA') ||
                  (md.motivoRegistro ?? null) !== (motivo ?? null)
              }))
            throw new RecargaEmbarqueError('REFERENCIA_DISTINTA', 'Esta referencia corresponde a otra recarga. Verifica antes de reintentar.')
          return { cargaId: previa.id, deduped: true }
        }
        const embarque = await tx.embarque.findUnique({ where: { id: input.embarqueId }, include: { trabajador: true } })
        if (!embarque) throw new RecargaEmbarqueError('EMBARQUE_NO_ENCONTRADO', 'Embarque no encontrado.')
        if (embarque.estado !== 'ABIERTO' && embarque.estado !== 'EN_RUTA')
          throw new RecargaEmbarqueError('EMBARQUE_NO_ACTIVO', 'El embarque ya terminó; no admite recargas.')
        await bloquearTrabajadoresRepartoTx(tx, [embarque.trabajadorId])
        const trabajador = await tx.trabajador.findUniqueOrThrow({ where: { id: embarque.trabajadorId } })
        exigirTrabajadorAptoReparto(trabajador)
        const fisica = await leerCapacidadComprometida(tx, input.embarqueId)
        if (!fisica || Object.values(fisica.custodia).some(n => n < 0))
          throw new CompromisoFisicoError('CARGA_NO_VERIFICADA', 'No hay una custodia física verificable. Revisa la carga y entregas antes de recargar.')
        const espejoAntes = await tx.embarqueProducto.findMany({ where: { embarqueId: input.embarqueId } })
        await verificarEspejoCarga(tx, input.embarqueId, espejoAntes)
        const neta = new Carga({
          PACA_AGUA: fisica.custodia.PACA_AGUA + input.carga.PACA_AGUA,
          PACA_HIELO: fisica.custodia.PACA_HIELO + input.carga.PACA_HIELO,
          BOTELLON: fisica.custodia.BOTELLON + input.carga.BOTELLON,
          BOLSA_AGUA: fisica.custodia.BOLSA_AGUA + input.carga.BOLSA_AGUA,
          BOLSA_HIELO: fisica.custodia.BOLSA_HIELO + input.carga.BOLSA_HIELO,
        })
        const capacidadKg = trabajador.capacidadKg
        const errores = [...this.validacion.validarMaxUnidades(neta, input.maxUnidades).errors, ...this.validacion.validarCapacidadPeso(neta, capacidadKg).errors]
        if (errores.length) throw new RecargaEmbarqueError('CAPACIDAD_INSUFICIENTE', errores.join('; '))
        await bloquearStockBodegaTx(tx)
        const estimado = await this.stock.getStockEstimado(new Date(), tx)
        const acumuladaData = { ...input.carga }
        for (const p of PRODUCT_CODES) acumuladaData[p] += espejoAntes.find(i => i.producto === p)?.cargadas ?? 0
        const acumulada = new Carga(acumuladaData)
        // Sin estimación, la misión no puede reiniciar el tope de carga con
        // cada recarga. Con estimación vigente, se valida solo la salida nueva.
        const stock = this.validacion.validarStock(estimado ? new Carga(input.carga) : acumulada, estimado)
        if (!stock.valid) throw new RecargaEmbarqueError('STOCK_INSUFICIENTE', stock.errors.join('; '))
        const recarga = await tx.embarqueCarga.create({ data: { embarqueId: input.embarqueId, capacidadKg, offlineId: input.offlineId,
          availabilityBasis: 'ESTIMATED', productos: { create: productos } } })
        for (const p of productos) {
          await tx.embarqueMovimiento.create({ data: { embarqueId: input.embarqueId, cargaId: recarga.id, tipo: 'RECARGA',
            producto: p.producto, cantidad: p.cantidad, origen: 'ALMACEN', destino: 'VEHICULO', userId: input.actorId,
            authorization: 'RECARGA_ADMIN', metadata: { estadoEnCarga: embarque.estado, tieneEstimado: estimado !== null,
              ...(input.tipoRegistro ? { tipoRegistro: input.tipoRegistro } : {}),
              ...(motivo ? { motivoRegistro: motivo } : {}),
            } } })
          await tx.embarqueProducto.upsert({ where: { embarqueId_producto: { embarqueId: input.embarqueId, producto: p.producto } },
            update: { cargadas: { increment: p.cantidad } }, create: { embarqueId: input.embarqueId, producto: p.producto, cargadas: p.cantidad } })
        }
        // Los campos legacy solo reflejan las cantidades del espejo; nunca se suman dos veces.
        const espejo = await tx.embarqueProducto.findMany({ where: { embarqueId: input.embarqueId, producto: { in: ['PACA_AGUA','PACA_HIELO'] } } })
        await tx.embarque.update({ where: { id: input.embarqueId }, data: {
          pacasAgua: espejo.find(p => p.producto === 'PACA_AGUA')?.cargadas ?? 0,
          pacasHielo: espejo.find(p => p.producto === 'PACA_HIELO')?.cargadas ?? 0,
        } })
        await logAudit({ entidad: 'Embarque', registroId: input.embarqueId, accion: 'UPDATE', usuarioId: input.actorId,
          datos: { accion: 'RECARGA', cargaId: recarga.id, productos, tipoRegistro: input.tipoRegistro ?? 'RECARGA_FISICA', ...(motivo ? { motivoRegistro: motivo } : {}), custodiaAntes: fisica.custodia, custodiaDespues: neta.toJSON() } }, tx)
        return { cargaId: recarga.id, deduped: false }
      })
    } catch (error) {
      if (error instanceof CargaBodegaError) throw new CompromisoFisicoError(error.code, error.message)
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' && Array.isArray(error.meta?.target) && error.meta.target.includes('offlineId'))
        throw new RecargaEmbarqueError('REFERENCIA_DISTINTA', 'La referencia ya se utilizó. Verifica la recarga antes de reintentar.')
      throw error
    }
  }
}
