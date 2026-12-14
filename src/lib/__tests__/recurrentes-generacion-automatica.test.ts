// @tests lib/recurrentes — generación automática diaria (#1235)
import { describe, it, expect } from 'vitest'
import { esDeHoyOAtrasada } from '@/lib/recurrentes'

const bogota = (fecha: string) => new Date(`${fecha}T00:00:00-05:00`)

describe('esDeHoyOAtrasada (#1235)', () => {
  const hoy = new Date('2026-12-15T11:00:00Z') // 6:00 a. m. del 15 en Bogotá

  it('incluye la plantilla de hoy', () => {
    expect(esDeHoyOAtrasada(bogota('2026-12-15'), hoy)).toBe(true)
  })

  it('incluye una plantilla atrasada', () => {
    expect(esDeHoyOAtrasada(bogota('2026-12-10'), hoy)).toBe(true)
  })

  it('no adelanta pedidos de mañana ni de pasado mañana', () => {
    expect(esDeHoyOAtrasada(bogota('2026-12-16'), hoy)).toBe(false)
    expect(esDeHoyOAtrasada(bogota('2026-12-17'), hoy)).toBe(false)
  })

  it('usa el día de Bogotá, no el de UTC', () => {
    // 11:30 p. m. del 14 en Bogotá = 04:30 UTC del 15.
    const nocheDel14 = new Date('2026-12-15T04:30:00Z')
    expect(esDeHoyOAtrasada(bogota('2026-12-14'), nocheDel14)).toBe(true)
    expect(esDeHoyOAtrasada(bogota('2026-12-15'), nocheDel14)).toBe(false)
  })
})
