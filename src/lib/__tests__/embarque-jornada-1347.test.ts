import { describe, it, expect } from 'vitest'
import { jornadaBogota, filtroJornadaEmbarque } from '@/lib/embarque-jornada'
import { rangoFechasBogota } from '@/lib/dates'

describe('#1347 jornada de despacho', () => {
  it('reinicia exactamente a medianoche Bogotá, no UTC', () => {
    expect(jornadaBogota(new Date('2026-12-28T04:59:59.999Z')).toISOString()).toBe('2026-12-27T00:00:00.000Z')
    expect(jornadaBogota(new Date('2026-12-28T05:00:00Z')).toISOString()).toBe('2026-12-28T00:00:00.000Z')
  })
  it('filtra despachos por jornada y preparación/histórico por fecha original', () => {
    const rango = rangoFechasBogota('2026-12-27','2026-12-27')!
    expect(filtroJornadaEmbarque(rango)).toEqual({OR:[
      {jornadaDespacho:{gte:new Date('2026-12-27T00:00Z'),lt:new Date('2026-12-28T00:00Z')}},
      {jornadaDespacho:null,fecha:rango},
    ]})
    expect(filtroJornadaEmbarque(rangoFechasBogota(null,'2026-12-27')!)).toEqual({OR:[
      {jornadaDespacho:{lt:new Date('2026-12-28T00:00Z')}},
      {jornadaDespacho:null,fecha:{lt:new Date('2026-12-28T05:00Z')}},
    ]})
  })
})
