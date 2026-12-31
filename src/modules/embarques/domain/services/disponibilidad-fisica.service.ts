/**
 * Disponibilidad física del embarque en vivo (F5 P1-B, #311).
 *
 * Responde, sin escribir nada: de lo que se cargó al vehículo, ¿cuánto sigue a bordo (custodia), cuánto está
 * comprometido con pedidos aún sin entregar y cuánto queda libre para vender en la calle?
 *
 *   custodia (A) = cargado − salidas en vivo
 *   comprometido (B) = Σ (pendiente con precio + pendiente de regalo) de los pedidos activos
 *   libre (C) = A − B        (negativo = hay más prometido que mercancía a bordo)
 *
 * Decisión del PO (2026-11-02, #311): las salidas reales de una Sustitución (CAMBIO) SÍ descuentan lo disponible:
 * es lo físico, una paca entregada en un cambio ya no está en el camión.
 *
 * Fuentes de las SALIDAS, sin contar nada dos veces (docs/AGUA_BAMBU_F5_P1B_CAPACIDAD_FISICA_v1.0.md y el
 * comentario de #311 del 2026-10-14):
 *  1. Ledger (`EmbarqueMovimiento`, origen VEHICULO): ENTREGA, VENTA_RUTA, PROMOCION, DESCARTE, CUSTODY_TRANSFER
 *     y AJUSTE_AUTORIZADO DECREASE. Aquí entran las sustituciones (ENTREGA sin `captura`) y el botellón manual.
 *  2. Pedido (`PedidoItem.cantEntrega`), SOLO para PACA_AGUA, PACA_HIELO, BOLSA_AGUA y BOLSA_HIELO y solo mientras el
 *     embarque no está cerrado (al cerrar, el cierre escribe todo en el ledger):
 *       - embarque en modo «entrega viva»: `/entrega` ya escribió el evento atribuido, así que los pedidos
 *         normales NO se leen (se duplicaría); solo las ventas libres sin evento, que hoy no escriben en vivo (#354).
 *       - embarque anterior a la entrega viva: la lectura Prisma reutiliza la atribución del cierre, con cantidades de PedidoItem.
 *  3. BOTELLÓN (#353): ya no hay entrega manual suelta, así que se lee igual que los demás productos. Excepción: un
 *     embarque con una entrega manual de botellón ANTERIOR a #353 (`metadata.tipoEnvase = 'ENTREGADO'`) sigue con
 *     la regla vieja (solo ledger), para no contar dos veces lo que esa entrega manual ya restó.
 *  4. Un pedido cuyo botellón se recogió vacío EN ESTE embarque (recogida atribuida, #353) no se promete desde este
 *     camión: se devuelve lleno en otro embarque.
 *
 * Límites (documentados, no resueltos aquí):
 *  - RETORNO no suma a lo disponible: hoy el botellón recogido (vacío) también es un RETORNO y no es mercancía
 *    para vender; ignorarlo nunca sobreestima lo libre.
 *  - El cliente genérico de lectura conserva la proyección histórica aproximada para pruebas sin historial;
 *    la lectura Prisma descuenta lo de misiones anteriores y suma los pedidos soltados por entrega parcial.
 */

import type { Prisma } from '@prisma/client'
import { CAPTURA_ENTREGA_PEDIDO, embarqueUsaEntregaVivaPorFlag, leerMetadata } from '@/lib/entrega-fisica-viva'
import { emptyStock, type StockSnapshot } from '@/lib/embarque-capacidad'
import { buildPedidoLegacyFields } from '@/lib/pedido-legacy'
import { SalidasMisionService } from './salidas-mision.service'
import { seleccionarFuenteCarga, leerConciliacionesCarga, proyectarCarga } from '@/lib/conciliacion-carga'
import { leerReservaParcial, pendienteReservado, ReservaParcialError } from './reserva-parcial.service'

type ProductCode = keyof StockSnapshot

export const PRODUCTOS_DISPONIBILIDAD: ProductCode[] = ['PACA_AGUA', 'PACA_HIELO', 'BOTELLON', 'BOLSA_AGUA', 'BOLSA_HIELO']

/** Productos cuyas entregas en vivo, antes del cierre, solo viven en el Pedido (no en el ledger). */
const PRODUCTOS_DESDE_PEDIDO: ProductCode[] = ['PACA_AGUA', 'PACA_HIELO', 'BOLSA_AGUA', 'BOLSA_HIELO', 'BOTELLON']

