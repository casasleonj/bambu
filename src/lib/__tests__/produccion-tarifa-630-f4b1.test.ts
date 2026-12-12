import { describe, expect, it } from 'vitest'
import type { VersionTarifa } from '../comision-tarifa-version'
import { resumenTarifa, tarifaProduccionDelDia, TarifaNoInterpretableError } from '../produccion-tarifa'
import { comisionaProduccion, ROLES_PRODUCCION } from '../roles-produccion'
import { TrabajadorCreateSchema, normalizeTrabajador } from '../validators'

const T = 'trab-1'
const actual = { comPacaAgua: 220, comPacaHielo: 220, comBotellon: 220 }
let seq = BigInt(0)
const version = (vigencia: string, datos: unknown, trabajadorId: string | null = T): VersionTarifa => ({
  id: (seq += BigInt(1)), ambito: 'TRABAJADOR', trabajadorId, fechaVigencia: new Date(`${vigencia}T00:00:00Z`), registradoAt: new Date(`${vigencia}T00:00:00Z`), datos,
})
const plan = (agua: string, hielo = agua, botellon = agua) => ({
  version: 1, rol: 'SELLADOR', tipoPago: 'COMISION', usaMoto: false,
  comPacaAgua: agua, comPacaHielo: hielo, comBotellon: botellon, comRepartAgua: '0.00', comRepartHielo: '0.00', comRepartBotellon: '0.00',
})

describe('#630 F4B-1 · tarifa de producción vigente en la fecha', () => {
  it('usa la versión vigente ese día aunque la tarifa actual sea otra', () => {
    const v = [version('2026-11-01', plan('200.00')), version('2026-12-07', plan('220.00'))]
    const r = tarifaProduccionDelDia(v, T, '2026-12-05', actual)
    expect(r).toMatchObject({ origen: 'VERSION', comPacaAgua: 200, comPacaHielo: 200, comBotellon: 200, fechaVigencia: '2026-11-01' })
  })

  it('un cambio rige desde su vigencia: el mismo día del cambio aún usa la anterior si la vigencia es mañana', () => {
    const v = [version('2026-11-01', plan('200.00')), version('2026-12-10', plan('220.00'))]
    expect(tarifaProduccionDelDia(v, T, '2026-12-09', actual)).toMatchObject({ origen: 'VERSION', comPacaAgua: 200 })
    expect(tarifaProduccionDelDia(v, T, '2026-12-10', actual)).toMatchObject({ origen: 'VERSION', comPacaAgua: 220 })
  })

  it('sin versión para esa fecha (anterior al alta) usa la tarifa actual y lo marca', () => {
    const v = [version('2026-12-07', plan('220.00'))]
    const r = tarifaProduccionDelDia(v, T, '2026-12-01', actual)
    expect(r).toMatchObject({ origen: 'ACTUAL', fechaVigencia: null, versionId: null, comPacaAgua: 220 })
    expect(resumenTarifa(r)).toEqual({ origen: 'ACTUAL' })
  })

  it('sin ninguna versión usa la tarifa actual', () => {
    expect(tarifaProduccionDelDia([], T, '2026-12-01', actual).origen).toBe('ACTUAL')
  })

  it('ignora versiones de otro trabajador', () => {
    const v = [version('2026-11-01', plan('999.00'), 'otro')]
    expect(tarifaProduccionDelDia(v, T, '2026-12-05', actual).origen).toBe('ACTUAL')
  })

  it('una versión ilegible bloquea: no se salta a otra más antigua ni se inventa la tarifa', () => {
    const v = [version('2026-11-01', plan('200.00')), version('2026-12-01', { version: 1, comPacaAgua: 'abc' })]
    expect(() => tarifaProduccionDelDia(v, T, '2026-12-05', actual)).toThrow(TarifaNoInterpretableError)
  })

  it('una tarifa con texto no numérico en el plan bloquea', () => {
    const roto = { ...plan('200.00'), comPacaHielo: 'doscientos' }
    expect(() => tarifaProduccionDelDia([version('2026-11-01', roto)], T, '2026-12-05', actual)).toThrow(TarifaNoInterpretableError)
  })

  it('el resumen público de una versión trae fecha y tarifas, sin ids internos', () => {
    const r = tarifaProduccionDelDia([version('2026-11-01', plan('200.00', '150.00', '100.00'))], T, '2026-12-05', actual)
    expect(resumenTarifa(r)).toEqual({ origen: 'VERSION', fechaVigencia: '2026-11-01', comPacaAgua: 200, comPacaHielo: 150, comBotellon: 100 })
  })
})

describe('#630 F4B-1 · roles de producción', () => {
  it('Sellador, Empacador y Entubador comisionan por producción; los demás no', () => {
    expect([...ROLES_PRODUCCION]).toEqual(['SELLADOR', 'EMPACADOR', 'ENTUBADOR'])
    for (const r of ROLES_PRODUCCION) expect(comisionaProduccion(r)).toBe(true)
    for (const r of ['REPARTIDOR', 'ADMIN', 'CONTADOR', 'ASISTENTE', '', null, undefined]) expect(comisionaProduccion(r)).toBe(false)
  })

  it('el validador de trabajadores acepta Empacador y Entubador con sus tarifas', () => {
    for (const rol of ['EMPACADOR', 'ENTUBADOR']) {
      const r = TrabajadorCreateSchema.safeParse({ nombre: 'Carlos', rol, tipoPago: 'COMISION', comPacaAgua: 100, comPacaHielo: 100, comBotellon: 100 })
      expect(r.success).toBe(true)
    }
    expect(TrabajadorCreateSchema.safeParse({ nombre: 'X', rol: 'OPERARIO' }).success).toBe(false)
  })

  it('una tarifa negativa se rechaza también para los roles nuevos', () => {
    expect(TrabajadorCreateSchema.safeParse({ nombre: 'Carlos', rol: 'EMPACADOR', comPacaHielo: -5 }).success).toBe(false)
  })

  it('normalizar no borra las tarifas de producción de Empacador/Entubador', () => {
    for (const rol of ['EMPACADOR', 'ENTUBADOR']) {
      const n = normalizeTrabajador({ rol, tipoPago: 'COMISION', usaMoto: false, comPacaAgua: 100, comPacaHielo: 90, comBotellon: 80 })
      expect(n).toMatchObject({ comPacaAgua: 100, comPacaHielo: 90, comBotellon: 80 })
    }
  })
})
