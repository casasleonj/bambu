// @tests #1075 — el editor de ítems y el resumen no muestran cifras cuando no hay un precio verificable.
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { PedidoItemEditor, type PedidoItemEditorItem } from '../pedido-item-editor'
import { PedidoPricingSummary } from '../pedido-pricing-summary'
import { AvisoTablaPrecios } from '@/components/aviso-tabla-precios'

function item(over: Partial<PedidoItemEditorItem> = {}): PedidoItemEditorItem {
  return { prodId: 'pacaAgua', cantidad: 3, precio: 0, precioBase: 0, precioDisponible: false, tiers: [], precioBajoConfirmado: false, ...over }
}
const props = (items: PedidoItemEditorItem[], puedeModificarPrecios = false) => ({
  items,
  preciosLoading: false,
  onIncrement: vi.fn(),
  onDecrement: vi.fn(),
  onCantidadChange: vi.fn(),
  onPrecioManualChange: vi.fn(),
  onConfirmarPrecioBajo: vi.fn(),
  puedeModificarPrecios,
})

describe('PedidoItemEditor sin precio verificable (#1075)', () => {
  it('muestra «—» en el precio y en el importe de la línea, y «Precio al guardar»', () => {
    render(<PedidoItemEditor {...props([item()])} />)
    const texto = document.body.textContent ?? ''
    expect(texto).not.toMatch(/\$ ?0/)
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('Precio al guardar')).toBeInTheDocument()
  })

  it('mientras la tabla carga muestra un marcador discreto, no «—» ni «$0»', () => {
    render(<PedidoItemEditor {...props([item({ cargandoPrecio: true })])} />)
    expect(screen.getAllByTestId('marcador-precio').length).toBeGreaterThanOrEqual(1)
    expect(screen.queryByText('—')).toBeNull()
    expect(document.body.textContent).not.toMatch(/\$ ?0/)
    expect(screen.getByText('Cargando precio…')).toBeInTheDocument()
  })

  it('con precio disponible (por defecto) todo se ve como siempre', () => {
    render(<PedidoItemEditor {...props([item({ precio: 3000, precioBase: 3000, precioDisponible: undefined })])} />)
    expect(screen.queryByText('—')).toBeNull()
    expect(screen.getByText('Precio de la tabla')).toBeInTheDocument()
  })

  it('si la persona con permiso escribe un precio a mano, ese precio sí se muestra', () => {
    render(<PedidoItemEditor {...props([item({ precio: 2000, precioManual: 2000 })], true)} />)
    expect(document.body.textContent).toMatch(/2\.000/)
  })
})

describe('PedidoPricingSummary con total desconocido (#1075)', () => {
  it('muestra «Se calcula al guardar» en lugar del total y oculta el saldo', () => {
    render(
      <PedidoPricingSummary
        lineas={[{ prodId: 'pacaAgua', cantidad: 3, precio: 0 }]}
        total={0}
        totalPagado={0}
        saldoPendiente={5000}
        totalDesconocido
      />,
    )
    expect(screen.getByTestId('resumen-total-al-guardar')).toHaveTextContent('Se calcula al guardar')
    expect(screen.queryByText(/Saldo/)).toBeNull()
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(1)
  })

  it('sin la marca, el resumen es el de siempre', () => {
    render(<PedidoPricingSummary lineas={[]} total={9000} totalPagado={0} saldoPendiente={0} />)
    expect(screen.getByText('$9.000,00')).toBeInTheDocument()
    expect(screen.queryByTestId('resumen-total-al-guardar')).toBeNull()
  })
})

describe('AvisoTablaPrecios', () => {
  it('dice qué pasó y ofrece reintentar', () => {
    const onReintentar = vi.fn()
    render(<AvisoTablaPrecios onReintentar={onReintentar} />)
    expect(screen.getByTestId('aviso-tabla-precios')).toHaveTextContent('No pudimos cargar los precios. El total se calcula al guardar.')
    screen.getByTestId('aviso-tabla-precios-reintentar').click()
    expect(onReintentar).toHaveBeenCalledTimes(1)
  })

  it('tras un reintento fallido dice «Sigue sin cargar»; durante el reintento el botón espera', () => {
    const { rerender } = render(<AvisoTablaPrecios onReintentar={vi.fn()} sigueSinCargar />)
    expect(screen.getByTestId('aviso-tabla-precios')).toHaveTextContent('Sigue sin cargar')
    rerender(<AvisoTablaPrecios onReintentar={vi.fn()} reintentando />)
    expect(screen.getByTestId('aviso-tabla-precios-reintentar')).toBeDisabled()
  })
})
