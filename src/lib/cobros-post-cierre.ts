// #1222 (primera fase de #1182) — cobros registrados HOY después del cierre.
//
// La caja del día se concilia por fecha de REGISTRO del pago (`Pago.createdAt`, F-B #181) y, para la
// cartera, por la fecha del abono independiente (#601/#646). Una vez guardado el cierre, lo que se
// registra después en el mismo día no entra a esa caja guardada ni a la de mañana. Antes solo se
// informaban los pedidos CREADOS después del cierre; un cobro tardío sobre un pedido de la mañana no
// aparecía en ningún lado. Esta lectura lista CADA cobro posterior una sola vez, con la MISMA regla
// de la caja recortada a la ventana [horaCierre, fin del día). Es solo lectura: nunca modifica el
// cierre guardado.
//
// Fase 2: también el sobrante a saldo a favor (#524, la caja ya lo cuenta como cobro), quién registró
// cada cobro (lo pone la base, inmutable), quién tiene el dinero y si ya se entregó al encargado.
import type { Prisma } from '@prisma/client'
import { PAGO_DE_PEDIDO_VIGENTE } from '@/lib/pago-confirmacion'
import { leerAbonosDelPeriodo, clasificarCobroCartera, type TxLecturaCartera } from '@/lib/cobro-cartera'
import { esCreditoAplicado } from '@/lib/cobro-naturaleza'

/**
 * COBRO_ANTERIOR: pago sobre un pedido de antes del cierre. VENTA_NUEVA: pedido creado después.
 * ABONO_CARTERA: abono a factura por aparte. SALDO_A_FAVOR: lo que sobró de un cobro y quedó como saldo a favor.
 */
export type TipoCobroPostCierre = 'COBRO_ANTERIOR' | 'VENTA_NUEVA' | 'ABONO_CARTERA' | 'SALDO_A_FAVOR'

/** Entrega de un cobro al encargado del dinero (#1222 fase 2). */
export interface EntregaDeCobro {
  entregaId: string
  encargado: string
  at: string
}

export interface CobroPostCierre {
  pagoId: string | null
  abonoId: string | null
  pedidoNumero: number | null
  cliente: string
  metodo: string
  monto: number
  /** Monto ya corregido (revertido) de este cobro; se informa, no se resta del total. */
  corregido: number
  esEfectivo: boolean
  tipo: TipoCobroPostCierre
  registradoAt: string
  /** Trabajador que recibió el dinero en la calle (#472); `null` = la oficina. */
  recibidoPor: string | null
  /** #1222 fase 2 */
  ingresoSaldoFavorId: string | null
  /** Usuario que registró el cobro (lo pone la base; `null` = dato anterior o sin sesión). */
  registradoPor: string | null
  /** Quién tiene el dinero: el trabajador que lo recibió en la calle, si no quien lo registró, si no la oficina. */
  responsable: string
  /** Clave estable de `responsable` para agrupar (dos personas pueden llamarse igual). */
  responsableClave: string
  /** Monto menos lo corregido: lo que se entrega. */
  neto: number
  entrega: EntregaDeCobro | null
  /** Efectivo con algo que entregar y aún sin entregar. */
  entregable: boolean
}

export interface PorEntregarResponsable {
  responsableClave: string
  responsable: string
  total: number
  cantidad: number
}

export interface TotalesCobrosPostCierre {
  efectivo: number
  digital: number
  /** BONO: crédito aplicado, no es dinero (#745). */
  credito: number
  cantidad: number
  /** Efectivo ya entregado al encargado (montos de las entregas). */
  entregado: number
  /** Efectivo neto que falta entregar. */
  porEntregar: number
  porEntregarPorResponsable: PorEntregarResponsable[]
}

export interface CobrosPostCierre {
  filas: CobroPostCierre[]
  totales: TotalesCobrosPostCierre
}

interface UsuarioLeido { id: string; nombre: string; username: string }
interface EntregaLeida {
  monto: Prisma.Decimal | number
  entrega: { id: string; createdAt: Date; encargado: UsuarioLeido }
}
interface AtribucionLeida {
  registradoPor?: UsuarioLeido | null
  entregaEncargado?: EntregaLeida | null
}

export interface PagoPostCierreLeido extends AtribucionLeida {
  id: string
  metodo: string
  monto: Prisma.Decimal | number
  createdAt: Date
  recibidoPor: { id?: string; nombre: string } | null
  correcciones: Array<{ montoRevertido: Prisma.Decimal | number }>
  pedido: { numero: number; fecha: Date; cliente: { nombre: string } | null }
}

export interface AbonoPostCierreLeido extends AtribucionLeida {
  id: string
  metodoPago: string
  monto: Prisma.Decimal | number
  reversion: Prisma.Decimal | number
  fecha: Date
  pedidoNumero: number | null
  clienteNombre?: string | null
}

