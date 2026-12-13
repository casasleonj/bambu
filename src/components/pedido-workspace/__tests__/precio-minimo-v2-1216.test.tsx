import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { PedidosWorkspace, type WorkspacePedidoInicial } from '../index'

/**
 * #1216 — la versión 2 muestra el mismo aviso de precio mínimo que el formulario clásico (#1205),
 * según la maqueta aprobada por el PO el 13/12: aviso arriba, línea en rojo con su mínimo, motivo
 * junto al botón y botón apagado; notas que no bloquean para líneas viejas y admin autorizado; y el
 * rechazo del servidor (E8) queda fijo. Aplica al crear y al editar.
 */
const TABLA = {
  PACA_AGUA: [
    { cantMin: 1, cantMax: 3, precio: 2800, precioMinimo: 2300, canal: 'DOMICILIO' },
    { cantMin: 4, cantMax: null, precio: 2500, precioMinimo: 2200, canal: 'AMBOS' },
  ],
}

function stubFetch(tabla: unknown = TABLA) {
  return vi.fn(async (url: string) => {
    if (url.includes('/api/precios/tabla')) return { ok: true, json: async () => ({ success: true, tabla }) }
    if (url.includes('/api/productos/configs')) return { ok: true, json: async () => ({ success: true, productos: [] }) }
    if (url.includes('/api/pedidos/preview')) return { ok: false, status: 500, json: async () => ({ success: false }) }
    return { ok: true, json: async () => ({ success: true, data: [] }) }
  })
}

beforeEach(() => { vi.stubGlobal('fetch', stubFetch()) })
afterEach(() => vi.unstubAllGlobals())

const clientes = [{ id: 'c1', nombre: 'Tienda X', telefono: '3001112222', direccion: 'Cra 1', barrio: 'Centro' }]
const pedido = (precioManual?: number): WorkspacePedidoInicial => ({
  id: 'ped-1', numero: 4001, clienteId: 'c1', clienteNombre: 'Tienda X', clienteTelefono: '3001112222',
  clienteDireccion: 'Cra 1', clienteBarrio: 'Centro', negocioId: null, canal: 'DOMICILIO', origen: 'PEDIDO',
  items: [{ producto: 'PACA_AGUA', cantidad: 2, precioManual }],
})

const tablaCargada = () => waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/precios/tabla'))
const escribirPrecio = (valor: string) => fireEvent.change(screen.getByTestId('workspace-precio-PACA_AGUA'), { target: { value: valor } })
const avisoArriba = () => screen.queryByTestId('workspace-aviso-precio-minimo')
const alertaLinea = () => screen.queryByTestId('workspace-alerta-minimo-PACA_AGUA')
const notaLinea = () => screen.queryByTestId('workspace-nota-minimo-PACA_AGUA')
const boton = () => screen.getByTestId('workspace-commit')
const motivo = () => screen.queryByTestId('workspace-commit-hint')

