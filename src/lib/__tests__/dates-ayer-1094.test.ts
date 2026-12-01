// #1094: el cálculo de «ayer» restando 1 al número de día del string producía
// «2026-12-00» el día 1 de cada mes, un `Invalid Date` que tumbaba la suite de
// integración (ver pedido-hora-acordada-836.test.ts). `yesterdayStringBogota()`
// resuelve el cambio de mes y de año con aritmética de fecha real.
//
// El reloj se fija con fake timers para cubrir el caso que el calendario real
// sólo alcanza una vez al mes: día 1, cambio de año y año bisiesto.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { todayStringBogota, yesterdayStringBogota } from '@/lib/dates'

const conRelojEn = (instante: string) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  // Mediodía en Bogotá: el instante no cae en el borde de día de ningún huso.
  vi.setSystemTime(new Date(`${instante}T12:00:00-05:00`))
}

afterEach(() => {
  vi.useRealTimers()
})

describe('#1094 — «ayer» con aritmética de fecha real', () => {
  it('el caso que rompía: día 1 del mes devuelve el último día del mes anterior', () => {
    conRelojEn('2026-12-01')
    expect(todayStringBogota()).toBe('2026-12-01')
    expect(yesterdayStringBogota()).toBe('2026-11-30')
    // El defecto original producía esto, que es un Invalid Date:
    expect(new Date(`2026-12-00T12:00:00-05:00`).getTime()).toBeNaN()
  })

  it('cambio de año: el 1 de enero devuelve el 31 de diciembre del año anterior', () => {
    conRelojEn('2027-01-01')
    expect(yesterdayStringBogota()).toBe('2026-12-31')
  })

  it('año bisiesto: el 1 de marzo devuelve el 29 de febrero', () => {
    conRelojEn('2028-03-01')
    expect(yesterdayStringBogota()).toBe('2028-02-29')
  })

  it('un día cualquiera del mes resta uno sin cambiar de mes', () => {
    conRelojEn('2026-12-15')
    expect(yesterdayStringBogota()).toBe('2026-12-14')
  })

  it('en un mes de 31 días, el 1 devuelve el 31 y no un día inexistente', () => {
    conRelojEn('2026-08-01')
    expect(yesterdayStringBogota()).toBe('2026-07-31')
  })

  it('siempre devuelve una fecha válida, corra el día que corra', () => {
    // Recorre los 366 días de un bisiesto: ninguna salida puede ser inválida.
    for (let i = 0; i < 366; i++) {
      const d = new Date(Date.UTC(2028, 0, 1 + i))
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(`${d.toISOString().slice(0, 10)}T12:00:00-05:00`))
      const ayer = yesterdayStringBogota()
      expect(ayer, `ayer de ${d.toISOString().slice(0, 10)}`).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(new Date(`${ayer}T12:00:00-05:00`).getTime()).not.toBeNaN()
    }
  })
})
