import type { Prisma } from '@prisma/client'
import { comisionaProduccion } from '@/lib/roles-produccion'
import { repartirEquipo, type FormaPagoEquipo, type PacasProducidas } from '@/lib/equipo-produccion'

/** Lo que llega de la pantalla para un turno (ya validado por zod). Montos en pesos enteros por paca. */
export interface EquipoTurnoEntrada {
  formaPago: FormaPagoEquipo
  participantes: {
    trabajadorId: string
    empaco: boolean
    entubo: boolean
    montoPorPaca: number
    extraPorPaca: number
    /** Si se omiten, el hielo usa los mismos montos que el agua (pendiente de confirmar con el negocio). */
    montoPorPacaHielo?: number
    extraPorPacaHielo?: number
  }[]
}

export interface FilaParticipante {
  trabajadorId: string
  empaco: boolean
  entubo: boolean
  montoPacaAgua: number
  montoPacaHielo: number
  extraPacaAgua: number
  extraPacaHielo: number
  comision: number
}

/** Error de validación del equipo, con un código estable para la respuesta de la API. */
export class EquipoProduccionError extends Error {
  constructor(public readonly codigo: 'EQUIPO_AYUDANTE_INVALIDO' | 'EQUIPO_AYUDANTE_ES_SELLADOR' | 'EQUIPO_AYUDANTE_REPETIDO' | 'REPARTO_SUPERA_TOTAL' | 'PAGO_YA_REGISTRADO',
    mensaje: string, public readonly datos?: Record<string, number | string>) {
    super(mensaje)
    this.name = 'EquipoProduccionError'
  }
}

/**
 * Convierte la entrada en las filas que se guardan. En forma SELLADOR los montos también se guardan, pero solo son el reparto
 * informativo que se le muestra al sellador: la oficina no les paga a los ayudantes (su `comision` queda en 0).
 */
export function filasDesdeEntrada(equipo: EquipoTurnoEntrada): Omit<FilaParticipante, 'comision'>[] {
  return equipo.participantes.map((p) => ({
    trabajadorId: p.trabajadorId, empaco: p.empaco, entubo: p.entubo,
    montoPacaAgua: p.montoPorPaca,
    montoPacaHielo: p.montoPorPacaHielo ?? p.montoPorPaca,
    extraPacaAgua: p.extraPorPaca,
    extraPacaHielo: p.extraPorPacaHielo ?? p.extraPorPaca,
  }))
}

/**
 * Exceso de los montos sobre el total del equipo, en cualquier forma de pago: en OFICINA son lo que se paga; en SELLADOR, el
 * reparto que se le muestra al sellador, que tampoco puede pasar del total.
 */
function excesoDeMontos(filas: readonly Omit<FilaParticipante, 'comision'>[], pacas: PacasProducidas, comPacas: { comAgua: number; comHielo: number }) {
  return repartirEquipo({ formaPago: 'OFICINA', pacas, comAgua: comPacas.comAgua, comHielo: comPacas.comHielo, participantes: filas })
}

/**
 * Valida el equipo de un turno y calcula lo que la oficina le paga a cada ayudante. Reglas:
 * - cada ayudante es un trabajador activo de producción (sellador, empacador o entubador), distinto del sellador y sin repetir;
 * - la suma de las partes no pasa del total de pacas del sellador (los botellones no se reparten).
 */