describe('#1216 · aviso de precio mínimo en la versión 2', () => {
  it('E11 · al crear: bajo el mínimo sale el aviso, el botón se apaga, y al corregir se quita', async () => {
    render(<PedidosWorkspace clientes={[]} puedeModificarPrecios onSubmit={vi.fn()} />)
    await tablaCargada()
    fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    escribirPrecio('2000')
    await waitFor(() => expect(avisoArriba()).toBeInTheDocument())
    expect(avisoArriba()).toHaveTextContent('No se puede guardar: 1 precio está por debajo del mínimo')
    expect(alertaLinea()).toHaveTextContent(/Mínimo para domicilio: \$2[.,]300 por unidad\. Sube el precio para guardar\./)
    expect(boton()).toBeDisabled()
    expect(boton()).toHaveTextContent('No se puede crear')
    expect(motivo()).toHaveTextContent('Corrige el precio de Paca de Agua (40u 300ml) para guardar.')

    escribirPrecio('2300')
    await waitFor(() => expect(avisoArriba()).not.toBeInTheDocument())
    expect(alertaLinea()).not.toBeInTheDocument()
    expect(boton()).not.toHaveTextContent('No se puede')
  })

  it('E1 · al editar: bajar el precio bajo el mínimo bloquea y dice «No se puede guardar»', async () => {
    render(<PedidosWorkspace clientes={clientes} puedeModificarPrecios pedidoInicial={pedido()} onSubmit={vi.fn()} />)
    await tablaCargada()
    escribirPrecio('2000')
    await waitFor(() => expect(alertaLinea()).toBeInTheDocument())
    expect(avisoArriba()).toBeInTheDocument()
    expect(boton()).toBeDisabled()
    expect(boton()).toHaveTextContent('No se puede guardar')
  })

  it('E3 · con 4 pacas se revisa con el mínimo del tramo nuevo', async () => {
    render(<PedidosWorkspace clientes={clientes} puedeModificarPrecios pedidoInicial={pedido()} onSubmit={vi.fn()} />)
    await tablaCargada()
    escribirPrecio('2250')
    await waitFor(() => expect(alertaLinea()).toBeInTheDocument())
    fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    await waitFor(() => expect(alertaLinea()).not.toBeInTheDocument())
  })

  it('E4/E5 · línea vieja bajo el mínimo sin tocar: nota gris, no bloquea; al tocarla bloquea', async () => {
    render(<PedidosWorkspace clientes={clientes} puedeModificarPrecios pedidoInicial={pedido(2000)} onSubmit={vi.fn()} />)
    await tablaCargada()
    await waitFor(() => expect(notaLinea()).toBeInTheDocument())
    expect(notaLinea()).toHaveTextContent('Precio guardado antes del mínimo')
    expect(avisoArriba()).not.toBeInTheDocument()
    expect(alertaLinea()).not.toBeInTheDocument()

    escribirPrecio('1900')
    await waitFor(() => expect(alertaLinea()).toBeInTheDocument())
    expect(notaLinea()).not.toBeInTheDocument()
  })

  it('E7 · admin autorizado: nota azul y no bloquea', async () => {
    render(<PedidosWorkspace clientes={clientes} puedeModificarPrecios puedeAutorizarPrecioBajoMinimo pedidoInicial={pedido()} onSubmit={vi.fn()} />)
    await tablaCargada()
    escribirPrecio('2000')
    await waitFor(() => expect(notaLinea()).toBeInTheDocument())
    expect(notaLinea()).toHaveTextContent('Precio bajo el mínimo autorizado por ti')
    expect(avisoArriba()).not.toBeInTheDocument()
    expect(boton()).not.toHaveTextContent('No se puede')
  })

  it('E8 · el rechazo del servidor queda fijo con su mínimo hasta que el precio llegue a él', async () => {
    const rechazo = [{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2350, minimo: 2400, canal: 'DOMICILIO' as const }]
    render(<PedidosWorkspace clientes={clientes} puedeModificarPrecios pedidoInicial={pedido(2800)} rechazoServidorMinimo={rechazo} onSubmit={vi.fn()} />)
    await tablaCargada()
    escribirPrecio('2350')
    await waitFor(() => expect(avisoArriba()).toHaveTextContent('No se guardó: el servidor rechazó 1 precio'))
    expect(alertaLinea()).toHaveTextContent(/\$2[.,]400/)
    expect(screen.queryByTestId('workspace-error')).not.toBeInTheDocument()

    escribirPrecio('2400')
    await waitFor(() => expect(avisoArriba()).not.toBeInTheDocument())
  })

  it('E9 · sin tabla de precios no se muestra aviso (el servidor revisa igual al guardar)', async () => {
    vi.stubGlobal('fetch', stubFetch({}))
    render(<PedidosWorkspace clientes={clientes} puedeModificarPrecios pedidoInicial={pedido()} onSubmit={vi.fn()} />)
    await tablaCargada()
    escribirPrecio('2000')
    await new Promise((r) => setTimeout(r, 50))
    expect(avisoArriba()).not.toBeInTheDocument()
    expect(alertaLinea()).not.toBeInTheDocument()
  })
})
