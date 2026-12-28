import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ConciliacionProductos, filasConciliacionVisibles } from '../conciliacion-productos'

const productos = [
  { codigo: 'PACA_AGUA', nombre: 'Paca de agua' },
  { codigo: 'PACA_HIELO', nombre: 'Paca de hielo' },
  { codigo: 'BOTELLON', nombre: 'Botellón' },
]
const datos = { productos, carga: { PACA_AGUA: 20, PACA_HIELO: 0, BOTELLON: 0 }, entregado: { PACA_AGUA: 20 }, discrepancias: {}, retornos: {} }

describe('Conciliación móvil: solo productos con evidencia física', () => {
  it('20 de agua únicamente: no muestra botellones ni hielo sin movimientos', () => {
    expect(filasConciliacionVisibles(datos).map(f => f.codigo)).toEqual(['PACA_AGUA'])
  })
  it('conserva productos no configurados, promociones y sobrantes sin carga', () => {
    const filas = filasConciliacionVisibles({ ...datos,
      filasServidor: [
        { producto: 'BOLSA_AGUA', cargadas: 0, entregadas: 1, devueltas: 0, cambios: 0, rotas: 0, promociones: 0, discrepancia: -1 },
        { producto: 'BOTELLON', cargadas: 0, entregadas: 0, devueltas: 0, cambios: 0, rotas: 0, promociones: 1, discrepancia: -1 },
      ],
      retornos: { BOLSA_HIELO: { devueltas: 1, cambios: 0, rotas: 0 } },
    })
    expect(filas.map(f => f.codigo)).toEqual(expect.arrayContaining(['PACA_AGUA', 'BOTELLON', 'BOLSA_AGUA', 'BOLSA_HIELO']))
    expect(filas.find(f => f.codigo === 'BOLSA_AGUA')?.discrepancia).toBe(-1)
    expect(filas.find(f => f.codigo === 'BOTELLON')?.promociones).toBe(1)
  })
  it('no omite una diferencia positiva aun cuando las demás cantidades son cero', () => {
    expect(filasConciliacionVisibles({ ...datos, discrepancias: { PACA_HIELO: 1 } }).map(f => f.codigo)).toEqual(['PACA_AGUA', 'PACA_HIELO'])
  })
  it('una sola representación mantiene todos los campos editables y totales', () => {
    const update = vi.fn()
    render(<ConciliacionProductos filas={filasConciliacionVisibles(datos)}
      totales={{ cargado: 20, entregado: 20, promociones: 0, devueltas: 0, cambios: 0, rotas: 0, diferencia: 0 }}
      updateRetorno={update} v2 />)
    expect(screen.getAllByTestId('conciliacion-fila-PACA_AGUA')).toHaveLength(1)
    expect(screen.queryByTestId('conciliacion-fila-BOTELLON')).toBeNull()
    expect(screen.queryByTestId('conciliacion-fila-PACA_HIELO')).toBeNull()
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Devueltas · Paca de agua' }), { target: { value: '2' } })
    expect(update).toHaveBeenCalledWith('PACA_AGUA', 'devueltas', 2)
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Filtradas · Paca de agua' }), { target: { value: '1' } })
    expect(update).toHaveBeenCalledWith('PACA_AGUA', 'rotas', 1)
    expect(screen.getByTestId('cambios-PACA_AGUA')).toHaveTextContent('0')
    expect(screen.getByTestId('conciliacion-productos-totales')).toHaveTextContent('20')
  })
})
