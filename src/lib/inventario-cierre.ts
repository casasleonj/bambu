// #1029 HU-03-B — inventario final del día para el cierre: el último conteo del sellador menos lo que salió de la
// fábrica después de contar, más lo que volvió (`movimientoFabrica`). Sin salidas ni entradas es el conteo, como antes.
// Lo usan el resumen del cierre (para mostrarlo) y el POST del cierre (para recalcularlo bajo el lock y guardarlo).
import type { Prisma } from '@prisma/client'
import { calcularInventarioCalculado, diferenciasPropiasPorTurno } from './inventario-calculado'
import { movimientoFabrica, PRODUCTOS_INVENTARIO, type ProductoInventario } from './salidas-fabrica'

type Db = Pick<Prisma.TransactionClient, 'historial' | 'embarqueMovimiento' | 'pedido' | 'embarque'>

export interface ProduccionParaInventario {
  id: string
  createdAt: Date
  turno: string
  trabajadorId?: string | null
  trabajador?: { nombre: string } | null
  items: { producto: string; stockFinFisico: number | null; conteoFinalAt?: Date | null; diferencia: number }[]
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
    const desde = +conteoAt <= +hasta ? conteoAt : hasta
    if (!porDesde.has(+desde)) porDesde.set(+desde, await movimientoFabrica(db, { desde, hasta }))
    const mov = porDesde.get(+desde)!
    const salidas = mov.salidas[producto]
    const entradas = mov.entradas[producto]
    const c = calcularInventarioCalculado({ conteo: item.stockFinFisico, salidas, entradas })
    const conteos = producciones.flatMap((p) => {
      const it = p.items.find((i) => i.producto === producto)
      return it && it.stockFinFisico != null ? [{ p, it }] : []
    })
    const propias = diferenciasPropiasPorTurno(conteos.map((x) => x.it.diferencia))
    res[producto] = {
      producto, conteo: item.stockFinFisico, conteoAt: conteoAt.toISOString(), conteoAtAproximada: !item.conteoFinalAt,
      sellador: ultima.trabajador?.nombre ?? null, selladorId: ultima.trabajadorId ?? null, turno: ultima.turno, produccionId: ultima.id,
      salidas, entradas, ...c, esCalculado: salidas !== 0 || entradas !== 0,
      conteosDelDia: conteos.map(({ p, it }, i) => ({
        produccionId: p.id, sellador: p.trabajador?.nombre ?? null, turno: p.turno, conteo: it.stockFinFisico!,
        conteoAt: (it.conteoFinalAt ?? p.createdAt).toISOString(), diferenciaAcumulada: it.diferencia, diferenciaPropia: propias[i],
      })),
    }
  }
  return res
}