export interface IngresoPostCierreLeido extends AtribucionLeida {
  id: string
  metodo: string
  monto: Prisma.Decimal | number
  createdAt: Date
  cliente: { nombre: string } | null
  recibidoPor: { id?: string; nombre: string } | null
}

const aCentavos = (v: Prisma.Decimal | number) => Math.round(Number(v) * 100)

const nombreUsuario = (u: UsuarioLeido) => u.nombre?.trim() || u.username

function atribucion(
  base: { esEfectivo: boolean; monto: number; corregido: number },
  leido: AtribucionLeida,
  recibidoPor: { id?: string; nombre: string } | null,
) {
  const registradoPor = leido.registradoPor ? nombreUsuario(leido.registradoPor) : null
  const [responsableClave, responsable] = recibidoPor
    ? [`T:${recibidoPor.id ?? recibidoPor.nombre}`, recibidoPor.nombre]
    : leido.registradoPor
      ? [`U:${leido.registradoPor.id}`, nombreUsuario(leido.registradoPor)]
      : ['OFICINA', 'Oficina']
  const neto = Math.max(0, aCentavos(base.monto) - aCentavos(base.corregido)) / 100
  const e = leido.entregaEncargado
  const entrega: EntregaDeCobro | null = e
    ? { entregaId: e.entrega.id, encargado: nombreUsuario(e.entrega.encargado), at: e.entrega.createdAt.toISOString() }
    : null
  return {
    registradoPor, responsable, responsableClave, neto, entrega,
    entregable: base.esEfectivo && neto > 0 && entrega === null,
  }
}

/** Pura: arma las filas y los totales. Los totales salen de las mismas filas (cada cobro cuenta una vez). */
export function construirCobrosPostCierre(
  horaCierre: Date,
  pagos: PagoPostCierreLeido[],
  abonos: AbonoPostCierreLeido[],
  ingresos: IngresoPostCierreLeido[] = [],
): CobrosPostCierre {
  const filas: CobroPostCierre[] = [
    ...pagos.map((p): CobroPostCierre => {
      const base = {
        monto: aCentavos(p.monto) / 100,
        corregido: p.correcciones.reduce((t, c) => t + aCentavos(c.montoRevertido), 0) / 100,
        esEfectivo: p.metodo === 'EFECTIVO',
      }
      return {
        pagoId: p.id,
        abonoId: null,
        ingresoSaldoFavorId: null,
        pedidoNumero: p.pedido.numero,
        cliente: p.pedido.cliente?.nombre ?? 'Sin cliente',
        metodo: p.metodo,
        ...base,
        tipo: p.pedido.fecha.getTime() >= horaCierre.getTime() ? 'VENTA_NUEVA' : 'COBRO_ANTERIOR',
        registradoAt: p.createdAt.toISOString(),
        recibidoPor: p.recibidoPor?.nombre ?? null,
        ...atribucion(base, p, p.recibidoPor),
      }
    }),
    ...abonos.map((a): CobroPostCierre => {
      const base = {
        monto: aCentavos(a.monto) / 100,
        corregido: aCentavos(a.reversion) / 100,
        esEfectivo: a.metodoPago === 'EFECTIVO',
      }
      return {
        pagoId: null,
        abonoId: a.id,
        ingresoSaldoFavorId: null,
        pedidoNumero: a.pedidoNumero,
        cliente: a.clienteNombre ?? 'Sin cliente',
        metodo: a.metodoPago,
        ...base,
        tipo: 'ABONO_CARTERA',
        registradoAt: a.fecha.toISOString(),
        recibidoPor: null,
        ...atribucion(base, a, null),
      }
    }),
    ...ingresos.map((i): CobroPostCierre => {
      const base = { monto: aCentavos(i.monto) / 100, corregido: 0, esEfectivo: i.metodo === 'EFECTIVO' }
      return {
        pagoId: null,
        abonoId: null,
        ingresoSaldoFavorId: i.id,
        pedidoNumero: null,
        cliente: i.cliente?.nombre ?? 'Sin cliente',
        metodo: i.metodo,
        ...base,
        tipo: 'SALDO_A_FAVOR',
        registradoAt: i.createdAt.toISOString(),
        recibidoPor: i.recibidoPor?.nombre ?? null,
        ...atribucion(base, i, i.recibidoPor),
      }
    }),
  ].sort((x, y) => x.registradoAt.localeCompare(y.registradoAt) || idCobro(x).localeCompare(idCobro(y)))

  let efectivo = 0
  let digital = 0
  let credito = 0
  let entregado = 0
  let porEntregar = 0
  const porResponsable = new Map<string, PorEntregarResponsable & { centavos: number }>()
  for (const f of filas) {
    const c = Math.round(f.monto * 100)
    if (f.esEfectivo) efectivo += c
    else if (esCreditoAplicado(f.metodo)) credito += c
    else digital += c
    if (f.entrega) entregado += montoEntregado(f, pagos, abonos, ingresos)
    if (f.entregable) {
      const n = Math.round(f.neto * 100)
      porEntregar += n
      const g = porResponsable.get(f.responsableClave)
        ?? { responsableClave: f.responsableClave, responsable: f.responsable, total: 0, cantidad: 0, centavos: 0 }
      g.centavos += n
      g.cantidad += 1
      porResponsable.set(f.responsableClave, g)
    }
  }
  const porEntregarPorResponsable = [...porResponsable.values()]
    .map(({ centavos, ...g }) => ({ ...g, total: centavos / 100 }))
    .sort((a, b) => b.total - a.total || a.responsable.localeCompare(b.responsable))
  return {
    filas,
    totales: {
      efectivo: efectivo / 100, digital: digital / 100, credito: credito / 100, cantidad: filas.length,
      entregado: entregado / 100, porEntregar: porEntregar / 100, porEntregarPorResponsable,
    },
  }
}

