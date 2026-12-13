import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { readFileSync } from 'fs'
import { join } from 'path'
import { PedidosWorkspace } from '../index'

/**
 * #1225 — al CREAR en la versión 2, el rechazo 422 `PRECIO_BAJO_MINIMO` del servidor se muestra igual que
 * al editar (#1216, maqueta aprobada 13/12): aviso «No se guardó», la línea en rojo con el mínimo del
 * servidor y el botón apagado hasta corregir. La tabla de la pantalla tiene un mínimo más bajo ($2.300)
 * que el del servidor ($2.500): es el caso del QA del PR #1223.
 */
const TABLA = {
  PACA_AGUA: [
    { cantMin: 1, cantMax: 3, precio: 2800, precioMinimo: 2300, canal: 'DOMICILIO' },
    { cantMin: 4, cantMax: null, precio: 2500, precioMinimo: 2200, canal: 'AMBOS' },
  ],
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/api/precios/tabla')) return { ok: true, json: async () => ({ success: true, tabla: TABLA }) }
    if (url.includes('/api/productos/configs')) return { ok: true, json: async () => ({ success: true, productos: [] }) }
    if (url.includes('/api/pedidos/preview')) return { ok: false, status: 500, json: async () => ({ success: false }) }
    return { ok: true, json: async () => ({ success: true, data: [] }) }
  }))
})
afterEach(() => vi.unstubAllGlobals())

const tablaCargada = () => waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/precios/tabla'))
const escribirPrecio = (valor: string) => fireEvent.change(screen.getByTestId('workspace-precio-PACA_AGUA'), { target: { value: valor } })
const avisoArriba = () => screen.queryByTestId('workspace-aviso-precio-minimo')
const alertaLinea = () => screen.queryByTestId('workspace-alerta-minimo-PACA_AGUA')
const boton = () => screen.getByTestId('workspace-commit')

describe('#1225 · rechazo del servidor al crear (versión 2)', () => {
  it('con el rechazo: aviso «No se guardó», línea con el mínimo del servidor y botón apagado; al corregir se quita', async () => {
    const rechazo = [{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2400, minimo: 2500, canal: 'DOMICILIO' as const }]
    render(<PedidosWorkspace clientes={[]} puedeModificarPrecios rechazoServidorMinimo={rechazo} onSubmit={vi.fn()} />)
    await tablaCargada()
    fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    escribirPrecio('2400')
    await waitFor(() => expect(avisoArriba()).toHaveTextContent('No se guardó: el servidor rechazó 1 precio'))
    expect(alertaLinea()).toHaveTextContent(/\$2[.,]500/)
    expect(boton()).toBeDisabled()
    expect(screen.queryByTestId('workspace-error')).not.toBeInTheDocument()

    escribirPrecio('2500')
    await waitFor(() => expect(avisoArriba()).not.toBeInTheDocument())
    expect(alertaLinea()).not.toBeInTheDocument()
  })

  it('sin rechazo, el mismo precio ($2.400, sobre el mínimo de la tabla) no se marca', async () => {
    render(<PedidosWorkspace clientes={[]} puedeModificarPrecios onSubmit={vi.fn()} />)
    await tablaCargada()
    fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    escribirPrecio('2400')
    await new Promise((r) => setTimeout(r, 50))
    expect(avisoArriba()).not.toBeInTheDocument()
    expect(alertaLinea()).not.toBeInTheDocument()
  })
})

const pantalla = readFileSync(join(process.cwd(), 'src/app/(app)/pedidos/pedidos-client/index.tsx'), 'utf-8')

describe('#1225 · la pantalla de pedidos conecta el rechazo al crear', () => {
  it('el hook de crear guarda el rechazo 422 PRECIO_BAJO_MINIMO de este formulario', () => {
    const inicio = pantalla.indexOf('onRechazoServidor:')
    expect(inicio).toBeGreaterThan(-1)
    const bloque = pantalla.slice(inicio, pantalla.indexOf('},', pantalla.indexOf('return true', inicio)))
    expect(bloque).toContain("if (statusCode !== 422 || code !== 'PRECIO_BAJO_MINIMO') return false")
    expect(bloque).toContain('leerViolacionesRechazo(')
    expect(bloque).toContain('setRechazoMinimoCreacion(')
  })

  it('los dos formularios de crear de la versión 2 y el clásico reciben el rechazo de su propio formulario', () => {
    const prop = 'rechazoServidorMinimo={rechazoMinimoCreacion?.modalKey === modalKey ? rechazoMinimoCreacion.violaciones : undefined}'
    for (const key of ['key={`ws-nd-${nuevaDemanda.pedidoOrigenId}-${modalKey}`}', 'key={`ws-${modalKey}`}', "key={`${pedidoInicial?.id || 'new'}-${modalKey}`}"]) {
      const inicio = pantalla.indexOf(key)
      expect(inicio, key).toBeGreaterThan(-1)
      const bloque = pantalla.slice(inicio, pantalla.indexOf('/>', inicio))
      expect(bloque, key).toContain(prop)
    }
  })
})
