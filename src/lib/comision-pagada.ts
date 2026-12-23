import { calcularPorFuentes, tarifasRepartidor } from './comision-repartidor-calculo'
import type { Prisma } from '@prisma/client'
import { comisionRepartidoresDelDia, type ComisionRepartidorDia, type TxComision } from '@/lib/comision-repartidor'
import { limiteExclusivo, startOfDayBogota } from '@/lib/dates'
import { dayInBogota } from '@/lib/date-helpers'
import { partesDeProduccion, repartoInformativoDeProduccion, SELECT_PRODUCCION_REPARTO } from '@/lib/equipo-produccion'
import { entregadoPagoCentavos, leerRedondeoDelDia, type RedondeoTrabajadorDia } from '@/lib/redondeo-pago'

/**
 * Pago de la comisión del repartidor desde la caja (#499). La comisión se calcula sola
 * (`comision-repartidor.ts`); el PAGO es un registro deliberado (`PagoComisionRepartidor`).
 * Cada registro es un pago; si la comisión del día sube después, se paga la diferencia.
 *
 * - `fecha` del registro = día (Bogotá) de la comisión → la nómina del período lo descuenta.
 * - `fechaPagoReal` = día comprobado del desembolso → caja. `createdAt` conserva la captura.
 * - Legado NULL: se conserva explícitamente el criterio anterior por captura, sin inventar una fecha física.
 */

export type TxPagoComision = TxComision & Pick<Prisma.TransactionClient, 'pagoComisionRepartidor' | 'produccion' | 'nomina'>

const num = (v: Prisma.Decimal | number | null | undefined) => Number(v ?? 0)

export interface PagoComisionDia {
  id: string
  monto: number
  /** #569: parte del monto descontada de deudas. */
  descuentoDeuda?: number
  /** #1029 HU-06: ajuste del redondeo (positivo: se entregó de más). */
  ajusteRedondeo?: number
  /** #1029 HU-06: efectivo (o transferencia) que realmente recibió: monto − descuento + ajuste. */
  entregado?: number
  createdAt: Date
  pagadoPorNombre: string | null
  fechaPagoReal?: Date | null
  metodo?: string
}

export interface ComisionDiaConEstado extends ComisionRepartidorDia {
  pagado: number
  /** Lo que falta por pagar hoy; nunca negativo. */
  pendiente: number
  pagos: PagoComisionDia[]
  /** #1029 HU-06: saldo de redondeo y lo entregado ese día. Solo lo agrega la vista del cierre. */
  redondeo?: RedondeoTrabajadorDia
}

/** Lo pagado de la comisión de `trabajadorId` para el día `fecha` (YYYY-MM-DD de Bogotá). */
export async function pagadoComisionDia(tx: Pick<Prisma.TransactionClient, 'pagoComisionRepartidor'>, trabajadorId: string, fecha: string): Promise<number> {
  const agg = await tx.pagoComisionRepartidor.aggregate({
    where: { trabajadorId, fecha: startOfDayBogota(fecha) },
    _sum: { monto: true },
  })
  return num(agg._sum.monto)
}

