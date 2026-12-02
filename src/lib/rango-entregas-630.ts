/**
 * #630 F1-B2: ventanas semiabiertas [desde,hasta), precisión explícita.
 * El residual es global al pedido, nunca una cantidad imputable al rango.
 */
import type { HechoEntrega630, TiempoEntrega630 } from './proyeccion-entregas-630'

export type Rango630 = { desde: Date; hasta: Date }
const DIA = 86_400_000
const MINUTO = 60_000
export const MAX_DIAS_RANGO_630 = 7

export function validarRango630(r: Rango630): Rango630 {
  const desde = new Date(+r.desde), hasta = new Date(+r.hasta)
  if (!Number.isFinite(+desde) || !Number.isFinite(+hasta) || desde >= hasta ||
      +hasta - +desde > MAX_DIAS_RANGO_630 * DIA ||
      desde.getUTCFullYear() < 1900 || hasta.getUTCFullYear() > 9998)
    throw new Error('RANGO_PROYECCION_630_INVALIDO')
  return { desde, hasta }
}

type Posicion = 'DENTRO' | 'FUERA' | 'INTERSECCION_PARCIAL' | 'SIN_FECHA'
export function posicionTemporal630(t: TiempoEntrega630, r: Rango630): Posicion {
  if (t.tipo === 'DESCONOCIDO') return 'SIN_FECHA'
  if (t.tipo === 'VERIFICADO_INSTANTE') {
    const ms = Date.parse(t.instante)
    return ms >= +r.desde && ms < +r.hasta ? 'DENTRO' : 'FUERA'
  }
  const minuto = t.tipo === 'DECLARADO' && t.hora !== undefined
  const inicio = Date.parse(t.dia + 'T' + (minuto ? t.hora : '00:00') + ':00-05:00')
  const fin = inicio + (minuto ? MINUTO : DIA)
  if (fin <= +r.desde || inicio >= +r.hasta) return 'FUERA'
  return inicio >= +r.desde && fin <= +r.hasta ? 'DENTRO' : 'INTERSECCION_PARCIAL'
}

function sumar(cantidades: readonly number[]) {
  const total = cantidades.reduce((a, b) => a + b, 0)
  if (!Number.isSafeInteger(total) || total < 0) throw new Error('SUMA_RANGO_630_FUERA_DE_RANGO')
  return total
}

export function limitarHechosRango630<T extends HechoEntrega630>(hechos: readonly T[], rango: Rango630) {
  const r = validarRango630(rango)
  const detalle = hechos.map(h => ({ ...h, posicionRango: posicionTemporal630(h.tiempo, r) }))
  const dentro = detalle.filter(h => h.posicionRango === 'DENTRO')
  const verificadas = dentro.filter(h => h.tiempo.tipo === 'VERIFICADO_INSTANTE' || h.tiempo.tipo === 'VERIFICADO_DIA')
  return {
    verificadas: sumar(verificadas.map(h => h.cantidad)),
    regalosVerificados: verificadas.every(h => h.cantidadRegalo !== null) ? sumar(verificadas.map(h => h.cantidadRegalo ?? 0)) : null,
    declaradas: sumar(dentro.filter(h => h.tiempo.tipo === 'DECLARADO').map(h => h.cantidad)),
    convencionales: sumar(dentro.filter(h => h.tiempo.tipo === 'CONVENCIONAL').map(h => h.cantidad)),
    precisionInsuficienteParaRango: sumar(detalle.filter(h => h.posicionRango === 'INTERSECCION_PARCIAL').map(h => h.cantidad)),
    fueraDelRango: sumar(detalle.filter(h => h.posicionRango === 'FUERA').map(h => h.cantidad)),
    sinFechaGlobal: sumar(detalle.filter(h => h.posicionRango === 'SIN_FECHA').map(h => h.cantidad)),
    detalle,
  }
}

/** Superset textual para las fechas UTC de consultaEntrega y días locales B1b.
 * No acredita fecha por coincidencia de texto; el adaptador debe validarla.
 * Incluye bordes UTC/local y el día final aunque el extremo sea exclusivo. */
export function tokensCalendario630(rango: Rango630): string[] {
  const r = validarRango630(rango)
  const inicio = Date.parse(r.desde.toISOString().slice(0, 10) + 'T00:00:00Z') - DIA
  const fin = Date.parse(r.hasta.toISOString().slice(0, 10) + 'T00:00:00Z') + DIA
  const tokens: string[] = []
  for (let ms = inicio; ms <= fin; ms += DIA) tokens.push(new Date(ms).toISOString().slice(0, 10))
  return tokens
}
