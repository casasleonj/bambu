// @tests #756 — composición pura del inventario del tablero (maquetas aprobadas 13-dic-2026).
import { describe, it, expect } from 'vitest'
import { componerInventario, diasEntre, type DatosInventario } from '@/lib/inventario-tablero'
import type { StockInicialDetallado } from '@/lib/stock-inicial'

const inicial = (over: Partial<StockInicialDetallado> = {}): StockInicialDetallado => ({
  stockIniAgua: 100, stockIniHielo: 40, stockIniBotellon: 10,
  fuente: { PACA_AGUA: 'CIERRE_PREVIO', PACA_HIELO: 'CIERRE_PREVIO', BOTELLON: 'CIERRE_PREVIO' },
  entregasAproximadas: 0,
  ultimoCierreDia: '2026-12-12',
  diaAncla: { PACA_AGUA: '2026-12-12', PACA_HIELO: '2026-12-12', BOTELLON: '2026-12-12' },
  ...over,
})
const item = (producto: string, producido: number, rotas = 0) => ({ producto, producido, rotas, filtradas: 0, consumoInterno: 0 })
const datos = (over: Partial<DatosInventario> = {}): DatosInventario => ({
  dia: '2026-12-13',
  inicial: inicial(),
  producciones: [{ items: [item('PACA_AGUA', 12, 2), item('PACA_HIELO', 5), item('BOTELLON', 6)] }],
  entregas: { agua: 3, hielo: 1, botellon: 4 },
  cierreDelDia: null,
  ...over,
})

describe('#756 componerInventario', () => {
  it('al día: inicial + neto del día − entregas, por producto (botellón incluido)', () => {
    const r = componerInventario(datos())
    expect([r.agua, r.hielo, r.botellon]).toEqual([107, 44, 12])
    expect(r.modo).toBe('AL_DIA')
    expect(r.diasSinCierre).toEqual([])
  })

  it('sin recorte a cero', () => {
    const r = componerInventario(datos({ entregas: { agua: 200, hielo: 0, botellon: 0 } }))
    expect(r.agua).toBe(100 + 10 - 200)
  })

  it('con cierre del día: su conteo, sin sumar lo del día', () => {
    const r = componerInventario(datos({
      cierreDelDia: { stockFinAgua: 105, stockFinHielo: 41, stockFinBotellon: 9, createdAt: new Date('2026-12-14T00:10:00Z') },
    }))
    expect([r.agua, r.hielo, r.botellon, r.modo]).toEqual([105, 41, 9, 'CONTADO_CIERRE'])
    expect(r.cierreRegistradoEn).toBe('2026-12-14T00:10:00.000Z')
  })

  it('cierre del día sin conteo de botellones (#618): ese producto sigue estimado', () => {
    const r = componerInventario(datos({
      cierreDelDia: { stockFinAgua: 105, stockFinHielo: 41, stockFinBotellon: null, createdAt: new Date() },
    }))
    expect(r.botellon).toBe(12)
    expect(r.fuente.BOTELLON).toBe('CIERRE_PREVIO')
  })

  it('teórico: estimado con días sin cierre y entregas aproximadas', () => {
    const r = componerInventario(datos({
      inicial: inicial({ ultimoCierreDia: '2026-12-10', entregasAproximadas: 3, fuente: { PACA_AGUA: 'TEORICO', PACA_HIELO: 'TEORICO', BOTELLON: 'TEORICO' } }),
    }))
    expect(r.modo).toBe('ESTIMADO')
    expect(r.diasSinCierre).toEqual(['2026-12-11', '2026-12-12'])
    expect(r.entregasAproximadas).toBe(3)
    expect(r.conteoDiaDe).toBeNull()
  })

  it('conteo «del día»: informa el día del conteo más reciente', () => {
    const r = componerInventario(datos({
      inicial: inicial({
        ultimoCierreDia: '2026-12-10',
        fuente: { PACA_AGUA: 'CONTEO_DIA', PACA_HIELO: 'CONTEO_DIA_MAS_TEORICO', BOTELLON: 'TEORICO' },
        diaAncla: { PACA_AGUA: '2026-12-12', PACA_HIELO: '2026-12-11', BOTELLON: '2026-12-10' },
      }),
    }))
    expect(r.conteoDiaDe).toBe('2026-12-12')
  })

  it('diasEntre excluye ambos extremos y cruza meses', () => {
    expect(diasEntre('2026-11-29', '2026-12-02')).toEqual(['2026-11-30', '2026-12-01'])
    expect(diasEntre('2026-12-12', '2026-12-13')).toEqual([])
  })
})
