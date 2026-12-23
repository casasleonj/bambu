// @tests #353 — el panel del embarque solo ofrece recoger el botellón en pedidos que la oficina marcó con recogida.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

vi.mock('@/lib/fetch-resilient', () => ({ fetchResilient: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }))

import { BotellonesPanel } from '../botellones-panel'
import type { PedidoBotellonOption } from '../types'

const base = { estadoEntrega: 'PENDIENTE', botellones: 1, botellonesEntregados: 0 }
const pedidos: PedidoBotellonOption[] = [
  { ...base, id: 'con', numero: 10, cliente: 'Con recogida', recogerBotellon: true },
  { ...base, id: 'sin', numero: 11, cliente: 'Desde la planta', recogerBotellon: false },
]

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, recogidas: [] }), { status: 200 })))
})

describe('BotellonesPanel (#353)', () => {
  it('solo lista los pedidos con recogida marcada', () => {
    render(<BotellonesPanel embarqueId="e1" movimientos={[]} pedidos={pedidos} onCreated={vi.fn()} canRegister />)
    fireEvent.click(screen.getByTestId('botellon-recogida-button'))
    const opciones = Array.from((screen.getByTestId('botellon-pedido-select') as HTMLSelectElement).options).map((o) => o.textContent)
    expect(opciones.some((t) => t?.includes('Con recogida'))).toBe(true)
    expect(opciones.some((t) => t?.includes('Desde la planta'))).toBe(false)
  })

  it('sin pedidos marcados explica qué pedir a la oficina', () => {
    render(<BotellonesPanel embarqueId="e1" movimientos={[]} pedidos={[pedidos[1]]} onCreated={vi.fn()} canRegister />)
    fireEvent.click(screen.getByTestId('botellon-recogida-button'))
    expect(screen.getByTestId('botellon-sin-pedidos').textContent).toContain('Recoger el botellón donde el cliente')
  })

  it('sin abrir el selector, muestra los pedidos por recoger (QA #1313, observación 3)', () => {
    render(<BotellonesPanel embarqueId="e1" movimientos={[]} pedidos={pedidos} onCreated={vi.fn()} canRegister={false} />)
    const lista = screen.getByTestId('botellones-por-recoger')
    expect(lista.textContent).toContain('Por recoger · Con recogida · pedido 10')
    expect(lista.textContent).not.toContain('Desde la planta')
  })

  it('sin pedidos marcados no muestra la lista de por recoger', () => {
    render(<BotellonesPanel embarqueId="e1" movimientos={[]} pedidos={[pedidos[1]]} onCreated={vi.fn()} canRegister />)
    expect(screen.queryByTestId('botellones-por-recoger')).toBeNull()
  })
})
