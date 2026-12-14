// #1222 (primera fase de #1182) — cobros registrados HOY después del cierre.
//
// La caja del día se concilia por fecha de REGISTRO del pago (`Pago.createdAt`, F-B #181) y, para la
// cartera, por la fecha del abono independiente (#601/#646). Una vez guardado el cierre, lo que se
// registra después en el mismo día no entra a esa caja guardada ni a la de mañana. Antes solo se
// informaban los pedidos CREADOS después del cierre; un cobro tardío sobre un pedido de la mañana no
// aparecía en ningún lado. Esta lectura lista CADA cobro posterior una sola vez, con la MISMA regla
// de la caja recortada a la ventana [horaCierre, fin del día). Es solo lectura: nunca modifica el
// cierre guardado.
import type { Prisma } from '@prisma/client'
import { PAGO_DE_PEDIDO_VIGENTE } from '@/lib/pago-confirmacion'
import { leerAbonosDelPeriodo, clasificarCobroCartera, type TxLecturaCartera } from '@/lib/cobro-cartera'
import { esCreditoAplicado } from '@/lib/cobro-naturaleza'

/** COBRO_ANTERIOR: pago sobre un pedido de antes del cierre. VENTA_NUEVA: pedido creado después. ABONO_CARTERA: abono a factura por aparte. */
export type TipoCobroPostCierre = 'COBRO_ANTERIOR' | 'VENTA_NUEVA' | 'ABONO_CARTERA'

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
}

export interface TotalesCobrosPostCierre {
  efectivo: number
  digital: number
  /** BONO: crédito aplicado, no es dinero (#745). */
  credito: number
  cantidad: number
}

export interface CobrosPostCierre {
  filas: CobroPostCierre[]
  totales: TotalesCobrosPostCierre
}

export interface PagoPostCierreLeido {
  id: string
  metodo: string
  monto: Prisma.Decimal | number
  createdAt: Date
  recibidoPor: { nombre: string } | null
  correcciones: Array<{ montoRevertido: Prisma.Decimal | number }>
  pedido: { numero: number; fecha: Date; cliente: { nombre: string } | null }
}

export interface AbonoPostCierreLeido {
  id: string
  metodoPago: string
  monto: Prisma.Decimal | number
  reversion: Prisma.Decimal | number
  fecha: Date
  pedidoNumero: number | null
  clienteNombre?: string | null
}

const aCentavos = (v: Prisma.Decimal | number) => Math.round(Number(v) * 100)

/** Pura: arma las filas y los totales. Los totales salen de las mismas filas (cada cobro cuenta una vez). */
export function construirCobrosPostCierre(
  horaCierre: Date,
  pagos: PagoPostCierreLeido[],
  abonos: AbonoPostCierreLeido[],
): CobrosPostCierre {
  const filas: CobroPostCierre[] = [
    ...pagos.map((p): CobroPostCierre => ({
      pagoId: p.id,
      abonoId: null,
      pedidoNumero: p.pedido.numero,
      cliente: p.pedido.cliente?.nombre ?? 'Sin cliente',
      metodo: p.metodo,
      monto: aCentavos(p.monto) / 100,
      corregido: p.correcciones.reduce((t, c) => t + aCentavos(c.montoRevertido), 0) / 100,
      esEfectivo: p.metodo === 'EFECTIVO',
      tipo: p.pedido.fecha.getTime() >= horaCierre.getTime() ? 'VENTA_NUEVA' : 'COBRO_ANTERIOR',
      registradoAt: p.createdAt.toISOString(),
      recibidoPor: p.recibidoPor?.nombre ?? null,
    })),
    ...abonos.map((a): CobroPostCierre => ({
      pagoId: null,
      abonoId: a.id,
      pedidoNumero: a.pedidoNumero,
      cliente: a.clienteNombre ?? 'Sin cliente',
      metodo: a.metodoPago,
      monto: aCentavos(a.monto) / 100,
      corregido: aCentavos(a.reversion) / 100,
      esEfectivo: a.metodoPago === 'EFECTIVO',
      tipo: 'ABONO_CARTERA',
      registradoAt: a.fecha.toISOString(),
      recibidoPor: null,
    })),
  ].sort((x, y) => x.registradoAt.localeCompare(y.registradoAt) || (x.pagoId ?? x.abonoId ?? '').localeCompare(y.pagoId ?? y.abonoId ?? ''))

  let efectivo = 0
  let digital = 0
  let credito = 0
  for (const f of filas) {
    const c = Math.round(f.monto * 100)
    if (f.esEfectivo) efectivo += c
    else if (esCreditoAplicado(f.metodo)) credito += c
    else digital += c
  }
  return { filas, totales: { efectivo: efectivo / 100, digital: digital / 100, credito: credito / 100, cantidad: filas.length } }
}

type TxCobrosPostCierre = TxLecturaCartera & Pick<Prisma.TransactionClient, 'pago'>

/**
 * Lee los cobros registrados en [horaCierre, finDia). Pagos: mismo filtro que la caja del día
 * (`cierre-resumen`: sin regularizaciones #402, sin pedidos anulados/cancelados). Cartera: solo
 * abonos INDEPENDIENTES (el espejo de un pago ya está en la lista de pagos).
 */
export async function leerCobrosPostCierre(
  tx: TxCobrosPostCierre,
  ventana: { horaCierre: Date; finDia: Date },
): Promise<CobrosPostCierre> {
  const { horaCierre, finDia } = ventana
  const [pagos, abonos] = await Promise.all([
    tx.pago.findMany({
      where: { createdAt: { gte: horaCierre, lt: finDia }, regularizacionId: null, ...PAGO_DE_PEDIDO_VIGENTE },
      select: {
        id: true, metodo: true, monto: true, createdAt: true,
        recibidoPor: { select: { nombre: true } },
        correcciones: { select: { montoRevertido: true } },
        pedido: { select: { numero: true, fecha: true, cliente: { select: { nombre: true } } } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    leerAbonosDelPeriodo(tx, horaCierre, finDia),
  ])
  const independientes = abonos.filter(a => clasificarCobroCartera(a) === 'INDEPENDIENTE')
  return construirCobrosPostCierre(horaCierre, pagos, independientes)
}
