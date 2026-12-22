// @tests #1264 — observación opcional de pago/cierre: normalización, tope 500, vacío = sin nota,
// compatibilidad de clientes anteriores y proyección de la referencia `nominaId` en «Gastos del día».
import { describe, expect, it } from 'vitest'
import { ObservacionOpcionalSchema, normalizarObservacion } from '@/lib/observacion-pago'
import { CierreCreateSchema } from '@/lib/validators'
import { listarGastosDelDia } from '@/lib/cierre-desglose-cobros'

const baseCierre = {
  baseDia: 0, stockIniAgua: 0, prodAgua: 0, stockFinAgua: 0,
  stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0, comisiones: 0, salarios: 0,
}

describe('#1264 observación de pago y cierre', () => {
  it('normaliza: recorta extremos y vacío/espacios = sin nota (null)', () => {
    expect(normalizarObservacion('  Entregó completo  ')).toBe('Entregó completo')
    expect(normalizarObservacion('   ')).toBeNull()
    expect(normalizarObservacion('')).toBeNull()
    expect(normalizarObservacion(undefined)).toBeNull()
    expect(normalizarObservacion(null)).toBeNull()
  })

  it('acepta 500 caracteres y rechaza 501 (texto plano, sin recortar contenido interno)', () => {
    const ok = ObservacionOpcionalSchema.safeParse('<b>x</b> & "y" 🚚 ' + 'a'.repeat(482))
    expect(ok.success).toBe(true)
    if (ok.success) expect(ok.data?.length).toBeLessThanOrEqual(500)
    expect(ObservacionOpcionalSchema.safeParse('a'.repeat(500)).success).toBe(true)
    expect(ObservacionOpcionalSchema.safeParse('a'.repeat(501)).success).toBe(false)
  })

  it('cliente anterior sin campo `observacion` = undefined; campo vacío del cliente nuevo = null', () => {
    const sinCampo = ObservacionOpcionalSchema.safeParse(undefined)
    const vacio = ObservacionOpcionalSchema.safeParse('   ')
    expect(sinCampo.success && sinCampo.data).toBeUndefined()
    expect(vacio.success && vacio.data).toBeNull()
  })

  it('CierreCreateSchema: observación opcional, vacía → null, 501 rechazada y campo extra sigue rechazado', () => {
    const sin = CierreCreateSchema.safeParse({ ...baseCierre })
    expect(sin.success).toBe(true)
    if (sin.success) expect(sin.data.observacion).toBeNull()
    const con = CierreCreateSchema.safeParse({ ...baseCierre, observacion: '  Se cerró tarde  ' })
    expect(con.success).toBe(true)
    if (con.success) expect(con.data.observacion).toBe('Se cerró tarde')
    expect(CierreCreateSchema.safeParse({ ...baseCierre, observacion: 'x'.repeat(501) }).success).toBe(false)
    expect(CierreCreateSchema.safeParse({ ...baseCierre, netoCaja: 1 }).success).toBe(false)
  })

  it('listarGastosDelDia conserva `nominaId` solo cuando existe y no inventa filas', () => {
    const fecha = new Date('2026-12-18T12:00:00Z')
    const filas = listarGastosDelDia([
      { id: 'g1', categoria: 'NOMINA', descripcion: 'Pago nómina - Carla Prueba', monto: 1550000, fecha, responsable: 'Carla Prueba', createdBy: null, esPagoPersonal: false, nominaId: 'n1' },
      { id: 'g2', categoria: 'OTRO', descripcion: 'Reversión nómina anulada - Carla Prueba', monto: -1550000, fecha, responsable: null, createdBy: null },
    ])
    expect(filas[0].nominaId).toBe('n1')
    expect(filas[1].nominaId).toBeUndefined()
    expect(filas).toHaveLength(2)
  })
})
