/**
 * SalidasMisionService (PR-1C — AB-ALS-EMB-2026-10-13, Adenda v1.2 §3.2).
 *
 * Calcula qué salió físicamente del vehículo en ESTA misión a partir del ledger
 * (`EmbarqueMovimiento`), en vez del acumulado comercial `pedidosRaw.cXEnt`.
 * Solo aplica a embarques en modo "entrega viva" (ver `@/lib/entrega-fisica-viva`).
 * Detalle del contrato en docs/incidentes/PR1BC_ENTREGA_FISICA_VIVA_2026-10-14.md.
 */

import { acquireAdvisoryLockTx } from '@/lib/locks'
import type { Prisma } from '@prisma/client'
import { leerEntregasRegalosDeMisiones, type EntregaConsulta } from '@/lib/entregas-consulta'
import { EvidenciaEntregaMisionError, leerEntregasLegadasMisiones, leerHechosPreviasCanonicas, restarMisionesAnteriores, type EntregadoPorCampo } from '@/lib/entregado-misiones-anteriores'
import {
  CAPTURA_ENTREGA_PEDIDO,
  embarqueUsaEntregaVivaPorFlag,
  esEntregaDeMision,
  esEntregaSinAtribucion,
  leerMetadata,
} from '@/lib/entrega-fisica-viva'
import type { ProductCode } from '../value-objects/Carga'
import type { PedidoRawInput, EntregaDelCierre } from './procesar-pedido.service'

type TxOrPrisma = Prisma.TransactionClient

export interface VentaLibreCantidades {
  cPacaAgua?: number
  cPacaHielo?: number
  cBotellonFab?: number
  cBotellonDom?: number
  cBolsaAgua?: number
  cBolsaHielo?: number
}

export interface SalidasMision {
  /** Entregadas de la misión para la conciliación, por producto. */
  entregadas: Record<ProductCode, number>
  /** Lo que ESTE cierre escribe como ENTREGA (delta propio + ventas libres previas). */
  entregasCierre: Record<string, number>
}

export class SalidasMisionService {
  /**
   * Camino anterior (embarques sin modo vivo): entregadas = acumulado comercial
   * de los pedidos de la misión + ventas libres declaradas. Excepción histórica.
   */
  entregadasPorAcumulado(pedidosRaw: PedidoRawInput[], ventasLibres: VentaLibreCantidades[]): Record<ProductCode, number> {
    const e: Record<ProductCode, number> = { PACA_AGUA: 0, PACA_HIELO: 0, BOTELLON: 0, BOLSA_AGUA: 0, BOLSA_HIELO: 0 }
    for (const p of pedidosRaw) {
      e.PACA_AGUA += p.cPacaAguaEnt || 0
      e.PACA_HIELO += p.cPacaHieloEnt || 0
      e.BOTELLON += (p.cBotellonFabEnt || 0) + (p.cBotellonDomEnt || 0)
      e.BOLSA_AGUA += p.cBolsaAguaEnt || 0
      e.BOLSA_HIELO += p.cBolsaHieloEnt || 0
    }
    for (const v of ventasLibres) {
      e.PACA_AGUA += v.cPacaAgua || 0
      e.PACA_HIELO += v.cPacaHielo || 0
      e.BOTELLON += (v.cBotellonFab || 0) + (v.cBotellonDom || 0)
      e.BOLSA_AGUA += v.cBolsaAgua || 0
      e.BOLSA_HIELO += v.cBolsaHielo || 0
    }
    return e
  }