export const TIPOS_SALIDA = ['ENTREGA', 'VENTA_RUTA', 'PROMOCION', 'DESCARTE', 'CUSTODY_TRANSFER'] as const

export type ModoDisponibilidad = 'VIVO' | 'ANTERIOR' | 'CERRADO'

export interface DisponibilidadFisica {
  embarqueId: string
  modo: ModoDisponibilidad
  /** (A) a bordo ahora. */
  custodia: StockSnapshot
  /** (B) prometido a pedidos que aún no se entregan. */
  comprometido: StockSnapshot
  /** (C) = A − B. Puede ser negativo. */
  disponible: StockSnapshot
  /** Detalle de lo que salió, para explicar la cifra. */
  salidas: { ledger: StockSnapshot; pedidos: StockSnapshot }
  /** Productos con más prometido que mercancía a bordo (C < 0). */
  sobrecomprometidos: ProductCode[]
}

/** Lo mínimo del cliente de Prisma que esta lectura necesita (transacción o cliente global). */
export interface ClienteDisponibilidad {
  embarque: {
    findUnique(args: unknown): Promise<{ id: string; estado: string; createdAt: Date } | null>
  }
  embarqueCargaProducto: {
    findMany(args: unknown): Promise<Array<{ producto: string; cantidad: number }>>
  }
  embarqueMovimiento: {
    findMany(args: unknown): Promise<Array<{ tipo: string; producto: string; cantidad: number; origen: string | null; metadata: unknown }>>
    count(args: unknown): Promise<number>
  }
  pedido: {
    findMany(args: unknown): Promise<Array<{
      id: string
      origen: string
      estadoEntrega: string
      reservaParcialEmbarque?: unknown
      items: Array<{ id?: string; producto: string; cantPedido: number; cantEntrega: number; cantRegaloPedido: number; cantRegaloEntrega: number }>
    }>>
  }
}

export class EmbarqueNoEncontradoError extends Error {
  readonly code = 'EMBARQUE_NO_ENCONTRADO'
  constructor(embarqueId: string) {
    super(`Embarque ${embarqueId} no encontrado`)
  }
}

const esProducto = (p: string): p is ProductCode => (PRODUCTOS_DISPONIBILIDAD as string[]).includes(p)
const ESTADOS_SIN_PENDIENTE = ['ENTREGADO', 'CANCELADO', 'ANULADO', 'NO_ENTREGADO']

export async function calcularDisponibilidadFisica(client: ClienteDisponibilidad, embarqueId: string, leerSalidasLegadas?: () => Promise<StockSnapshot>, leerCargas?: () => Promise<Array<{ producto: string; cantidad: number }>>): Promise<DisponibilidadFisica> {
  const embarque = await client.embarque.findUnique({ where: { id: embarqueId }, select: { id: true, estado: true, createdAt: true } })
  if (!embarque) throw new EmbarqueNoEncontradoError(embarqueId)

  const [cargas, movimientos, atribuidos, pedidos] = await Promise.all([
    leerCargas ? leerCargas() : client.embarqueCargaProducto.findMany({ where: { carga: { embarqueId } }, select: { producto: true, cantidad: true } }),
    client.embarqueMovimiento.findMany({
      where: { embarqueId, tipo: { in: [...TIPOS_SALIDA, 'AJUSTE_AUTORIZADO', 'RETORNO'] } },
      select: { tipo: true, producto: true, cantidad: true, origen: true, metadata: true },
    }),
    client.embarqueMovimiento.count({
      where: { embarqueId, tipo: { in: ['ENTREGA','PROMOCION'] }, metadata: { path: ['captura'], equals: CAPTURA_ENTREGA_PEDIDO } },
    }),
    client.pedido.findMany({
      where: { embarqueId },
      select: { id: true, origen: true, estadoEntrega: true, reservaParcialEmbarque: true, items: { select: { id: true, producto: true, cantPedido: true, cantEntrega: true, cantRegaloPedido: true, cantRegaloEntrega: true } } },
    }),
  ])

  const legadoAtribuido = modoDisponibilidad(embarque, atribuidos) === 'ANTERIOR' && leerSalidasLegadas
    ? await leerSalidasLegadas() : null
  return proyectarDisponibilidadFisica({ embarque, cargas, movimientos, atribuidos, pedidos, legadoAtribuido })
}

