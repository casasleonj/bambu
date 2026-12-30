import { describe, expect, it } from 'vitest'
import { prepararReporteRecuperacion865, proyectarConfirmacionRecuperacion865 } from '../fiado-recuperacion-c2a-contract-865'

const instante = '2032-04-12T14:00:00.000Z'
const base = { cargoId: 'cargo-sintetico', requestKey: 'captura-1', actorId: 'oficina-a', montoCentavos: 2300000,
  metodo: 'NEQUI', fuenteId: 'banco-sintetico/ingreso-123', evidenciaSha256: 'a'.repeat(64), ocurridoAt: instante }
const now = new Date('2032-04-12T14:05:00Z')

describe('#865 C2a contrato de recuperación por recibo', () => {
  it('replay del mismo reporte genera identidad estable; importe, actor y fecha forman parte de su huella', () => {
    const p = prepararReporteRecuperacion865(base, now)
    expect(prepararReporteRecuperacion865(base, now)).toEqual(p)
    for (const cambio of [{ montoCentavos: 100 }, { actorId: 'oficina-b' }, { ocurridoAt: '2032-04-12T13:59:00.000Z' }])
      expect(prepararReporteRecuperacion865({ ...base, ...cambio }, now).fingerprint).not.toBe(p.fingerprint)
    expect(p.fuenteKey).toBe(prepararReporteRecuperacion865({ ...base, metodo: 'TRANSFERENCIA', cargoId: 'otro' }, now).fuenteKey)
  })
  it.each([{ metodo: 'BONO' }, { montoCentavos: 0 }, { montoCentavos: 12.5 }, { montoCentavos: 10_000_000_000 }, { evidenciaSha256: 'no-hash' }, { fuenteId: '    ' }, { ocurridoAt: '2032-04-12 14:00' }, { ocurridoAt: '2032-04-12T15:00:00Z' }])('rechaza captura inválida: %j', cambio => {
    expect(() => prepararReporteRecuperacion865({ ...base, ...cambio }, now)).toThrow('RECUPERACION_865_REPORTE_INVALIDO')
  })
  it('un reporte no altera saldo: solo la confirmación acreditada reduce centavos exactos', () => {
    const reporte = prepararReporteRecuperacion865(base, now)
    expect(reporte).not.toHaveProperty('saldoDespues')
    const resultado = proyectarConfirmacionRecuperacion865(reporte, { pendienteCentavos: 2_500_000, confirmadoAt: now,
      fuenteNoContabilizada: true, jornadaAbierta: true, evidenciaVerificacionSha256: 'b'.repeat(64), versionEsperada: 'c'.repeat(64), versionActual: 'c'.repeat(64) })
    expect(resultado).toEqual({ saldoAntes: 2500000, saldoDespues: 200000, montoCentavos: 2300000,
      fechaContable: '2032-04-12', efectivoCentavos: 0, otrosCentavos: 2300000 })
  })
  it('bloquea una fuente no verificada, saldo insuficiente, propia evidencia repetida y versión obsoleta', () => {
    const reporte = prepararReporteRecuperacion865(base, now)
    const confirm = { pendienteCentavos: 2_500_000, confirmadoAt: now, fuenteNoContabilizada: true, jornadaAbierta: true,
      evidenciaVerificacionSha256: 'b'.repeat(64), versionEsperada: 'c'.repeat(64), versionActual: 'c'.repeat(64) }
    for (const cambio of [{ fuenteNoContabilizada: false }, { pendienteCentavos: 50 }, { evidenciaVerificacionSha256: base.evidenciaSha256 }, { versionActual: 'd'.repeat(64) }])
      expect(() => proyectarConfirmacionRecuperacion865(reporte, { ...confirm, ...cambio })).toThrow()
  })
  it('efectivo solo en jornada abierta actual; una confirmación tardía queda sin efecto hasta definición contable', () => {
    const reporte = prepararReporteRecuperacion865({ ...base, metodo: 'EFECTIVO' }, now)
    const confirm = { pendienteCentavos: 2_500_000, confirmadoAt: now, fuenteNoContabilizada: true, jornadaAbierta: true,
      evidenciaVerificacionSha256: 'b'.repeat(64), versionEsperada: 'c'.repeat(64), versionActual: 'c'.repeat(64) }
    expect(proyectarConfirmacionRecuperacion865(reporte, confirm).efectivoCentavos).toBe(2300000)
    expect(() => proyectarConfirmacionRecuperacion865(reporte, { ...confirm, jornadaAbierta: false })).toThrow('RECUPERACION_865_FECHA_POR_REVISAR')
    expect(() => proyectarConfirmacionRecuperacion865(reporte, { ...confirm, confirmadoAt: new Date('2032-04-13T05:00:00Z') })).toThrow('RECUPERACION_865_FECHA_POR_REVISAR')
  })
})
