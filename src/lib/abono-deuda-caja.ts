import type { MetodoPago, Prisma } from '@prisma/client'

/** #570: medios con los que se puede abonar a una deuda del trabajador. BONO no aplica (no es dinero recibido). */
export const METODOS_ABONO_DEUDA = ['EFECTIVO', 'TRANSFERENCIA', 'NEQUI', 'DAVIPLATA'] as const satisfies readonly MetodoPago[]
export type MetodoAbonoDeuda = (typeof METODOS_ABONO_DEUDA)[number]

export interface AbonoDeudaCaja {
  id: string
  monto: number
  metodo: MetodoPago
  fecha: string
  trabajador: string
  registradoPor: string | null
}

export interface AbonosDeudaDelDia {
  /** Suma de los abonos recibidos en EFECTIVO ese día: es lo que entra a la caja física. */
  efectivo: number
  /** Abonos por otros medios (transferencia, Nequi, Daviplata): informativo, no suma a la caja. */
  otrosMedios: number
  abonos: AbonoDeudaCaja[]
}

/**
 * #570: abonos de deudas de trabajadores recibidos en [desde, hasta). Los abonos anteriores a #570
 * (`metodo` NULL) no se leen: no tienen medio y nunca tocaron una caja. La cifra la calcula el servidor.
 */
export async function leerAbonosDeudaDelDia(
  tx: Pick<Prisma.TransactionClient, 'abonoDeuda'>, desde: Date, hasta: Date,
): Promise<AbonosDeudaDelDia> {
  const filas = await tx.abonoDeuda.findMany({
    where: { fecha: { gte: desde, lt: hasta }, metodo: { not: null } },
    select: {
      id: true, monto: true, metodo: true, fecha: true,
      deuda: { select: { trabajador: { select: { nombre: true } } } },
      registradoPor: { select: { nombre: true, username: true } },
    },
    orderBy: [{ fecha: 'asc' }, { id: 'asc' }],
  })
  let efectivo = 0
  let otros = 0
  const abonos: AbonoDeudaCaja[] = []
  for (const f of filas) {
    if (f.metodo === null) continue
    const centavos = Math.round(Number(f.monto) * 100)
    if (f.metodo === 'EFECTIVO') efectivo += centavos
    else otros += centavos
    abonos.push({
      id: f.id, monto: centavos / 100, metodo: f.metodo, fecha: f.fecha.toISOString(),
      trabajador: f.deuda.trabajador.nombre, registradoPor: f.registradoPor?.nombre ?? f.registradoPor?.username ?? null,
    })
  }
  return { efectivo: efectivo / 100, otrosMedios: otros / 100, abonos }
}