export async function validarEquipoTurno(
  tx: Pick<Prisma.TransactionClient, 'trabajador'>,
  selladorId: string,
  equipo: EquipoTurnoEntrada,
  pacas: PacasProducidas,
  comPacas: { comAgua: number; comHielo: number },
): Promise<{ formaPago: FormaPagoEquipo; filas: FilaParticipante[] }> {
  const ids = equipo.participantes.map((p) => p.trabajadorId)
  if (ids.includes(selladorId)) throw new EquipoProduccionError('EQUIPO_AYUDANTE_ES_SELLADOR', 'El sellador no puede ser también su propio ayudante')
  if (new Set(ids).size !== ids.length) throw new EquipoProduccionError('EQUIPO_AYUDANTE_REPETIDO', 'Hay un ayudante repetido')
  if (ids.length > 0) {
    const encontrados = await tx.trabajador.findMany({ where: { id: { in: ids } }, select: { id: true, rol: true, activo: true } })
    const validos = new Set(encontrados.filter((t) => t.activo && comisionaProduccion(t.rol)).map((t) => t.id))
    const invalido = ids.find((id) => !validos.has(id))
    if (invalido) throw new EquipoProduccionError('EQUIPO_AYUDANTE_INVALIDO', 'Un ayudante no está activo o no es de producción', { trabajadorId: invalido })
  }
  const base = filasDesdeEntrada(equipo)
  const reparto = repartirEquipo({ formaPago: equipo.formaPago, pacas, comAgua: comPacas.comAgua, comHielo: comPacas.comHielo, participantes: base })
  const montos = excesoDeMontos(base, pacas, comPacas)
  if (montos.excesoCentavos > 0) {
    throw new EquipoProduccionError('REPARTO_SUPERA_TOTAL', 'Lo que se les paga a los ayudantes pasa del total del equipo', {
      total: montos.topeCentavos / 100, suma: montos.sumaPartesCentavos / 100, exceso: montos.excesoCentavos / 100,
    })
  }
  const filas = base.map((f, i) => ({ ...f, comision: reparto.partes[i].totalCentavos / 100 }))
  // Sin ayudantes no hay nada que repartir: se guarda como «el sellador reparte».
  return { formaPago: filas.length === 0 ? 'SELLADOR' : equipo.formaPago, filas }
}

/** Recalcula lo que cobra cada ayudante cuando cambian las pacas de un registro ya guardado. */
export function recalcularFilas(
  formaPago: FormaPagoEquipo,
  filas: readonly Omit<FilaParticipante, 'comision'>[],
  pacas: PacasProducidas,
  comPacas: { comAgua: number; comHielo: number },
): { filas: FilaParticipante[]; excesoCentavos: number; topeCentavos: number; sumaCentavos: number } {
  const reparto = repartirEquipo({ formaPago, pacas, comAgua: comPacas.comAgua, comHielo: comPacas.comHielo, participantes: filas })
  const montos = excesoDeMontos(filas, pacas, comPacas)
  return {
    filas: filas.map((f, i) => ({ ...f, comision: reparto.partes[i].totalCentavos / 100 })),
    excesoCentavos: montos.excesoCentavos, topeCentavos: montos.topeCentavos, sumaCentavos: montos.sumaPartesCentavos,
  }
}

/** Misma composición y montos (sin importar el orden): editar sin cambiar el equipo no exige revisar pagos. */
export function mismoEquipo(
  a: { formaPago: FormaPagoEquipo; filas: readonly Omit<FilaParticipante, 'comision'>[] },
  b: { formaPago: FormaPagoEquipo; filas: readonly Omit<FilaParticipante, 'comision'>[] },
): boolean {
  if (a.formaPago !== b.formaPago || a.filas.length !== b.filas.length) return false
  const clave = (f: Omit<FilaParticipante, 'comision'>) => [f.trabajadorId, f.empaco, f.entubo,
    Math.round(f.montoPacaAgua * 100), Math.round(f.montoPacaHielo * 100), Math.round(f.extraPacaAgua * 100), Math.round(f.extraPacaHielo * 100)].join('|')
  const ka = a.filas.map(clave).sort()
  const kb = b.filas.map(clave).sort()
  return ka.every((k, i) => k === kb[i])
}

/**
 * Cambiar quién trabajó o cuánto se le paga a cada uno no se permite si ya se le pagó a alguien de ese equipo por ese día:
 * primero hay que revisar ese pago en Nómina. Devuelve el nombre de quien ya cobró, o null.
 */
export async function pagoProduccionYaRegistrado(
  tx: Pick<Prisma.TransactionClient, 'pagoComisionRepartidor'>,
  trabajadorIds: readonly string[],
  diaTrabajo: Date,
): Promise<string | null> {
  if (trabajadorIds.length === 0) return null
  const pago = await tx.pagoComisionRepartidor.findFirst({
    where: { trabajadorId: { in: [...new Set(trabajadorIds)] }, fecha: diaTrabajo, concepto: 'PRODUCCION' },
    select: { trabajador: { select: { nombre: true } } },
  })
  return pago ? pago.trabajador.nombre : null
}
