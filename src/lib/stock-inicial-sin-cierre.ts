/**
 * #630 F2-C — stock inicial de un día cuyo día anterior NO tiene cierre de caja (incidente 24-nov, #756/#740).
 *
 * DECISIÓN PO 13-dic-2026 (opción B): el inicial sale del conteo final que Producción marcó «del día»
 * (`conteoFinalAlcance = 'DIA'`); si no lo hay, del cálculo teórico desde el último cierre:
 *   ancla + producción neta de los días sin cierre − unidades entregadas esos días.
 *
 * Reglas (por producto, independientes entre sí):
 * - Ancla = el conteo «del día» más reciente dentro de los días sin cierre; si no hay, el último cierre.
 *   Un conteo de TURNO o sin alcance (NULL) nunca es ancla: no prueba qué entregas incluye.
 * - Un conteo «del día» cierra ese día: lo producido y entregado ese mismo día ya está dentro del conteo.
 *   Después del ancla se suman los días completos que siguen, hasta el día objetivo (exclusivo).
 * - Cero contado es un conteo real; NULL es «sin dato» y no ancla.
 * - Sin recorte a cero: un saldo teórico negativo señala datos incompletos y queda a la vista (no se inventa stock).
 *
 * Solo lectura y puro: no consulta la base. `stock-inicial.ts` reúne los datos y resta las entregas.
 */
import type { Prisma } from '@prisma/client'
import { interpretarFotoBodega, type FotoBodega } from './foto-bodega'
import { dateRangeForDay, dayInBogota } from './date-helpers'
import { netoPrevioDelDia, ordenarProduccionTardia } from './produccion-previas'
import { PRODUCTOS_ARRASTRE, type ProductoArrastre } from './stock-arrastre-diagnostico'

export type FuenteStockInicial =
  /** Stock final del cierre del día anterior (o de hoy, en la consulta sin fecha). Regla de siempre (#545). */
  | 'CIERRE_PREVIO'
  /** Sin cierre previo alguno: Config STOCK_INI_* (empalme, #545/#618). */
  | 'CONFIG'
  /** Conteo final «del día» del día anterior, sin nada que sumar después. */
  | 'CONTEO_DIA'
  /** Conteo «del día» de un día anterior más movimientos de los días siguientes sin cierre. */
  | 'CONTEO_DIA_MAS_TEORICO'
  /** Último cierre más movimientos de los días sin cierre. */
  | 'TEORICO'

export interface ProduccionSinCierre {
  id: string
  fecha: Date
  registradaEn: Date
  turno?: string | null
  conteoFinalAlcance: string | null
  items: {
    producto: string
    producido: number
    rotas: number
    filtradas: number
    consumoInterno: number
    stockFinFisico: number | null
    conteoFinalAt?: Date | null
    fotoBodega?: Prisma.JsonValue | null
  }[]
}

export interface PlanProducto {
  producto: ProductoArrastre
  /** Cantidad del ancla (conteo «del día» o stock final del cierre). */
  base: number
  /** Día del ancla (YYYY-MM-DD, Bogotá). */
  diaAncla: string
  /** Primer instante cuyos movimientos se suman/restan; igual a `hasta` si no hay nada que sumar. */
  desde: Date
  /** Producción neta (producido − rotas − filtradas − consumo interno) en [desde, hasta). */
  produccionNeta: number
  /** Nuevo conteo físico versionado: el día no vuelve a descontar lo ya contado. */
  corteBodega?: Date
  fotoBodega?: FotoBodega
  /** Una producción atrasada no demuestra si estaba incluida en el conteo. */
  produccionPosteriorIncierta?: true
  fuente: Exclude<FuenteStockInicial, 'CIERRE_PREVIO' | 'CONFIG'>
}

const porRegistro = (a: ProduccionSinCierre, b: ProduccionSinCierre) =>
  +b.fecha - +a.fecha || +b.registradaEn - +a.registradaEn || b.id.localeCompare(a.id)

