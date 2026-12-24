import { correccionesPreviasAlConteo } from './conciliacion-carga'
import type { Prisma } from '@prisma/client'
import { determinarStockInicial } from '@/modules/dashboard/domain/stock.service'
import { dateRangeForDay, dayInBogota, todayInBogota } from './date-helpers'
import { unidadesEntregadasDelDia } from './unidades-entregadas-dia'
import {
  planificarStockInicialSinCierre,
  type FuenteStockInicial,
  type ProduccionSinCierre,
} from './stock-inicial-sin-cierre'
import type { ProductoArrastre } from './stock-arrastre-diagnostico'
import { leerArrastreCorregidoAgua } from './stock-arrastre-correccion'
import { movimientoFabrica } from './salidas-fabrica'
import { deltaDesdeFoto } from './foto-bodega'
import { ajustesInventarioEntre } from './ajustes-inventario'

export interface StockInicial {
  stockIniAgua: number
  stockIniHielo: number
  /** #618: botellones llenos al empezar el día. */
  stockIniBotellon: number
}

/** #630 F2-C: de dónde salió cada cifra. Solo informativo; la API sigue devolviendo `StockInicial`. */
export interface StockInicialDetallado extends StockInicial {
  incertidumbreFisica?: ProductoArrastre[]
  /** Día que requiere confirmar producción/conteo antes de usar el inicial. */
  incertidumbreProduccion?: Partial<Record<ProductoArrastre,string>>
  fuente: Record<ProductoArrastre, FuenteStockInicial>
  /** Hubo entregas sin detalle por día en los días sin cierre: la cifra teórica es aproximada. */
  entregasAproximadas: number
  /** #756: día (YYYY-MM-DD, Bogotá) del último cierre anterior al día pedido; null si no hay ninguno (empalme por Config). */
  ultimoCierreDia: string | null
  /** #756: día del ancla de cada producto (cierre o conteo «del día»); null con Config. */
  diaAncla: Record<ProductoArrastre, string | null>
}

type Db = Pick<Prisma.TransactionClient, 'config' | 'cierreDia' | 'produccion' | 'historial' | 'embarqueMovimiento' | 'pedido' | 'embarque' | 'ajusteInventario'>

const CAMPO: Record<ProductoArrastre, 'stockIniAgua' | 'stockIniHielo' | 'stockIniBotellon'> = {
  PACA_AGUA: 'stockIniAgua', PACA_HIELO: 'stockIniHielo', BOTELLON: 'stockIniBotellon',
}
const ENTREGA: Record<ProductoArrastre, 'agua' | 'hielo' | 'botellon'> = {
  PACA_AGUA: 'agua', PACA_HIELO: 'hielo', BOTELLON: 'botellon',
}

/**
 * #545: única regla del stock inicial para /produccion y /cierre.
 * Con cierre del día anterior, manda su stock final. Sin cierre previo alguno (empalme),
 * se usan Config STOCK_INI_AGUA / STOCK_INI_HIELO. Botellones (#618): igual con STOCK_INI_BOTELLON.
 *
 * #630 F2-C (decisión PO 13-dic, opción B): si entre el último cierre y el día pedido hay días SIN cierre, el inicial
 * sale del conteo final «del día» de Producción y, si no lo hay, del cálculo teórico (ver `stock-inicial-sin-cierre.ts`).
 * Antes se heredaba el cierre viejo e ignoraba lo producido y entregado en esos días (incidente 24-nov).
 */