/** Comisión de cada repartidor en el día, con lo pagado y lo pendiente. */
export async function comisionDiaConEstado(tx: TxPagoComision, fecha: string): Promise<ComisionDiaConEstado[]> {
  const [filas, pagos] = await Promise.all([
    comisionRepartidoresDelDia(tx, fecha),
    tx.pagoComisionRepartidor.findMany({
      // #645: aquí solo los pagos por entregas; los del sellador (PRODUCCION) van en su propio bloque.
      where: { fecha: startOfDayBogota(fecha), concepto: 'REPARTO' },
      orderBy: { createdAt: 'asc' },
      include: { pagadoPor: { select: { nombre: true, username: true } } },
    }),
  ])
  const porTrabajador = new Map<string, PagoComisionDia[]>()
  for (const p of pagos) {
    const lista = porTrabajador.get(p.trabajadorId) ?? []
    lista.push({
      id: p.id,
      monto: num(p.monto),
      descuentoDeuda: num(p.descuentoDeuda),
      ajusteRedondeo: num(p.ajusteRedondeo),
      entregado: entregadoPagoCentavos(p) / 100,
      createdAt: p.createdAt,
      fechaPagoReal: p.fechaPagoReal,
      metodo: p.metodo,
      pagadoPorNombre: p.pagadoPor ? (p.pagadoPor.nombre || p.pagadoPor.username) : null,
    })
    porTrabajador.set(p.trabajadorId, lista)
  }
  // Quien cobró un pago pero ya no aparece como repartidor activo (p. ej. se desactivó) también se muestra.
  const conteo = new Map(filas.map((f) => [f.trabajadorId, f]))
  const resultado: ComisionDiaConEstado[] = filas.map((f) => {
    const lista = porTrabajador.get(f.trabajadorId) ?? []
    const pagado = lista.reduce((s, p) => s + Math.round(p.monto * 100), 0) / 100
    return { ...f, pagado, pendiente: Math.max(0, Math.round((f.total - pagado) * 100) / 100), pagos: lista }
  })
  for (const [trabajadorId, lista] of porTrabajador) {
    if (conteo.has(trabajadorId)) continue
    const t = await tx.trabajador.findUnique({ where: { id: trabajadorId }, select: { nombre: true } })
    resultado.push({
      trabajadorId,
      nombre: t?.nombre ?? 'Trabajador',
      ...calcularPorFuentes([], tarifasRepartidor({ comRepartAgua: null, comRepartHielo: null, comRepartBotellon: null })),
      pagado: lista.reduce((s, p) => s + Math.round(p.monto * 100), 0) / 100,
      pendiente: 0,
      pagos: lista,
    })
  }
  return resultado
}

/**
 * Comisión de repartidores que salió de la caja entre `desde` (incluido) y `hasta` (excluido), por fecha
 * de pago. #305: solo cuenta lo pagado en EFECTIVO; lo pagado por transferencia, Nequi o Daviplata no
 * salió de la caja.
 */
export function whereFechaPagoComision(desde: Date, hasta: Date): Prisma.PagoComisionRepartidorWhereInput {
  return { OR: [
    { fechaPagoReal: { gte: desde, lt: hasta } },
    { fechaPagoReal: null, createdAt: { gte: desde, lt: hasta } },
  ] }
}

export interface PagoComisionCaja {
  id: string
  trabajadorId: string
  nombre: string
  /** Bruto liquidado de la comisión. */
  monto: number
  /** #569: parte del bruto descontada de deudas; no sale de caja. */
  descuentoDeuda: number
  /** #1029 HU-06: ajuste del redondeo a la centena (positivo: se entregó de más). Sí sale de caja. Ausente en cierres guardados antes. */
  ajusteRedondeo?: number
  /** Lo que salió de la mano: monto − descuentoDeuda + ajusteRedondeo. Ausente en cierres guardados antes (= monto − descuentoDeuda). */
  entregado?: number
  metodo: string
  fechaTrabajo: string
  fechaPagoReal: string | null
  registradoAt: string
  /** #834: última corrección administrativa del día real, si la hubo. */
  correccion?: { por: string; at: string; motivo: string; anterior: string | null; nueva: string } | null
}

