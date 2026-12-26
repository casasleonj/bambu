// @tests #1319 — decisión del dueño (23 dic): «Mostrar historial». Los casos resueltos de un
// embarque siguen visibles en su detalle, cerrados y de solo lectura: qué pasó, cómo se
// resolvió, quién y cuándo. Pista de auditoría en el mismo embarque (antifraude).
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { HistorialCasos, derivarHistorial } from '../historial-casos'

const base = {
  id: 'c1', tipo: 'DISCREPANCIA_INVENTARIO',
  descripcion: 'Discrepancia conciliacion: 2 PACA_AGUA × $2.800 = $5.600. Justificación: «Se rompió», escrita por Jhonnatan',
  montoEstimado: 5600, trabajadorNombre: 'Yesid Ramírez',
  resueltoPorNombre: 'Ernei', resueltoAt: '2026-12-23T02:30:00.000Z', hechoEconomicoTipo: 'DESCUENTO',
}

describe('derivarHistorial (#1319)', () => {
  it('descontado: qué faltó, cuánto se descontó, a quién, quién y cuándo (hora de Bogotá)', () => {
    const [h] = derivarHistorial([{ ...base, estado: 'RESUELTA_CON_CARGO' }])
    expect(h.titulo).toBe('Faltante de inventario')
    expect(h.detalle).toContain('Faltante: 2 Paca Agua × $2.800 = $5.600')
    // 02:30 UTC del 23 dic es el 22 dic en Bogotá.
    expect(h.resultado).toBe('Descontado $ 5.600 a Yesid Ramírez · por Ernei · 22 dic')
  })

  it('marcado revisado: sin descuento', () => {
    const [h] = derivarHistorial([{ ...base, estado: 'RESUELTA_SIN_CARGO', hechoEconomicoTipo: null }])
    expect(h.resultado).toBe('Revisado, sin descuento · por Ernei · 22 dic')
  })

  it('faltante de caja con cargo queda como deuda', () => {
    const [h] = derivarHistorial([{ ...base, tipo: 'FALTANTE_CAJA', descripcion: 'Faltante de caja', montoEstimado: 12000, estado: 'RESUELTA_CON_CARGO', hechoEconomicoTipo: 'DEUDA' }])
    expect(h.titulo).toBe('Faltante de caja')
    expect(h.resultado).toBe('Deuda de $ 12.000 a Yesid Ramírez · por Ernei · 22 dic')
  })

  it('sobrante revisado', () => {
    const [h] = derivarHistorial([{ ...base, descripcion: 'Sobrante sin explicar: 1 Paca Agua', montoEstimado: 0, estado: 'RESUELTA_SIN_CARGO', hechoEconomicoTipo: null }])
    expect(h.titulo).toBe('Sobrante')
  })

  it('sin quién ni cuándo no inventa datos', () => {
    const [h] = derivarHistorial([{ ...base, estado: 'CERRADA', resueltoPorNombre: null, resueltoAt: null, hechoEconomicoTipo: null }])
    expect(h.resultado).toBe('Cerrado')
  })

  it('ignora casos que siguen abiertos (esos van en Estado operativo)', () => {
    expect(derivarHistorial([{ ...base, estado: 'ABIERTA' }, { ...base, estado: 'EN_INVESTIGACION' }])).toEqual([])
  })
})

describe('HistorialCasos (#1319)', () => {
  it('no pinta nada sin casos resueltos', () => {
    const { container } = render(<HistorialCasos casos={[]} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('pinta el historial de solo lectura, sin botones', () => {
    render(<HistorialCasos casos={[{ ...base, estado: 'RESUELTA_CON_CARGO' }]} />)
    expect(screen.getByTestId('historial-casos')).toBeInTheDocument()
    expect(screen.getByText(/Casos resueltos/)).toBeInTheDocument()
    expect(screen.getByText('Descontado $ 5.600 a Yesid Ramírez · por Ernei · 22 dic')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })
})
