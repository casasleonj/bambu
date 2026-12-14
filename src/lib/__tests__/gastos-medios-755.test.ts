import { describe, expect, it } from 'vitest'
import { resumirGastosPorMedio } from '@/lib/gastos-medios'
import { calcularEfectivoEsperado, calcularNetoCierre } from '@/lib/cierre-totales'
import { GastoCreateSchema } from '@/lib/validators'

describe('#755: egresos por método', () => {
  it('separa los cuatro medios y no resta los digitales del efectivo', () => {
    const resumen = resumirGastosPorMedio([
      { monto: 20000, metodoPago: 'EFECTIVO' },
      { monto: 40000, metodoPago: 'NEQUI' },
      { monto: 30000, metodoPago: 'DAVIPLATA' },
      { monto: 30000, metodoPago: 'TRANSFERENCIA' },
    ])
    expect(resumen.totalGastos).toBe(120000)
    expect(resumen.gastosCajaCalculados).toBe(20000)
    expect(resumen.gastosDigitales).toBe(100000)
    expect(calcularEfectivoEsperado({ ...resumen, baseDia: 50000, efectivoPagos: 300000, cobroCarteraEfectivo: 0, comisiones: 0, salariosEfectivo: 0 })).toBe(330000)
    expect(calcularNetoCierre({ ...resumen, baseDia: 50000, cobroVentasHoy: 300000, cobroCartera: 0, comisiones: 0, salarios: 0 })).toBe(230000)
  })

  it('mantiene indeterminados separados, conserva contrapartidas y centavos', () => {
    const resumen = resumirGastosPorMedio([
      { monto: 12.34, metodoPago: null, origen: 'GASTOS' },
      { monto: 0, metodoPago: null, origen: 'GASTOS' },
      { monto: 100, origen: 'NOMINA' },
      { monto: -100, origen: 'NOMINA' },
      { monto: 0.1, metodoPago: 'EFECTIVO' },
      { monto: 0.2, metodoPago: 'NEQUI' },
    ])
    expect(resumen).toEqual({ totalGastos: 12.64, gastosEfectivo: 0.1, gastosDigitales: 0.2,
      gastosSinMedio: 12.34, gastosCajaCalculados: 12.44, gastosSinMedioOperativos: 1 })
  })

  it('alta exige medio explícito y rechaza BONO', () => {
    const base = { categoria: 'SERVICIOS', descripcion: 'Luz', monto: 1000 }
    expect(GastoCreateSchema.safeParse(base).success).toBe(false)
    expect(GastoCreateSchema.safeParse({ ...base, metodoPago: 'BONO' }).success).toBe(false)
    for (const metodoPago of ['EFECTIVO', 'NEQUI', 'DAVIPLATA', 'TRANSFERENCIA']) {
      expect(GastoCreateSchema.safeParse({ ...base, metodoPago }).success).toBe(true)
    }
  })
})
