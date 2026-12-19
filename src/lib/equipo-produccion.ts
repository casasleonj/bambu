import type { Prisma } from '@prisma/client'

/**
 * #630 F4B-2: equipos de producción. El total del equipo es la comisión de pacas del sellador (su tarifa × pacas): es el
 * máximo y de ahí sale todo. Cada turno el sellador decide cuánto le paga por paca a cada ayudante (más un extra por paca si
 * hizo las dos tareas). Única regla dura: la suma de los ayudantes no pasa del total; al sellador le queda el resto.
 *
 * - Forma de pago `SELLADOR` (o registros anteriores, `null`): todo va al sellador y él reparte. Los ayudantes no cobran aquí;
 *   si se escribió un monto por paca, solo se muestra como reparto informativo (`repartoInformativoDeProduccion`).
 * - Forma de pago `OFICINA`: la oficina le paga a cada ayudante su parte y al sellador lo que queda.
 * - Los botellones son 100 % del sellador: nunca entran al reparto.
 *
 * Todo el dinero se calcula en centavos enteros para no arrastrar errores de coma flotante.
 */
export const FORMAS_PAGO_EQUIPO = ['SELLADOR', 'OFICINA'] as const
export type FormaPagoEquipo = (typeof FORMAS_PAGO_EQUIPO)[number]

export function esFormaPagoEquipo(v: unknown): v is FormaPagoEquipo {
  return v === 'SELLADOR' || v === 'OFICINA'
}

/** `null` o un valor desconocido es un registro anterior a F4B-2: el sellador cobra todo. */
export function formaPagoEfectiva(v: string | null | undefined): FormaPagoEquipo {
  return v === 'OFICINA' ? 'OFICINA' : 'SELLADOR'
}

type Monto = number | { toString(): string }
const centavos = (v: Monto | null | undefined): number => Math.round(Number(v ?? 0) * 100)

export interface MontosParticipante {
  empaco: boolean
  entubo: boolean
  montoPacaAgua: Monto
  montoPacaHielo: Monto
  extraPacaAgua: Monto
  extraPacaHielo: Monto
}

export interface PacasProducidas { agua: number; hielo: number }

/** Lo que le corresponde a un ayudante, en centavos, por producto. El extra solo cuenta si empacó y entubó. */
export function parteParticipanteCentavos(p: MontosParticipante, pacas: PacasProducidas): { agua: number; hielo: number; total: number } {
  const dosTareas = p.empaco && p.entubo
  const porPacaAgua = centavos(p.montoPacaAgua) + (dosTareas ? centavos(p.extraPacaAgua) : 0)
  const porPacaHielo = centavos(p.montoPacaHielo) + (dosTareas ? centavos(p.extraPacaHielo) : 0)
  const agua = porPacaAgua * Math.max(0, pacas.agua)
  const hielo = porPacaHielo * Math.max(0, pacas.hielo)
  return { agua, hielo, total: agua + hielo }
}

export interface RepartoEntrada {
  formaPago: FormaPagoEquipo
  pacas: PacasProducidas
  /** Comisión de pacas del sellador por producto (su tarifa × pacas): el tope del reparto. Sin botellones. */
  comAgua: Monto
  comHielo: Monto
  participantes: readonly (MontosParticipante & { trabajadorId: string })[]
}

export interface RepartoResultado {
  topeCentavos: number
  partes: { trabajadorId: string; aguaCentavos: number; hieloCentavos: number; totalCentavos: number }[]
  sumaPartesCentavos: number
  /** Lo que queda de las pacas para el sellador (sin botellones). */
  restoSelladorCentavos: number
  /** Centavos en que las partes pasan del total; 0 si cabe. */
  excesoCentavos: number
}

/** Reparte el total de pacas. En forma `SELLADOR` las partes son 0 y el sellador conserva todo. */
export function repartirEquipo(e: RepartoEntrada): RepartoResultado {
  const topeCentavos = centavos(e.comAgua) + centavos(e.comHielo)
  const partes = e.participantes.map((p) => {
    if (e.formaPago !== 'OFICINA') return { trabajadorId: p.trabajadorId, aguaCentavos: 0, hieloCentavos: 0, totalCentavos: 0 }
    const parte = parteParticipanteCentavos(p, e.pacas)
    return { trabajadorId: p.trabajadorId, aguaCentavos: parte.agua, hieloCentavos: parte.hielo, totalCentavos: parte.total }
  })
  const sumaPartesCentavos = partes.reduce((s, p) => s + p.totalCentavos, 0)
  return {
    topeCentavos, partes, sumaPartesCentavos,
    restoSelladorCentavos: Math.max(0, topeCentavos - sumaPartesCentavos),
    excesoCentavos: Math.max(0, sumaPartesCentavos - topeCentavos),
  }
}

