import { describe, expect, it } from 'vitest'
import { mismaCargaFisica } from '../embarque-capacidad'
import { comisionaReparto } from '../comision-repartidor-eligibilidad'
import { exigirTrabajadorAptoReparto, motivoNoAptoReparto, trabajadorAptoReparto, WHERE_TRABAJADOR_REPARTO } from '../trabajador-reparto'

describe('#474 — habilitación física no es cargo ni permiso de sesión', () => {
  const base = { activo: true, usaMoto: true, capacidadKg: 500, userId: null }
  it.each(['REPARTIDOR', 'SELLADOR', 'EMPACADOR', 'ENTUBADOR'])('el cargo %s no impide repartir si dispone de moto válida', rol => {
    const trabajador = { ...base, rol, tipoPago: 'FIJO' }
    expect(trabajadorAptoReparto(trabajador)).toBe(true)
    expect(() => exigirTrabajadorAptoReparto(trabajador)).not.toThrow()
    expect(comisionaReparto(trabajador.usaMoto, trabajador.tipoPago)).toBe(false)
    expect(trabajador.userId).toBeNull()
  })
  it('la consulta usa el mismo criterio operativo sin cargo ni permisos de sesión', () => {
    expect(WHERE_TRABAJADOR_REPARTO).toEqual({ activo: true, usaMoto: true, capacidadKg: { gte: 1, lte: 5000 } })
    expect(motivoNoAptoReparto({ ...base, activo: false })).toBe('TRABAJADOR_INACTIVO')
    expect(motivoNoAptoReparto({ ...base, usaMoto: false })).toBe('TRABAJADOR_SIN_MOTO')
    expect(trabajadorAptoReparto(null)).toBe(false)
  })
  it.each([1, 5000])('capacidad límite válida: %s kg', capacidadKg => {
    expect(trabajadorAptoReparto({ ...base, capacidadKg })).toBe(true)
  })
  it.each([0, -1, 5001, 1.5, Infinity, NaN])('capacidad inválida %s kg no sustituye por 500', capacidadKg => {
    const trabajador = { ...base, capacidadKg }
    expect(motivoNoAptoReparto(trabajador)).toBe('TRABAJADOR_CAPACIDAD_INVALIDA')
    expect(() => exigirTrabajadorAptoReparto(trabajador)).toThrow(/Configura la capacidad/)
  })
  it('una edición sin cambio físico no es una carga nueva y una duplicación no se ignora', () => {
    const agua = { producto: 'PACA_AGUA', cargadas: 5 }
    const hielo = { producto: 'PACA_HIELO', cargadas: 2 }
    expect(mismaCargaFisica([agua, hielo], [hielo, agua])).toBe(true)
    expect(mismaCargaFisica([agua], [agua, { ...hielo, cargadas: 0 }])).toBe(true)
    expect(mismaCargaFisica([agua], [agua, agua])).toBe(false)
    expect(mismaCargaFisica([agua], [{ ...agua, cargadas: 6 }])).toBe(false)
    expect(mismaCargaFisica([agua], [])).toBe(false)
  })
  it('la nómina usa su contrato original; FIJO nunca se vuelve COMISION por habilitar moto', () => {
    expect(comisionaReparto(true, 'FIJO')).toBe(false)
    expect(comisionaReparto(true, 'COMISION')).toBe(true)
    expect(comisionaReparto(true, 'MIXTO')).toBe(true)
    expect(comisionaReparto(false, 'MIXTO')).toBe(false)
  })
})
