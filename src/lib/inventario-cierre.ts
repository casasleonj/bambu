import { revisarDiferenciaDocumental, revisarDiferenciaProduccionTardia, type ProduccionRevisionTurno } from './conteo-conciliacion-carga'
import { correccionesPreviasAlConteo } from './conciliacion-carga'
// #1029 HU-03-B — inventario final del día para el cierre: el último conteo del sellador menos lo que salió de la
// fábrica después de contar, más lo que volvió (`movimientoFabrica`). Sin salidas ni entradas es el conteo, como antes.
// Lo usan el resumen del cierre (para mostrarlo) y el POST del cierre (para recalcularlo bajo el lock y guardarlo).
import type { Prisma } from '@prisma/client'
import { calcularInventarioCalculado, diferenciasPropiasPorTurno } from './inventario-calculado'
import { movimientoFabrica, PRODUCTOS_INVENTARIO, type ProductoInventario } from './salidas-fabrica'
import { interpretarFotoBodega, deltaDesdeFoto } from './foto-bodega'
import { startOfDayInBogota, dayInBogota } from './date-helpers'

type Db = Pick<Prisma.TransactionClient, 'historial' | 'embarqueMovimiento' | 'pedido' | 'embarque'>

export interface ProduccionParaInventario extends ProduccionRevisionTurno {
  id: string
  createdAt: Date
  fecha?: Date
  turno: string
  trabajadorId?: string | null
  trabajador?: { nombre: string } | null
  items: { producto: string; stockFinFisico: number | null; conteoFinalAt?: Date | null; fotoBodega?: Prisma.JsonValue | null; diferencia: number; producido?:number; rotas?:number; filtradas?:number; consumoInterno?:number }[]
}

export interface ConteoDelTurno {
  produccionId: string
  sellador: string | null
  turno: string
  conteo: number
  conteoAt: string
  /** Diferencia de todo el día hasta este conteo, como la guarda Producción (positivo = faltan). */
  diferenciaAcumulada: number
  /** Lo que pasó solo en este turno. */
  diferenciaPropia: number
  /** El registro permanece intacto; se muestra la derivación verificada en la jornada abierta. */
  diferenciaRegistrada?: number
  diferenciaRevisionProduccion?: true
  diferenciaSinEvidencia?: true
  diferenciaAcumuladaSinEvidencia?: true
}

export interface InventarioProductoCierre {
  producto: ProductoInventario
  conteo: number
  conteoAt: string
  /** true si la hora es la de registro de la producción (registros anteriores a HU-03-B). */
  conteoAtAproximada: boolean
  sellador: string | null
  selladorId: string | null
  turno: string
  produccionId: string
  salidas: number
  entradas: number
  calculado: number
  valor: number
  negativoPor: number
  /** Hubo salidas o entradas después del conteo: el número no es el conteo tal cual. */
  esCalculado: boolean
  incierta?: true
  conteosDelDia: ConteoDelTurno[]
}

export type InventarioCierre = Partial<Record<ProductoInventario, InventarioProductoCierre>>

/**
 * @param producciones las del día, en el orden del cierre (createdAt, id).
 * @param hasta fin del intervalo de salidas: el momento del cierre (o el fin del día si aún no cierra).
 */
