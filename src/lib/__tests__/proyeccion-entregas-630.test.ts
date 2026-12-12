import { describe, expect, it } from 'vitest'
import { proyectarLineaEntrega630, type HechoEntrega630 } from '@/lib/proyeccion-entregas-630'

const hecho = (identidad: string, cantidad: number, dia: string, regalo: number | null = 0): HechoEntrega630 =>
  ({ identidad, cantidad, cantidadRegalo: regalo, tiempo: { tipo: 'VERIFICADO_DIA', dia } })
const proyectar = (acumuladoActual: number, hechos: HechoEntrega630[], acumuladoComparable = true) =>
  proyectarLineaEntrega630({ pedidoId: 'sintetico', producto: 'PACA_AGUA', acumuladoActual, acumuladoComparable, hechos })
const martes = '2032-04-13', miercoles = '2032-04-14'

describe('#630 F1-B2 núcleo puro (sin conexión a consumidores)', () => {
  it('preserva 4 verificadas y 6 residuales, sin inventar previas', () => {
    const p = proyectar(10, [hecho('a', 4, martes)])
    expect(p.porDiaVerificado).toEqual([{ dia: martes, cantidad: 4 }])
    expect(p.residualSinFecha).toBe(6)
    expect(p.detalle[0].cantidadPrevia).toBeNull()
  })
  it('reparte dos días y conserva cantidadPrevia y cantidadRegaloPrevia', () => {
    const p = proyectar(10, [hecho('b', 6, miercoles, 1), hecho('a', 4, martes, 2)])
    expect(p.porDiaVerificado).toEqual([{ dia: martes, cantidad: 4 }, { dia: miercoles, cantidad: 6 }])
    expect(p.detalle.find(x => x.identidad === 'b')).toMatchObject({ cantidadPrevia: 4, cantidadRegaloPrevia: 2, cantidadComercial: 5 })
    expect(p.residualSinFecha).toBe(0)
  })
  it('deduplica reintentos, pero conserva hechos distintos del mismo valor', () => {
    const a = hecho('a', 4, martes)
    const p = proyectar(8, [a, a, hecho('b', 4, martes)])
    expect(p.totalIdentificado).toBe(8)
    expect(p.detalle.every(x => x.cantidadPrevia === null)).toBe(true)
  })
  it('aísla identidades conflictivas sin depender del orden', () => {
    const a = hecho('a', 4, martes), b = hecho('a', 6, martes), c = hecho('c', 3, miercoles)
    const p = proyectar(10, [a, b, c])
    expect(p).toEqual(proyectar(10, [c, b, a]))
    expect(p.conflictos).toEqual(['a'])
    expect(p.totalIdentificado).toBe(3)
    expect(p.residualSinFecha).toBeNull()
  })
  it('mantiene 60 comerciales + 3 regalos = 63 físicas', () => {
    const p = proyectar(63, [hecho('a', 63, martes, 3)])
    expect(p.detalle[0]).toMatchObject({ cantidad: 63, cantidadRegalo: 3, cantidadComercial: 60 })
  })
  it('no equipara regalo desconocido a cero', () => {
    const p = proyectar(10, [hecho('a', 4, martes, null), hecho('b', 6, miercoles)])
    expect(p.detalle[0].cantidadComercial).toBeNull()
    expect(p.detalle[1]).toMatchObject({ cantidadPrevia: 4, cantidadRegaloPrevia: null })
  })
  it('distingue fechas declaradas, convencionales y desconocidas sin doble sumar residual', () => {
    const p = proyectar(14, [
      hecho('a', 4, martes),
      { ...hecho('b', 3, martes), tiempo: { tipo: 'DECLARADO', dia: martes, hora: '23:58' } },
      { ...hecho('c', 2, martes), tiempo: { tipo: 'CONVENCIONAL', dia: miercoles } },
      { ...hecho('d', 1, martes), tiempo: { tipo: 'DESCONOCIDO' } },
    ])
    expect(p).toMatchObject({ cantidadDeclarada: 3, cantidadConvencional: 2, cantidadSinFechaIdentificada: 1, residualSinFecha: 4, totalIdentificado: 10 })
    expect(p.porDiaVerificado).toEqual([{ dia: martes, cantidad: 4 }])
    expect(p.detalle.every(x => x.cantidadPrevia === null)).toBe(true)
  })
  it('distingue medianoche Bogotá y previas para instantes estrictos', () => {
    const p = proyectar(10, [
      { ...hecho('a', 4, martes, 1), tiempo: { tipo: 'VERIFICADO_INSTANTE', instante: '2032-04-14T04:59:59.999Z' } },
      { ...hecho('b', 6, miercoles), tiempo: { tipo: 'VERIFICADO_INSTANTE', instante: '2032-04-14T05:00:00Z' } },
    ])
    expect(p.porDiaVerificado).toEqual([{ dia: martes, cantidad: 4 }, { dia: miercoles, cantidad: 6 }])
    expect(p.detalle[1]).toMatchObject({ cantidadPrevia: 4, cantidadRegaloPrevia: 1 })
  })
  it('no deduce orden por ID para dos eventos de igual instante', () => {
    const tiempo = { tipo: 'VERIFICADO_INSTANTE', instante: '2032-04-13T15:00:00Z' } as const
    const p = proyectar(10, [{ ...hecho('a', 4, martes), tiempo }, { ...hecho('b', 6, martes), tiempo }])
    expect(p.detalle.every(x => x.cantidadPrevia === null)).toBe(true)
  })
  it('conserva evidencia aunque acumulado no sea comparable por una corrección', () => {
    const p = proyectar(2, [hecho('a', 4, martes)], false)
    expect(p).toMatchObject({ totalIdentificado: 4, residualSinFecha: null, excesoFrenteAcumulado: null })
    expect(p.detalle[0].cantidadPrevia).toBeNull()
  })
  it('expone exceso sin borrar el hecho histórico', () => {
    const p = proyectar(2, [hecho('a', 4, martes)])
    expect(p.excesoFrenteAcumulado).toBe(2)
    expect(p.porDiaVerificado).toEqual([{ dia: martes, cantidad: 4 }])
    expect(p.detalle[0].cantidadPrevia).toBeNull()
  })
  it('rechaza cantidades, regalos y fechas imposibles', () => {
    const p = proyectar(10, [hecho('a', -1, martes), hecho('b', 2, martes, 3), hecho('c', 4, '2032-02-30')])
    expect(p.invalidos).toEqual(['a', 'b', 'c'])
    expect(p.totalIdentificado).toBe(0)
    expect(p.residualSinFecha).toBeNull()
    expect(() => proyectar(-1, [])).toThrow('ACUMULADO_ENTREGAS_630_INVALIDO')
  })
  it('falla cerrado ante sumas que exceden enteros seguros', () => {
    expect(() => proyectar(1, [hecho('a', Number.MAX_SAFE_INTEGER, martes), hecho('b', 1, martes)])).toThrow('SUMA_ENTREGAS_630_FUERA_DE_RANGO')
  })
})
