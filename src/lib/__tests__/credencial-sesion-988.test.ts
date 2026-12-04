// @tests #988 — cambio obligatorio de contraseña sin repetir la temporal.
//
// Regresión del defecto: el formulario no enviaba `currentPassword`, la API la
// exigía y el usuario quedaba atrapado. La solución (Opción D) sustituye esa
// comprobación por una prueba del lado del servidor: la sesión debe estar ligada
// a la versión de credencial vigente. Estas pruebas ejecutan la lógica real de
// sesión, no una inspección del texto del código.

import { describe, it, expect } from 'vitest'
import { versionCoincide, versionSiguiente } from '@/lib/credencial-sesion'

/**
 * Estas pruebas fijan el CONTRATO de la comprobación que reemplaza a C-10:
 * una sesión solo vale si su versión de credencial coincide con la del usuario.
 */
describe('#988 · la sesión debe estar ligada a la credencial vigente', () => {
  it('acepta la sesión autenticada con la versión actual', () => {
    expect(versionCoincide({ sesion: 3, usuario: 3 })).toBe(true)
  })

  it('RECHAZA la sesión emitida antes de un reset (versión anterior)', () => {
    // Escenario del defecto: sesión abierta con la clave vieja, admin resetea.
    // El usuario queda en versión 4; la sesión sigue en 3.
    expect(versionCoincide({ sesion: 3, usuario: 4 })).toBe(false)
  })

  it('RECHAZA filas históricas sin versión (-1)', () => {
    // Transición fail-closed: las sesiones anteriores al despliegue no valen.
    expect(versionCoincide({ sesion: -1, usuario: 0 })).toBe(false)
  })

  it('RECHAZA una sesión de versión posterior (nunca debe ocurrir, pero falla cerrado)', () => {
    expect(versionCoincide({ sesion: 5, usuario: 4 })).toBe(false)
  })

  it('RECHAZA cuando la versión no es un número (dato corrupto)', () => {
    expect(versionCoincide({ sesion: null, usuario: 4 })).toBe(false)
    expect(versionCoincide({ sesion: 4, usuario: undefined })).toBe(false)
  })
})

/**
 * El incremento de versión es lo que hace efectiva la revocación: si dos
 * operaciones concurrentes leyeran la misma versión, ambas escribirían.
 */
describe('#988 · versionSiguiente', () => {
  it('avanza exactamente uno', () => {
    expect(versionSiguiente(0)).toBe(1)
    expect(versionSiguiente(7)).toBe(8)
  })

  it('nunca retrocede ni produce valores inválidos', () => {
    expect(versionSiguiente(-1)).toBe(0)
    expect(versionSiguiente(Number.NaN)).toBe(0)
  })
})
