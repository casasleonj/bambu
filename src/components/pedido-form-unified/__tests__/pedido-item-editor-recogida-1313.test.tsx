// @tests QA de #1313 (c888692b): al editar, marcar o quitar la recogida no es «cambiar la cantidad»,
// y con precio con recogida los tramos de la tabla no se muestran como si rigieran.
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { PedidoItemEditor, type PedidoItemEditorItem } from '../pedido-item-editor'

const tiers = [{ cantMin: 1, cantMax: null, precio: 8500 }]
const item = (o: Partial<PedidoItemEditorItem> = {}): PedidoItemEditorItem => ({
  prodId: 'botellon', cantidad: 1, precio: 10000, precioBase: 7500, precioManual: undefined,
  precioOrigen: 'recogida', tiers, precioBajoConfirmado: false, ...o,
})
const props = (items: PedidoItemEditorItem[]) => ({
  items, preciosLoading: false, onIncrement: vi.fn(), onDecrement: vi.fn(), onCantidadChange: vi.fn(),
  onPrecioManualChange: vi.fn(), onConfirmarPrecioBajo: vi.fn(), puedeModificarPrecios: false, canal: 'DOMICILIO' as const,
})

describe('PedidoItemEditor y la recogida del botellón (QA #1313)', () => {
  it('marcar la recogida al editar dice que cambió la recogida, no la cantidad', () => {
    render(<PedidoItemEditor {...props([item({ precioAntes: 8500, motivoCambio: 'recogida' })])} />)
    const texto = document.body.textContent ?? ''
    expect(texto).toContain('Cambiaste la recogida')
    expect(texto).not.toContain('Cambiaste la cantidad')
    expect(texto).toContain('Antes $8.500')
  })

  it('con otra cantidad sigue diciendo que cambió la cantidad', () => {
    render(<PedidoItemEditor {...props([item({ cantidad: 2, precio: 8500, precioOrigen: 'volumen', precioAntes: 8000 })])} />)
    expect(document.body.textContent).toContain('Cambiaste la cantidad')
  })

  it('con precio con recogida no muestra los tramos de la tabla («1+: $8.500»)', () => {
    render(<PedidoItemEditor {...props([item()])} />)
    expect(screen.queryByText(/1\+: \$8[.,]500/)).toBeNull()
  })

  it('sin recogida los tramos se siguen mostrando', () => {
    render(<PedidoItemEditor {...props([item({ precio: 8500, precioOrigen: 'volumen' })])} />)
    expect(screen.getByText(/1\+: \$8[.,]500/)).toBeTruthy()
  })
})