/** Lo que se lee de cada producción para repartir su comisión entre las personas del equipo. */
export const SELECT_PRODUCCION_REPARTO = {
  id: true, turno: true, fecha: true, trabajadorId: true, formaPago: true, comSellTotal: true,
  trabajador: { select: { nombre: true } },
  items: { select: { id: true, producto: true, producido: true, comSellador: true }, orderBy: { producto: 'asc' } },
  participantes: {
    select: {
      id: true, trabajadorId: true, empaco: true, entubo: true,
      montoPacaAgua: true, montoPacaHielo: true, extraPacaAgua: true, extraPacaHielo: true,
      trabajador: { select: { nombre: true } },
    },
    orderBy: { createdAt: 'asc' },
  },
} satisfies Prisma.ProduccionSelect

export type ProduccionParaReparto = Prisma.ProduccionGetPayload<{ select: typeof SELECT_PRODUCCION_REPARTO }>

export interface ItemParte { id: string; producto: string; unidades: number; importeCentavos: number }

/** La parte de una persona en un registro de producción, con su desglose por ítem (los ítems suman el total). */
export interface ParteRegistro {
  produccionId: string
  turno: string
  fecha: Date
  trabajadorId: string
  nombre: string
  papel: 'SELLADOR' | 'AYUDANTE'
  formaPago: FormaPagoEquipo
  selladorId: string
  selladorNombre: string
  /** Nombres de los demás del equipo en este turno (para «con Ana y Luis»). */
  companeros: string[]
  totalCentavos: number
  items: ItemParte[]
}

/**
 * Parte de cada persona en un registro. En forma `OFICINA` cada ayudante cobra su parte y el sellador el resto; en
 * `SELLADOR` (o sin equipo) solo aparece el sellador, con todo. Si un registro guardado pasara del total (no debería: la API
 * lo impide), se respeta lo guardado para el ayudante y el sellador queda en 0 en ese producto: nunca negativo.
 */
export function partesDeProduccion(p: ProduccionParaReparto): ParteRegistro[] {
  const forma = formaPagoEfectiva(p.formaPago)
  const nombresAyudantes = p.participantes.map((x) => x.trabajador.nombre)
  const base = { produccionId: p.id, turno: p.turno, fecha: p.fecha, formaPago: forma, selladorId: p.trabajadorId, selladorNombre: p.trabajador.nombre }
  const itemsSellador: ItemParte[] = p.items.map((i) => ({ id: i.id, producto: i.producto, unidades: i.producido, importeCentavos: centavos(i.comSellador) }))
  const resultado: ParteRegistro[] = []
  if (forma === 'OFICINA') {
    for (const x of p.participantes) {
      const items: ItemParte[] = p.items
        .filter((i) => i.producto === 'PACA_AGUA' || i.producto === 'PACA_HIELO')
        .map((i) => {
          const agua = i.producto === 'PACA_AGUA'
          const parte = parteParticipanteCentavos(x, { agua: agua ? i.producido : 0, hielo: agua ? 0 : i.producido })
          return { id: i.id, producto: i.producto, unidades: i.producido, importeCentavos: parte.total }
        })
      for (const it of items) {
        const delSellador = itemsSellador.find((s) => s.id === it.id)
        if (delSellador) delSellador.importeCentavos = Math.max(0, delSellador.importeCentavos - it.importeCentavos)
      }
      resultado.push({
        ...base, trabajadorId: x.trabajadorId, nombre: x.trabajador.nombre, papel: 'AYUDANTE',
        companeros: [p.trabajador.nombre, ...nombresAyudantes.filter((n) => n !== x.trabajador.nombre)],
        totalCentavos: items.reduce((s, i) => s + i.importeCentavos, 0), items,
      })
    }
  }
  // El total del sellador sale del registro guardado (`comSellTotal`), como siempre, menos lo que la oficina les paga a los
  // ayudantes; los ítems quedan como desglose (si un registro viejo no cuadrara, la evidencia lo marca, igual que antes).
  const partesAyudantes = resultado.reduce((s, x) => s + x.totalCentavos, 0)
  resultado.unshift({
    ...base, trabajadorId: p.trabajadorId, nombre: p.trabajador.nombre, papel: 'SELLADOR', companeros: nombresAyudantes,
    totalCentavos: Math.max(0, centavos(p.comSellTotal) - partesAyudantes), items: itemsSellador,
  })
  return resultado
}

/**
 * Reparto informativo de «el sellador reparte»: la oficina le paga TODO al sellador (no cambia nada de lo que se paga) y el
 * sistema solo le muestra cuánto le toca a cada ayudante según el monto por paca que se escribió en Producción. El monto es
 * opcional: un ayudante sin monto queda en `null` («lo decide el sellador»). Sin ningún monto, sin ayudantes o en forma
 * `OFICINA` (ahí ya hay una parte por persona) devuelve `null`. Los botellones nunca se reparten.
 */