/** Una sola lectura atribuida por día para suma, detalle y advertencia de legado. No modifica pagos. */
export async function leerPagosComisionCaja(tx: Pick<Prisma.TransactionClient, 'pagoComisionRepartidor'>, desde: Date, hasta: Date) {
  const filas = await tx.pagoComisionRepartidor.findMany({
    where: whereFechaPagoComision(desde, hasta), orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      trabajador: { select: { nombre: true } },
      correcciones: { orderBy: { corregidoAt: 'desc' }, take: 1, include: { corregidoPor: { select: { nombre: true, username: true } } } },
    },
  })
  const pagos: PagoComisionCaja[] = filas.map(p => {
    const c = p.correcciones[0]
    return {
      id: p.id, trabajadorId: p.trabajadorId, nombre: p.trabajador.nombre, monto: num(p.monto), descuentoDeuda: num(p.descuentoDeuda),
      ajusteRedondeo: num(p.ajusteRedondeo), entregado: entregadoPagoCentavos(p) / 100, metodo: p.metodo,
      fechaTrabajo: dayInBogota(p.fecha), fechaPagoReal: p.fechaPagoReal ? dayInBogota(p.fechaPagoReal) : null,
      registradoAt: p.createdAt.toISOString(),
      correccion: c ? {
        por: c.corregidoPor.nombre || c.corregidoPor.username, at: c.corregidoAt.toISOString(), motivo: c.motivo,
        anterior: c.fechaRealAnterior ? dayInBogota(c.fechaRealAnterior) : null, nueva: dayInBogota(c.fechaRealNueva),
      } : null,
    }
  })
  // #1029 HU-06: la caja se concilia con lo ENTREGADO (incluye el redondeo), no con la comisión exacta.
  const suma = (efectivo: boolean) => pagos.reduce((s, p) => s + ((p.metodo === 'EFECTIVO') === efectivo ? Math.round((p.entregado ?? p.monto - p.descuentoDeuda) * 100) : 0), 0) / 100
  return { pagos, efectivo: suma(true), otrosMedios: suma(false), sinFechaVerificada: pagos.filter(p => p.fechaPagoReal === null).length }
}

/** #834: una corrección de día real hecha DESPUÉS de cerrar un día, que sacó un pago de él o lo metió en él. */
export interface CorreccionPosteriorAlCierre {
  pagoId: string
  trabajador: string
  monto: number
  /** Día real antes de corregir; `null` = estaba «sin verificar» (la caja contaba la captura). */
  anterior: string | null
  nueva: string
  por: string
  at: string
  motivo: string
  /** `sale`: el pago estaba en este día y se movió a otro; `entra`: venía de otro día y ahora es de este. */
  efecto: 'sale' | 'entra'
}

/**
 * Correcciones hechas después del cierre de `cierre.fecha` que cambian qué pagos en efectivo pertenecen a ese día. Explican la
 * «diferencia por conciliar» sin reescribir el cierre guardado; no se suman a ninguna cifra.
 */
export async function leerCorreccionesPosterioresAlCierre(
  tx: Pick<Prisma.TransactionClient, 'pagoComisionFechaCorreccion'>,
  cierre: { fecha: Date; createdAt: Date },
): Promise<CorreccionPosteriorAlCierre[]> {
  const dia = dayInBogota(cierre.fecha)
  const filas = await tx.pagoComisionFechaCorreccion.findMany({
    where: { corregidoAt: { gt: cierre.createdAt }, pago: { metodo: 'EFECTIVO' } },
    orderBy: { corregidoAt: 'asc' },
    include: {
      pago: { select: { monto: true, descuentoDeuda: true, ajusteRedondeo: true, createdAt: true, trabajador: { select: { nombre: true } } } },
      corregidoPor: { select: { nombre: true, username: true } },
    },
  })
  const resultado: CorreccionPosteriorAlCierre[] = []
  for (const f of filas) {
    const antes = f.fechaRealAnterior ? dayInBogota(f.fechaRealAnterior) : dayInBogota(f.pago.createdAt)
    const despues = dayInBogota(f.fechaRealNueva)
    if ((antes === dia) === (despues === dia)) continue
    resultado.push({
      pagoId: f.pagoId, trabajador: f.pago.trabajador.nombre, monto: entregadoPagoCentavos(f.pago) / 100,
      anterior: f.fechaRealAnterior ? dayInBogota(f.fechaRealAnterior) : null, nueva: despues,
      por: f.corregidoPor.nombre || f.corregidoPor.username, at: f.corregidoAt.toISOString(), motivo: f.motivo,
      efecto: antes === dia ? 'sale' : 'entra',
    })
  }
  return resultado
}