  /**
   * PR-1C: ¿este embarque cierra por el camino de "entrega viva"? Por fecha de
   * activación del flag, o porque YA tiene eventos `ENTREGA` atribuidos (un
   * rollback del flag a mitad de misión no puede volver a la lógica anterior sin
   * duplicar la salida). Embarques anteriores = excepción histórica.
   */
  async esModoVivo(client: TxOrPrisma, embarqueId: string, createdAt: Date): Promise<boolean> {
    if (embarqueUsaEntregaVivaPorFlag(createdAt)) return true
    const atribuidos = await client.embarqueMovimiento.count({
      where: { embarqueId, tipo: { in: ['ENTREGA', 'PROMOCION'] }, metadata: { path: ['captura'], equals: CAPTURA_ENTREGA_PEDIDO } },
    })
    return atribuidos > 0
  }

  /** Lo comercial de regalos en misiones anteriores sale de sus deltas explícitos,
   * no del acumulado actual de un pedido que pudo pasar por varias misiones. La
   * PROMOCION se lee aparte del ledger por el conciliador y no se duplica aquí. */
  async entregadasLegadas(
    client: TxOrPrisma,
    embarqueId: string,
    pedidosRaw: PedidoRawInput[],
    ventasLibres: VentaLibreCantidades[],
    entregasDelCierre: EntregaDelCierre[] = [],
    botellonFisico = false,
    previasCapturadas?: Awaited<ReturnType<SalidasMisionService['leerPreviasLegadas']>>,
  ): Promise<Record<ProductCode, number>> {
    const evidencia = previasCapturadas ?? await this.leerPreviasLegadas(client,embarqueId,pedidosRaw,botellonFisico)
    const hechos = await leerEntregasRegalosDeMisiones(client, [embarqueId])
    return this.proyectarEntregadasLegadas(pedidosRaw, ventasLibres, entregasDelCierre, evidencia.previas, evidencia.soltados, hechos)
  }

  async leerPreviasLegadas(client:TxOrPrisma,embarqueId:string,pedidosRaw:PedidoRawInput[],botellonFisico=false,creadaAt?:Date){
    const fecha = creadaAt ?? (await client.embarque.findUnique({where:{id:embarqueId},select:{createdAt:true}}))?.createdAt
    const sinRegalo=pedidosRaw.filter(p=>!p.items.some(i=>(i.cantRegaloPedido??0)>0))
    const lote=await leerEntregasLegadasMisiones(client,[{embarqueId,creadaAt:fecha,pedidos:sinRegalo,idsEnEmbarque:pedidosRaw.map(p=>p.id)}],
      botellonFisico,ids=>leerHechosPreviasCanonicas(client,ids))
    const evidencia = lote.get(embarqueId)!
    // El lector puede mostrar la incertidumbre, pero un escritor no debe
    // reutilizar el snapshot contradictorio para prometer mercancía o cerrar.
    // Replay válido se resuelve antes de llegar a este cálculo.
    if (evidencia.ambiguos.size) throw new EvidenciaEntregaMisionError()
    return evidencia
  }

