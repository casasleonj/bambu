import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import ProductosClient from '../index'
import type { Producto, PrecioVolumen } from '../types'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const t = (id: string, canal: PrecioVolumen['canal'], cantMin: number, cantMax: number | null, precio: number, activo = true): PrecioVolumen => ({
  id, productoId: 'p1', canal, cantMin, cantMax, precio, precioMinimo: null, activo,
})

const producto = (extra: Partial<Producto> = {}): Producto => ({
  id: 'p1', codigo: 'PACA_AGUA', nombre: 'Paca de agua', descripcion: null, unidad: 'paca', contenido: null,
  aplicaDomicilio: true, sobreCostoDomicilio: 0, precioBase: 2800,
  precios: [t('a', 'PUNTO', 1, 3, 2800), t('b', 'DOMICILIO', 1, 3, 3000), t('c', 'AMBOS', 4, 9, 2500), t('d', 'AMBOS', 10, null, 2300)],
  preciosInactivos: [],
  ...extra,
})

beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) }))) })
afterEach(() => vi.unstubAllGlobals())

describe('#1060 F2 · desactivar y reactivar rangos', () => {
  it('con cobertura completa en ambos canales se muestra el aviso verde', () => {
    render(<ProductosClient productos={[producto()]} isAdmin />)
    expect(screen.getByTestId('cobertura-ok-p1')).toHaveTextContent('Cobertura completa')
  })

  it('«Desactivar» pide confirmación, quita el rango de la tabla y lo pasa a «Inactivos»', async () => {
    render(<ProductosClient productos={[producto()]} isAdmin />)
    fireEvent.click(screen.getByTestId('tier-delete-b'))
    expect(await screen.findByText(/No se borra: podrás reactivarlo desde «Inactivos»/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
    await waitFor(() => expect(screen.queryByTestId('tier-delete-b')).toBeNull())
    expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/precios/b', { method: 'DELETE' })
    const inactivos = screen.getByTestId('inactivos-p1')
    expect(within(inactivos).getByTestId('inactivo-b')).toHaveTextContent('Domicilio')
  })

  it('«Reactivar» llama a restore y devuelve el rango a la tabla', async () => {
    const p = producto({ precios: producto().precios.filter((x) => x.id !== 'b'), preciosInactivos: [t('b', 'DOMICILIO', 1, 3, 3000, false)] })
    render(<ProductosClient productos={[p]} isAdmin />)
    fireEvent.click(screen.getByTestId('tier-reactivar-b'))
    await waitFor(() => expect(screen.getByTestId('tier-delete-b')).toBeInTheDocument())
    expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/precios/b/restore', { method: 'PATCH' })
    expect(screen.queryByTestId('inactivos-p1')).toBeNull()
  })

  it('si el servidor rechaza reactivar (cruce), el rango sigue en «Inactivos»', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({ error: { message: 'No se puede reactivar: se cruza con el rango activo' } }) })))
    const p = producto({ preciosInactivos: [t('x', 'PUNTO', 2, 5, 2700, false)] })
    render(<ProductosClient productos={[p]} isAdmin />)
    fireEvent.click(screen.getByTestId('tier-reactivar-x'))
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled())
    expect(screen.getByTestId('inactivo-x')).toBeInTheDocument()
  })

  it('sin ser administrador no aparece el botón «Reactivar»', () => {
    const p = producto({ preciosInactivos: [t('x', 'PUNTO', 2, 5, 2700, false)] })
    render(<ProductosClient productos={[p]} isAdmin={false} />)
    expect(screen.getByTestId('inactivo-x')).toBeInTheDocument()
    expect(screen.queryByTestId('tier-reactivar-x')).toBeNull()
  })

  it('al agregar un rango se ve la vista previa «Antes de guardar» con el canal elegido', () => {
    render(<ProductosClient productos={[producto()]} isAdmin />)
    fireEvent.click(screen.getByTestId('add-range-btn-p1'))
    fireEvent.change(screen.getByTestId('modal-cant-min'), { target: { value: '11' } })
    fireEvent.change(screen.getByTestId('modal-precio'), { target: { value: '2200' } })
    expect(screen.getByTestId('modal-previa')).toHaveTextContent(/Antes de guardar.*11\+.*en Punto y en Domicilio/)
    fireEvent.change(screen.getByLabelText('Aplica a'), { target: { value: 'DOMICILIO' } })
    expect(screen.getByTestId('modal-previa')).toHaveTextContent('en Domicilio')
  })
})
