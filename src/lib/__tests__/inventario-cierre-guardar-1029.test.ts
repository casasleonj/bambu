// @tests #1029 HU-03-B — qué inventario guarda el cierre y cuándo exige justificación (decisiones del dueño 22-dic).
import { describe, expect, it } from 'vitest'
import { InventarioCambioError, JustificacionInventarioError, resolverInventarioAGuardar } from '@/lib/inventario-cierre-guardar'

const inv = (valor: number, negativoPor = 0) => ({ valor, negativoPor })
const base = {
  inventario: { PACA_AGUA: inv(88), PACA_HIELO: inv(40) },
  declarado: { PACA_AGUA: 88, PACA_HIELO: 40 },
  esperado: { PACA_AGUA: 88, PACA_HIELO: 40, BOTELLON: 0 },
  justificacion: null as string | null,
}

describe('resolverInventarioAGuardar', () => {
  it('cuadra: guarda el calculado y no abre casos', () => {
    const r = resolverInventarioAGuardar(base)
    expect(r.stockFin).toEqual({ PACA_AGUA: 88, PACA_HIELO: 40 })
    expect(r.marcados).toEqual([])
  })

  it('la pantalla trae un número viejo: 409 para que recargue', () => {
    expect(() => resolverInventarioAGuardar({ ...base, declarado: { PACA_AGUA: 98, PACA_HIELO: 40 } })).toThrow(InventarioCambioError)
  })

  it('no cuadra y sin justificación: no cierra', () => {
    expect(() => resolverInventarioAGuardar({ ...base, esperado: { ...base.esperado, PACA_AGUA: 90 } })).toThrow(JustificacionInventarioError)
  })

  it('no cuadra con justificación: cierra y marca (faltan 2)', () => {
    const r = resolverInventarioAGuardar({ ...base, esperado: { ...base.esperado, PACA_AGUA: 90 }, justificacion: '  Se rompieron al cargar  ' })
    expect(r.stockFin.PACA_AGUA).toBe(88)
    expect(r.marcados).toEqual([{ producto: 'PACA_AGUA', diferencia: -2, negativoPor: 0 }])
    expect(r.justificacion).toBe('Se rompieron al cargar')
  })

  it('negativo: guarda 0, marca con lo que faltó y exige justificación aunque «cuadre» en 0', () => {
    const datos = { ...base, inventario: { ...base.inventario, PACA_AGUA: inv(0, 3) }, declarado: { PACA_AGUA: 0, PACA_HIELO: 40 }, esperado: { ...base.esperado, PACA_AGUA: 0 } }
    expect(() => resolverInventarioAGuardar(datos)).toThrow(JustificacionInventarioError)
    const r = resolverInventarioAGuardar({ ...datos, justificacion: 'No sabemos' })
    expect(r.stockFin.PACA_AGUA).toBe(0)
    expect(r.marcados).toEqual([{ producto: 'PACA_AGUA', diferencia: 0, negativoPor: 3 }])
  })

  it('sin cálculo para un producto (sin producción): se guarda lo declarado y no se valida', () => {
    const r = resolverInventarioAGuardar({ ...base, inventario: {}, declarado: { PACA_AGUA: 5, PACA_HIELO: 6 } })
    expect(r.stockFin).toEqual({ PACA_AGUA: 5, PACA_HIELO: 6 })
    expect(r.marcados).toEqual([])
  })

  it('botellones no declarados (cliente anterior): se guarda el calculado', () => {
    const r = resolverInventarioAGuardar({ ...base, inventario: { ...base.inventario, BOTELLON: inv(7) }, esperado: { ...base.esperado, BOTELLON: 7 } })
    expect(r.stockFin.BOTELLON).toBe(7)
  })
})
