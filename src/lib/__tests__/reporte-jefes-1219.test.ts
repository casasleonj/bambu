// @tests #1219 — una pantalla del cierre anterior a #1183 (sin los campos de conteo) recibe «recarga la página»
// en vez de un aviso que pide conteos que esa pantalla no puede escribir.
import { describe, expect, it } from 'vitest'
import {
  faltaObjetoConteos,
  validarConteosReporte,
  CODIGO_PANTALLA_DESACTUALIZADA,
  MENSAJE_PANTALLA_DESACTUALIZADA,
} from '@/lib/reporte-jefes'

describe('#1219 — cierre desde una pantalla desactualizada', () => {
  it('solo el campo ausente cuenta como pantalla desactualizada', () => {
    expect(faltaObjetoConteos(undefined)).toBe(true)
    for (const v of [null, {}, { tubularesAgua: 0 }, '', 0]) expect(faltaObjetoConteos(v)).toBe(false)
  })

  it('un objeto vacío o incompleto sigue siendo «faltan conteos» (#1183 intacto)', () => {
    for (const v of [null, {}, { tubularesAgua: 0, tubularesHielo: 0 }]) {
      const r = validarConteosReporte(v)
      expect(r.ok).toBe(false)
    }
  })

  it('el mensaje se entiende solo: la pantalla vieja lo muestra tal cual en su aviso genérico', () => {
    expect(CODIGO_PANTALLA_DESACTUALIZADA).toBe('PANTALLA_DESACTUALIZADA')
    expect(MENSAJE_PANTALLA_DESACTUALIZADA).toContain('Recarga la página')
    expect(MENSAJE_PANTALLA_DESACTUALIZADA).toContain('El día no se cerró')
    // La pantalla anterior a #1183 desvía a otros avisos los 400 que contienen estas frases; este no debe caer ahí.
    expect(MENSAJE_PANTALLA_DESACTUALIZADA).not.toMatch(/embarque|días sin cerrar/)
  })
})
