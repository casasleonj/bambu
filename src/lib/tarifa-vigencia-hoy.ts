// Cambio de tarifa o de rol que rige desde HOY (decisión del PO del 2026-12-19, maqueta aprobada).
// Antes un cambio siempre regía desde el día siguiente (trigger `capturar_tarifa_trabajador_1010`), así que la producción del
// día de un trabajador que cambió de rol a media jornada quedaba con la tarifa vieja. Ahora, por defecto, rige desde hoy:
// - sin producción ni pagos del día que cambien, se guarda directo;
// - con producción guardada hoy, la pantalla muestra el antes y después y la persona elige «desde hoy» o «desde mañana»;
// - si ya se le pagó y la tarifa sube, la diferencia queda pendiente (lo pagado no se toca);
// - si ya se le pagó más de lo que daría la tarifa nueva, si lo de los ayudantes pasaría del total o si la caja del día ya se
//   cerró, solo puede regir desde mañana (para no descuadrar lo pagado ni un día cerrado).
// Solo se recalcula HOY: los días anteriores siguen con la tarifa vigente en su fecha (#630 F4B-1).
import { Prisma } from '@prisma/client'
import { calcComSellador } from './comisiones'
import { recalcularFilas } from './equipo-produccion-db'
import { SELECT_PRODUCCION_REPARTO, dondeParticipa, formaPagoEfectiva, partesDeProduccion } from './equipo-produccion'
import type { TarifasProduccion } from './produccion-tarifa'
import { startOfDayInBogota } from './date-helpers'
import type { ImpactoTarifaHoy, MotivoSoloManana } from './tarifa-vigencia-tipos'

export { VIGENCIAS_TARIFA, esVigenciaTarifa, cambiaTarifa } from './tarifa-vigencia-tipos'
export type { VigenciaTarifa, DatosTarifaTrabajador, MotivoSoloManana, ImpactoTarifaHoy } from './tarifa-vigencia-tipos'

type Monto = number | string | { toString(): string }
const centavos = (v: Monto | null | undefined): number => Math.round(Number(v ?? 0) * 100)

export const SELECT_PRODUCCION_TARIFA_HOY = {
  ...SELECT_PRODUCCION_REPARTO,
  items: { select: { id: true, producto: true, producido: true, comSellador: true, conteoA: true, conteoB: true }, orderBy: { producto: 'asc' as const } },
} satisfies Prisma.ProduccionSelect
export type ProduccionTarifaHoy = Prisma.ProduccionGetPayload<{ select: typeof SELECT_PRODUCCION_TARIFA_HOY }>

/** Lo que se guarda al aplicar la tarifa nueva a un registro de hoy (montos en pesos). */
export interface ProduccionRepreciada {
  produccionId: string
  comSellTotal: number
  items: { id: string; comSellador: number }[]
  participantes: { trabajadorId: string; comision: number }[]
  /** > 0 si con la tarifa nueva lo de los ayudantes pasaría del total del turno. */
  excesoCentavos: number
}

const pesos = (c: number) => c / 100

/** Orden de lectura en pantalla: agua, hielo, botellón; lo demás al final. */
const ORDEN_PRODUCTO = ['PACA_AGUA', 'PACA_HIELO', 'BOTELLON']
const ordenProducto = (producto: string) => {
  const i = ORDEN_PRODUCTO.indexOf(producto)
  return i === -1 ? ORDEN_PRODUCTO.length : i
}

