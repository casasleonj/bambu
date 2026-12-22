// @tests #353 — oficina: lista de botellones de clientes que siguen en la planta.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { BotellonesEnPlantaCard, describirRecogida } from '../botellones-en-planta-card'

// 22 dic 2026, 15:00 en Bogotá.
const AHORA = new Date('2026-12-22T20:00:00.000Z')

describe('describirRecogida (#353)', () => {
  it('dice hoy, ayer o hace N días en hora de Bogotá, y marca los de más de 3 días', () => {
    expect(describirRecogida('2026-12-22T15:15:00.000Z', AHORA)).toEqual({ texto: 'hoy 10:15', demorado: false })
    expect(describirRecogida('2026-12-21T21:05:00.000Z', AHORA)).toEqual({ texto: 'ayer 16:05', demorado: false })
    expect(describirRecogida('2026-12-19T15:00:00.000Z', AHORA)).toEqual({ texto: 'hace 3 días', demorado: false })
    expect(describirRecogida('2026-12-18T15:00:00.000Z', AHORA)).toEqual({ texto: 'hace 4 días', demorado: true })
  })

  it('las 11 PM de ayer en Bogotá es «ayer», aunque en UTC ya sea hoy', () => {
    expect(describirRecogida('2026-12-22T04:00:00.000Z', AHORA)).toEqual({ texto: 'ayer 23:00', demorado: false })
  })
})

describe('BotellonesEnPlantaCard (#353)', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(AHORA) })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('muestra cada botellón con su cliente, pedido, quién lo recogió y cuándo', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ success: true, total: 3, botellones: [
      { pedidoId: 'a', numero: 2318, cliente: 'Tienda La Esquina', cantidad: 1, recogidoAt: '2026-12-22T15:15:00.000Z', recogidoPor: 'Yesid', estadoPedido: 'EN_RUTA' },
      { pedidoId: 'b', numero: 2240, cliente: 'Colegio San José', cantidad: 2, recogidoAt: '2026-12-18T15:00:00.000Z', recogidoPor: 'Luis', estadoPedido: 'PENDIENTE' },
    ] }) })))
    render(<BotellonesEnPlantaCard />)
    await waitFor(() => expect(screen.getByText('3 botellones de 2 clientes')).toBeTruthy())
    expect(screen.getByText('Pedido 2318 · recogido hoy 10:15 por Yesid')).toBeTruthy()
    const demorado = screen.getByTestId('botellon-planta-b')
    expect(demorado.className).toContain('amber')
    expect(screen.getByTestId('botellon-planta-a').className).not.toContain('amber')
  })

  it('sin botellones en la planta lo dice', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ success: true, total: 0, botellones: [] }) })))
    render(<BotellonesEnPlantaCard />)
    await waitFor(() => expect(screen.getByText('No hay botellones de clientes en la planta.')).toBeTruthy())
  })

  it('mientras carga muestra el esqueleto y, si falla, un mensaje', async () => {
    let soltar: (v: unknown) => void = () => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise((r) => { soltar = r })))
    render(<BotellonesEnPlantaCard />)
    expect(screen.getByTestId('botellones-planta-cargando')).toBeTruthy()
    soltar({ ok: false, json: async () => ({ success: false }) })
    await waitFor(() => expect(screen.getByText('No se pudo cargar la lista de botellones en la planta.')).toBeTruthy())
  })
})
