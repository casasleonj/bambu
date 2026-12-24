import type { Prisma } from '@prisma/client'
import { emptyStock } from '@/lib/embarque-capacidad'
import { EDICION_CARGA } from '@/lib/edicion-carga'
import { seleccionarFuenteCarga, leerConciliacionesCarga, proyectarCarga } from '@/lib/conciliacion-carga'
import { PRODUCTOS_DISPONIBILIDAD } from './disponibilidad-fisica.service'

export class CargaBodegaError extends Error { readonly code = 'CARGA_NO_VERIFICADA' }

type Linea = { producto: string; cargadas: number }

/** Reconcilia solo la carga acumulada (no la custodia neta). No intenta
 * reparar espejos históricamente divergentes ni mezcla otros ajustes. */
export async function verificarEspejoCarga(
  tx: Prisma.TransactionClient,
  embarqueId: string,
  actuales: Linea[],
): Promise<void> {
  const e = await tx.embarque.findUnique({ where: { id: embarqueId }, select: seleccionarFuenteCarga })
  if (!e || !e.cargas.length) throw new CargaBodegaError('No hay carga registrada para reconciliar.')
  const registros = await leerConciliacionesCarga(tx, [embarqueId])
  for (const producto of PRODUCTOS_DISPONIBILIDAD) {
    const p = proyectarCarga({...e, productos: actuales}, producto, registros)
    if (p.invalida || p.discrepancia) throw new CargaBodegaError('La carga registrada y su historial no coinciden. Revisa antes de modificarla.')
  }
}

/** Ajuste de cantidad declarada antes del despacho. No reescribe la carga inicial
 * ni crea una segunda CARGA. El espejo de compatibilidad se actualiza en la
 * misma transacción; si ya divergía sin evidencia, se exige revisión. */
export async function ajustarCargaAbierta(
  tx: Prisma.TransactionClient,
  embarqueId: string,
  actuales: Linea[],
  nuevas: Linea[],
  actorId: string,
  capacidadKg: number,
): Promise<boolean> {
  const anterior = emptyStock(), siguiente = emptyStock()
  for (const p of actuales) if (p.producto in anterior) anterior[p.producto as keyof typeof anterior] = p.cargadas
  for (const p of nuevas) if (p.producto in siguiente) siguiente[p.producto as keyof typeof siguiente] = p.cargadas
  const cambiados = PRODUCTOS_DISPONIBILIDAD.filter(p => anterior[p] !== siguiente[p])
  if (!cambiados.length) return false
  if (!actorId) throw new CargaBodegaError( 'No se pudo verificar quién autorizó el cambio de carga.')
  const cargaRegistrada = await tx.embarqueCarga.findFirst({ where: { embarqueId }, select: { id: true } })
  if (!cargaRegistrada) {
    if (PRODUCTOS_DISPONIBILIDAD.some(p => anterior[p] !== 0) || await tx.embarqueMovimiento.count({where:{embarqueId}}))
      throw new CargaBodegaError('La carga anterior no tiene una procedencia física verificable. Revisa antes de modificarla.')
    const inicial = await tx.embarqueCarga.create({data:{embarqueId,capacidadKg,productos:{create:cambiados.filter(p=>siguiente[p]>0).map(producto=>({producto,cantidad:siguiente[producto]}))}}})
    await tx.embarqueMovimiento.createMany({data:cambiados.filter(p=>siguiente[p]>0).map(producto=>({embarqueId,cargaId:inicial.id,tipo:'CARGA',producto,cantidad:siguiente[producto],destino:'VEHICULO',userId:actorId}))})
    return true
  }
  await verificarEspejoCarga(tx, embarqueId, actuales)
  await tx.embarqueMovimiento.createMany({data:cambiados.map(producto=>{
    const delta=siguiente[producto]-anterior[producto]
    return {embarqueId,tipo:'AJUSTE_AUTORIZADO',producto,cantidad:Math.abs(delta),
      ...(delta>0?{destino:'VEHICULO'}:{origen:'VEHICULO'}),
      metadata:{effect:delta>0?'INCREASE':'DECREASE',motivo:EDICION_CARGA,antes:anterior[producto],despues:siguiente[producto]},
      authorization:EDICION_CARGA,userId:actorId}
  })})
  return true
}