  /** Misma aritmética del cierre y de la lectura en lote (#1347). */
  proyectarEntregadasLegadas(
    pedidosRaw: PedidoRawInput[], ventasLibres: VentaLibreCantidades[],
    entregasDelCierre: EntregaDelCierre[], previas: Map<string, EntregadoPorCampo>,
    soltados: EntregadoPorCampo, hechos: EntregaConsulta[],
  ): Record<ProductCode, number> {
    const conRegalo = new Set(pedidosRaw.filter(p => p.items.some(i => (i.cantRegaloPedido ?? 0) > 0)).map(p => p.id))
    const sinRegalo = pedidosRaw.filter(p => !conRegalo.has(p.id))
    const entregadas = this.entregadasPorAcumulado(sinRegalo.map(p => restarMisionesAnteriores(p, previas.get(p.id))), ventasLibres)
    // #1298/#437: `pedidosRaw` se leyó ANTES de procesar el cierre, así que su acumulado
    // no trae lo que este mismo cierre entrega. Sin este delta, 5 cargadas = 2
    // entregadas + 3 devueltas salía como faltante de 2 (y descuento al repartidor).
    // Los pedidos con regalo ya llegan por sus hechos de entrega (abajo).
    for (const d of entregasDelCierre) {
      if (!conRegalo.has(d.pedidoId) && d.producto in entregadas) entregadas[d.producto as ProductCode] += d.cantidad
    }
    // #447 (QA ronda 4, R4.2): + lo que se llevaron los pedidos que una entrega parcial en la calle soltó del embarque.
    entregadas.PACA_AGUA += soltados.cPacaAguaEnt
    entregadas.PACA_HIELO += soltados.cPacaHieloEnt
    entregadas.BOTELLON += soltados.cBotellonFabEnt + soltados.cBotellonDomEnt
    entregadas.BOLSA_AGUA += soltados.cBolsaAguaEnt
    entregadas.BOLSA_HIELO += soltados.cBolsaHieloEnt
    if (hechos.some(e => e.incompleto || !e.cantidades)) {
      throw new Error('REGALO_MISION_SIN_EVIDENCIA: las entregas con regalo de esta misión requieren conciliación; no se reconstruyen del acumulado del pedido.')
    }
    for (const e of hechos) for (const l of e.cantidades ?? []) {
      if (l.producto in entregadas) entregadas[l.producto as ProductCode] += l.cantidad - (l.cantidadRegalo ?? 0)
    }
    return entregadas
  }

  async bloquearPedidos(client: TxOrPrisma, embarqueId: string, adicionales: Iterable<string> = []): Promise<Set<string>> {
    const ids = await client.pedido.findMany({ where: { embarqueId }, select: { id: true }, orderBy: { id: 'asc' } })
    const conjunto = new Set([...ids.map(p => p.id), ...adicionales])
    for (const id of [...conjunto].sort()) await acquireAdvisoryLockTx(client, 'PEDIDO', id)
    return conjunto
  }