/** Recalcula la comisión de un registro propio con la tarifa nueva, igual que al guardar la producción (conteos y llenados). */
export function repreciarProduccion(p: ProduccionTarifaHoy, tarifa: TarifasProduccion): ProduccionRepreciada {
  const item = (producto: string) => p.items.find((i) => i.producto === producto)
  const agua = item('PACA_AGUA'), hielo = item('PACA_HIELO'), bot = item('BOTELLON')
  const prodAgua = agua ? Math.round((agua.conteoA + agua.conteoB) / 2) : 0
  const prodHielo = hielo ? Math.round((hielo.conteoA + hielo.conteoB) / 2) : 0
  const com = calcComSellador(prodAgua, prodHielo, tarifa, bot?.producido ?? 0)
  const items: ProduccionRepreciada['items'] = []
  if (agua) items.push({ id: agua.id, comSellador: com.comAgua })
  if (hielo) items.push({ id: hielo.id, comSellador: com.comHielo })
  if (bot) items.push({ id: bot.id, comSellador: com.comBotellon })
  const filas = p.participantes.map((x) => ({
    trabajadorId: x.trabajadorId, empaco: x.empaco, entubo: x.entubo,
    montoPacaAgua: Number(x.montoPacaAgua), montoPacaHielo: Number(x.montoPacaHielo),
    extraPacaAgua: Number(x.extraPacaAgua), extraPacaHielo: Number(x.extraPacaHielo),
  }))
  const r = filas.length > 0
    ? recalcularFilas(formaPagoEfectiva(p.formaPago), filas, { agua: prodAgua, hielo: prodHielo }, { comAgua: com.comAgua, comHielo: com.comHielo })
    : null
  return {
    produccionId: p.id,
    comSellTotal: pesos(centavos(com.total)),
    items: items.map((i) => ({ ...i, comSellador: pesos(centavos(i.comSellador)) })),
    participantes: r ? r.filas.map((f) => ({ trabajadorId: f.trabajadorId, comision: f.comision })) : [],
    excesoCentavos: r?.excesoCentavos ?? 0,
  }
}

function conRepreciada(p: ProduccionTarifaHoy, r: ProduccionRepreciada): ProduccionTarifaHoy {
  const porItem = new Map(r.items.map((i) => [i.id, i.comSellador]))
  return {
    ...p,
    comSellTotal: new Prisma.Decimal(r.comSellTotal),
    items: p.items.map((i) => (porItem.has(i.id) ? { ...i, comSellador: new Prisma.Decimal(porItem.get(i.id) ?? 0) } : i)),
  }
}

const parteDe = (ps: readonly ProduccionTarifaHoy[], trabajadorId: string) =>
  ps.flatMap((p) => partesDeProduccion(p)).filter((x) => x.trabajadorId === trabajadorId).reduce((s, x) => s + x.totalCentavos, 0)

/**
 * Impacto de aplicar HOY una tarifa nueva de producción. `producciones`: las de hoy donde el trabajador cobra (como sellador o
 * ayudante). Solo se recalculan las suyas como sellador: lo de un ayudante depende de los montos del turno, no de su tarifa.
 */
export function evaluarTarifaHoy(e: {
  dia: string
  trabajadorId: string
  producciones: readonly ProduccionTarifaHoy[]
  tarifaNueva: TarifasProduccion
  pagadoCentavos: number
  cajaCerrada: boolean
}): { impacto: ImpactoTarifaHoy; repreciadas: ProduccionRepreciada[] } {
  const propias = e.producciones.filter((p) => p.trabajadorId === e.trabajadorId)
  const repreciadas = propias.map((p) => repreciarProduccion(p, e.tarifaNueva))
  const porId = new Map(repreciadas.map((r) => [r.produccionId, r]))
  const despuesTodas = e.producciones.map((p) => {
    const r = porId.get(p.id)
    return r ? conRepreciada(p, r) : p
  })
  const antesC = parteDe(e.producciones, e.trabajadorId)
  const despuesC = parteDe(despuesTodas, e.trabajadorId)
  const detalle = propias.map((p) => {
    const r = porId.get(p.id)
    const nuevo = new Map((r?.items ?? []).map((i) => [i.id, i.comSellador]))
    return {
      produccionId: p.id,
      turno: p.turno,
      antes: pesos(centavos(p.comSellTotal)),
      despues: r?.comSellTotal ?? pesos(centavos(p.comSellTotal)),
      items: [...p.items].sort((a, b) => ordenProducto(a.producto) - ordenProducto(b.producto))
        .map((i) => ({ producto: i.producto, unidades: i.producido, antes: pesos(centavos(i.comSellador)), despues: nuevo.get(i.id) ?? pesos(centavos(i.comSellador)) })),
    }
  })
  const cambia = antesC !== despuesC || detalle.some((d) => centavos(d.antes) !== centavos(d.despues))
  let motivo: MotivoSoloManana | null = null
  if (e.cajaCerrada) motivo = 'CAJA_CERRADA'
  else if (cambia && repreciadas.some((r) => r.excesoCentavos > 0)) motivo = 'REPARTO_SUPERA_TOTAL'
  else if (cambia && e.pagadoCentavos > despuesC) motivo = 'PAGADO_SUPERA'
  return {
    impacto: {
      dia: e.dia,
      cajaCerrada: e.cajaCerrada,
      comisionAntes: pesos(antesC),
      comisionDespues: pesos(despuesC),
      pagado: pesos(e.pagadoCentavos),
      pendienteDespues: pesos(Math.max(0, despuesC - e.pagadoCentavos)),
      producciones: detalle,
      requiereConfirmacion: e.cajaCerrada || cambia,
      permiteHoy: motivo === null,
      motivoSoloManana: motivo,
    },
    repreciadas: cambia ? repreciadas : [],
  }
}

