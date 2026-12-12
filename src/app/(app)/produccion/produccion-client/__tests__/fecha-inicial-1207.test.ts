// @tests #1207 — el cierre abre Producción con ?fecha=; solo se usa una fecha que se puede registrar.
import { describe, expect, it } from 'vitest'
import { fechaInicialValida } from '../index'

const HOY = '2026-12-12'

describe('fechaInicialValida (#1207)', () => {
  it('usa la fecha del enlace si está en la ventana de producción atrasada', () => {
    expect(fechaInicialValida('2026-12-11', HOY)).toBe('2026-12-11')
    expect(fechaInicialValida(HOY, HOY)).toBe(HOY)
  })
  it('vuelve a hoy sin fecha, con formato raro, con fecha futura o con más de 30 días', () => {
    expect(fechaInicialValida(undefined, HOY)).toBe(HOY)
    expect(fechaInicialValida('11/12/2026', HOY)).toBe(HOY)
    expect(fechaInicialValida('2026-12-13', HOY)).toBe(HOY)
    expect(fechaInicialValida('2026-10-01', HOY)).toBe(HOY)
  })
})