export interface RepartoInformativo {
  partes: { trabajadorId: string; nombre: string; centavos: number | null }[]
  /** Suma de las partes con monto. */
  sumaCentavos: number
  /** Algún ayudante sin monto. */
  sinMonto: boolean
}

/** Tiene monto si escribieron algo por paca (o el extra, cuando hizo las dos tareas). */
function tieneMonto(p: MontosParticipante): boolean {
  const dosTareas = p.empaco && p.entubo
  return centavos(p.montoPacaAgua) > 0 || centavos(p.montoPacaHielo) > 0
    || (dosTareas && (centavos(p.extraPacaAgua) > 0 || centavos(p.extraPacaHielo) > 0))
}

export function repartoInformativoDeProduccion(p: ProduccionParaReparto): RepartoInformativo | null {
  return repartoInformativoDeTurno(p)
}

/** Igual que `repartoInformativoDeProduccion`, con lo mínimo de un turno (también lo usa el historial de Producción). */
export function repartoInformativoDeTurno(p: {
  formaPago: string | null | undefined
  items: readonly { producto: string; producido: number }[]
  participantes: readonly (MontosParticipante & { trabajadorId: string; trabajador: { nombre: string } })[]
}): RepartoInformativo | null {
  if (formaPagoEfectiva(p.formaPago) !== 'SELLADOR' || p.participantes.length === 0) return null
  if (!p.participantes.some(tieneMonto)) return null
  const pacas: PacasProducidas = {
    agua: p.items.filter((i) => i.producto === 'PACA_AGUA').reduce((s, i) => s + i.producido, 0),
    hielo: p.items.filter((i) => i.producto === 'PACA_HIELO').reduce((s, i) => s + i.producido, 0),
  }
  const partes = p.participantes.map((x) => ({
    trabajadorId: x.trabajadorId, nombre: x.trabajador.nombre,
    centavos: tieneMonto(x) ? parteParticipanteCentavos(x, pacas).total : null,
  }))
  return {
    partes,
    sumaCentavos: partes.reduce((s, x) => s + (x.centavos ?? 0), 0),
    sinMonto: partes.some((x) => x.centavos === null),
  }
}

/** Monto por paca que se sugiere para un ayudante al llenar Producción. */
export interface MontoSugerido {
  montoPorPaca: number
  extraPorPaca: number
  montoPorPacaHielo: number
  extraPorPacaHielo: number
  /** Día del turno de donde sale; `null` si sale de la tarifa de Trabajadores. */
  fecha: string | null
  fuente: 'TURNO' | 'TARIFA'
}

/**
 * Lo que sale escrito para cada ayudante: lo del último turno con monto y, la primera vez (sin turno anterior), su tarifa de
 * Trabajadores. Solo para empacadores y entubadores: la tarifa de un sellador es la de sellador, no la de ayudante, y sumarla
 * pasaría del total del equipo. Es solo una sugerencia; se cambia en pantalla y el servidor valida al guardar.
 */
export function montosSugeridos(
  ultimos: Record<string, MontoSugerido>,
  candidatos: readonly { id: string; rol: string; comPacaAgua: Monto; comPacaHielo: Monto }[],
): Record<string, MontoSugerido> {
  const out: Record<string, MontoSugerido> = { ...ultimos }
  for (const c of candidatos) {
    if (out[c.id] || (c.rol !== 'EMPACADOR' && c.rol !== 'ENTUBADOR')) continue
    const agua = centavos(c.comPacaAgua) / 100
    const hielo = centavos(c.comPacaHielo) / 100
    if (agua <= 0 && hielo <= 0) continue
    out[c.id] = { montoPorPaca: agua, extraPorPaca: 0, montoPorPacaHielo: hielo, extraPorPacaHielo: 0, fecha: null, fuente: 'TARIFA' }
  }
  return out
}

/** Filtro de producciones donde una persona cobra algo: como sellador o como ayudante. */
export function dondeParticipa(trabajadorId: string): Prisma.ProduccionWhereInput {
  return { OR: [{ trabajadorId }, { participantes: { some: { trabajadorId } } }] }
}

/** Partes de una persona en un conjunto de producciones, en el orden recibido. */
export function partesDe(producciones: readonly ProduccionParaReparto[], trabajadorId: string): ParteRegistro[] {
  return producciones.flatMap((p) => partesDeProduccion(p).filter((x) => x.trabajadorId === trabajadorId))
}

/** «Ana», «Ana y Luis», «Ana, Luis y Marta». */
export function listaNombres(nombres: readonly string[]): string {
  if (nombres.length <= 1) return nombres[0] ?? ''
  return `${nombres.slice(0, -1).join(', ')} y ${nombres[nombres.length - 1]}`
}
