import { describe, expect, it } from 'vitest'
import { fechaMinimaEdicionHabitual, resolverFechaEdicionHabitual } from '../recurrentes-fecha-edicion'

describe('Editar la fecha de un habitual', () => {
  const hoy = new Date('2026-12-17T01:00:00Z') // En Bogotá aún es 16 dic.

  it('usa el día de Bogotá y guarda a medianoche local', () => {
    expect(fechaMinimaEdicionHabitual(null, hoy)).toBe('2026-12-17')
    expect(resolverFechaEdicionHabitual('2026-12-17', null, hoy)?.fecha.toISOString()).toBe('2026-12-17T05:00:00.000Z')
    expect(resolverFechaEdicionHabitual('2026-12-16', null, hoy)).toBeNull()
  })

  it('mueve domingo a lunes como en el flujo de creación', () => {
    expect(resolverFechaEdicionHabitual('2026-12-20', null, hoy)).toEqual({
      fecha: new Date('2026-12-21T05:00:00Z'), dia: '2026-12-21', eraDomingo: true,
    })
  })

  it('no permite reabrir una fecha ya generada, aunque se generó por anticipado', () => {
    const ultima = new Date('2026-12-19T05:00:00.000Z')
    expect(fechaMinimaEdicionHabitual(ultima, hoy)).toBe('2026-12-20')
    expect(resolverFechaEdicionHabitual('2026-12-18', ultima, hoy)).toBeNull()
    expect(resolverFechaEdicionHabitual('2026-12-19', ultima, hoy)).toBeNull()
    expect(resolverFechaEdicionHabitual('2026-12-21', ultima, hoy)?.dia).toBe('2026-12-21')
  })

  it.each(['', '2027-02-30', '2027-13-01', '01/01/2027'])('rechaza una fecha no válida: %s', (dia) => {
    expect(resolverFechaEdicionHabitual(dia, null, hoy)).toBeNull()
  })
})