type TxTarifaHoy = Pick<Prisma.TransactionClient, 'cierreDia' | 'produccion' | 'pagoComisionRepartidor' | '$queryRaw'>

/**
 * Lee lo del día (dentro de la transacción que ya bloqueó al trabajador) y evalúa el impacto. Bloquea sus producciones de hoy
 * para que un guardado de producción simultáneo no se cruce con el recálculo.
 */
export async function evaluarTarifaHoyEnDb(tx: TxTarifaHoy, trabajadorId: string, dia: string, tarifaNueva: TarifasProduccion) {
  const desde = startOfDayInBogota(dia)
  const hasta = new Date(desde.getTime() + 24 * 3_600_000)
  await tx.$queryRaw`SELECT id FROM "Produccion" WHERE "trabajadorId" = ${trabajadorId} AND fecha >= ${desde} AND fecha < ${hasta} FOR UPDATE`
  const [cierre, producciones, pagos] = await Promise.all([
    tx.cierreDia.findFirst({ where: { fecha: desde }, select: { id: true } }),
    tx.produccion.findMany({
      where: { fecha: { gte: desde, lt: hasta }, ...dondeParticipa(trabajadorId) },
      orderBy: [{ turno: 'asc' }, { id: 'asc' }],
      select: SELECT_PRODUCCION_TARIFA_HOY,
    }),
    tx.pagoComisionRepartidor.aggregate({ where: { trabajadorId, fecha: desde, concepto: 'PRODUCCION' }, _sum: { monto: true } }),
  ])
  return evaluarTarifaHoy({ dia, trabajadorId, producciones, tarifaNueva, pagadoCentavos: centavos(pagos._sum.monto), cajaCerrada: cierre !== null })
}

/** Guarda la comisión recalculada de los registros de hoy (comisión total, por producto y de cada ayudante). */
export async function aplicarRepreciadas(tx: Pick<Prisma.TransactionClient, 'produccion'>, repreciadas: readonly ProduccionRepreciada[]) {
  for (const r of repreciadas) {
    await tx.produccion.update({
      where: { id: r.produccionId },
      data: {
        comSellTotal: new Prisma.Decimal(r.comSellTotal),
        items: { update: r.items.map((i) => ({ where: { id: i.id }, data: { comSellador: new Prisma.Decimal(i.comSellador) } })) },
        ...(r.participantes.length > 0 ? {
          participantes: { update: r.participantes.map((f) => ({
            where: { produccionId_trabajadorId: { produccionId: r.produccionId, trabajadorId: f.trabajadorId } }, data: { comision: f.comision },
          })) },
        } : {}),
      },
    })
  }
}