export async function comisionPagadaEnCaja(tx: Pick<Prisma.TransactionClient, 'pagoComisionRepartidor'>, desde: Date, hasta: Date): Promise<number> {
  return (await leerPagosComisionCaja(tx, desde, hasta)).efectivo
}

/** #305: comisión de repartidores pagada ese día por un medio distinto del efectivo (informativo; no resta de la caja). */
export async function comisionPagadaOtrosMedios(tx: Pick<Prisma.TransactionClient, 'pagoComisionRepartidor'>, desde: Date, hasta: Date): Promise<number> {
  return (await leerPagosComisionCaja(tx, desde, hasta)).otrosMedios
}

/** Lo pagado de la comisión de un trabajador para días dentro de `[ini, fin]` (lo descuenta la nómina del período). */
export async function comisionPagadaEnPeriodo(tx: Pick<Prisma.TransactionClient, 'pagoComisionRepartidor'>, trabajadorId: string, ini: Date, fin: Date): Promise<number> {
  const agg = await tx.pagoComisionRepartidor.aggregate({
    where: { trabajadorId, fecha: { gte: ini, lt: limiteExclusivo(fin) } }, // #746
    _sum: { monto: true },
  })
  return num(agg._sum.monto)
}

/** Comisión de sellador del día (Producción), solo informativa: ya NO sale sola de la caja (#645), se paga con «Pagar». */
export async function comisionSelladorDia(tx: Pick<Prisma.TransactionClient, 'produccion'>, desde: Date, hasta: Date): Promise<number> {
  const producciones = await tx.produccion.findMany({
    where: { fecha: { gte: desde, lt: hasta } },
    select: { comSellTotal: true },
  })
  return producciones.reduce((s, p) => s + num(p.comSellTotal), 0)
}

export interface ComisionSelladorDia {
  trabajadorId: string
  nombre: string
  total: number
  pagado: number
  /** Lo que falta por pagar hoy; nunca negativo. */
  pendiente: number
  /** Desglose por producto: unidades producidas y comisión. */
  detalle: { producto: string; unidades: number; comision: number }[]
  /**
   * #630 F4B-2: solo si ese día trabajó en equipo. `papel` dice si cobra como sellador (en forma OFICINA, «lo que queda») o
   * como ayudante; `oficinaPaga` si la oficina le paga a cada uno. `companeros`: con quién trabajó (sin repetir).
   */
  equipo?: { papel: 'SELLADOR' | 'AYUDANTE'; oficinaPaga: boolean; selladorNombre: string; companeros: string[] }
  /**
   * Refs #630 · «el sellador reparte»: solo informativo, no cambia `total` ni lo que se paga. Cuánto le toca a cada ayudante
   * ese día según el monto por paca escrito en Producción (`monto` null = sin monto en ningún turno: lo decide el sellador;
   * `incompleto` = en algún turno no tenía monto). `queda` = su comisión del día menos lo que tiene que darles.
   */
  reparto?: RepartoSelladorDia
  /** #1029 HU-06: saldo de redondeo y lo entregado ese día. Solo lo agrega la vista del cierre. */
  redondeo?: RedondeoTrabajadorDia
}

export interface RepartoSelladorDia {
  partes: { trabajadorId: string; nombre: string; monto: number | null; incompleto: boolean }[]
  queda: number
  incompleto: boolean
}

