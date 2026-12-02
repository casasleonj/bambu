import { describe, expect, it } from 'vitest'
import { limitarHechosRango630, posicionTemporal630, tokensCalendario630, validarRango630 } from '@/lib/rango-entregas-630'
import type { HechoEntrega630, TiempoEntrega630 } from '@/lib/proyeccion-entregas-630'

const rango = (desde: string, hasta: string) => ({ desde: new Date(desde), hasta: new Date(hasta) })
const dia = rango('2032-04-13T05:00:00Z', '2032-04-14T05:00:00Z')
const h = (identidad: string, cantidad: number, tiempo: TiempoEntrega630, cantidadRegalo: number | null = 0): HechoEntrega630 =>
  ({ identidad, cantidad, tiempo, cantidadRegalo })

describe('#630 rango con precisión y residual explícito', () => {
  it('incluye extremo inicial, excluye el final y no repite medianoche', () => {
    const hs = [h('a', 4, { tipo: 'VERIFICADO_INSTANTE', instante: dia.desde.toISOString() }),
      h('b', 6, { tipo: 'VERIFICADO_INSTANTE', instante: dia.hasta.toISOString() })]
    const a = limitarHechosRango630(hs, dia)
    const b = limitarHechosRango630(hs, rango(dia.hasta.toISOString(), '2032-04-15T05:00:00Z'))
    expect(a.verificadas).toBe(4)
    expect(b.verificadas).toBe(6)
  })
  it('día Bogotá completo cuenta; fracción no inventa hora ni reparte unidades', () => {
    const hs = [h('a', 9, { tipo: 'VERIFICADO_DIA', dia: '2032-04-13' })]
    expect(limitarHechosRango630(hs, dia).verificadas).toBe(9)
    expect(limitarHechosRango630(hs, rango('2032-04-13T10:00:00Z', '2032-04-13T12:00:00Z')))
      .toMatchObject({ verificadas: 0, precisionInsuficienteParaRango: 9 })
  })
  it('separa verificadas, declaradas, convencionales y sin fecha global', () => {
    const hs = [h('a', 4, { tipo: 'VERIFICADO_DIA', dia: '2032-04-13' }, null),
      h('b', 6, { tipo: 'DECLARADO', dia: '2032-04-13', hora: '23:59' }),
      h('c', 2, { tipo: 'CONVENCIONAL', dia: '2032-04-13' }),
      h('d', 7, { tipo: 'DESCONOCIDO' })]
    expect(limitarHechosRango630(hs, dia)).toMatchObject({
      verificadas: 4, regalosVerificados: null, declaradas: 6, convencionales: 2, sinFechaGlobal: 7,
    })
  })
  it('minuto declarado cortado por segundos queda ambiguo', () => {
    const t: TiempoEntrega630 = { tipo: 'DECLARADO', dia: '2032-04-13', hora: '23:59' }
    expect(posicionTemporal630(t, rango('2032-04-14T04:59:30Z', '2032-04-14T05:00:00Z'))).toBe('INTERSECCION_PARCIAL')
    expect(posicionTemporal630(t, rango('2032-04-14T05:00:00Z', '2032-04-14T06:00:00Z'))).toBe('FUERA')
  })
  it('tokens de descubrimiento incluyen calendario UTC y Bogotá', () => {
    expect(tokensCalendario630(dia)).toEqual(expect.arrayContaining(['2032-04-13', '2032-04-14']))
  })
  it('rechaza fechas inválidas, ventanas invertidas, vacías o mayores de siete días', () => {
    for (const r of [rango('x', '2032-04-14'), rango('2032-04-14', '2032-04-13'),
      rango('2032-04-13', '2032-04-13'), rango('2032-04-01', '2032-04-10')])
      expect(() => validarRango630(r)).toThrow('RANGO_PROYECCION_630_INVALIDO')
  })
  it('conserva las previas calculadas globalmente, no las reinicia al inicio del rango', () => {
    const hs = [{ ...h('b', 6, { tipo: 'VERIFICADO_DIA', dia: '2032-04-13' }), cantidadPrevia: 4, cantidadRegaloPrevia: 1 }]
    expect(limitarHechosRango630(hs, dia).detalle[0]).toMatchObject({ cantidadPrevia: 4, cantidadRegaloPrevia: 1 })
  })
})