type EmbarqueDisponibilidad = NonNullable<Awaited<ReturnType<ClienteDisponibilidad['embarque']['findUnique']>>>
type CargasDisponibilidad = Awaited<ReturnType<ClienteDisponibilidad['embarqueCargaProducto']['findMany']>>
type MovimientosDisponibilidad = Awaited<ReturnType<ClienteDisponibilidad['embarqueMovimiento']['findMany']>>
type PedidosDisponibilidad = Awaited<ReturnType<ClienteDisponibilidad['pedido']['findMany']>>

export function modoDisponibilidad(embarque: EmbarqueDisponibilidad, atribuidos: number): ModoDisponibilidad {
  if (embarque.estado === 'CERRADO') return 'CERRADO'
  return embarqueUsaEntregaVivaPorFlag(embarque.createdAt) || atribuidos > 0 ? 'VIVO' : 'ANTERIOR'
}

/** #1347: única aritmética física para el lector individual y el lector por lote.
 * La evidencia de otras misiones ya fue atribuida por el lector canónico. */
export function proyectarDisponibilidadFisica({
  embarque, cargas, movimientos, atribuidos, pedidos, legadoAtribuido,
}: {
  embarque: EmbarqueDisponibilidad
  cargas: CargasDisponibilidad
  movimientos: MovimientosDisponibilidad
  atribuidos: number
  pedidos: PedidosDisponibilidad
  legadoAtribuido?: StockSnapshot | null
}): DisponibilidadFisica {
  const cerrado = embarque.estado === 'CERRADO'
  const modo = modoDisponibilidad(embarque, atribuidos)

  // Lo cargado (CARGA + RECARGA).
  const cargado = emptyStock()
  for (const c of cargas) if (esProducto(c.producto)) cargado[c.producto] += c.cantidad

  // Salidas por el ledger y pedidos con evento atribuido (para no volver a leer su Pedido).
  const salidasLedger = emptyStock()
  const pedidosConEvento = new Set<string>()
  const pedidosBotellonRecogido = new Set<string>()
  let entregaManualBotellon = false
  for (const m of movimientos) {
    const meta = leerMetadata(m.metadata)
    if (m.tipo === 'RETORNO') {
      // RETORNO no suma ni resta lo disponible (ver cabecera); solo marca la recogida atribuida (#353).
      if (m.producto === 'BOTELLON' && meta.tipoEnvase === 'RECOGIDO' && meta.pedidoId) pedidosBotellonRecogido.add(meta.pedidoId)
      continue
    }
    if (meta.posCierre) continue // evento tardío: conciliación post-cierre, no de esta misión
    if (m.tipo === 'ENTREGA' && m.producto === 'BOTELLON' && meta.tipoEnvase === 'ENTREGADO' && !meta.captura) entregaManualBotellon = true
    if (meta.captura === CAPTURA_ENTREGA_PEDIDO && meta.pedidoId) pedidosConEvento.add(meta.pedidoId)
    if (!esProducto(m.producto)) continue
    if (m.tipo === 'AJUSTE_AUTORIZADO') {
      const efecto = (m.metadata as { effect?: string } | null)?.effect
      if (efecto === 'DECREASE') salidasLedger[m.producto] += m.cantidad
      else if (efecto === 'INCREASE') salidasLedger[m.producto] -= m.cantidad
      continue
    }
    // CUSTODY_TRANSFER solo resta si el vehículo es el origen; el resto de tipos son salidas del vehículo por definición.
    if (m.tipo === 'CUSTODY_TRANSFER' && m.origen !== 'VEHICULO') continue
    salidasLedger[m.producto] += m.cantidad
  }

  // Salidas que aún solo viven en el Pedido (ver cabecera). Cerrado: ya están en el ledger.
  const salidasPedidos = emptyStock()
  // Salidas ordinarias legadas: misma autoridad por misión que conciliación.
  if (legadoAtribuido) Object.assign(salidasPedidos, legadoAtribuido)
  if (entregaManualBotellon) salidasPedidos.BOTELLON = 0
  const comprometido = emptyStock()
  for (const p of pedidos) {
    const activo = !ESTADOS_SIN_PENDIENTE.includes(p.estadoEntrega)
    const leeEntregas = !legadoAtribuido && !cerrado && (modo !== 'VIVO' || (p.origen === 'VENTA_LIBRE' && !pedidosConEvento.has(p.id)))
    // La reserva sólo cambia el compromiso, no las salidas reales.
    const reserva=activo?leerReservaParcial(p.reservaParcialEmbarque):null
    const reservadas=reserva?pendienteReservado(reserva,embarque.id,p.items.map(i=>{
      if(!i.id)throw new ReservaParcialError('RESERVA_OBSOLETA')
      return {...i,id:i.id}
    })):null
    for (const it of p.items) {
      if (!esProducto(it.producto)) continue
      const desdePedido = PRODUCTOS_DESDE_PEDIDO.includes(it.producto) && !(it.producto === 'BOTELLON' && entregaManualBotellon)
      if (leeEntregas && desdePedido && p.estadoEntrega !== 'CANCELADO' && p.estadoEntrega !== 'ANULADO') {
        salidasPedidos[it.producto] += it.cantEntrega
      }
      const seDevuelveEnOtroEmbarque = it.producto === 'BOTELLON' && pedidosBotellonRecogido.has(p.id)
      if (activo && !seDevuelveEnOtroEmbarque) {
        // #452/#795: se promete producto físico, incluido el regalo pendiente.
        // Se limita cada componente por separado: un excedente de una parte
        // no libera indebidamente mercancía comprometida de la otra.
        const reservado=reservadas?.find(x=>x.itemId===it.id)
        comprometido[it.producto] += reservado ? reservado.cantidad+reservado.regalo
          : Math.max(0, it.cantPedido - it.cantEntrega)+Math.max(0, it.cantRegaloPedido - it.cantRegaloEntrega)
      }
    }
  }

  const custodia = emptyStock()
  const disponible = emptyStock()
  const sobrecomprometidos: ProductCode[] = []
  for (const prod of PRODUCTOS_DISPONIBILIDAD) {
    custodia[prod] = cargado[prod] - salidasLedger[prod] - salidasPedidos[prod]
    disponible[prod] = custodia[prod] - comprometido[prod]
    if (disponible[prod] < 0) sobrecomprometidos.push(prod)
  }

  return { embarqueId: embarque.id, modo, custodia, comprometido, disponible, salidas: { ledger: salidasLedger, pedidos: salidasPedidos }, sobrecomprometidos }
}

