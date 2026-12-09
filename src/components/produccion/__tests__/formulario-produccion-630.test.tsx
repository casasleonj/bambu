// @tests #630 F4A — formulario compartido en modo Producción: conteo final opcional con alcance; «aún no se cuenta» ≠ 0.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { FormularioProduccion } from '../formulario-produccion'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const fetchMock = vi.fn()
const HOY = '2026-12-08'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${HOY}T15:00:00-05:00`))
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (url: string) => String(url).startsWith('/api/trabajadores')
    ? { ok: true, status: 200, json: async () => ({ trabajadores: [{ id: 's1', nombre: 'Luis Ortiz' }] }) }
    : { ok: true, status: 201, json: async () => ({ success: true }) })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.useRealTimers())

const montar = (modo: 'cierre' | 'produccion' = 'produccion') => {
  const onGuardada = vi.fn()
  render(<FormularioProduccion modo={modo} fecha={HOY} esperadoPrevio={{ agua: 0, hielo: 0, botellon: 0 }} botellonesVendidos={0} onGuardada={onGuardada} />)
  return { onGuardada }
}
const escribir = (id: string, v: string) => fireEvent.change(document.getElementById(id) as HTMLInputElement, { target: { value: v } })
const cuerpoPost = () => JSON.parse(fetchMock.mock.calls.find(([u]) => u === '/api/produccion')![1].body)
const elegirSellador = async () => {
  await screen.findByRole('option', { name: 'Luis Ortiz' })
  fireEvent.change(screen.getByLabelText(/Sellador/), { target: { value: 's1' } })
}

describe('FormularioProduccion · modo producción (#630 F4A)', () => {
  it('«Aún no se cuenta»: sin campos de conteo final, sin diferencia, sin observación, y no envía stockFinFisico ni alcance', async () => {
    const { onGuardada } = montar()
    await elegirSellador()
    expect(screen.getByTestId('pc-alcance-NINGUNO')).toHaveAttribute('aria-checked', 'true') // por omisión no se cuenta
    escribir('pc-prod-agua', '50'); escribir('pc-prod-hielo', '25')
    expect(document.getElementById('pc-fin-agua')).toBeNull()
    expect(screen.queryByTestId('produccion-diferencia')).toBeNull()
    fireEvent.click(screen.getByTestId('guardar-produccion'))
    await waitFor(() => expect(onGuardada).toHaveBeenCalled())
    const c = cuerpoPost()
    expect(c.items[0]).toMatchObject({ producto: 'PACA_AGUA', producido: 50 })
    expect(c.items[0]).not.toHaveProperty('stockFinFisico')
    expect(c.items[1]).not.toHaveProperty('stockFinFisico')
    expect(c).not.toHaveProperty('conteoFinalAlcance')
    expect(c).not.toHaveProperty('stockFinBotellones')
  })

  it('«Del turno»: el conteo final cuenta, una diferencia obliga a explicar y se envía el alcance', async () => {
    const { onGuardada } = montar()
    await elegirSellador()
    fireEvent.click(screen.getByTestId('pc-alcance-TURNO'))
    escribir('pc-prod-agua', '50'); escribir('pc-fin-agua', '47'); escribir('pc-fin-hielo', '0')
    expect(screen.getByTestId('produccion-diferencia')).toBeInTheDocument()
    expect(screen.getByTestId('guardar-produccion')).toBeDisabled()
    fireEvent.change(document.getElementById('pc-obs') as HTMLTextAreaElement, { target: { value: 'se rompieron 3' } })
    fireEvent.click(screen.getByTestId('guardar-produccion'))
    await waitFor(() => expect(onGuardada).toHaveBeenCalled())
    const c = cuerpoPost()
    expect(c.conteoFinalAlcance).toBe('TURNO')
    expect(c.items[0]).toMatchObject({ producido: 50, stockFinFisico: 47 })
  })

  it('«Del día» se envía como DIA', async () => {
    const { onGuardada } = montar()
    await elegirSellador()
    fireEvent.click(screen.getByTestId('pc-alcance-DIA'))
    escribir('pc-prod-agua', '10'); escribir('pc-fin-agua', '10'); escribir('pc-fin-hielo', '0')
    fireEvent.click(screen.getByTestId('guardar-produccion'))
    await waitFor(() => expect(onGuardada).toHaveBeenCalled())
    expect(cuerpoPost().conteoFinalAlcance).toBe('DIA')
  })

  it('modo cierre no muestra el selector de alcance (Cierre se ve igual que hoy)', async () => {
    montar('cierre')
    await screen.findByTestId('form-produccion-cierre')
    expect(screen.queryByTestId('alcance-conteo')).toBeNull()
    expect(document.getElementById('pc-fin-agua')).not.toBeNull()
  })
})
