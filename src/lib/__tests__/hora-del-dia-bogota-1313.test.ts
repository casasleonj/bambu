// @tests QA de #1313 — «Guardar Cambios» en Editar embarque daba 500: la hora llegaba como «HH:MM» y la
// API hacía new Date("HH:MM") (Invalid Date). La hora se arma con el día del embarque en Bogotá.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { horaDelDiaBogota } from '../dates'

describe('horaDelDiaBogota', () => {
  const dia = new Date('2026-12-23T05:00:00.000Z') // inicio del 23 de dic en Bogotá

  it('«HH:MM» se arma con el día del embarque en hora de Bogotá', () => {
    expect(horaDelDiaBogota('14:30', dia)?.toISOString()).toBe('2026-12-23T19:30:00.000Z')
  })

  it('el día sale de Bogotá aunque en UTC ya sea el día siguiente', () => {
    // 23 dic, 9:30 p. m. en Bogotá = 24 dic 02:30 UTC.
    expect(horaDelDiaBogota('06:15', new Date('2026-12-24T02:30:00.000Z'))?.toISOString()).toBe('2026-12-23T11:15:00.000Z')
  })

  it('una fecha completa ISO se respeta tal cual', () => {
    expect(horaDelDiaBogota('2026-12-23T13:00:00.000Z', dia)?.toISOString()).toBe('2026-12-23T13:00:00.000Z')
  })

  it('un valor que no es hora ni fecha devuelve null', () => {
    expect(horaDelDiaBogota('25:99', dia)).toBeNull()
    expect(horaDelDiaBogota('mañana', dia)).toBeNull()
  })
})

describe('PUT /api/embarques/[id] usa la hora con el día del embarque', () => {
  const src = readFileSync(join(__dirname, '../../app/api/embarques/[id]/route.ts'), 'utf8')
  it('no hace new Date(horaSalida)', () => {
    expect(src).not.toMatch(/new Date\(horaSalida\)/)
    expect(src).toMatch(/horaDelDiaBogota\(horaSalida, currentEmbarque\.fecha\)/)
  })
})
