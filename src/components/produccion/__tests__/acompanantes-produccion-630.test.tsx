// @tests #630 F4B-2 — «¿Quién te acompañó?»: cerrado con resumen, forma de pago solo con acompañantes, montos por paca,
// tope del total del equipo y lo que se envía al guardar.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { FormularioProduccion } from '../formulario-produccion'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

const fetchMock = vi.fn()
const HOY = '2026-12-08'
type Equipos = { equipos: unknown[]; candidatos: { id: string; nombre: string; rol: string }[]; ultimosMontos: Record<string, { montoPorPaca: number; extraPorPaca: number }>; tarifa: { comPacaAgua: number; comPacaHielo: number } | null }
let equiposResp: Equipos
let equiposFalla = false

const CANDIDATOS = [
  { id: 's1', nombre: 'Pedro Ruiz', rol: 'SELLADOR' },
  { id: 'a1', nombre: 'Ana Gil', rol: 'EMPACADOR' },
  { id: 'l1', nombre: 'Luis Mora', rol: 'ENTUBADOR' },
]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${HOY}T15:00:00-05:00`))
  equiposFalla = false
  equiposResp = { equipos: [], candidatos: CANDIDATOS, ultimosMontos: {}, tarifa: { comPacaAgua: 500, comPacaHielo: 300 } }
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (url: string) => {
    const u = String(url)
    if (u.startsWith('/api/trabajadores')) return { ok: true, status: 200, json: async () => ({ trabajadores: [{ id: 's1', nombre: 'Pedro Ruiz' }] }) }
    if (u.startsWith('/api/produccion/equipos')) return equiposFalla ? { ok: false, status: 500, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ success: true, ...equiposResp }) }
    return { ok: true, status: 201, json: async () => ({ success: true }) }
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.useRealTimers())

const montar = () => {
  const onGuardada = vi.fn()
  render(<FormularioProduccion modo="cierre" fecha={HOY} esperadoPrevio={{ agua: 0, hielo: 0, botellon: 0 }} botellonesVendidos={0} onGuardada={onGuardada} />)
  return { onGuardada }
}
const escribir = (id: string, v: string) => fireEvent.change(document.getElementById(id) as HTMLInputElement, { target: { value: v } })
const cuerpoPost = () => JSON.parse(fetchMock.mock.calls.find(([u]) => u === '/api/produccion')![1].body)
const elegirSellador = async () => {
  await screen.findByRole('option', { name: 'Pedro Ruiz' })
  fireEvent.change(screen.getByLabelText(/Sellador/), { target: { value: 's1' } })
  await waitFor(() => expect(screen.getByTestId('acomp-resumen')).toHaveTextContent('Solo el sellador'))
}
const llenarConteo = () => { escribir('pc-prod-agua', '300'); escribir('pc-prod-hielo', '100'); escribir('pc-fin-agua', '300'); escribir('pc-fin-hielo', '100') }

describe('«¿Quién te acompañó?» (#630 F4B-2)', () => {
  it('sale cerrado; sin acompañantes no envía equipo (todo del sellador, como hoy)', async () => {
    const { onGuardada } = montar()
    await elegirSellador()
    expect(screen.getByTestId('acomp-abrir')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('acomp-forma-OFICINA')).toBeNull()
    llenarConteo()
    fireEvent.click(screen.getByTestId('guardar-produccion'))
    await waitFor(() => expect(onGuardada).toHaveBeenCalled())
    expect(cuerpoPost()).not.toHaveProperty('equipo')
  })

  it('la forma de pago aparece solo cuando hay alguien; elegir a alguien marca lo que hace según su rol', async () => {
    montar()
    await elegirSellador()
    fireEvent.click(screen.getByTestId('acomp-abrir'))
    expect(screen.queryByTestId('acomp-forma-OFICINA')).toBeNull()
    const sel = screen.getByTestId('acomp-trabajador-0')
    expect(within(sel).queryByRole('option', { name: /Pedro Ruiz/ })).toBeNull() // el sellador no se ofrece
    fireEvent.change(sel, { target: { value: 'a1' } })
    expect(screen.getByTestId('acomp-forma-SELLADOR')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('acomp-empaco-0')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('acomp-entubo-0')).toHaveAttribute('aria-checked', 'false')
  })

  it('«El sellador reparte»: anota a los acompañantes con monto 0', async () => {
    const { onGuardada } = montar()
    await elegirSellador()
    fireEvent.click(screen.getByTestId('acomp-abrir'))
    fireEvent.change(screen.getByTestId('acomp-trabajador-0'), { target: { value: 'a1' } })
    fireEvent.click(screen.getByTestId('acomp-cerrar'))
    expect(screen.getByTestId('acomp-resumen')).toHaveTextContent('Ana Gil · 🔵 Pedro Ruiz reparte')
    llenarConteo()
    fireEvent.click(screen.getByTestId('guardar-produccion'))
    await waitFor(() => expect(onGuardada).toHaveBeenCalled())
    expect(cuerpoPost().equipo).toEqual({ formaPago: 'SELLADOR', participantes: [{ trabajadorId: 'a1', empaco: true, entubo: false, montoPorPaca: 0, extraPorPaca: 0 }] })
  })

  it('«La oficina paga»: monto por paca + extra por hacer las dos cosas, con el resto para el sellador', async () => {
    const { onGuardada } = montar()
    await elegirSellador()
    llenarConteo() // 400 pacas; total del equipo 300×500 + 100×300 = 180.000
    fireEvent.click(screen.getByTestId('acomp-abrir'))
    fireEvent.change(screen.getByTestId('acomp-trabajador-0'), { target: { value: 'a1' } })
    fireEvent.click(screen.getByTestId('acomp-forma-OFICINA'))
    expect(screen.getByTestId('guardar-produccion')).toBeDisabled() // falta el monto
    expect(screen.getByTestId('acomp-error-0')).toHaveTextContent('Escribe cuánto le pagas por paca.')
    fireEvent.change(screen.getByTestId('acomp-monto-0'), { target: { value: '100' } })
    expect(screen.queryByTestId('acomp-extra-0')).toBeNull() // solo con las dos tareas
    fireEvent.click(screen.getByTestId('acomp-entubo-0'))
    fireEvent.change(screen.getByTestId('acomp-extra-0'), { target: { value: '50' } })
    expect(screen.getByTestId('acomp-cobra-0')).toHaveTextContent('Ana Gil cobra (100 + 50) × 400 pacas')
    expect(screen.getByTestId('acomp-resto')).toHaveTextContent(/120\.000/)
    expect(screen.getByTestId('acomp-chequeo')).toHaveTextContent('✔')
    fireEvent.click(screen.getByTestId('acomp-cerrar'))
    expect(screen.getByTestId('acomp-resumen')).toHaveTextContent('🟣 Oficina paga: Ana Gil')
    fireEvent.click(screen.getByTestId('guardar-produccion'))
    await waitFor(() => expect(onGuardada).toHaveBeenCalled())
    expect(cuerpoPost().equipo).toEqual({ formaPago: 'OFICINA', participantes: [{ trabajadorId: 'a1', empaco: true, entubo: true, montoPorPaca: 100, extraPorPaca: 50 }] })
  })

  it('si las partes se pasan del total del equipo no deja guardar y lo dice', async () => {
    montar()
    await elegirSellador()
    llenarConteo()
    fireEvent.click(screen.getByTestId('acomp-abrir'))
    fireEvent.change(screen.getByTestId('acomp-trabajador-0'), { target: { value: 'a1' } })
    fireEvent.click(screen.getByTestId('acomp-forma-OFICINA'))
    fireEvent.change(screen.getByTestId('acomp-monto-0'), { target: { value: '600' } }) // 600 × 400 = 240.000 > 180.000
    expect(screen.getByTestId('acomp-se-pasa')).toHaveTextContent('se pasa por')
    expect(screen.getByTestId('guardar-produccion')).toBeDisabled()
    expect(screen.getByTestId('produccion-motivo')).toHaveTextContent('Las partes se pasan del total del equipo.')
  })

  it('con el equipo del sellador ya armado salen sus miembros y lo del último turno', async () => {
    equiposResp = { ...equiposResp, equipos: [{ selladorId: 's1', formaPago: 'OFICINA', miembros: [{ trabajadorId: 'l1', empaco: false, entubo: true, activo: true }] }], ultimosMontos: { l1: { montoPorPaca: 130, extraPorPaca: 0 } } }
    montar()
    await screen.findByRole('option', { name: 'Pedro Ruiz' })
    fireEvent.change(screen.getByLabelText(/Sellador/), { target: { value: 's1' } })
    await waitFor(() => expect(screen.getByTestId('acomp-resumen')).toHaveTextContent('🟣 Oficina paga: Luis Mora'))
    fireEvent.click(screen.getByTestId('acomp-abrir'))
    expect(screen.getByTestId('acomp-monto-0')).toHaveValue(130)
  })

  it('quitar la última fila cierra la sección y vuelve a «Solo el sellador»; una fila vacía no deja guardar', async () => {
    montar()
    await elegirSellador()
    llenarConteo()
    fireEvent.click(screen.getByTestId('acomp-abrir'))
    expect(screen.getByTestId('acomp-error-0')).toHaveTextContent('Elige quién o quita esta fila.')
    expect(screen.getByTestId('guardar-produccion')).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Quitar esta fila' }))
    expect(screen.getByTestId('acomp-resumen')).toHaveTextContent('Solo el sellador')
    expect(screen.getByTestId('guardar-produccion')).not.toBeDisabled()
  })

  it('si no carga la lista, se puede reintentar y guardar solo con el sellador', async () => {
    equiposFalla = true
    const { onGuardada } = montar()
    await screen.findByRole('option', { name: 'Pedro Ruiz' })
    fireEvent.change(screen.getByLabelText(/Sellador/), { target: { value: 's1' } })
    expect(await screen.findByTestId('acomp-error-carga')).toHaveTextContent('agregar a los demás después en Corregir')
    llenarConteo()
    fireEvent.click(screen.getByTestId('guardar-produccion'))
    await waitFor(() => expect(onGuardada).toHaveBeenCalled())
    expect(cuerpoPost()).not.toHaveProperty('equipo')
  })
})
