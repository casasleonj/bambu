/**
 * #630 F1-B2: núcleo puro por pedido/producto. No es un lector de BD ni
 * reemplaza UnidadEntregadaDetalle. El adaptador debe aportar identidades
 * canónicas de hecho/línea y evidencia de procedencia; nunca usar este
 * resultado para modificar un cierre, valorar ventas o pagar comisiones.
 */
export type TiempoEntrega630 =
  | { tipo: 'VERIFICADO_INSTANTE'; instante: string }
  | { tipo: 'VERIFICADO_DIA'; dia: string }
  | { tipo: 'DECLARADO'; dia: string; hora?: string }
  | { tipo: 'CONVENCIONAL'; dia: string }
  | { tipo: 'DESCONOCIDO' }

export interface HechoEntrega630 {
  identidad: string
  cantidad: number // física, incluye regalo
  cantidadRegalo: number | null // desconocido NO equivale a cero
  tiempo: TiempoEntrega630
}

export interface EntradaProyeccion630 {
  pedidoId: string
  producto: string
  acumuladoActual: number
  /** Solo true si el adaptador demuestra que acumulado y hechos son comparables.
   * Una devolución, anulación, corrección o cobertura incierta puede invalidarlo. */
  acumuladoComparable: boolean
  hechos: readonly HechoEntrega630[]
}

const entero = (n: number): boolean => Number.isSafeInteger(n) && n >= 0
const diaValido = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(s + 'T00:00:00Z')
  return Number.isFinite(+d) && d.toISOString().slice(0, 10) === s
}
function diaVerificado(t: TiempoEntrega630): string | null {
  if (t.tipo === 'VERIFICADO_DIA') return t.dia
  if (t.tipo !== 'VERIFICADO_INSTANTE') return null
  return new Date(Date.parse(t.instante) - 18_000_000).toISOString().slice(0, 10)
}
function tiempoValido(t: TiempoEntrega630): boolean {
  if (t.tipo === 'DESCONOCIDO') return true
  if (t.tipo === 'VERIFICADO_INSTANTE') {
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(t.instante) &&
      diaValido(t.instante.slice(0, 10)) && Number.isFinite(Date.parse(t.instante)) &&
      new Date(Date.parse(t.instante)).toISOString().slice(0, 19) === t.instante.slice(0, 19)
  }
  return diaValido(t.dia) && (t.tipo !== 'DECLARADO' || t.hora === undefined ||
    /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t.hora))
}
function firma(h: HechoEntrega630): string {
  const t = h.tiempo
  const tiempo = t.tipo === 'VERIFICADO_INSTANTE'
    ? [t.tipo, Number.isFinite(Date.parse(t.instante)) ? Date.parse(t.instante) : t.instante]
    : t.tipo === 'DESCONOCIDO' ? [t.tipo]
    : t.tipo === 'DECLARADO' ? [t.tipo, t.dia, t.hora ?? null] : [t.tipo, t.dia]
  return JSON.stringify([h.cantidad, h.cantidadRegalo, tiempo])
}
function anteriorSeguro(a: HechoEntrega630, b: HechoEntrega630): boolean {
  const da = diaVerificado(a.tiempo), db = diaVerificado(b.tiempo)
  if (da === null || db === null) return false
  if (da !== db) return da < db
  return a.tiempo.tipo === 'VERIFICADO_INSTANTE' && b.tiempo.tipo === 'VERIFICADO_INSTANTE' &&
    Date.parse(a.tiempo.instante) < Date.parse(b.tiempo.instante)
}
function sumaSegura(ns: readonly number[]): number {
  const total = ns.reduce((s, n) => s + n, 0)
  if (!entero(total)) throw new Error('SUMA_ENTREGAS_630_FUERA_DE_RANGO')
  return total
}

