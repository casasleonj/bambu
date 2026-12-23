// @tests #1252 — formulario clásico al EDITAR: las líneas sin cambio se muestran con el precio guardado
// en el pedido (lo que guarda el servidor, `lineaSinCambio`), no con el de hoy. El botón dice el mismo
// total que queda en la base. Render real del componente.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { PedidoFormUnified, type PedidoInicial } from '../index'

// Precios de HOY (el hielo subió de $500 a $600 después de crear el pedido).
const HOY: Record<string, number> = { BOTELLON: 7500, BOLSA_HIELO: 600, BOLSA_AGUA: 300 }

function stubFetch(hoy: Record<string, number> = HOY) {
  return vi.fn(async (url: string, init?: { body?: string }) => {
    if (url === '/api/productos/configs') {
      return { ok: true, json: async () => ({ success: true, productos: Object.keys(PRECIOS_CODIGOS).map((codigo) => ({ codigo, aplicaDomicilio: true, sobreCostoDomicilio: 0, precioBase: 0 })) }) }
    }
    if (url === '/api/precios/tabla') return { ok: true, json: async () => ({ tabla: {} }) }
    if (url === '/api/precios/resolver') {
      const body = JSON.parse(init?.body ?? '{}') as { items: Array<{ codigo: string; cantidad: number }> }
      const precios = Object.fromEntries(body.items.map((i) => [i.codigo, { precio: hoy[i.codigo] ?? 0, origen: 'volumen' }]))
      return { ok: true, json: async () => ({ precios }) }
    }
    return { ok: true, json: async () => ({ success: false }) }
  })
}
const PRECIOS_CODIGOS = { PACA_AGUA: 1, PACA_HIELO: 1, BOTELLON: 1, BOLSA_AGUA: 1, BOLSA_HIELO: 1 }

beforeEach(() => { vi.stubGlobal('fetch', stubFetch()) })
afterEach(() => vi.unstubAllGlobals())

const pedido = (items: PedidoInicial['items']): PedidoInicial => ({
  id: 'ped_1252', canal: 'PUNTO',
  cliente: { id: 'c1', nombre: 'Tienda X', telefono: '3001112222', direccion: 'Cra 1', barrio: 'Centro' },
  items,
})
const ORIGINAL: PedidoInicial['items'] = [
  { producto: 'BOTELLON', cantidad: 1, precio: 7500, precioOrigen: 'volumen' },
  { producto: 'BOLSA_HIELO', cantidad: 1, precio: 500, precioOrigen: 'volumen' },
]
const boton = () => screen.getByTestId('submit-pedido')
const resuelto = () => waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/precios/resolver', expect.anything()))

describe('#1252 · formulario clásico: total al editar', () => {
  it('al abrir: el botón dice lo que el pedido tiene guardado ($8.000), no $8.100', async () => {
    render(<PedidoFormUnified contexto="PUNTO" clientes={[]} onSubmit={vi.fn()} pedidoInicial={pedido(ORIGINAL)} />)
    await resuelto()
    await waitFor(() => expect(boton()).toHaveTextContent(/Actualizar Pedido \$8[.,]000/))
    expect(screen.getByTestId('item-precio-unitario-BOLSA_HIELO')).toHaveTextContent(/\$500/)
  })

  it('añadir 1 bolsa de agua: $8.300, igual a lo que guarda el servidor (antes $8.400)', async () => {
    render(<PedidoFormUnified contexto="PUNTO" clientes={[]} onSubmit={vi.fn()} pedidoInicial={pedido(ORIGINAL)} />)
    await resuelto()
    await waitFor(() => expect(boton()).toHaveTextContent(/\$8[.,]000/))
    fireEvent.click(screen.getByTestId('item-inc-BOLSA_AGUA'))
    await waitFor(() => expect(boton()).toHaveTextContent(/Actualizar Pedido \$8[.,]300/))
  })

  it('cambiar la cantidad del hielo lo cobra al precio de hoy; volver a 1 regresa al guardado', async () => {
    render(<PedidoFormUnified contexto="PUNTO" clientes={[]} onSubmit={vi.fn()} pedidoInicial={pedido(ORIGINAL)} />)
    await resuelto()
    await waitFor(() => expect(boton()).toHaveTextContent(/\$8[.,]000/))
    fireEvent.click(screen.getByTestId('item-inc-BOLSA_HIELO'))
    await waitFor(() => expect(boton()).toHaveTextContent(/Actualizar Pedido \$8[.,]700/))
    fireEvent.click(screen.getByTestId('item-dec-BOLSA_HIELO'))
    await waitFor(() => expect(boton()).toHaveTextContent(/Actualizar Pedido \$8[.,]000/))
  })

  it('precio que bajó: la línea vieja sigue con su precio guardado ($500, no $400)', async () => {
    vi.stubGlobal('fetch', stubFetch({ ...HOY, BOLSA_HIELO: 400 }))
    render(<PedidoFormUnified contexto="PUNTO" clientes={[]} onSubmit={vi.fn()} pedidoInicial={pedido(ORIGINAL)} />)
    await resuelto()
    await waitFor(() => expect(boton()).toHaveTextContent(/Actualizar Pedido \$8[.,]000/))
  })

  it('nota bajo la línea vieja: «Precio guardado en el pedido · hoy está a $600» (maqueta aprobada)', async () => {
    render(<PedidoFormUnified contexto="PUNTO" clientes={[]} onSubmit={vi.fn()} pedidoInicial={pedido(ORIGINAL)} />)
    await resuelto()
    await waitFor(() => expect(screen.getByTestId('item-precio-guardado-BOLSA_HIELO')).toHaveTextContent('Precio guardado en el pedido · hoy está a $600'))
    expect(screen.getByTestId('item-precio-guardado-BOTELLON')).toHaveTextContent(/^Precio guardado en el pedido$/)
    fireEvent.click(screen.getByTestId('item-inc-BOLSA_HIELO'))
    await waitFor(() => expect(screen.getByTestId('item-precio-cambio-BOLSA_HIELO')).toHaveTextContent('Cambiaste la cantidad: se cobra al precio de hoy. Antes $500 c/u'))
    expect(screen.queryByTestId('item-precio-guardado-BOLSA_HIELO')).toBeNull()
  })

  it('al CREAR no cambia nada: precios de hoy y sin nota de precio guardado', async () => {
    render(<PedidoFormUnified contexto="PUNTO" clientes={[]} onSubmit={vi.fn()} />)
    expect(screen.queryByTestId('item-precio-guardado-BOLSA_HIELO')).toBeNull()
  })

  it('el envío sigue mandando lo mismo de antes (sin precios guardados en el cuerpo)', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true)
    render(<PedidoFormUnified contexto="PUNTO" clientes={[]} onSubmit={onSubmit} pedidoInicial={pedido(ORIGINAL)} />)
    await resuelto()
    await waitFor(() => expect(boton()).toHaveTextContent(/\$8[.,]000/))
    fireEvent.click(screen.getByTestId('item-inc-BOLSA_AGUA'))
    await waitFor(() => expect(boton()).toHaveTextContent(/\$8[.,]300/))
    fireEvent.click(boton())
    await waitFor(() => expect(onSubmit).toHaveBeenCalled())
    const enviado = onSubmit.mock.calls[0][0] as { items: Array<Record<string, unknown>> }
    for (const linea of enviado.items) {
      expect(Object.keys(linea).sort()).toEqual(['cantidad', 'cantidadRegalo', 'precioManual', 'producto'])
    }
  })
})
