import { describe, expect, it } from 'vitest'
import { construirReporteJefes, type BloqueReporte, type CierreGuardadoParaReporte } from '@/lib/reporte-jefes'

// #1029 HU-06: los cierres guardados con el redondeo muestran lo ENTREGADO y el saldo; los anteriores no cambian (#1183).
function cierre(reporte: Record<string, unknown>): CierreGuardadoParaReporte {
  return {
    fecha: '2026-12-15', horaCierre: new Date('2026-12-16T00:42:00Z'), createdAt: new Date('2026-12-16T00:42:00Z'),
    baseDia: 50000, efectivo: 300000, gastos: 0, comisiones: 10000, fiado: 0,
    stockIniAgua: 0, prodAgua: 0, stockFinAgua: 0, stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0,
    stockIniBotellon: null, prodBotellon: null, stockFinBotellon: null, aguaVendida: 0, hieloVendido: 0, botellonVendido: 0,
    reporte,
  }
}
const tablaTras = (bloques: BloqueReporte[], subtitulo: string) => {
  const i = bloques.findIndex((b) => b.tipo === 'subtitulo' && b.texto === subtitulo)
  const t = bloques.slice(i + 1).find((b) => b.tipo === 'tabla')
  if (!t || t.tipo !== 'tabla') throw new Error(`sin tabla tras ${subtitulo}`)
  return t
}

describe('#1029 HU-06 Reporte Jefes con redondeo', () => {
  const reporte = { comisionesAuto: {
    selladores: [{ nombre: 'Luis Pérez', total: 4480, pagado: 4480, redondeo: { saldoActual: -20, entregado: 4500, ultimo: { antes: 0, despues: -20 } } }],
    repartidores: [
      { nombre: 'Carlos Ruiz', total: 2020, pagado: 2020, redondeo: { saldoActual: -40, entregado: 2100, ultimo: { antes: 40, despues: -40 } } },
      { nombre: 'Ana Gómez', total: 3440, pagado: 3440, redondeo: { saldoActual: 40, entregado: 3400, ultimo: { antes: 0, despues: 40 } } },
    ],
  } }

  it('muestra entregado, comisión exacta y saldo de cada persona, y la caja con lo entregado', () => {
    const bloques = construirReporteJefes(cierre(reporte)).secciones.find((s) => s.numero === '03')!.bloques
    expect(bloques).toContainEqual({ tipo: 'subtitulo', texto: 'Pago de comisión' })
    const t = tablaTras(bloques, 'Pago de comisión')
    expect(t.columnas).toEqual(['Persona', 'Entregado', 'Comisión exacta', 'Saldo anterior', 'Saldo que queda'])
    const filas = t.filas.map((f) => f.celdas)
    expect(filas[0]).toEqual(['Luis Pérez · sellador', '$4.500', '$4.480', '', '−$20 para el próximo'])
    expect(filas[1]).toEqual(['Carlos Ruiz · repartidor', '$2.100', '$2.020', '+$40 aplicado', '−$40 para el próximo'])
    expect(filas[2]).toEqual(['Ana Gómez · repartidor', '$3.400', '$3.440', '', '+$40 para el próximo'])
    expect(filas[3]).toEqual(['Total', '$10.000', '$9.940', '', ''])
    expect(JSON.stringify(bloques)).toContain('La caja se concilió con lo entregado en efectivo: $10.000. Las comisiones quedan registradas exactas: $9.940.')
  })

  it('un cierre guardado antes del cambio conserva la tabla aproximada', () => {
    const viejo = { comisionesAuto: { repartidores: [{ nombre: 'R', total: 2020, pagado: 2020 }] } }
    const bloques = construirReporteJefes(cierre(viejo)).secciones.find((s) => s.numero === '03')!.bloques
    expect(tablaTras(bloques, 'Pago de comisión').columnas).toEqual(['Persona', 'Pago de comisión', 'Pagada exacta', 'Calculada'])
  })
})