export async function resolverStockInicialDetallado(
  db: Db,
  /** #645: para un día atrasado, el último cierre ANTERIOR a ese día (inicio del día comercial). */
  antesDe?: Date,
): Promise<StockInicialDetallado> {
  const [ultimoCierre, configRows] = await Promise.all([
    db.cierreDia.findFirst({
      ...(antesDe ? { where: { fecha: { lt: antesDe } } } : {}),
      orderBy: { fecha: 'desc' },
      select: { id: true, fecha: true, createdAt: true, stockFinAgua: true, stockFinHielo: true, stockFinBotellon: true },
    }),
    db.config.findMany({
      where: { clave: { in: ['STOCK_INI_AGUA', 'STOCK_INI_HIELO', 'STOCK_INI_BOTELLON'] } },
    }),
  ])
  const configs = Object.fromEntries(configRows.map((c) => [c.clave, c.valor]))
  const base = determinarStockInicial(
    ultimoCierre?.stockFinAgua ?? null,
    ultimoCierre?.stockFinHielo ?? null,
    ultimoCierre !== null,
    configs,
  )
  // #618: un cierre anterior a registrar botellones (stockFinBotellon NULL) no trae su conteo: se usa Config, como
  // agua y hielo cuando no hay cierre previo.
  const stockIniBotellon = ultimoCierre?.stockFinBotellon ?? (parseInt(configs.STOCK_INI_BOTELLON) || 0)
  const stockIniAgua = ultimoCierre
    ? await leerArrastreCorregidoAgua(db, ultimoCierre, base.stockIniAgua)
    : base.stockIniAgua
  const legado: StockInicial & Pick<StockInicialDetallado, 'incertidumbreFisica'> = { ...base, stockIniAgua, stockIniBotellon }
  // #1029 HU-03-B: un cierre con la regla nueva guardó el inventario de ESE momento; lo que salió de la fábrica después
  // de cerrar, el mismo día, ya no está. Nunca negativo. Los cierres anteriores a la regla no cambian, y si el agua ya
  // trae la corrección auditada manual (V1) no se resta dos veces.
  const cierreFisico = !!ultimoCierre && await db.cierreDia.count({ where: { id: ultimoCierre.id, reporte: { path: ['inventarioCalculadoV1'], equals: true } } }) > 0
  if (ultimoCierre && cierreFisico) {
    const finDiaCierre = dateRangeForDay(dayInBogota(ultimoCierre.fecha)).lt
    const pos = await movimientoFabrica(db, { desde: ultimoCierre.createdAt, hasta: finDiaCierre })
    if (pos.inciertos?.length) legado.incertidumbreFisica = pos.inciertos
    const neto = (p: 'PACA_AGUA' | 'PACA_HIELO' | 'BOTELLON') => pos.entradas[p] - pos.salidas[p]
    if (stockIniAgua === base.stockIniAgua) legado.stockIniAgua = Math.max(0, legado.stockIniAgua + neto('PACA_AGUA'))
    legado.stockIniHielo = Math.max(0, legado.stockIniHielo + neto('PACA_HIELO'))
    legado.stockIniBotellon = Math.max(0, legado.stockIniBotellon + neto('BOTELLON'))
  }
  const fuenteLegado = ultimoCierre ? 'CIERRE_PREVIO' as const : 'CONFIG' as const
  const ultimoCierreDia = ultimoCierre ? dayInBogota(ultimoCierre.fecha) : null
  const sinCambio = (): StockInicialDetallado => ({
    ...legado,
    fuente: { PACA_AGUA: fuenteLegado, PACA_HIELO: fuenteLegado, BOTELLON: fuenteLegado },
    entregasAproximadas: 0,
    ultimoCierreDia,
    diaAncla: { PACA_AGUA: ultimoCierreDia, PACA_HIELO: ultimoCierreDia, BOTELLON: ultimoCierreDia },
  })

  // Sin cierre alguno no hay fecha de ancla: se conserva el empalme por Config.
  if (!ultimoCierre) return sinCambio()
  const hasta = antesDe ?? dateRangeForDay(todayInBogota()).gte
  const diaCierre = dayInBogota(ultimoCierre.fecha)
  // Cierre del día anterior (o de hoy / posterior en la consulta sin fecha): regla de siempre.
  if (+dateRangeForDay(diaCierre).lt >= +hasta) return sinCambio()

  const desdeCierre = dateRangeForDay(diaCierre).lt
  const producciones = await db.produccion.findMany({
    where: { fecha: { gte: desdeCierre, lt: hasta } },
    select: {
      id: true, fecha: true, createdAt: true, turno:true, conteoFinalAlcance: true,
      items: { select: { producto: true, producido: true, rotas: true, filtradas: true, consumoInterno: true, stockFinFisico: true, conteoFinalAt: true, fotoBodega: true } },
    },
  })
  const plan = planificarStockInicialSinCierre({
    diaCierre,
    stockCierre: { PACA_AGUA: legado.stockIniAgua, PACA_HIELO: legado.stockIniHielo, BOTELLON: legado.stockIniBotellon },
    hasta,
    producciones: producciones.map((p): ProduccionSinCierre => ({
      id: p.id, fecha: p.fecha, registradaEn: p.createdAt, turno:p.turno, conteoFinalAlcance: p.conteoFinalAlcance, items: p.items,
    })),
  })

  // Entregas por intervalo: una lectura por cada «desde» distinto (los productos pueden anclar en días distintos).
  const entregasPorDesde = new Map<number, Awaited<ReturnType<typeof unidadesEntregadasDelDia>>>()
  for (const p of plan) {
    if (+p.desde >= +hasta || entregasPorDesde.has(+p.desde)) continue
    entregasPorDesde.set(+p.desde, await unidadesEntregadasDelDia(db, { desde: p.desde, hasta }))
  }

  const res: StockInicialDetallado = {
    ...legado,
    fuente: { PACA_AGUA: 'TEORICO', PACA_HIELO: 'TEORICO', BOTELLON: 'TEORICO' },
    entregasAproximadas: 0,
    ultimoCierreDia,
    diaAncla: { PACA_AGUA: diaCierre, PACA_HIELO: diaCierre, BOTELLON: diaCierre },
  }
  const aproximados = new Set<string>()
  const movimientosPorDesde = new Map<number, Awaited<ReturnType<typeof movimientoFabrica>>>()
  for (const p of plan) {
    const entregas = entregasPorDesde.get(+p.desde)
    entregas?.aproximados.forEach((a) => aproximados.add(a.pedidoId))
    // #1029 HU-03-B: los ajustes de revisión que entraron en esos días sin cierre también cuentan.
    const ajustes = await ajustesInventarioEntre(db, { desde: p.desde, hasta })
    const anclaFisica = !!p.corteBodega || (p.fuente === 'TEORICO' && cierreFisico && (p.producto !== 'BOTELLON' || ultimoCierre.stockFinBotellon !== null))
    if (anclaFisica) {
      // Comparar lo observado en la foto con las sumas actuales del mismo
      // día: un evento confirmado tarde puede tener hora anterior al corte.
      const desdeFisico = p.fotoBodega ? dateRangeForDay(p.diaAncla).gte : p.desde
      let movimiento = movimientosPorDesde.get(+desdeFisico)
      if (!movimiento) {
        movimiento = await movimientoFabrica(db, { desde: desdeFisico, hasta })
        movimientosPorDesde.set(+desdeFisico, movimiento)
      }
      // Los ajustes del propio día del conteo ya registrados se conservan;
      // solo cambios posteriores a la foto se suman al día siguiente.
      if (p.corteBodega) res.incertidumbreFisica = res.incertidumbreFisica?.filter(x => x !== p.producto)
      if (movimiento.inciertos?.includes(p.producto)) res.incertidumbreFisica = [...new Set([...(res.incertidumbreFisica ?? []), p.producto])]
      if (p.produccionPosteriorIncierta) (res.incertidumbreProduccion ??= {})[p.producto] = p.diaAncla
      const ajustePosterior = p.fotoBodega ? (await ajustesInventarioEntre(db, { desde: dateRangeForDay(p.diaAncla).gte, hasta: p.desde }))[p.producto] - (p.fotoBodega?.ajustes ?? 0) : 0
      const actual = { salidas: movimiento.salidas[p.producto], entradas: movimiento.entradas[p.producto] }
      const delta = p.fotoBodega ? deltaDesdeFoto(p.fotoBodega, actual, correccionesPreviasAlConteo(movimiento.correccionesCarga, p.producto, p.fotoBodega.corte, p.fotoBodega.correccionesCarga)) : actual
      res[CAMPO[p.producto]] = p.base + p.produccionNeta + ajustes[p.producto] + ajustePosterior - delta.salidas + delta.entradas
    } else {
      // Ancla histórica sin evidencia física: mantener regla aprobada de antaño.
      res[CAMPO[p.producto]] = p.base + p.produccionNeta - (entregas?.[ENTREGA[p.producto]] ?? 0) + ajustes[p.producto]
    }
    res.fuente[p.producto] = p.fuente
    res.diaAncla[p.producto] = p.diaAncla
  }
  res.entregasAproximadas = aproximados.size
  return res
}

/** Stock inicial vigente (solo cifras). Misma regla para preview, alta, edición, cierre y su resumen. */
export async function resolverStockInicial(db: Db, antesDe?: Date): Promise<StockInicial & Pick<StockInicialDetallado, 'incertidumbreFisica'|'incertidumbreProduccion'>> {
  const { stockIniAgua, stockIniHielo, stockIniBotellon, incertidumbreFisica, incertidumbreProduccion } = await resolverStockInicialDetallado(db, antesDe)
  return { stockIniAgua, stockIniHielo, stockIniBotellon, ...(incertidumbreFisica?.length ? { incertidumbreFisica } : {}), ...(incertidumbreProduccion ? {incertidumbreProduccion} : {}) }
}
