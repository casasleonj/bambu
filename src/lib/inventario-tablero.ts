/**
 * #756 (dentro de #630) — inventario de la tarjeta «Inventario» del tablero.
 *
 * DECISIÓN PO 13-dic-2026 (maquetas aprobadas, «Aprobar como sugerí»):
 * - El inicial del día sale de la MISMA regla que Producción y Cierre (`resolverStockInicialDetallado`, #545 y
 *   #630 F2-C opción B). Antes el tablero tomaba el último cierre y le sumaba solo lo de hoy, así que con días sin
 *   cierre la cifra quedaba mal y no lo decía.
 * - Cifra del día = inicial + producción neta del día (producido − rotas − filtradas − consumo interno; en botellón,
 *   llenados) − unidades entregadas del día (`unidadesEntregadasDelDia`, la misma fuente de Producción y Cierre).
 * - Incluye botellones llenos (#618).
 * - Si el día ya tiene cierre, se muestra su conteo físico y no se vuelve a sumar lo del día.
 * - Sin recorte a cero: un negativo señala un registro faltante y queda a la vista.
 *
 * Solo lectura.
 */
import type { Prisma } from '@prisma/client'
import { dateRangeForDay, dayInBogota } from './date-helpers'
import { netoPrevioDelDia } from './produccion-previas'
import { resolverStockInicialDetallado, type StockInicialDetallado } from './stock-inicial'
import { ajustesInventarioEntre } from './ajustes-inventario'
import type { FuenteStockInicial } from './stock-inicial-sin-cierre'
import { PRODUCTOS_ARRASTRE, type ProductoArrastre } from './stock-arrastre-diagnostico'
import { unidadesEntregadasDelDia, type UnidadesEntregadasDelDia } from './unidades-entregadas-dia'

type Db = Pick<Prisma.TransactionClient, 'config' | 'cierreDia' | 'produccion' | 'historial' | 'embarqueMovimiento' | 'pedido' | 'embarque' | 'ajusteInventario'>

/** `CIERRE_DEL_DIA`: conteo físico del cierre del mismo día. El resto viene del inicial (#630 F2-C). */
export type FuenteInventario = FuenteStockInicial | 'CIERRE_DEL_DIA'

/**
 * - `CONTADO_CIERRE`: el día ya tiene cierre; se muestra su conteo.
 * - `AL_DIA`: base = cierre del día anterior (o Config sin cierre alguno) + lo del día.
 * - `ESTIMADO`: hubo días sin cierre; la base es un conteo «del día» de Producción o el cálculo teórico.
 */
export type ModoInventario = 'CONTADO_CIERRE' | 'AL_DIA' | 'ESTIMADO'

export interface InventarioTablero {
  /** Día (YYYY-MM-DD, Bogotá) al que corresponde la cifra. */
  dia: string
  agua: number
  hielo: number
  /** Botellones llenos. */
  botellon: number
  modo: ModoInventario
  fuente: Record<ProductoArrastre, FuenteInventario>
  /** Último cierre hasta el día (el mismo día en `CONTADO_CIERRE`); null si nunca hubo cierre. */
  ultimoCierreDia: string | null
  /** Días entre el último cierre y el día, ambos excluidos: los que no tienen cierre. */
  diasSinCierre: string[]
  /** Día del conteo «del día» de Producción usado como base, si alguno producto lo usó. */
  conteoDiaDe: string | null
  /** Pedidos de los días sin cierre cuya entrega no tiene detalle por día: la base es aproximada. */
  entregasAproximadas: number
  /** Cuándo se registró el cierre del día (ISO), solo en `CONTADO_CIERRE`. */
  cierreRegistradoEn: string | null
}

const siguiente = (d: string) => dayInBogota(dateRangeForDay(d).lt)

/** Días estrictamente entre `desde` y `hasta` (YYYY-MM-DD). */
export function diasEntre(desde: string, hasta: string): string[] {
  const dias: string[] = []
  for (let d = siguiente(desde); d < hasta; d = siguiente(d)) dias.push(d)
  return dias
}

const CAMPO_INI: Record<ProductoArrastre, 'stockIniAgua' | 'stockIniHielo' | 'stockIniBotellon'> = {
  PACA_AGUA: 'stockIniAgua', PACA_HIELO: 'stockIniHielo', BOTELLON: 'stockIniBotellon',
}
const ENTREGA: Record<ProductoArrastre, 'agua' | 'hielo' | 'botellon'> = {
  PACA_AGUA: 'agua', PACA_HIELO: 'hielo', BOTELLON: 'botellon',
}
const CONTEO: ReadonlySet<FuenteInventario> = new Set(['CONTEO_DIA', 'CONTEO_DIA_MAS_TEORICO'])

