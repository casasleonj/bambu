// @tests #1318 — el detalle de una nómina abierta desde la lista muestra la fila «Descuentos»
// cuando la nómina restó descuentos (p. ej. un faltante de inventario descontado, #1315).
// Antes el TOTAL los restaba pero el desglose no los explicaba.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import NominaPage from '../index'
import type { Nomina } from '../types'

vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { id: 'admin-sintetico', role: 'ADMIN' } }, status: 'authenticated' }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
const request = vi.fn<typeof fetch>()
const base: Nomina = { id: 'n1', trabajadorId: 't1', trabajador: { nombre: 'Repartidor sintético', rol: 'REPARTIDOR' },
  fechaInicio: '2026-12-22T05:00:00Z', fechaFin: '2026-12-22T05:00:00Z', estado: 'PENDIENTE',
  entregasAgua: 0, entregasHielo: 0, entregasBotellon: 0, comEntregasAgua: 2200, comEntregasHielo: 0,
  comEntregasBotellon: 0, totalComisiones: 2200, descuentoDeudas: 0, salario: 0, total: -3400 }
const response = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })
let filas: Nomina[]

beforeEach(() => {
  request.mockImplementation(async input => String(input) === '/api/nomina'
    ? response({ nominas: filas }) : response({ trabajadores: [{ id: 't1', nombre: base.trabajador.nombre, rol: 'REPARTIDOR' }] }))
  vi.stubGlobal('fetch', request)
})
afterEach(() => { cleanup(); request.mockReset(); vi.unstubAllGlobals() })

describe('#1318 Detalle de nómina con descuentos', () => {
  it('muestra «Descuentos −$5.600» y el desglose explica el TOTAL', async () => {
    // La API serializa Decimal como texto.
    filas = [{ ...base, totalDescuentos: '5600.00' } as unknown as Nomina]
    render(<NominaPage />)
    fireEvent.click(await screen.findByRole('button', { name: base.trabajador.nombre }))
    const modal = screen.getByRole('dialog')
    expect(modal).toHaveTextContent('Descuentos')
    expect(modal).toHaveTextContent(/-\s*\$\s*5\.600/)
  })

  it('sin descuentos no muestra la fila', async () => {
    filas = [{ ...base, total: 2200, totalDescuentos: 0 } as unknown as Nomina]
    render(<NominaPage />)
    fireEvent.click(await screen.findByRole('button', { name: base.trabajador.nombre }))
    expect(screen.queryByText('Descuentos')).not.toBeInTheDocument()
  })
})
