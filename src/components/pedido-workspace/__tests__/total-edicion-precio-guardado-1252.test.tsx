// @tests #1252 — versión 2 (workspace) al EDITAR: el cálculo local muestra las líneas sin cambio con el
// precio guardado en el pedido, igual que el guardado (`lineaSinCambio`). El preview remoto se apaga
// aquí; su paridad con el guardado se prueba contra Postgres en
// src/lib/__tests__/integration/editar-total-precio-guardado-1252.test.ts.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { PedidosWorkspace, type WorkspacePedidoInicial } from '../index'

vi.mock('../use-preview', () => ({ usePreview: () => undefined }))
vi.mock('../use-cliente-context', () => ({
  useClienteContext: () => ({ fiadoStatus: null, patron: null, patronLoading: false, loadPatron: vi.fn() }),
}))

const CODIGOS = ['PACA_AGUA', 'PACA_HIELO', 'BOTELLON', 'BOLSA_AGUA', 'BOLSA_HIELO'] as const
const tablaDe = (hoy: Record<string, number>) =>
  Object.fromEntries(Object.entries(hoy).map(([c, precio]) => [c, [{ cantMin: 1, cantMax: null, precio }]]))
// Precios de HOY: el hielo subió de $500 a $600 después de crear el pedido.
const HOY = { BOTELLON: 7500, BOLSA_HIELO: 600, BOLSA_AGUA: 300 }

function route(hoy: Record<string, number>) {
  const tabla = tablaDe(hoy)
  const productos = CODIGOS.map((codigo) => ({ codigo, aplicaDomicilio: true, sobreCostoDomicilio: 0, precioBase: 0 }))
  return async (url: string, init?: { body?: string }) => {
    if (url === '/api/precios/cotizacion') {
      const body = JSON.parse(init?.body ?? '{}') as { clienteId?: string; canal: string }
      return { ok: true, json: async () => ({
        success: true, clienteId: body.clienteId, negocioId: null, canal: body.canal,
        version: 'c'.repeat(64),
        pricing: {
          clienteOverrides: {},
          tiersByCode: tabla,
          productosByCode: Object.fromEntries(productos.map((p) => [p.codigo, { precioBase: 0, aplicaDomicilio: true, sobreCostoDomicilio: 0 }])),
        },
      }) }
    }
    if (url === '/api/precios/tabla') return { ok: true, json: async () => ({ success: true, tabla }) }
    if (url === '/api/productos/configs') return { ok: true, json: async () => ({ success: true, productos }) }
    return { ok: true, json: async () => ({ success: true, data: [] }) }
  }
}

beforeEach(() => { vi.stubGlobal('fetch', vi.fn(route(HOY))) })
afterEach(() => vi.unstubAllGlobals())

const clientes = [{ id: 'c1', nombre: 'Tienda X', telefono: '3001112222', direccion: 'Cra 1', barrio: 'Centro' }]
const pedido = (): WorkspacePedidoInicial => ({
  id: 'ped-1252', numero: 1234, clienteId: 'c1', clienteNombre: 'Tienda X', clienteTelefono: '3001112222',
  clienteDireccion: 'Cra 1', clienteBarrio: 'Centro', negocioId: null, canal: 'PUNTO', origen: 'PEDIDO',
  items: [
    { producto: 'BOTELLON', cantidad: 1, precio: 7500, precioOrigen: 'volumen' },
    { producto: 'BOLSA_HIELO', cantidad: 1, precio: 500, precioOrigen: 'volumen' },
  ],
})
const total = () => screen.getByTestId('workspace-calculo')

describe('#1252 · versión 2: total al editar', () => {
  it('abrir, añadir agua, cambiar el hielo y volver: siempre el total que guardaría el servidor', async () => {
    render(<PedidosWorkspace clientes={clientes} pedidoInicial={pedido()} onSubmit={vi.fn()} />)
    await waitFor(() => expect(total()).toHaveTextContent(/8[.,]000/))
    expect(total()).not.toHaveTextContent(/8[.,]100/)
    expect(screen.getByTestId('workspace-precio-unitario-BOLSA_HIELO')).toHaveTextContent(/\$500/)

    fireEvent.click(screen.getByTestId('workspace-inc-BOLSA_AGUA'))
    await waitFor(() => expect(total()).toHaveTextContent(/8[.,]300/))

    fireEvent.click(screen.getByTestId('workspace-inc-BOLSA_HIELO'))
    await waitFor(() => expect(total()).toHaveTextContent(/9[.,]000/)) // 7.500 + 2×600 + 300

    fireEvent.click(screen.getByTestId('workspace-dec-BOLSA_HIELO'))
    await waitFor(() => expect(total()).toHaveTextContent(/8[.,]300/))
  })

  it('nota bajo la línea: guardado frente a hoy, y aviso al cambiar la cantidad', async () => {
    render(<PedidosWorkspace clientes={clientes} pedidoInicial={pedido()} onSubmit={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('workspace-precio-guardado-BOLSA_HIELO')).toHaveTextContent('Precio guardado en el pedido · hoy está a $600'))
    expect(screen.getByTestId('workspace-precio-guardado-BOTELLON')).toHaveTextContent(/^Precio guardado en el pedido$/)
    fireEvent.click(screen.getByTestId('workspace-inc-BOLSA_HIELO'))
    await waitFor(() => expect(screen.getByTestId('workspace-precio-cambio-BOLSA_HIELO')).toHaveTextContent('Cambiaste la cantidad: se cobra al precio de hoy. Antes $500 c/u'))
  })

  it('producto que hoy no tiene precio: la línea vieja sigue con su precio y lo dice', async () => {
    vi.stubGlobal('fetch', vi.fn(route({ BOTELLON: 7500, BOLSA_AGUA: 300 })))
    render(<PedidosWorkspace clientes={clientes} pedidoInicial={pedido()} onSubmit={vi.fn()} />)
    await waitFor(() => expect(total()).toHaveTextContent(/8[.,]000/))
    expect(screen.getByTestId('workspace-precio-guardado-BOLSA_HIELO')).toHaveTextContent('Precio guardado en el pedido · hoy no tiene precio')
  })

  it('al CREAR no hay precio guardado: se usa el de hoy', async () => {
    render(<PedidosWorkspace clientes={clientes} initialDraft={{ clienteId: 'c1', canal: 'PUNTO', items: [{ producto: 'BOLSA_HIELO', cantidad: 1 }] }} onSubmit={vi.fn()} />)
    await waitFor(() => expect(total()).toHaveTextContent(/600/))
    expect(screen.queryByTestId('workspace-precio-guardado-BOLSA_HIELO')).toBeNull()
  })
})
