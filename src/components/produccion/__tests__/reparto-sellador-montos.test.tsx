// @tests Refs #630 — «El sellador reparte» con monto por paca opcional: el sellador ve cuánto le toca a cada uno.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { FormularioProduccion } from '../formulario-produccion'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

const fetchMock = vi.fn()
const HOY = '2026-12-08'
type Equipos = { equipos: unknown[]; candidatos: { id: string; nombre: string; rol: string }[]; ultimosMontos: Record<string, { montoPorPaca: number; extraPorPaca: number; fuente?: string }>; sugerenciasReparto?: Record<string, { montoPorPaca: number; extraPorPaca: number; fuente?: string }>; tarifa: { comPacaAgua: number; comPacaHielo: number } | null }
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

describe('«El sellador reparte» con monto por paca', () => {
  it('el monto es opcional: sin escribirlo se guarda como hoy', async () => {
    const { onGuardada } = montar()
    await elegirSellador()
    llenarConteo()
    fireEvent.click(screen.getByTestId('acomp-abrir'))
    fireEvent.change(screen.getByTestId('acomp-trabajador-0'), { target: { value: 'a1' } })
    expect(screen.getByTestId('acomp-montos-0')).toHaveTextContent('Cuánto le da Pedro Ruiz a Ana Gil')
    expect(screen.getByTestId('guardar-produccion')).not.toBeDisabled()
    fireEvent.click(screen.getByTestId('guardar-produccion'))
    await waitFor(() => expect(onGuardada).toHaveBeenCalled())
    expect(cuerpoPost().equipo.participantes[0]).toMatchObject({ montoPorPaca: 0 })
  })

  it('con monto: muestra cuánto le da a cada uno, lo que le queda al sellador, y lo envía', async () => {
    const { onGuardada } = montar()
    await elegirSellador()
    llenarConteo() // 400 pacas; total 180.000
    fireEvent.click(screen.getByTestId('acomp-abrir'))
    fireEvent.change(screen.getByTestId('acomp-trabajador-0'), { target: { value: 'a1' } })
    fireEvent.change(screen.getByTestId('acomp-monto-0'), { target: { value: '90' } })
    expect(screen.getByTestId('acomp-cobra-0')).toHaveTextContent('Ana Gil recibe 90 × 400 pacas')
    expect(screen.getByTestId('acomp-reparto')).toHaveTextContent('La oficina le paga todo a Pedro Ruiz')
    expect(screen.getByTestId('acomp-resto')).toHaveTextContent(/144\.000/)
    fireEvent.click(screen.getByTestId('acomp-cerrar'))
    expect(screen.getByTestId('acomp-resumen')).toHaveTextContent('🔵 Pedro Ruiz reparte: Ana Gil')
    fireEvent.click(screen.getByTestId('guardar-produccion'))
    await waitFor(() => expect(onGuardada).toHaveBeenCalled())
    expect(cuerpoPost().equipo).toEqual({ formaPago: 'SELLADOR', participantes: [{ trabajadorId: 'a1', empaco: true, entubo: false, montoPorPaca: 90, extraPorPaca: 0 }] })
  })

  it('si los montos se pasan del total no deja guardar', async () => {
    montar()
    await elegirSellador()
    llenarConteo()
    fireEvent.click(screen.getByTestId('acomp-abrir'))
    fireEvent.change(screen.getByTestId('acomp-trabajador-0'), { target: { value: 'a1' } })
    fireEvent.change(screen.getByTestId('acomp-monto-0'), { target: { value: '600' } })
    expect(screen.getByTestId('acomp-se-pasa')).toHaveTextContent('se pasa por')
    expect(screen.getByTestId('guardar-produccion')).toBeDisabled()
  })

  it('la primera vez sale la tarifa de Trabajadores y lo dice', async () => {
    equiposResp = { ...equiposResp, sugerenciasReparto: { a1: { montoPorPaca: 110, extraPorPaca: 0, fuente: 'TARIFA' } } }
    montar()
    await elegirSellador()
    fireEvent.click(screen.getByTestId('acomp-abrir'))
    fireEvent.change(screen.getByTestId('acomp-trabajador-0'), { target: { value: 'a1' } })
    expect(screen.getByTestId('acomp-monto-0')).toHaveValue(110)
    expect(screen.getByTestId('acomp-montos-0')).toHaveTextContent('su tarifa de Trabajadores')
  })

  it('QA #1275: en «la oficina paga» no se usa la sugerencia del reparto; al cambiar de forma el monto queda por escribir', async () => {
    equiposResp = { ...equiposResp, sugerenciasReparto: { a1: { montoPorPaca: 90, extraPorPaca: 0, fuente: 'TURNO' } } }
    montar()
    await elegirSellador()
    llenarConteo()
    fireEvent.click(screen.getByTestId('acomp-abrir'))
    fireEvent.change(screen.getByTestId('acomp-trabajador-0'), { target: { value: 'a1' } })
    expect(screen.getByTestId('acomp-monto-0')).toHaveValue(90)
    fireEvent.click(screen.getByTestId('acomp-forma-OFICINA'))
    expect(screen.getByTestId('acomp-monto-0')).toHaveValue(null)
    expect(screen.getByTestId('acomp-error-0')).toHaveTextContent('Escribe cuánto le pagas por paca.')
    expect(screen.getByTestId('guardar-produccion')).toBeDisabled()
    fireEvent.click(screen.getByTestId('acomp-forma-SELLADOR'))
    expect(screen.getByTestId('acomp-monto-0')).toHaveValue(90)
  })

  it('QA #1275: un equipo habitual en «la oficina paga» sale con lo de la oficina, no con el reparto', async () => {
    equiposResp = { ...equiposResp, equipos: [{ selladorId: 's1', formaPago: 'OFICINA', miembros: [{ trabajadorId: 'l1', empaco: false, entubo: true, activo: true }] }],
      ultimosMontos: {}, sugerenciasReparto: { l1: { montoPorPaca: 60, extraPorPaca: 0, fuente: 'TURNO' } } }
    montar()
    await screen.findByRole('option', { name: 'Pedro Ruiz' })
    fireEvent.change(screen.getByLabelText(/Sellador/), { target: { value: 's1' } })
    await waitFor(() => expect(screen.getByTestId('acomp-resumen')).toHaveTextContent('🟣 Oficina paga'))
    fireEvent.click(screen.getByTestId('acomp-abrir'))
    expect(screen.getByTestId('acomp-monto-0')).toHaveValue(null)
  })

  it('QA #1275: en el reparto los ayudantes salen en el orden en que se agregaron', async () => {
    montar()
    await elegirSellador()
    llenarConteo()
    fireEvent.click(screen.getByTestId('acomp-abrir'))
    fireEvent.change(screen.getByTestId('acomp-trabajador-0'), { target: { value: 'a1' } })
    fireEvent.click(screen.getByTestId('acomp-agregar'))
    fireEvent.change(screen.getByTestId('acomp-trabajador-1'), { target: { value: 'l1' } })
    fireEvent.change(screen.getByTestId('acomp-monto-1'), { target: { value: '50' } })
    const texto = screen.getByTestId('acomp-reparto').textContent ?? ''
    expect(texto.indexOf('Ana Gil')).toBeLessThan(texto.indexOf('Luis Mora'))
  })
})
