// @tests #630 F4B-2 — Trabajadores › Equipos de producción: se carga al abrir, muestra lo del último turno como
// información y guarda sellador, forma de pago y miembros (sin montos).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { EquiposProduccion } from '../equipos-produccion'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const fetchMock = vi.fn()
const DATOS = {
  success: true,
  equipos: [{ id: 'e1', selladorId: 's1', selladorNombre: 'Pedro', selladorActivo: true, formaPago: 'OFICINA',
    miembros: [{ trabajadorId: 'a1', nombre: 'Ana', rol: 'EMPACADOR', activo: true, empaco: true, entubo: true }] }],
  candidatos: [{ id: 's1', nombre: 'Pedro', rol: 'SELLADOR' }, { id: 's2', nombre: 'Carlos', rol: 'SELLADOR' }, { id: 'a1', nombre: 'Ana', rol: 'EMPACADOR' }, { id: 'l1', nombre: 'Luis', rol: 'ENTUBADOR' }],
  ultimosPorSellador: { s1: { a1: { montoPorPaca: 100, extraPorPaca: 50 } } },
}

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (_u: string, init?: RequestInit) => init?.method === 'PUT'
    ? { ok: true, status: 200, json: async () => ({ success: true, equipo: { id: 'e1' } }) }
    : { ok: true, status: 200, json: async () => DATOS })
  vi.stubGlobal('fetch', fetchMock)
})

describe('Equipos de producción (#630 F4B-2)', () => {
  it('no pide nada hasta abrir la sección; abierta muestra el equipo y lo del último turno', async () => {
    render(<EquiposProduccion />)
    expect(fetchMock).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('equipos-abrir'))
    const card = await screen.findByTestId('equipo-s1')
    expect(card).toHaveTextContent('🟣 La oficina paga a cada uno')
    expect(card).toHaveTextContent('Ana · empaca y entuba')
    expect(card).toHaveTextContent('Último turno: 100 por paca, +50 cuando hace las dos')
    expect(card).toHaveTextContent('Pedro recibe lo que queda en cada turno.')
  })

  it('editar y guardar envía forma de pago y miembros, sin montos', async () => {
    render(<EquiposProduccion />)
    fireEvent.click(screen.getByTestId('equipos-abrir'))
    fireEvent.click(await screen.findByTestId('equipo-editar-s1'))
    fireEvent.click(screen.getByTestId('equipo-forma-SELLADOR'))
    fireEvent.click(screen.getByTestId('equipo-agregar'))
    fireEvent.change(screen.getAllByLabelText('Trabajador')[1], { target: { value: 'l1' } })
    fireEvent.click(screen.getByTestId('equipo-guardar'))
    await waitFor(() => expect(fetchMock.mock.calls.some(([, i]) => i?.method === 'PUT')).toBe(true))
    const put = fetchMock.mock.calls.find(([, i]) => i?.method === 'PUT')!
    expect(JSON.parse(put[1].body)).toEqual({ selladorId: 's1', formaPago: 'SELLADOR', miembros: [
      { trabajadorId: 'a1', empaco: true, entubo: true }, { trabajadorId: 'l1', empaco: false, entubo: true },
    ] })
  })

  it('un miembro sin elegir no deja guardar; «Nuevo equipo» ofrece solo selladores sin equipo', async () => {
    render(<EquiposProduccion />)
    fireEvent.click(screen.getByTestId('equipos-abrir'))
    fireEvent.click(await screen.findByTestId('equipo-nuevo'))
    const sel = screen.getByTestId('equipo-sellador') as HTMLSelectElement
    expect([...sel.options].map((o) => o.textContent)).toEqual(['Elige…', 'Carlos'])
    fireEvent.click(screen.getByTestId('equipo-agregar'))
    expect(screen.getByText('Elige quién o quita esta fila.')).toBeInTheDocument()
    expect(screen.getByTestId('equipo-guardar')).toBeDisabled()
  })
})
