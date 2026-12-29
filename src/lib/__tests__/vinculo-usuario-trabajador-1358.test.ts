import { describe, expect, it } from 'vitest'
import { resolverVinculoInicial } from '@/lib/vinculo-usuario-trabajador'

const usuario = { activo: true, rol: 'REPARTIDOR', username: 'reparto-demo' }
const trabajador = { activo: true, usaMoto: true, capacidadKg: 500, userId: null }
const base = { usuario, trabajador, usuarioTieneTrabajador: false, embarqueActivo: false, usuarioId: 'u1' }

describe('#1358 — política de vínculo inicial, sin cambios de identidad', () => {
  it('permite vincular la cuenta y el trabajador elegibles, sin alterar sus roles', () => {
    expect(resolverVinculoInicial(base)).toBe('VINCULAR')
  })
  it('el mismo vínculo se puede consultar/reintentar sin volver a escribir', () => {
    expect(resolverVinculoInicial({ ...base, trabajador: { ...trabajador, userId: 'u1' }, usuarioTieneTrabajador: true, embarqueActivo: true })).toBe('YA_VINCULADO')
  })
  it('nunca sustituye el trabajador de una cuenta ya vinculada', () => {
    expect(resolverVinculoInicial({ ...base, usuarioTieneTrabajador: true })).toBe('USUARIO_OCUPADO')
  })
  it('nunca se apropia del trabajador vinculado a otra cuenta', () => {
    expect(resolverVinculoInicial({ ...base, trabajador: { ...trabajador, userId: 'u2' } })).toBe('TRABAJADOR_OCUPADO')
  })
  it('excluye cuentas y trabajadores inactivos, y repartidores sin moto', () => {
    expect(resolverVinculoInicial({ ...base, usuario: { ...usuario, activo: false } })).toBe('USUARIO_NO_ELEGIBLE')
    expect(resolverVinculoInicial({ ...base, trabajador: { ...trabajador, activo: false } })).toBe('TRABAJADOR_INACTIVO')
    expect(resolverVinculoInicial({ ...base, trabajador: { ...trabajador, usaMoto: false } })).toBe('REPARTIDOR_SIN_MOTO')
  })
  it.each([0, -1, 5001, 1.5])('rechaza capacidad no elegible %s para cuenta REPARTIDOR', capacidadKg => {
    expect(resolverVinculoInicial({ ...base, trabajador: { ...trabajador, capacidadKg } })).toBe('REPARTIDOR_NO_ELEGIBLE')
  })
  it('el cargo laboral no es el rol de acceso; para una cuenta de sellador no exige moto', () => {
    expect(resolverVinculoInicial({ ...base, usuario: { ...usuario, rol: 'SELLADOR' }, trabajador: { ...trabajador, usaMoto: false } })).toBe('VINCULAR')
  })
  it('bloquea cuentas técnicas y trabajadores con embarque activo', () => {
    expect(resolverVinculoInicial({ ...base, usuario: { ...usuario, username: 'system@bambu.local' } })).toBe('USUARIO_NO_ELEGIBLE')
    expect(resolverVinculoInicial({ ...base, embarqueActivo: true })).toBe('EMBARQUE_ACTIVO')
  })
})
