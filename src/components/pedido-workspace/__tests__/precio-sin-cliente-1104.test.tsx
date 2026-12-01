import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { PedidosWorkspace } from '../index'

/**
 * #1104 — sin comprador elegido el precio salía en $0 y los tramos mostraban (y resaltaban)
 * los de ambos canales. Tabla igual a la de producción, con Domicilio primero como la devuelve la API.
 */
const TABLA = {
  PACA_AGUA: [
    { cantMin: 1, cantMax: 3, precio: 3000, canal: 'DOMICILIO' },
    { cantMin: 1, cantMax: 3, precio: 2800, canal: 'PUNTO' },
    { cantMin: 4, cantMax: 9, precio: 2500, canal: 'AMBOS' },
    { cantMin: 10, cantMax: null, precio: 2300, canal: 'AMBOS' },
  ],
}

function fetchSinCliente() {
  return vi.fn(async (url: string) => {
    if (url.includes('/api/precios/tabla')) return { ok: true, json: async () => ({ success: true, tabla: TABLA }) }
    if (url.includes('/api/productos/configs')) return { ok: true, json: async () => ({ success: true, productos: [] }) }
    if (url.includes('/api/negocios')) return { ok: true, json: async () => ({ success: true, data: [] }) }
    return { ok: true, json: async () => ({ success: true }) }
  })
}

beforeEach(() => { vi.stubGlobal('fetch', fetchSinCliente()) })
afterEach(() => vi.unstubAllGlobals())

const operacion = () => screen.getByTestId('workspace-operacion')
const textoCalculo = () => screen.getByTestId('workspace-calculo').textContent ?? ''
/** textos de los tramos «1-3: $3,000», con su resaltado. */
function tramos() {
  return [...operacion().querySelectorAll('span')]
    .filter((e) => /^\d+(-\d+|\+): \$/.test((e.textContent ?? '').trim()))
    .map((e) => ({ texto: (e.textContent ?? '').trim(), resaltado: e.className.includes('bg-green-600') }))
}

describe('#1104 · formulario sin comprador', () => {
  it('Domicilio, 2 pacas: el precio y el total salen con la tabla del canal, no en $0', async () => {
    render(<PedidosWorkspace clientes={[]} onSubmit={vi.fn()} />)
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/precios/tabla'))
    fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    await waitFor(() => expect(textoCalculo()).toMatch(/6[.,]000/))
    expect(textoCalculo()).not.toContain('$0,00')
  })

  it('los tramos son solo los del canal elegido y se resalta uno solo', async () => {
    render(<PedidosWorkspace clientes={[]} onSubmit={vi.fn()} />)
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/precios/tabla'))
    fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    await waitFor(() => expect(tramos().length).toBeGreaterThan(0))
    const dom = tramos()
    expect(dom.map((t) => t.texto)).toEqual([expect.stringMatching(/^1-3: \$3[.,]000$/), expect.stringMatching(/^4-9: \$2[.,]500$/), expect.stringMatching(/^10\+: \$2[.,]300$/)])
    expect(dom.filter((t) => t.resaltado)).toHaveLength(1)
    expect(dom.find((t) => t.resaltado)?.texto).toMatch(/^1-3: \$3[.,]000$/)
  })

  it('al cambiar a Punto: 1–3 vale $2.800, el total se recalcula y los tramos cambian', async () => {
    render(<PedidosWorkspace clientes={[]} onSubmit={vi.fn()} />)
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/precios/tabla'))
    fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    fireEvent.click(screen.getByTestId('workspace-canal-PUNTO'))
    await waitFor(() => expect(textoCalculo()).toMatch(/5[.,]600/))
    const punto = tramos()
    expect(punto[0].texto).toMatch(/^1-3: \$2[.,]800$/)
    expect(punto.some((t) => /3[.,]000/.test(t.texto))).toBe(false)
    expect(punto.filter((t) => t.resaltado)).toHaveLength(1)
  })

  it('con 4 pacas el tramo 4–9 vale lo mismo en ambos canales', async () => {
    render(<PedidosWorkspace clientes={[]} onSubmit={vi.fn()} />)
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/precios/tabla'))
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    await waitFor(() => expect(textoCalculo()).toMatch(/10[.,]000/))
    fireEvent.click(screen.getByTestId('workspace-canal-PUNTO'))
    await waitFor(() => expect(textoCalculo()).toMatch(/10[.,]000/))
  })
})

/** #1075 — sin tabla de precios (carga caída) no se muestra «$0»: «—» y «Se calcula al confirmar». */
describe('#1075 · sin precio disponible', () => {
  it('con la tabla caída: la línea y el total no inventan $0', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/api/precios/tabla')) return { ok: false, status: 500, json: async () => ({ success: false }) }
      if (url.includes('/api/productos/configs')) return { ok: true, json: async () => ({ success: true, productos: [] }) }
      return { ok: true, json: async () => ({ success: true, data: [] }) }
    }))
    render(<PedidosWorkspace clientes={[]} onSubmit={vi.fn()} />)
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/precios/tabla'))
    fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    await waitFor(() => expect(screen.getByTestId('resumen-total-pendiente').textContent).toBe('Se calcula al confirmar'))
    expect(textoCalculo()).not.toContain('$0,00')
    expect(operacion().textContent).not.toMatch(/\$\s?0(?![.,\d])/)
  })

  it('con la tabla cargada y sin cantidades se ve el precio del canal, no $0', async () => {
    render(<PedidosWorkspace clientes={[]} onSubmit={vi.fn()} />)
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/precios/tabla'))
    await waitFor(() => expect(operacion().textContent).toMatch(/3[.,]000/))
    expect(operacion().textContent).not.toMatch(/\$\s?0(?![.,\d])/)
  })
})