/**
 * #645: comisión de cada sellador con Producción en el día, con lo pagado y lo pendiente. Se paga como la del
 * repartidor (`PagoComisionRepartidor`): solo lo pagado en EFECTIVO baja la caja del cierre y la nómina lo descuenta.
 * #630 F4B-2: cuando la oficina le paga a cada uno del equipo, cada ayudante aparece con su parte y el sellador con lo
 * que queda (concepto PRODUCCION para todos). La suma del día no cambia: solo se reparte.
 */
export async function comisionSelladoresDia(
  tx: Pick<Prisma.TransactionClient, 'produccion' | 'pagoComisionRepartidor'>,
  fecha: string, desde: Date, hasta: Date,
): Promise<ComisionSelladorDia[]> {
  const producciones = await tx.produccion.findMany({
    where: { fecha: { gte: desde, lt: hasta } },
    orderBy: [{ turno: 'asc' }, { id: 'asc' }],
    select: SELECT_PRODUCCION_REPARTO,
  })
  if (producciones.length === 0) return []
  type Acumulado = ComisionSelladorDia & { centavos: number; detalleCentavos: Map<string, { unidades: number; centavos: number }> }
  const porTrabajador = new Map<string, Acumulado>()
  // Reparto informativo por sellador → ayudante (suma de los turnos del día con monto, y si faltó en alguno).
  const repartos = new Map<string, Map<string, { nombre: string; centavos: number; conMonto: boolean; sinMonto: boolean }>>()
  for (const pr of producciones) {
    const info = repartoInformativoDeProduccion(pr)
    if (info) {
      const delSellador = repartos.get(pr.trabajadorId) ?? new Map()
      for (const x of info.partes) {
        const a = delSellador.get(x.trabajadorId) ?? { nombre: x.nombre, centavos: 0, conMonto: false, sinMonto: false }
        if (x.centavos === null) a.sinMonto = true
        else { a.centavos += x.centavos; a.conMonto = true }
        delSellador.set(x.trabajadorId, a)
      }
      repartos.set(pr.trabajadorId, delSellador)
    }
    for (const parte of partesDeProduccion(pr)) {
      const fila: Acumulado = porTrabajador.get(parte.trabajadorId) ?? { trabajadorId: parte.trabajadorId, nombre: parte.nombre, total: 0, pagado: 0, pendiente: 0, detalle: [], centavos: 0, detalleCentavos: new Map() }
      fila.centavos += parte.totalCentavos
      for (const it of parte.items) {
        const d = fila.detalleCentavos.get(it.producto) ?? { unidades: 0, centavos: 0 }
        d.unidades += it.unidades
        d.centavos += it.importeCentavos
        fila.detalleCentavos.set(it.producto, d)
      }
      if (parte.companeros.length > 0) {
        const previo = fila.equipo
        fila.equipo = {
          // Si un día fue sellador en un turno y ayudante en otro, se rotula como sellador (cobra lo suyo y su parte).
          papel: previo?.papel === 'SELLADOR' || parte.papel === 'SELLADOR' ? 'SELLADOR' : 'AYUDANTE',
          oficinaPaga: (previo?.oficinaPaga ?? false) || parte.formaPago === 'OFICINA',
          selladorNombre: previo?.selladorNombre ?? parte.selladorNombre,
          companeros: [...new Set([...(previo?.companeros ?? []), ...parte.companeros])],
        }
      }
      porTrabajador.set(parte.trabajadorId, fila)
    }
  }
  const pagos = await tx.pagoComisionRepartidor.groupBy({
    by: ['trabajadorId'],
    where: { trabajadorId: { in: [...porTrabajador.keys()] }, fecha: startOfDayBogota(fecha), concepto: 'PRODUCCION' },
    _sum: { monto: true },
  })
  const pagadoPor = new Map(pagos.map((g) => [g.trabajadorId, num(g._sum.monto)]))
  return [...porTrabajador.values()].map(({ centavos, detalleCentavos, ...f }) => {
    const pagado = pagadoPor.get(f.trabajadorId) ?? 0
    const total = centavos / 100
    const detalle = [...detalleCentavos.entries()].map(([producto, d]) => ({ producto, unidades: d.unidades, comision: d.centavos / 100 }))
    const delSellador = repartos.get(f.trabajadorId)
    let reparto: RepartoSelladorDia | undefined
    if (delSellador) {
      const partes = [...delSellador.entries()].map(([trabajadorId, a]) => ({
        trabajadorId, nombre: a.nombre, monto: a.conMonto ? a.centavos / 100 : null, incompleto: a.sinMonto,
      }))
      const suma = [...delSellador.values()].reduce((s, a) => s + a.centavos, 0)
      reparto = { partes, queda: Math.max(0, centavos - suma) / 100, incompleto: partes.some((x) => x.incompleto) }
    }
    return { ...f, total, detalle, pagado, pendiente: Math.max(0, Math.round((total - pagado) * 100) / 100), ...(reparto ? { reparto } : {}) }
  })
}