  /**
   * PR-1C (Adenda v1.2 §3.2 punto 7): salidas de la misión desde el ledger.
   *  - `entregadas` (conciliación) = eventos atribuidos de `/entrega` + entregas
   *    manuales de botellón + ventas libres previas sin evento + delta propio
   *    del cierre + ventas libres declaradas en el cierre.
   *  - `entregasCierre` = lo que ESTE cierre escribe como ENTREGA (delta propio
   *    + ventas libres previas), una sola vez.
   *  - Guarda B-09: si hay entregas SIN identidad verificable (manuales) y el
   *    total de salidas supera la carga, no se adivina cuál es duplicado: se
   *    rechaza para revisión. Nunca se deduplica por coincidencia de cantidad.
   */
  async calcular(
    client: TxOrPrisma,
    embarqueId: string,
    embarque: { productos: Array<{ producto: string; cargadas: number }> },
    pedidosRaw: PedidoRawInput[],
    entregasDelCierre: EntregaDelCierre[],
    ventasLibres: VentaLibreCantidades[],
  ): Promise<SalidasMision> {
    const productos: ProductCode[] = ['PACA_AGUA', 'PACA_HIELO', 'BOTELLON', 'BOLSA_AGUA', 'BOLSA_HIELO']
    const cero = (): Record<ProductCode, number> => ({ PACA_AGUA: 0, PACA_HIELO: 0, BOTELLON: 0, BOLSA_AGUA: 0, BOLSA_HIELO: 0 })

    const eventos = await client.embarqueMovimiento.findMany({
      where: { embarqueId, tipo: 'ENTREGA' },
      select: { producto: true, cantidad: true, metadata: true },
    })
    const promos = await client.embarqueMovimiento.findMany({
      where: { embarqueId, tipo: { in: ['PROMOCION', 'VENTA_RUTA'] } },
      select: { producto: true, cantidad: true },
    })

    const deMision = cero()
    const enLedger = cero()
    const sinIdentidad = new Set<string>()
    const pedidosConEvento = new Set<string>()
    for (const e of eventos) {
      const m = leerMetadata(e.metadata)
      if (m.posCierre) continue // evento tardío: conciliación post-cierre, no de esta misión
      if (!(e.producto in enLedger)) continue
      const prod = e.producto as ProductCode
      enLedger[prod] += e.cantidad
      if (esEntregaDeMision(e.metadata)) deMision[prod] += e.cantidad
      if (esEntregaSinAtribucion(e.metadata)) sinIdentidad.add(prod)
      if (m.captura === CAPTURA_ENTREGA_PEDIDO && m.pedidoId) pedidosConEvento.add(m.pedidoId)
    }

    // Ventas libres ya creadas en la misión (endpoint venta-libre): se crearon con
    // el vehículo en ruta, así que su entrega completa es salida de ESTA misión.
    // Si además tienen evento atribuido, ese evento ya las cuenta.
    const previas = cero()
    for (const p of pedidosRaw) {
      if (p.origen !== 'VENTA_LIBRE' || pedidosConEvento.has(p.id)) continue
      previas.PACA_AGUA += p.cPacaAguaEnt || 0
      previas.PACA_HIELO += p.cPacaHieloEnt || 0
      previas.BOTELLON += (p.cBotellonFabEnt || 0) + (p.cBotellonDomEnt || 0)
      previas.BOLSA_AGUA += p.cBolsaAguaEnt || 0
      previas.BOLSA_HIELO += p.cBolsaHieloEnt || 0
    }

    const delta = cero()
    for (const d of entregasDelCierre) if (d.producto in delta) delta[d.producto as ProductCode] += d.cantidad

    const vl = cero()
    for (const v of ventasLibres) {
      vl.PACA_AGUA += v.cPacaAgua || 0
      vl.PACA_HIELO += v.cPacaHielo || 0
      vl.BOTELLON += (v.cBotellonFab || 0) + (v.cBotellonDom || 0)
      vl.BOLSA_AGUA += v.cBolsaAgua || 0
      vl.BOLSA_HIELO += v.cBolsaHielo || 0
    }

    const otrasSalidas = cero()
    for (const m of promos) if (m.producto in otrasSalidas) otrasSalidas[m.producto as ProductCode] += m.cantidad

    const cargadas = cero()
    for (const prod of embarque.productos) if (prod.producto in cargadas) cargadas[prod.producto as ProductCode] = prod.cargadas

    const entregadas = cero()
    const entregasCierre: Record<string, number> = {}
    for (const prod of productos) {
      entregadas[prod] = deMision[prod] + previas[prod] + delta[prod] + vl[prod]
      entregasCierre[prod] = delta[prod] + previas[prod]
      const totalSalidas = enLedger[prod] + previas[prod] + delta[prod] + vl[prod] + otrasSalidas[prod]
      if (sinIdentidad.has(prod) && totalSalidas > cargadas[prod]) {
        throw new Error(
          `SALIDAS_EXCEDEN_CARGA: ${prod} registra ${totalSalidas} salidas físicas con ${cargadas[prod]} cargadas y hay entregas manuales sin identidad verificable; revise si una entrega quedó registrada dos veces antes de cerrar`,
        )
      }
    }
    return { entregadas, entregasCierre }
  }
  /**
   * #437: `ENTREGA` que escribe el cierre sin entrega viva. `entregadasLegadas` ya trae lo que entrega ESTE cierre e
   * incluye las ventas libres del cierre, que se escriben aparte como `VENTA_RUTA`: se quitan para no contarlas dos
   * veces en el ledger.
   */
  entregasLedgerLegado(entregadasLegadas: Record<ProductCode, number>, ventasLibres: VentaLibreCantidades[]): Record<ProductCode, number> {
    const vl = this.entregadasPorAcumulado([], ventasLibres)
    const total = { ...entregadasLegadas }
    for (const prod of Object.keys(total) as ProductCode[]) total[prod] -= vl[prod]
    return total
  }
}