export interface DatosInventario {
  dia: string
  inicial: StockInicialDetallado
  /** Items de las producciones del día. */
  producciones: { items: { producto: string; producido: number; rotas: number; filtradas: number; consumoInterno: number }[] }[]
  entregas: Pick<UnidadesEntregadasDelDia, 'agua' | 'hielo' | 'botellon'>
  cierreDelDia: { stockFinAgua: number; stockFinHielo: number; stockFinBotellon: number | null; createdAt: Date } | null
  /** #1029 HU-03-B: ajustes de revisión que entraron en este día (suman al estimado). */
  ajustes?: Record<ProductoArrastre, number>
}

/** Puro: arma la cifra del tablero a partir de los datos leídos. */
export function componerInventario({ dia, inicial, producciones, entregas, cierreDelDia, ajustes }: DatosInventario): InventarioTablero {
  const estimado = (p: ProductoArrastre) =>
    inicial[CAMPO_INI[p]] + (ajustes?.[p] ?? 0) + netoPrevioDelDia(producciones, p) - entregas[ENTREGA[p]]

  if (cierreDelDia) {
    // #618: un cierre anterior a registrar botellones no trae su conteo: ese producto sigue estimado.
    const botellonContado = cierreDelDia.stockFinBotellon
    return {
      dia,
      agua: cierreDelDia.stockFinAgua,
      hielo: cierreDelDia.stockFinHielo,
      botellon: botellonContado ?? estimado('BOTELLON'),
      modo: 'CONTADO_CIERRE',
      fuente: { PACA_AGUA: 'CIERRE_DEL_DIA', PACA_HIELO: 'CIERRE_DEL_DIA', BOTELLON: botellonContado !== null ? 'CIERRE_DEL_DIA' : inicial.fuente.BOTELLON },
      ultimoCierreDia: dia,
      diasSinCierre: [],
      conteoDiaDe: null,
      entregasAproximadas: 0,
      cierreRegistradoEn: cierreDelDia.createdAt.toISOString(),
    }
  }

  const alDia = PRODUCTOS_ARRASTRE.every((p) => inicial.fuente[p] === 'CIERRE_PREVIO' || inicial.fuente[p] === 'CONFIG')
  const conteos = PRODUCTOS_ARRASTRE
    .filter((p) => CONTEO.has(inicial.fuente[p]))
    .map((p) => inicial.diaAncla[p])
    .filter((d): d is string => d !== null)
    .sort()
  return {
    dia,
    agua: estimado('PACA_AGUA'),
    hielo: estimado('PACA_HIELO'),
    botellon: estimado('BOTELLON'),
    modo: alDia ? 'AL_DIA' : 'ESTIMADO',
    fuente: { ...inicial.fuente },
    ultimoCierreDia: inicial.ultimoCierreDia,
    diasSinCierre: inicial.ultimoCierreDia ? diasEntre(inicial.ultimoCierreDia, dia) : [],
    conteoDiaDe: conteos.at(-1) ?? null,
    entregasAproximadas: inicial.entregasAproximadas,
    cierreRegistradoEn: null,
  }
}

/** Lee y arma el inventario del tablero para `dia` (YYYY-MM-DD, Bogotá). */
export async function leerInventarioTablero(db: Db, dia: string): Promise<InventarioTablero> {
  const { gte: inicio, lt: fin } = dateRangeForDay(dia)
  const [cierreDelDia, inicial, producciones, entregas, ajustes] = await Promise.all([
    db.cierreDia.findFirst({
      where: { fecha: { gte: inicio, lt: fin } },
      orderBy: { fecha: 'desc' },
      select: { stockFinAgua: true, stockFinHielo: true, stockFinBotellon: true, createdAt: true },
    }),
    resolverStockInicialDetallado(db, inicio),
    db.produccion.findMany({
      where: { fecha: { gte: inicio, lt: fin } },
      select: { items: { select: { producto: true, producido: true, rotas: true, filtradas: true, consumoInterno: true } } },
    }),
    unidadesEntregadasDelDia(db, { desde: inicio, hasta: fin }),
    ajustesInventarioEntre(db, { desde: inicio, hasta: fin }),
  ])
  return componerInventario({ dia, inicial, producciones, entregas, cierreDelDia, ajustes })
}
