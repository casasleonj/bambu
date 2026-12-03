// @tests #865 F3d — pestaña «Trasladados» (estados carga, vacío, error, lista)
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { TrasladadosLista, type EstadoTrasladados } from '../trasladados-lista'

const base: EstadoTrasladados = { items: [], loading: false, error: false, recargar: vi.fn() }
const item = { pedidoId: 'p1', numero: 120, fecha: '2026-11-20T15:00:00Z', cliente: 'Ana', total: 60000, monto: 40000,
  trasladadoAt: '2026-12-01T15:00:00Z', motivo: 'No se cobró', registradoPor: 'Admin', autorizadoPor: 'Admin',
  trabajadorId: 't1', trabajador: 'Luis', pendiente: 25000, saldada: false }

describe('TrasladadosLista', () => {
  it('muestra carga', () => {
    render(<TrasladadosLista estado={{ ...base, loading: true }} />)
    expect(screen.getByText('Cargando trasladados…')).toBeTruthy()
  })
  it('muestra vacío', () => {
    render(<TrasladadosLista estado={base} />)
    expect(screen.getByText('Aún no hay fiados trasladados')).toBeTruthy()
  })
  it('muestra error con reintento', () => {
    const recargar = vi.fn()
    render(<TrasladadosLista estado={{ ...base, error: true, recargar }} />)
    fireEvent.click(screen.getByText('Reintentar'))
    expect(recargar).toHaveBeenCalled()
  })
  it('lista pendiente, saldada y enlace a la deuda', () => {
    render(<TrasladadosLista estado={{ ...base, items: [item, { ...item, pedidoId: 'p2', numero: 121, pendiente: 0, saldada: true }] }} />)
    expect(screen.getAllByTestId('trasladado-fila')).toHaveLength(2)
    expect(screen.getByText('Saldada')).toBeTruthy()
    expect(screen.getAllByText('Ver deuda')[0].getAttribute('href')).toBe('/trabajadores/t1')
  })
})