/** Identificador del cobro de una fila (pago, abono o ingreso a saldo a favor). */
export const idCobro = (f: Pick<CobroPostCierre, 'pagoId' | 'abonoId' | 'ingresoSaldoFavorId'>) =>
  f.pagoId ?? f.abonoId ?? f.ingresoSaldoFavorId ?? ''

/** Centavos entregados de una fila: el monto que quedó guardado en la entrega (no se recalcula). */
function montoEntregado(f: CobroPostCierre, pagos: PagoPostCierreLeido[], abonos: AbonoPostCierreLeido[], ingresos: IngresoPostCierreLeido[]) {
  const leido = f.pagoId ? pagos.find(p => p.id === f.pagoId)
    : f.abonoId ? abonos.find(a => a.id === f.abonoId)
      : ingresos.find(i => i.id === f.ingresoSaldoFavorId)
  return leido?.entregaEncargado ? aCentavos(leido.entregaEncargado.monto) : 0
}

type TxCobrosPostCierre = TxLecturaCartera & Pick<Prisma.TransactionClient, 'pago' | 'abono' | 'ingresoSaldoFavor'>

const USUARIO = { select: { id: true, nombre: true, username: true } } as const
const ATRIBUCION = {
  registradoPor: USUARIO,
  entregaEncargado: { select: { monto: true, entrega: { select: { id: true, createdAt: true, encargado: USUARIO } } } },
} as const

/**
 * Lee los cobros registrados en [horaCierre, finDia). Pagos: mismo filtro que la caja del día
 * (`cierre-resumen`: sin regularizaciones #402, sin pedidos anulados/cancelados). Cartera: solo
 * abonos INDEPENDIENTES (el espejo de un pago ya está en la lista de pagos). Saldo a favor: todo
 * ingreso de la ventana, igual que `resumirAbonosDelDia` (#524).
 */
export async function leerCobrosPostCierre(
  tx: TxCobrosPostCierre,
  ventana: { horaCierre: Date; finDia: Date },
): Promise<CobrosPostCierre> {
  const { horaCierre, finDia } = ventana
  const [pagos, abonos, ingresos] = await Promise.all([
    tx.pago.findMany({
      where: { createdAt: { gte: horaCierre, lt: finDia }, regularizacionId: null, ...PAGO_DE_PEDIDO_VIGENTE },
      select: {
        id: true, metodo: true, monto: true, createdAt: true,
        recibidoPor: { select: { id: true, nombre: true } },
        correcciones: { select: { montoRevertido: true } },
        pedido: { select: { numero: true, fecha: true, cliente: { select: { nombre: true } } } },
        ...ATRIBUCION,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    leerAbonosDelPeriodo(tx, horaCierre, finDia),
    tx.ingresoSaldoFavor.findMany({
      where: { createdAt: { gte: horaCierre, lt: finDia } },
      select: {
        id: true, metodo: true, monto: true, createdAt: true,
        cliente: { select: { nombre: true } },
        recibidoPor: { select: { id: true, nombre: true } },
        ...ATRIBUCION,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
  ])
  const independientes = abonos.filter(a => clasificarCobroCartera(a) === 'INDEPENDIENTE')
  const atribAbonos = independientes.length === 0 ? [] : await tx.abono.findMany({
    where: { id: { in: independientes.map(a => a.id) } },
    select: { id: true, ...ATRIBUCION },
  })
  const porAbono = new Map(atribAbonos.map(a => [a.id, a]))
  const abonosLeidos: AbonoPostCierreLeido[] = independientes.map(a => ({
    ...a,
    registradoPor: porAbono.get(a.id)?.registradoPor ?? null,
    entregaEncargado: porAbono.get(a.id)?.entregaEncargado ?? null,
  }))
  return construirCobrosPostCierre(horaCierre, pagos, abonosLeidos, ingresos)
}
