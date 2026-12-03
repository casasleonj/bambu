import { describe, it, expect } from 'vitest'
import { centavosEscritos, importeConfirmado, motivoValido, clasificarRespuesta } from '../trasladar-fiado-vista'

describe('trasladar-fiado-vista (#865 F3b)', () => {
  it('interpreta formatos comunes del importe', () => {
    expect(centavosEscritos('12500')).toBe(1250000)
    expect(centavosEscritos('$ 12.500')).toBe(1250000)
    expect(centavosEscritos('12.500,50')).toBe(1250050)
    expect(centavosEscritos('abc')).toBeNull()
    expect(centavosEscritos('')).toBeNull()
    expect(centavosEscritos('12,555')).toBeNull()
  })
  it('exige el importe exacto', () => {
    expect(importeConfirmado('12500', 12500)).toBe(true)
    expect(importeConfirmado('12000', 12500)).toBe(false)
    expect(importeConfirmado('12.500,5', 12500.5)).toBe(true)
  })
  it('el motivo no puede ser solo espacios', () => {
    expect(motivoValido('   ')).toBe(false)
    expect(motivoValido('no pagó')).toBe(true)
  })
  it('clasifica respuestas del servidor', () => {
    expect(clasificarRespuesta(200, undefined, 5, '')).toEqual({ tipo: 'ok', monto: 5 })
    expect(clasificarRespuesta(409, 'SALDO_CAMBIO', undefined, 'x')).toEqual({ tipo: 'saldo-cambio' })
    expect(clasificarRespuesta(503, 'TRASLADO_NO_ACTIVADO', undefined, 'x')).toEqual({ tipo: 'no-activado' })
    expect(clasificarRespuesta(422, 'RESPONSABLE_NO_VALIDO', undefined, 'Responsable no válido').tipo).toBe('rechazo')
    expect(clasificarRespuesta(500, undefined, undefined, '').tipo).toBe('reintentable')
  })
})