/** El conteo «del día» más reciente del producto, o null. Orden: día, luego registro, luego id (determinista). */
export function ultimoConteoDelDia(producciones: ProduccionSinCierre[], producto: ProductoArrastre) {
  for (const p of [...producciones].sort(porRegistro)) {
    if (p.conteoFinalAlcance !== 'DIA') continue
    const item = p.items.find((i) => i.producto === producto && i.stockFinFisico !== null)
    if (item && item.stockFinFisico !== null) {
      const foto = interpretarFotoBodega(item.fotoBodega ?? null)
      // Botellón de un cliente anterior: se guardó un esperado, no un conteo.
      if (foto && (!item.conteoFinalAt || foto.incierta)) continue
      const dia = dayInBogota(p.fecha)
      const rango = dateRangeForDay(dia)
      const corte = foto && item.conteoFinalAt && +item.conteoFinalAt === Date.parse(foto.corte) && +item.conteoFinalAt >= +rango.gte && +item.conteoFinalAt < +rango.lt ? item.conteoFinalAt : null
      // El último milisegundo de un día pasado es la hora convencional
      // de un conteo atrasado, no evidencia de lo observado a esa hora.
      // Su alcance DIA conserva la regla ya aprobada: incluye todo ese día.
      const registradaFoto = foto?.capturadaEn ? Date.parse(foto.capturadaEn) : +p.registradaEn
      const exacto = corte && foto && !(+corte === +rango.lt - 1 && registradaFoto >= +rango.lt)
      return { dia, cantidad: item.stockFinFisico, ...(corte && foto ? { corteBodega: corte, ...(exacto ? { fotoBodega: foto, registroId: p.id, registradaEn: new Date(registradaFoto), turno: p.turno } : {}) } : {}) }
    }
  }
  return null
}

/**
 * Plan del inicial por producto para el día que empieza en `hasta`, cuando el último cierre es anterior al día previo.
 * `producciones` debe cubrir exactamente [día siguiente al cierre, hasta).
 */
export function planificarStockInicialSinCierre(args: {
  diaCierre: string
  stockCierre: Record<ProductoArrastre, number>
  hasta: Date
  producciones: ProduccionSinCierre[]
}): PlanProducto[] {
  const { diaCierre, stockCierre, hasta, producciones } = args
  const desdeCierre = dateRangeForDay(diaCierre).lt
  if (+desdeCierre >= +hasta) throw new Error('SIN_DIAS_INTERMEDIOS')
  for (const p of producciones) {
    if (p.fecha < desdeCierre || p.fecha >= hasta) throw new Error('PRODUCCION_FUERA_DEL_INTERVALO')
  }
  return PRODUCTOS_ARRASTRE.map((producto) => {
    const conteo = ultimoConteoDelDia(producciones, producto)
    const diaAncla = conteo?.dia ?? diaCierre
    const desde = conteo ? dateRangeForDay(conteo.dia).lt : desdeCierre
    const posteriores = producciones.filter((p) => p.fecha >= desde && p.fecha < hasta)
    // El registro más tarde no prueba que se fabricó más tarde. Solo el
    // orden declarado de turnos concretos permite aplicar la regla DIA.
    // Una MAÑANA antes de TARDE ya pertenece al conteo del día; no sumar.
    // TARDE después de MAÑANA (misma jornada) puede ampliar el ancla.
    // Igual turno, JORNADA, sin turno o registro en otra fecha: sin evidencia.
    // Los turnos no son timestamps físicos; un turno mal declarado exige
    // corregirlo o confirmar el nuevo conteo del último registro del día.
    const mismoDia = conteo?.corteBodega && conteo.fotoBodega ? producciones.filter(p =>
      p.id !== conteo.registroId && dayInBogota(p.fecha) === conteo.dia && p.registradaEn > conteo.corteBodega!
    ) : []
    const registradosPosteriores: ProduccionSinCierre[] = []
    let produccionPosteriorIncierta = false
    for (const p of mismoDia) {
      if (netoPrevioDelDia([p], producto) === 0) continue
      const orden=ordenarProduccionTardia(conteo?.turno,p.turno,p.registradaEn,desde)
      if(orden==='INCIERTA')produccionPosteriorIncierta=true
      else if(orden==='POSTERIOR')registradosPosteriores.push(p)
      // turno anterior declarado: incluida en alcance DIA, no repetir.
    }
    const fuente = !conteo ? 'TEORICO' as const : +desde >= +hasta ? 'CONTEO_DIA' as const : 'CONTEO_DIA_MAS_TEORICO' as const
    return {
      producto,
      base: conteo ? conteo.cantidad : stockCierre[producto],
      diaAncla,
      desde,
      produccionNeta: netoPrevioDelDia([...posteriores, ...registradosPosteriores], producto),
      ...(conteo?.corteBodega ? { corteBodega: conteo.corteBodega, fotoBodega: conteo.fotoBodega, ...(produccionPosteriorIncierta ? { produccionPosteriorIncierta: true as const } : {}) } : {}),
      fuente,
    }
  })
}
