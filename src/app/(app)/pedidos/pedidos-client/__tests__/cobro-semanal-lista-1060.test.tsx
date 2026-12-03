// @tests #1060 D10 fase 4 — lista «Cobro semanal» (estados)
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { CobroSemanalLista, type EstadoCobroSemanal } from '../cobro-semanal-lista'

const base: EstadoCobroSemanal = { items: [], loading: false, error: false, recargar: vi.fn() }
const item = { pedidoId: 'p1', numero: 3652, cliente: 'María', saldo: 10000, vencimiento: '2026-11-20T15:00:00Z', dias: 9,
  escalada: false, dueno: 'Carlos', avisadaAt: '2026-11-27T13:10:00Z', escaladaAt: null }

describe('CobroSemanalLista', () => {
  it('carga', () => { render(<CobroSemanalLista estado={{ ...base, loading: true }} />); expect(screen.getByText('Cargando cobros de la semana…')).toBeTruthy() })
  it('vacío', () => { render(<CobroSemanalLista estado={base} />); expect(screen.getByText('No hay cobros vencidos esta semana')).toBeTruthy() })
  it('error con reintento', () => {
    const recargar = vi.fn()
    render(<CobroSemanalLista estado={{ ...base, error: true, recargar }} />)
    fireEvent.click(screen.getByText('Reintentar')); expect(recargar).toHaveBeenCalled()
  })
  it('lista tarea y escalada; sin dueño dice Administración', () => {
    render(<CobroSemanalLista estado={{ ...base, items: [item, { ...item, pedidoId: 'p2', numero: 2150, dueno: null, escalada: true, dias: 19 }] }} />)
    expect(screen.getAllByTestId('cobro-semanal-fila')).toHaveLength(2)
    expect(screen.getByText('escalada a los dueños')).toBeTruthy()
    expect(screen.getByText(/Dueño: Administración/)).toBeTruthy()
  })
})