/** PedidoItem prevalece sobre el espejo legado para salidas de otras misiones. */
export function proyectarPedidoLegacyFisico<T extends { canal: string; items: Array<{ producto: string; cantPedido: number; cantEntrega: number }> }>(p: T) {
  const porProducto = new Map<string, { producto: string; cantidad: number; cantEntrega: number }>()
  for (const i of p.items) {
    const previo = porProducto.get(i.producto) ?? { producto: i.producto, cantidad: 0, cantEntrega: 0 }
    previo.cantidad += i.cantPedido
    previo.cantEntrega += i.cantEntrega
    porProducto.set(i.producto, previo)
  }
  return { ...p, ...buildPedidoLegacyFields([...porProducto.values()], p.canal === 'PUNTO' ? 'PUNTO' : 'DOMICILIO') }
}

/** Misma lectura sobre un cliente de Prisma o una transacción (un solo cast, aquí). */
export function calcularDisponibilidadFisicaPrisma(
  db: Prisma.TransactionClient,
  embarqueId: string,
): Promise<DisponibilidadFisica> {
  return calcularDisponibilidadFisica(db as unknown as ClienteDisponibilidad, embarqueId, async () => {
    const pedidos = await db.pedido.findMany({
      where: { embarqueId, estadoEntrega: { notIn: ['CANCELADO','ANULADO'] } },
      include: { items: true, factura: { select: { id: true } } },
    })
    // PedidoItem es la fuente de la disponibilidad física (#311). Los
    // campos legacy pueden estar desfasados: proyectarlos antes de descontar
    // los acumulados de otras misiones, sin escribir ni sumar dos fuentes.
    const proyectados = pedidos.map(proyectarPedidoLegacyFisico)
    return new SalidasMisionService().entregadasLegadas(db, embarqueId, proyectados, [], [], true)
  }, async () => {
    const e = await db.embarque.findUnique({ where: { id: embarqueId }, select: seleccionarFuenteCarga })
    if (!e) return []
    const registros = await leerConciliacionesCarga(db, [embarqueId])
    return PRODUCTOS_DISPONIBILIDAD.flatMap(producto => proyectarCarga(e, producto, registros).cargas.map(c=>({ producto, cantidad: c.cantidad })))
  })
}
