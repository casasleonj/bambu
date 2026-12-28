import { describe, expect, it } from 'vitest'
import { resumirGastosPorMedio, clavesHuellaGasto, gastoParaDTO, persistirMedioGasto, etiquetaMetodoGasto } from '@/lib/gastos-medios'
import { calcularEfectivoEsperado, calcularNetoCierre } from '@/lib/cierre-totales'
import { GastoCreateSchema, GastoEmbarqueSchema, AbonoCreateSchema } from '@/lib/validators'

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
    expect(resumen).toEqual({ totalGastos: 12.64, gastosEfectivo: 0.1, gastosDigitales: 0.2, gastosFueraDeCaja: 0,
      gastosSinMedio: 12.34, gastosCajaCalculados: 12.44, gastosSinMedioOperativos: 1 })
  })

  it('alta exige medio explícito y rechaza BONO', () => {
    const base = { categoria: 'SERVICIOS', descripcion: 'Luz', monto: 1000 }
    expect(GastoCreateSchema.safeParse(base).success).toBe(false)
    expect(GastoCreateSchema.safeParse({ ...base, metodoPago: 'BONO' }).success).toBe(false)
    for (const metodoPago of ['EFECTIVO', 'NEQUI', 'DAVIPLATA', 'TRANSFERENCIA', 'FUERA_DE_CAJA']) {
      expect(GastoCreateSchema.safeParse({ ...base, metodoPago }).success).toBe(true)
    }
  })
})

describe('#755: gastos pagados fuera de caja', () => {
  it('separación física y financiera sin atribuir método ni convertirlo en histórico', () => {
    const registro = persistirMedioGasto('FUERA_DE_CAJA')
    expect(registro).toEqual({ metodoPago: null, fueraDeCaja: true })
    expect(gastoParaDTO(registro).metodoPago).toBe('FUERA_DE_CAJA')
    expect(etiquetaMetodoGasto('FUERA_DE_CAJA')).toBe('Fuera de caja')
    expect(persistirMedioGasto('EFECTIVO')).toEqual({ metodoPago: 'EFECTIVO', fueraDeCaja: false })
    expect(gastoParaDTO({ metodoPago: null, fueraDeCaja: false }).metodoPago).toBeNull()
    const resumen = resumirGastosPorMedio([
      { monto: 20000, metodoPago: 'EFECTIVO', origen: 'GASTOS' },
      { monto: 15000, metodoPago: 'NEQUI', origen: 'GASTOS' },
      { monto: 40000, ...registro, origen: 'GASTOS' },
      { monto: 1000, metodoPago: null, origen: 'GASTOS' },
    ])
    expect(resumen).toMatchObject({ totalGastos: 76000, gastosCajaCalculados: 21000, gastosDigitales: 15000, gastosFueraDeCaja: 40000, gastosSinMedio: 1000, gastosSinMedioOperativos: 1 })
    expect(calcularEfectivoEsperado({ ...resumen, baseDia: 50000, efectivoPagos: 300000, cobroCarteraEfectivo: 0, comisiones: 0, salariosEfectivo: 0 })).toBe(329000)
    expect(calcularNetoCierre({ ...resumen, baseDia: 50000, cobroVentasHoy: 300000, cobroCartera: 0, comisiones: 0, salarios: 0 })).toBe(274000)
  })
  it('no habilita la quinta opción en gastos de ruta ni abonos', () => {
    expect(GastoEmbarqueSchema.parse({ categoria: 'OTRO', descripcion: 'Prueba', monto: 1000, metodoPago: 'FUERA_DE_CAJA', fueraDeCaja: true })).toEqual({ categoria: 'OTRO', monto: 1000 })
    expect(AbonoCreateSchema.safeParse({ facturaId: 'f', clienteId: 'c', monto: 1000, metodoPago: 'FUERA_DE_CAJA' }).success).toBe(false)
  })
  it('no invalida huellas originales previas a la migración; true sí participa', () => {
    const legado = { id: 'sintetico', metodoPago: null, monto: 100 }
    const texto = JSON.stringify(legado, Object.keys(legado).sort())
    const sinMarca = { ...legado, fueraDeCaja: false }
    const conMarca = { ...legado, fueraDeCaja: true }
    expect(JSON.stringify(sinMarca, clavesHuellaGasto(sinMarca))).toBe(texto)
    expect(JSON.stringify(conMarca, clavesHuellaGasto(conMarca))).not.toBe(texto)
  })
})
