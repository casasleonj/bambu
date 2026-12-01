// @tests #1075 — si la tabla de precios no carga, el formulario lo dice y NO muestra importes de respaldo.
// Render real de PedidoFormUnified con `fetch` simulado por ruta (sin red ni base de datos).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { PedidoFormUnified } from '../index'
import { precargarTablaPrecios, reiniciarTablaPreciosEnMemoria } from '@/hooks/use-tabla-precios'

type ModoTabla = 'ok' | 'sin-permiso' | 'sin-red' | 'pendiente'

const TABLA = {
  PACA_AGUA: [
    { cantMin: 1, cantMax: 3, precio: 3000, precioMinimo: null, canal: 'DOMICILIO' },
    { cantMin: 4, cantMax: 9, precio: 2500, precioMinimo: null, canal: 'AMBOS' },
    { cantMin: 10, cantMax: null, precio: 2300, precioMinimo: null, canal: 'AMBOS' },
  ],
}
const respuesta = (cuerpo: unknown, ok = true) => ({ ok, status: ok ? 200 : 403, json: async () => cuerpo })

/** `modos` se consume en orden: cada llamada a la tabla usa el siguiente modo (el último se repite). */
function simularRed(modos: ModoTabla[]) {
  let llamadas = 0
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    if (url.startsWith('/api/precios/tabla')) {
      const modo = modos[Math.min(llamadas++, modos.length - 1)]
      if (modo === 'ok') return Promise.resolve(respuesta({ success: true, tabla: TABLA }))
      if (modo === 'sin-permiso') return Promise.resolve(respuesta({ success: false, error: { message: 'No tiene permisos' } }, false))
      if (modo === 'sin-red') return Promise.reject(new TypeError('Failed to fetch'))
      return new Promise(() => {})
    }
    if (url.startsWith('/api/precios/resolver')) {
      return modos[0] === 'ok'
        ? Promise.resolve(respuesta({ success: true, precios: { PACA_AGUA: { precio: 3000, origen: 'volumen' } } }))
        : Promise.resolve(respuesta({ success: false }, false))
    }
    if (url.startsWith('/api/productos/configs')) return Promise.resolve(respuesta({ success: true, productos: [] }))
    return Promise.resolve(respuesta({ success: true, data: [] }))
  }))
}

const montar = () => render(<PedidoFormUnified clientes={[]} contexto="DOMICILIO" onSubmit={vi.fn()} />)
const sumar = (n: number) => { for (let i = 0; i < n; i++) fireEvent.click(screen.getByTestId(/-inc-PACA_AGUA$/)) }
const ESPERA = { timeout: 4000 }
/** El formulario resuelve el precio con retardo (debounce + fetch): se espera a que termine antes de mirar el botón. */
const esperarBotonListo = () => waitFor(() => expect(screen.getByTestId('submit-pedido')).not.toHaveTextContent('Actualizando'), ESPERA)

beforeEach(() => { vi.useRealTimers(); reiniciarTablaPreciosEnMemoria() })
afterEach(() => { vi.unstubAllGlobals() })

describe('#1075 · formulario de pedido con la tabla de precios caída', () => {
  for (const modo of ['sin-permiso', 'sin-red'] as const) {
    it(`(${modo}) avisa, no muestra importes inventados y deja crear sin el total`, async () => {
      simularRed([modo])
      montar()
      expect(await screen.findByTestId('aviso-tabla-precios')).toHaveTextContent('No pudimos cargar los precios')
      sumar(3)
      await waitFor(() => expect(screen.getByTestId('resumen-total-al-guardar')).toHaveTextContent('Se calcula al guardar'), ESPERA)
      await esperarBotonListo()
      const pantalla = document.body.textContent ?? ''
      expect(pantalla).not.toMatch(/19\.500|6\.500|\$ ?9\.000/)
      expect(screen.getByTestId(/-sin-precio-PACA_AGUA$/)).toHaveTextContent('—')
      const crear = screen.getByTestId('submit-pedido')
      expect(crear).toHaveTextContent(/Crear Pedido/)
      expect(crear.textContent).not.toMatch(/\$/)
      expect(crear).not.toBeDisabled()
    })
  }

  it('sin productos el botón sigue deshabilitado (aunque no haya tabla)', async () => {
    simularRed(['sin-permiso'])
    montar()
    await screen.findByTestId('aviso-tabla-precios')
    expect(screen.getByTestId('submit-pedido')).toBeDisabled()
  })

  it('«Reintentar» vuelve a pedir la tabla; si carga, el aviso desaparece y se ve el precio real', async () => {
    simularRed(['sin-permiso', 'ok'])
    montar()
    await screen.findByTestId('aviso-tabla-precios')
    fireEvent.click(screen.getByTestId('aviso-tabla-precios-reintentar'))
    await waitFor(() => expect(screen.queryByTestId('aviso-tabla-precios')).toBeNull())
    sumar(3)
    await waitFor(() => expect(screen.getByTestId('submit-pedido')).toHaveTextContent(/\$9[.,]000/), ESPERA)
    expect(screen.queryByTestId('resumen-total-al-guardar')).toBeNull()
  })

  it('«Reintentar» sin éxito dice «Sigue sin cargar» y se puede seguir', async () => {
    simularRed(['sin-permiso'])
    montar()
    await screen.findByTestId('aviso-tabla-precios')
    fireEvent.click(screen.getByTestId('aviso-tabla-precios-reintentar'))
    await waitFor(() => expect(screen.getByTestId('aviso-tabla-precios')).toHaveTextContent('Sigue sin cargar'))
    sumar(2)
    await esperarBotonListo()
    expect(screen.getByTestId('submit-pedido')).not.toBeDisabled()
  })
})

describe('#1075 · estados que NO cambian', () => {
  it('con la tabla cargada no hay aviso y el total sale de la tabla (3 pacas a domicilio = $9.000)', async () => {
    simularRed(['ok'])
    montar()
    await waitFor(() => expect(screen.queryByTestId('aviso-tabla-precios')).toBeNull())
    sumar(3)
    await waitFor(() => expect(screen.getByTestId('submit-pedido')).toHaveTextContent(/\$9[.,]000/), ESPERA)
    expect(screen.queryByTestId('aviso-tabla-precios')).toBeNull()
    expect(screen.queryByTestId('resumen-total-al-guardar')).toBeNull()
  })

  it('con la tabla precargada al entrar a Pedidos, el formulario abre con los precios listos: nunca muestra «Cargando precios…»', async () => {
    simularRed(['ok'])
    await precargarTablaPrecios()
    montar()
    sumar(3)
    expect(screen.getByTestId('submit-pedido')).not.toHaveTextContent('Cargando precios')
    expect(screen.queryByTestId('aviso-tabla-precios')).toBeNull()
    expect(screen.queryByTestId('marcador-precio')).toBeNull()
    await waitFor(() => expect(screen.getByTestId('submit-pedido')).toHaveTextContent(/\$9[.,]000/), ESPERA)
  })

  it('mientras carga la tabla, el botón espera: «Cargando precios…» y deshabilitado, sin aviso', async () => {
    simularRed(['pendiente'])
    montar()
    await waitFor(() => expect(screen.getByTestId('submit-pedido')).toHaveTextContent('Cargando precios…'))
    expect(screen.getByTestId('submit-pedido')).toBeDisabled()
    expect(screen.queryByTestId('aviso-tabla-precios')).toBeNull()
  })
})
