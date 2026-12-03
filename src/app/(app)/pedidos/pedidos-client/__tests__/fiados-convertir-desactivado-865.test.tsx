import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { FiadosTable } from '../fiados-table'
import type { Pedido } from '../types'

const fetchResilientMock = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/use-shallow-search-params', () => ({
  useShallowSearchParams: () => ({ get: () => null, toString: () => '', set: vi.fn() }),
}))
vi.mock('../use-consulta-contexto', async () => {
  const React = await import('react')
  return { useParametroConsulta: <T,>(_k: string, def: T) => React.useState<T>(def) }
})
vi.mock('@/lib/fetch-resilient', () => ({ fetchResilient: fetchResilientMock }))

const pedido = (id: string, clienteId: string, exigible: number): Pedido => ({
  id, numero: Number(id.replace('p', '')), clienteId, nombreCli: 'Ana', telefonoCli: '300', estadoEntrega: 'ENTREGADO',
  exigible, saldo: exigible, total: exigible, totalPagado: 0, fecha: new Date().toISOString(),
}) as unknown as Pedido

const montar = (userRole: string) =>
  render(<FiadosTable clientes={[]} pedidos={[pedido('p1', 'c1', 13000), pedido('p2', 'c1', 13000)]} loading={false} error={null}
    activeTab="fiados" userRole={userRole} />)

describe('FiadosTable · Convertir desactivado (#865, opción A)', () => {
  beforeEach(() => { fetchResilientMock.mockClear(); vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 })))) })

  it.each(['ADMIN', 'ASISTENTE'])('%s: Convertir avisa, no abre formulario ni llama al servidor', (rol) => {
    montar(rol)
    const [boton] = screen.getAllByRole('button', { name: 'Convertir' })
    expect(boton).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(boton)
    expect(screen.getAllByRole('status')[0]).toHaveTextContent('Convertir no está disponible por ahora')
    expect(screen.queryByText('Crear deuda de trabajador')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Crear deuda' })).toBeNull()
    expect(fetchResilientMock).not.toHaveBeenCalled()
    // La pestaña «Trasladados» (F3d) lee su lista al montar; Convertir no debe llamar a nada más.
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => !String(url).match(/^\/api\/pedidos\/(trasladados|cobro-semanal)$/))).toEqual([])
  })

  it('«Entendido» cierra el aviso y Registrar pago sigue disponible', () => {
    montar('ADMIN')
    fireEvent.click(screen.getAllByRole('button', { name: 'Convertir' })[0])
    fireEvent.click(screen.getAllByRole('button', { name: 'Entendido' })[0])
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Registrar pago' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: 'Ver pedidos' }).length).toBeGreaterThan(0)
  })

  it('un rol sin permiso no ve la acción', () => {
    montar('REPARTIDOR')
    expect(screen.queryByRole('button', { name: 'Convertir' })).toBeNull()
  })
})
