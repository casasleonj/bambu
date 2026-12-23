/**
 * #1029 HU-03-B (decisiones del dueño, 22-dic): el inventario con que cierra el día es el último conteo del sellador
 * menos lo que salió de la fábrica después de contar, más lo que volvió. Nunca queda negativo: si el cálculo da menos
 * de cero, queda en 0 y se guarda cuánto faltó para revisarlo. Lógica pura: sin base de datos ni reloj.
 */

const enteroNoNegativo = (n: number, campo: string) => {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(`${campo} debe ser un entero no negativo`)
}

export interface InventarioCalculado {
  /** Conteo − salidas + entradas, puede ser negativo. */
  calculado: number
  /** Lo que se guarda como inventario final: nunca menos de 0. */
  valor: number
  /** Cuánto quedó por debajo de 0 (0 si no). */
  negativoPor: number
}

export function calcularInventarioCalculado(p: { conteo: number; salidas: number; entradas: number }): InventarioCalculado {
  enteroNoNegativo(p.conteo, 'conteo')
  enteroNoNegativo(p.salidas, 'salidas')
  enteroNoNegativo(p.entradas, 'entradas')
  const calculado = p.conteo - p.salidas + p.entradas
  return { calculado, valor: Math.max(0, calculado), negativoPor: calculado < 0 ? -calculado : 0 }
}

/**
 * Cada turno guarda su diferencia contra todo el día hasta su conteo (#645: su inicial incluye lo producido por los
 * turnos anteriores). Lo que pasó en cada turno es su diferencia menos la del turno anterior.
 */
export function diferenciasPropiasPorTurno(acumuladas: readonly number[]): number[] {
  return acumuladas.map((d, i) => d - (i === 0 ? 0 : acumuladas[i - 1]))
}

/** Número de la consulta (#1029): entero, también negativo (guion o signo menos). Vacío o a medio escribir: null. */
export function leerNumeroConsulta(texto: string | null | undefined): number | null {
  if (texto == null) return null
  const t = texto.trim().replace('−', '-')
  if (!/^-?\d+$/.test(t)) return null
  const n = Number(t)
  return Number.isSafeInteger(n) ? n : null
}

/**
 * Consulta hipotética (solo pantalla, nunca se guarda): con el número escrito como inventario final, cuánto se habría
 * producido y si cuadraría con lo que reportó el sellador.
 */
export function consultaHipotetica(p: { numero: number; esperado: number; producido: number }): {
  producidoEstimado: number
  diferencia: number
  cuadraria: boolean
} {
  const diferencia = p.numero - p.esperado
  return { producidoEstimado: p.producido + diferencia, diferencia, cuadraria: diferencia === 0 }
}

/**
 * Hora que se guarda como «momento del conteo final». Un conteo de hoy es «ahora». Un conteo registrado tarde para un
 * día anterior (cierre atrasado, #645) no tiene hora real: se toma el último instante de ese día, así no se le resta
 * nada que haya salido después y el cálculo queda igual al conteo, como antes de HU-03-B.
 */
export function horaDelConteo(ahora: Date, inicioDia: Date): Date {
  const ultimoInstante = new Date(inicioDia.getTime() + 86_400_000 - 1)
  return ahora.getTime() < ultimoInstante.getTime() ? ahora : ultimoInstante
}