export interface ComisionesDelCierre {
  pagosCaja: PagoComisionCaja[]
  pagosSinFechaVerificada: number
  repartidores: ComisionDiaConEstado[]
  /** Comisión de sellador del día (Producción), informativa: no resta de la caja hasta que se paga (#645). */
  sellador: number
  /** #645: comisión de cada sellador del día con lo pagado y lo pendiente. */
  selladores: ComisionSelladorDia[]
  /** Lo que salió de la caja este día por comisión de repartidores (solo efectivo). */
  pagadoRepartidores: number
  /** #305: pagado ese día por otros medios (transferencia, Nequi, Daviplata); no resta de la caja. */
  pagadoRepartidoresOtrosMedios: number
  /** Lo que el cierre resta de la caja: lo pagado en EFECTIVO por comisiones (repartidores y selladores). */
  total: number
}

/**
 * Las comisiones que el cierre de caja resta para un día. Las calcula el SERVIDOR
 * (el cliente ya no teclea la cifra): `desde`/`hasta` son los límites del día de caja.
 */
export async function comisionesRepartoParaPago(tx: TxPagoComision, fecha: string): Promise<ComisionDiaConEstado[]> {
  const repartidores = await comisionDiaConEstado(tx, fecha)
  const redondeo = await leerRedondeoDelDia(tx, repartidores.map((r) => r.trabajadorId), startOfDayBogota(fecha), 'REPARTO')
  return repartidores.map((fila) => ({ ...fila, redondeo: redondeo.get(fila.trabajadorId) }))
}

export async function comisionesDelCierre(tx: TxPagoComision, fecha: string, desde: Date, hasta: Date): Promise<ComisionesDelCierre> {
  const [repartidores, sellador, selladores, caja] = await Promise.all([
    comisionesRepartoParaPago(tx, fecha),
    comisionSelladorDia(tx, desde, hasta),
    comisionSelladoresDia(tx, fecha, desde, hasta),
    leerPagosComisionCaja(tx, desde, hasta),
  ])
  // #1029 HU-06: etiquetas de saldo de redondeo de cada fila (solo lectura; el pago recalcula todo en su transacción).
  const dia = startOfDayBogota(fecha)
  const redProduccion = await leerRedondeoDelDia(tx, selladores.map((r) => r.trabajadorId), dia, 'PRODUCCION')
  for (const r of selladores) r.redondeo = redProduccion.get(r.trabajadorId)
  // #645: lo único que resta de la caja es lo PAGADO en efectivo (repartidores y selladores); la comisión generada
  // pero no pagada se paga con «Pagar» o por la nómina, nunca se resta sola (antes se contaba dos veces).
  return { repartidores, sellador, selladores, pagadoRepartidores: caja.efectivo, pagadoRepartidoresOtrosMedios: caja.otrosMedios,
    total: caja.efectivo, pagosCaja: caja.pagos, pagosSinFechaVerificada: caja.sinFechaVerificada }
}
