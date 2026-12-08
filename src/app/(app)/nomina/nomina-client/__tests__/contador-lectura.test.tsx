// @tests #1010 — lector, cierre accesible y formularios antiguos al cambiar la sesión.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import NominaPage from '../index'
import type { Nomina } from '../types'

const sesion = vi.hoisted(() => ({ id: 'contador-sintetico', role: 'CONTADOR' }))
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: sesion }, status: 'authenticated' }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
const request = vi.fn<typeof fetch>()
const nomina: Nomina = { id: 'n1', trabajadorId: 't1', trabajador: { nombre: 'Trabajador sintético', rol: 'SELLADOR' },
  fechaInicio: '2026-11-01T05:00:00Z', fechaFin: '2026-11-01T05:00:00Z', estado: 'PENDIENTE',
  entregasAgua: 0, entregasHielo: 0, entregasBotellon: 0, comEntregasAgua: 0, comEntregasHielo: 0,
  comEntregasBotellon: 0, totalComisiones: 0, descuentoDeudas: 0, salario: 100000, total: 100000 }
const response = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })
let filas: Nomina[]

beforeEach(() => {
  sesion.id = 'contador-sintetico'; sesion.role = 'CONTADOR'
  filas = [nomina]
  window.history.replaceState(null, '', '/nomina')
  request.mockImplementation(async input => String(input) === '/api/nomina'
    ? response({ nominas: filas }) : response({ trabajadores: [{ id: 't1', nombre: nomina.trabajador.nombre, rol: 'SELLADOR' }] }))
  vi.stubGlobal('fetch', request)
})
afterEach(() => { cleanup(); request.mockReset(); vi.unstubAllGlobals() })

describe('#1010 Contador solo consulta liquidaciones', () => {
  it.each(['PENDIENTE', 'PAGADA', 'ANULADA'])('consulta el detalle %s y lo cierra sin acciones financieras', async estado => {
    filas = [{ ...nomina, estado }]
    render(<NominaPage />)
    fireEvent.click(await screen.findByRole('button', { name: nomina.trabajador.nombre }))
    const modal = screen.getByRole('dialog')
    expect(modal).toHaveTextContent('100.000')
    expect(screen.queryByRole('button', { name: /Nueva Nómina|Pagar|Anular/i })).not.toBeInTheDocument()
    fireEvent.click(within(modal).getByRole('button', { name: 'Cerrar' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(request.mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true)
  })

  it('el vacío del lector explica la consulta sin invitar a crear', async () => {
    filas = []
    render(<NominaPage />)
    expect(await screen.findByText('Las liquidaciones registradas aparecerán aquí')).toBeVisible()
    expect(screen.queryByText('Registra las nóminas de tu equipo')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Nueva Nómina/ })).not.toBeInTheDocument()
  })

  it('ADMIN conserva creación, pago y anulación con sus confirmaciones', async () => {
    sesion.role = 'ADMIN'
    render(<NominaPage />)
    await screen.findByRole('button', { name: nomina.trabajador.nombre })
    fireEvent.click(screen.getByRole('button', { name: /Nueva Nómina/ }))
    expect(screen.getByRole('button', { name: /Calcular Automático/ })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    fireEvent.click(screen.getByRole('button', { name: /Pagar/ }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Confirmar pago')
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Anular' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Confirmar anulación')
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
  })

  it.each(['crear', 'pagar', 'anular'])('cambiar de ADMIN a CONTADOR descarta la intención antigua de %s', async accion => {
    sesion.role = 'ADMIN'
    const { rerender } = render(<NominaPage />)
    await screen.findByRole('button', { name: nomina.trabajador.nombre })
    fireEvent.click(screen.getByRole('button', { name: accion === 'crear' ? /Nueva Nómina/ : accion === 'pagar' ? /Pagar/ : 'Anular' }))
    sesion.role = 'CONTADOR'
    rerender(<NominaPage />)
    await screen.findByRole('button', { name: nomina.trabajador.nombre })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Nueva Nómina|Calcular Automático|Pagar|Anular/i })).not.toBeInTheDocument()
    sesion.role = 'ADMIN'
    rerender(<NominaPage />)
    await waitFor(() => expect(screen.getByRole('button', { name: /Nueva Nómina/ })).toBeVisible())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Calcular Automático/ })).not.toBeInTheDocument()
    expect(request.mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true)
  })
})