export async function calcularInventarioCierre(db: Db, producciones: readonly ProduccionParaInventario[], hasta: Date): Promise<InventarioCierre> {
  const res: InventarioCierre = {}
  const ultima = producciones[producciones.length - 1]
  if (!ultima) return res
  const porDesde = new Map<number, Awaited<ReturnType<typeof movimientoFabrica>>>()
  for (const producto of PRODUCTOS_INVENTARIO) {
    const item = ultima.items.find((i) => i.producto === producto)
    if (!item || item.stockFinFisico == null) continue
    const conteoAt = item.conteoFinalAt ?? ultima.createdAt
    const foto = interpretarFotoBodega(item.fotoBodega ?? null)
    // El botellón sin conteo explícito puede guardar un esperado legado, no una foto física.
    if (foto && !item.conteoFinalAt) continue
    const inicio = startOfDayInBogota(dayInBogota(ultima.fecha ?? conteoAt))
    const fin = +inicio + 86400000
    const exacta = foto && item.conteoFinalAt && Date.parse(foto.corte) === +conteoAt && +conteoAt >= +inicio &&
      +conteoAt < fin && +conteoAt <= +hasta && !(+conteoAt === fin - 1 && (foto.capturadaEn ? Date.parse(foto.capturadaEn) : +ultima.createdAt) >= fin)
    // #1029/#630: la regla PO de arrastre ya considera el conteo legado
    // marcado DIA como ancla de toda la jornada. createdAt es el registro de
    // producción, no el instante físico de ese conteo. No volver a restar lo
    // incluido en el día ni fabricar una hora; TURNO/NULL y conteos exactos
    // conservan su comportamiento.
    const diaLegado = ultima.conteoFinalAlcance === 'DIA' && ultima.fecha != null && item.conteoFinalAt == null && item.fotoBodega == null
    const desde = diaLegado ? new Date(Math.min(fin, +hasta)) : exacta ? inicio : +conteoAt <= +hasta ? conteoAt : hasta
    if (!porDesde.has(+desde)) porDesde.set(+desde, await movimientoFabrica(db, { desde, hasta }))
    const mov = porDesde.get(+desde)!
    const actual = { salidas: mov.salidas[producto], entradas: mov.entradas[producto] }
    const { salidas, entradas } = exacta && foto ? deltaDesdeFoto(foto, actual, correccionesPreviasAlConteo(mov.correccionesCarga, producto, foto.corte, foto.correccionesCarga)) : actual
    const incierta = !!foto?.incierta || !!mov.inciertos?.includes(producto)
    const c = calcularInventarioCalculado({ conteo: item.stockFinFisico, salidas, entradas })
    const conteos = producciones.flatMap((p) => {
      const it = p.items.find((i) => i.producto === producto)
      return it && it.stockFinFisico != null ? [{ p, it }] : []
    })
    // Aunque el último conteo sea legado y solo pida movimientos posteriores,
    // la revisión de turnos anteriores necesita conocer las correcciones del día.
    if (!porDesde.has(+inicio)) porDesde.set(+inicio, await movimientoFabrica(db, { desde: inicio, hasta }))
    const correcciones = porDesde.get(+inicio)!.correccionesCarga
    const revisados = conteos.map(({p,it})=>revisarDiferenciaProduccionTardia(revisarDiferenciaDocumental({producto,inicio,conteoAt:it.conteoFinalAt,
      registradoAt:p.createdAt,diferencia:it.diferencia,fotoBodega:it.fotoBodega,correcciones}),
      {produccion:p,producto,inicio,conteoAt:it.conteoFinalAt,fotoBodega:it.fotoBodega,registros:producciones}))
    const propias = diferenciasPropiasPorTurno(revisados.map(x=>x.diferencia))
    const propiasGuardadas = diferenciasPropiasPorTurno(conteos.map(x=>x.it.diferencia))
    res[producto] = {
      producto, conteo: item.stockFinFisico, conteoAt: conteoAt.toISOString(), conteoAtAproximada: !item.conteoFinalAt,
      sellador: ultima.trabajador?.nombre ?? null, selladorId: ultima.trabajadorId ?? null, turno: ultima.turno, produccionId: ultima.id,
      salidas, entradas, ...c, esCalculado: salidas !== 0 || entradas !== 0, ...(incierta ? { incierta: true as const } : {}),
      conteosDelDia: conteos.map(({ p, it }, i) => ({
        produccionId: p.id, sellador: p.trabajador?.nombre ?? null, turno: p.turno, conteo: it.stockFinFisico!,
        conteoAt: (it.conteoFinalAt ?? p.createdAt).toISOString(), diferenciaAcumulada: revisados[i].diferencia, diferenciaPropia: propias[i],
        ...(revisados[i].corregida || propias[i]!==propiasGuardadas[i] ? {diferenciaRegistrada:it.diferencia} : {}),
        ...(revisados[i].produccionTardia || revisados[i-1]?.produccionTardia ? {diferenciaRevisionProduccion:true as const} : {}),
        ...(revisados[i].sinEvidencia ? {diferenciaAcumuladaSinEvidencia:true as const} : {}),
        ...(revisados[i].sinEvidencia || revisados[i-1]?.sinEvidencia ? {diferenciaSinEvidencia:true as const} : {}),
      })),
    }
  }
  return res
}
