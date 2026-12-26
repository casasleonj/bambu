import { describe, it, expect } from 'vitest'
import { resolverStockInicial } from '../stock-inicial'
import { dateRangeForDay, todayInBogota } from '../date-helpers'

type Db = Parameters<typeof resolverStockInicial>[0]

function fakeDb(
  cierre: { stockFinAgua: number; stockFinHielo: number; stockFinBotellon?: number | null } | null,
  configs: Array<{ clave: string; valor: string }>,
  ajustes: Array<{ datos: string }> = [],
): Db {
  return {
    // Cierre de hoy: la consulta sin fecha lo toma tal cual (no hay días intermedios sin cierre, #630 F2-C).
    cierreDia: { findFirst: async () => (cierre ? { id: 'cierre-qa', fecha: dateRangeForDay(todayInBogota()).gte, ...cierre } : null), count: async () => 0 },
    historial: { findMany: async () => ajustes },
    config: { findMany: async () => configs },
  } as unknown as Db
}

describe('resolverStockInicial (#545)', () => {
  it('sin cierre previo usa Config STOCK_INI_AGUA / STOCK_INI_HIELO', async () => {
    const db = fakeDb(null, [
      { clave: 'STOCK_INI_AGUA', valor: '281' },
      { clave: 'STOCK_INI_HIELO', valor: '12' },
    ])
    expect(await resolverStockInicial(db)).toEqual({ stockIniAgua: 281, stockIniHielo: 12, stockIniBotellon: 0 })
  })

  it('sin cierre previo ni Config devuelve 0', async () => {
    expect(await resolverStockInicial(fakeDb(null, []))).toEqual({ stockIniAgua: 0, stockIniHielo: 0, stockIniBotellon: 0 })
  })

  it('con cierre previo manda su stock final y la Config se ignora', async () => {
    const db = fakeDb({ stockFinAgua: 254, stockFinHielo: 5 }, [{ clave: 'STOCK_INI_AGUA', valor: '281' }])
    expect(await resolverStockInicial(db)).toEqual({ stockIniAgua: 254, stockIniHielo: 5, stockIniBotellon: 0 })
  })

  it('un ajuste auditado conserva 122 al cierre y arrastra solo 120', async () => {
    const cierre = { stockFinAgua: 122, stockFinHielo: 14, stockFinBotellon: 0 }
    const datos = JSON.stringify({ aguaEnCierre: 122, aguaVendidaPoscierre: 2 })
    const db = fakeDb(cierre, [], [{ datos }])
    const antesDe = dateRangeForDay(todayInBogota()).lt
    const esperado = { stockIniAgua: 120, stockIniHielo: 14, stockIniBotellon: 0 }
    expect(await resolverStockInicial(db, antesDe)).toEqual(esperado)
    expect(await resolverStockInicial(db, antesDe)).toEqual(esperado)
    expect(cierre.stockFinAgua).toBe(122)
  })

  it('no consume el arrastre si el cierre no coincide con lo auditado', async () => {
    const datos = JSON.stringify({ aguaEnCierre: 122, aguaVendidaPoscierre: 2 })
    const db = fakeDb({ stockFinAgua: 254, stockFinHielo: 14 }, [], [{ datos }])
    await expect(resolverStockInicial(db)).rejects.toThrow('CORRECCION_INVENTARIO_CIERRE_INVALIDA')
  })

  it('no aplica dos veces ajustes duplicados', async () => {
    const datos = JSON.stringify({ aguaEnCierre: 122, aguaVendidaPoscierre: 2 })
    const db = fakeDb({ stockFinAgua: 122, stockFinHielo: 14 }, [], [{ datos }, { datos }])
    await expect(resolverStockInicial(db)).rejects.toThrow('CORRECCION_INVENTARIO_CIERRE_DUPLICADA')
  })

  it('botellones (#618): el cierre previo manda; sin su conteo se usa Config STOCK_INI_BOTELLON', async () => {
    const conConteo = fakeDb({ stockFinAgua: 1, stockFinHielo: 1, stockFinBotellon: 40 }, [{ clave: 'STOCK_INI_BOTELLON', valor: '9' }])
    expect((await resolverStockInicial(conConteo)).stockIniBotellon).toBe(40)
    const sinConteo = fakeDb({ stockFinAgua: 1, stockFinHielo: 1, stockFinBotellon: null }, [{ clave: 'STOCK_INI_BOTELLON', valor: '9' }])
    expect((await resolverStockInicial(sinConteo)).stockIniBotellon).toBe(9)
  })
})