export function proyectarLineaEntrega630(input: EntradaProyeccion630) {
  if (!entero(input.acumuladoActual)) throw new Error('ACUMULADO_ENTREGAS_630_INVALIDO')
  const grupos = new Map<string, HechoEntrega630[]>()
  for (const h of input.hechos) {
    grupos.set(h.identidad, [...(grupos.get(h.identidad) ?? []), h])
  }
  const conflictos: string[] = []
  const invalidos: string[] = []
  const hechos: HechoEntrega630[] = []
  for (const [id, grupo] of [...grupos].sort(([a], [b]) => a.localeCompare(b))) {
    if (!id.trim() || grupo.some(h => !entero(h.cantidad) || h.cantidad === 0 ||
      (h.cantidadRegalo !== null && (!entero(h.cantidadRegalo) || h.cantidadRegalo > h.cantidad)) ||
      !tiempoValido(h.tiempo))) {
      invalidos.push(id)
      continue
    }
    if (new Set(grupo.map(firma)).size !== 1) {
      conflictos.push(id)
      continue // nunca elegir arbitrariamente la primera versión
    }
    const h = grupo[0]
    // Normalizar representación de instante para que la permutación sea estable.
    hechos.push(h.tiempo.tipo === 'VERIFICADO_INSTANTE' ? {
      ...h, tiempo: { tipo: h.tiempo.tipo, instante: new Date(h.tiempo.instante).toISOString() },
    } : h)
  }
  const totalIdentificado = sumaSegura(hechos.map(h => h.cantidad))
  const comparable = input.acumuladoComparable && !conflictos.length && !invalidos.length
  const residualSinFecha = comparable ? Math.max(0, input.acumuladoActual - totalIdentificado) : null
  const excesoFrenteAcumulado = comparable ? Math.max(0, totalIdentificado - input.acumuladoActual) : null
  const cronologiaCompleta = comparable && residualSinFecha === 0 && excesoFrenteAcumulado === 0 &&
    hechos.every(h => diaVerificado(h.tiempo) !== null)
  const porDia = new Map<string, number>()
  for (const h of hechos) {
    const dia = diaVerificado(h.tiempo)
    if (dia !== null) porDia.set(dia, sumaSegura([porDia.get(dia) ?? 0, h.cantidad]))
  }
  const detalle = hechos.map(h => {
    const previas = hechos.filter(a => a.identidad !== h.identidad && anteriorSeguro(a, h))
    const ordenado = cronologiaCompleta && hechos.every(a => a.identidad === h.identidad ||
      anteriorSeguro(a, h) || anteriorSeguro(h, a))
    return {
      ...h,
      cantidadComercial: h.cantidadRegalo === null ? null : h.cantidad - h.cantidadRegalo,
      cantidadPrevia: ordenado ? sumaSegura(previas.map(a => a.cantidad)) : null,
      cantidadRegaloPrevia: ordenado && previas.every(a => a.cantidadRegalo !== null)
        ? sumaSegura(previas.map(a => a.cantidadRegalo ?? 0)) : null,
    }
  })
  const cantidadPorTipo = (tipo: TiempoEntrega630['tipo']) =>
    sumaSegura(hechos.filter(h => h.tiempo.tipo === tipo).map(h => h.cantidad))
  return {
    modo: 'SOLO_LECTURA' as const,
    cobertura: 'LINEA_NO_CERTIFICADA' as const,
    pedidoId: input.pedidoId, producto: input.producto,
    acumuladoActual: input.acumuladoActual, totalIdentificado,
    porDiaVerificado: [...porDia].sort(([a], [b]) => a.localeCompare(b))
      .map(([dia, cantidad]) => ({ dia, cantidad })),
    cantidadDeclarada: cantidadPorTipo('DECLARADO'),
    cantidadConvencional: cantidadPorTipo('CONVENCIONAL'),
    cantidadSinFechaIdentificada: cantidadPorTipo('DESCONOCIDO'),
    residualSinFecha, excesoFrenteAcumulado,
    conflictos, invalidos, detalle,
  }
}
