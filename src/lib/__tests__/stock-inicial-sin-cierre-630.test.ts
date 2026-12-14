import { describe, it, expect } from 'vitest'
import { dateRangeForDay } from '../date-helpers'
import { planificarStockInicialSinCierre, ultimoConteoDelDia, type ProduccionSinCierre } from '../stock-inicial-sin-cierre'

const f = (dia: string) => dateRangeForDay(dia).gte
let n = 0
const prod = (dia: string, alcance: string | null, items: Partial<ProduccionSinCierre['items'][number]>[], registrada = 0): ProduccionSinCierre => ({
  id: `p${++n}`, fecha: f(dia), registradaEn: new Date(+f(dia) + registrada * 60_000), conteoFinalAlcance: alcance,
  items: items.map((i) => ({ producto: 'PACA_AGUA', producido: 0, rotas: 0, filtradas: 0, consumoInterno: 0, stockFinFisico: null, ...i })),
})
const stockCierre = { PACA_AGUA: 100, PACA_HIELO: 7, BOTELLON: 3 }
const agua = (plan: ReturnType<typeof planificarStockInicialSinCierre>) => plan.find((p) => p.producto === 'PACA_AGUA')!

describe('#630 F2-C · plan del stock inicial sin cierre (opción B)', () => {
  it('sin conteo «del día»: ancla en el cierre y suma la producción neta de todos los días sin cierre', () => {
    const plan = planificarStockInicialSinCierre({ diaCierre: '2026-08-01', stockCierre, hasta: f('2026-08-04'),
      producciones: [prod('2026-08-02', 'TURNO', [{ producido: 10, rotas: 1, stockFinFisico: 50 }]), prod('2026-08-03', null, [{ producido: 5 }])] })
    expect(agua(plan)).toMatchObject({ base: 100, diaAncla: '2026-08-01', desde: f('2026-08-02'), produccionNeta: 14, fuente: 'TEORICO' })
  })

  it('conteo «del día» del día anterior: es el inicial, sin nada que sumar', () => {
    const plan = planificarStockInicialSinCierre({ diaCierre: '2026-08-01', stockCierre, hasta: f('2026-08-03'),
      producciones: [prod('2026-08-02', 'DIA', [{ producido: 30, stockFinFisico: 115 }])] })
    expect(agua(plan)).toMatchObject({ base: 115, desde: f('2026-08-03'), produccionNeta: 0, fuente: 'CONTEO_DIA' })
  })

  it('el conteo «del día» más reciente gana; lo del mismo día ya está dentro del conteo', () => {
    const plan = planificarStockInicialSinCierre({ diaCierre: '2026-08-01', stockCierre, hasta: f('2026-08-05'),
      producciones: [
        prod('2026-08-02', 'DIA', [{ producido: 1, stockFinFisico: 70 }]),
        prod('2026-08-03', 'DIA', [{ producido: 9, stockFinFisico: 80 }], 1),
        prod('2026-08-03', 'TURNO', [{ producido: 4, stockFinFisico: 1 }], 2),
        prod('2026-08-04', null, [{ producido: 20, consumoInterno: 2 }]),
      ] })
    expect(agua(plan)).toMatchObject({ base: 80, diaAncla: '2026-08-03', desde: f('2026-08-04'), produccionNeta: 18, fuente: 'CONTEO_DIA_MAS_TEORICO' })
  })

  it('cada producto ancla por su cuenta: un conteo «del día» sin dato de hielo no ancla el hielo', () => {
    const plan = planificarStockInicialSinCierre({ diaCierre: '2026-08-01', stockCierre, hasta: f('2026-08-03'),
      producciones: [prod('2026-08-02', 'DIA', [{ stockFinFisico: 60 }, { producto: 'PACA_HIELO', producido: 4, stockFinFisico: null }])] })
    expect(plan.find((p) => p.producto === 'PACA_HIELO')).toMatchObject({ base: 7, produccionNeta: 4, fuente: 'TEORICO' })
    expect(agua(plan).fuente).toBe('CONTEO_DIA')
  })

  it('cero contado ancla; NULL no', () => {
    expect(ultimoConteoDelDia([prod('2026-08-02', 'DIA', [{ stockFinFisico: 0 }])], 'PACA_AGUA')).toEqual({ dia: '2026-08-02', cantidad: 0 })
    expect(ultimoConteoDelDia([prod('2026-08-02', 'DIA', [{ stockFinFisico: null }])], 'PACA_AGUA')).toBeNull()
  })

  it('rechaza producciones fuera del intervalo y un cierre sin días intermedios', () => {
    expect(() => planificarStockInicialSinCierre({ diaCierre: '2026-08-01', stockCierre, hasta: f('2026-08-03'),
      producciones: [prod('2026-08-01', null, [])] })).toThrow('PRODUCCION_FUERA_DEL_INTERVALO')
    expect(() => planificarStockInicialSinCierre({ diaCierre: '2026-08-01', stockCierre, hasta: f('2026-08-02'),
      producciones: [] })).toThrow('SIN_DIAS_INTERMEDIOS')
  })
})
