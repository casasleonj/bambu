// @tests #630 F4B-2 — Corregir una producción: el equipo guardado sale escrito; si no se toca no se envía (una corrección de
// conteo no cambia lo repartido); si se cambia se envía; si ya se le pagó a alguien, el aviso queda junto al botón.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { ProduccionEditModal } from '../edit-modal'
import type { ProduccionRegistro } from '../types'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

const fetchMock = vi.fn()
let respuestaPut: { status: number; body: unknown }
const item = (producto: 'PACA_AGUA' | 'PACA_HIELO', producido: number) => ({
  id: producto, producto, conteoA: producido, conteoB: producido, producido, stockIni: 0, ventas: 0, stockFinEsperado: producido,
  stockFinFisico: null, diferencia: 0, filtradas: 0, rotas: 0, consumoInterno: 0,
})
const REGISTRO: ProduccionRegistro = {
  id: 'p1', fecha: '2026-12-08T17:00:00.000Z', turno: 'MANANA', trabajadorId: 's1', trabajador: { id: 's1', nombre: 'Pedro' }, obs: null,
  updatedAt: '2026-12-08T17:00:00.000Z', conteoFinalAlcance: null, comSellTotal: 190000, tarifaComision: null,
  items: [item('PACA_AGUA', 300), item('PACA_HIELO', 100)],
  formaPago: 'OFICINA',
  participantes: [{ trabajadorId: 'a1', empaco: true, entubo: true, montoPacaAgua: 100, extraPacaAgua: 50, comision: 60000, trabajador: { nombre: 'Ana' } }],
}

beforeEach(() => {
  respuestaPut = { status: 200, body: { success: true } }
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (String(url).startsWith('/api/produccion/equipos')) return { ok: true, status: 200, json: async () => ({
      success: true, equipos: [], candidatos: [{ id: 's1', nombre: 'Pedro', rol: 'SELLADOR' }, { id: 'a1', nombre: 'Ana', rol: 'EMPACADOR' }],
      ultimosMontos: {}, tarifa: { comPacaAgua: 500, comPacaHielo: 400 } }) }
    if (init?.method === 'PUT') return { ok: respuestaPut.status < 400, status: respuestaPut.status, json: async () => respuestaPut.body }
    return { ok: true, status: 200, json: async () => ({ success: true }) }
  })
  vi.stubGlobal('fetch', fetchMock)
})

const cuerpoPut = () => JSON.parse(fetchMock.mock.calls.find(([, i]) => i?.method === 'PUT')![1].body)
const montar = () => render(<ProduccionEditModal open onClose={vi.fn()} registro={REGISTRO} onSaved={vi.fn()} />)

describe('Corregir producción con equipo (#630 F4B-2)', () => {
  it('sale el equipo guardado y, si no se toca, no se envía', async () => {
    montar()
    await waitFor(() => expect(screen.getByTestId('acomp-resumen')).toHaveTextContent('🟣 Oficina paga: Ana'))
    fireEvent.click(screen.getByTestId('produccion-editar-guardar'))
    await waitFor(() => expect(fetchMock.mock.calls.some(([, i]) => i?.method === 'PUT')).toBe(true))
    expect(cuerpoPut()).not.toHaveProperty('equipo')
  })

  it('si se cambia el monto se envía el equipo nuevo; si ya se le pagó, el aviso queda escrito', async () => {
    respuestaPut = { status: 409, body: { success: false, error: { code: 'PAGO_YA_REGISTRADO', message: 'A Ana ya se le pagó la comisión de ese día. Primero hay que revisar ese pago en Nómina.' } } }
    montar()
    await waitFor(() => expect(screen.getByTestId('acomp-resumen')).toHaveTextContent('Ana'))
    fireEvent.click(screen.getByTestId('acomp-abrir'))
    fireEvent.change(screen.getByTestId('acomp-monto-0'), { target: { value: '90' } })
    fireEvent.click(screen.getByTestId('produccion-editar-guardar'))
    await waitFor(() => expect(screen.getByTestId('produccion-editar-error-equipo')).toHaveTextContent('A Ana ya se le pagó'))
    expect(cuerpoPut().equipo).toEqual({ formaPago: 'OFICINA', participantes: [{ trabajadorId: 'a1', empaco: true, entubo: true, montoPorPaca: 90, extraPorPaca: 50 }] })
  })
})
