// @tests Fase 3c del rediseño de Pedidos (docs/pedidos/00-plan-frontend-rediseno-integral.md):
// tercera y última extracción planeada del monolito pedido-form-unified/index.tsx
// hacia un componente ALS (PedidoItemEditor, §5). Es la pieza de mayor
// riesgo del conjunto (cada cambio de cantidad dispara el debounce+fetch de
// `resolverPrecios` en el padre) — por eso, igual que PedidoContextPanel
// (3b), se mantiene "lift state up": este componente recibe items YA
// resueltos + callbacks, cero fetch/timers propios. Estos tests verifican
// que el editor renderiza los valores recibidos y delega cada acción al
// callback correcto — nunca que gestiona debounce o resuelve precios (no
// lo hace, por diseño).

import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { PedidoItemEditor, type PedidoItemEditorItem } from '../pedido-item-editor'

function makeItem(overrides: Partial<PedidoItemEditorItem> = {}): PedidoItemEditorItem {
  return {
    prodId: 'pacaAgua',
    cantidad: 0,
    precio: 10000,
    precioBase: 10000,
    precioManual: undefined,
    precioOrigen: 'base',
    tiers: [],
    precioBajoConfirmado: false,
    ...overrides,
  }
}

function baseProps(items: PedidoItemEditorItem[] = [makeItem()]) {
  return {
    items,
    preciosLoading: false,
    onIncrement: vi.fn(),
    onDecrement: vi.fn(),
    onCantidadChange: vi.fn(),
    onPrecioManualChange: vi.fn(),
    onConfirmarPrecioBajo: vi.fn(),
    puedeModificarPrecios: true,
  }
}

describe('PedidoItemEditor', () => {
  it('#795: el control del administrador es progresivo y distingue unidades con precio y gratuitas', () => {
    const onCantidadRegaloChange = vi.fn()
    render(<PedidoItemEditor {...baseProps([makeItem({ cantidad: 60, precio: 2300, precioBase: 2300, cantidadRegalo: 3 })])}
      puedeAutorizarRegalos onCantidadRegaloChange={onCantidadRegaloChange} />)
    expect(screen.getByTestId('item-regalo-resumen-PACA_AGUA')).toHaveTextContent('60 con precio + 3 de regalo = 63 para entregar')
    const input = screen.getByTestId('item-regalo-PACA_AGUA')
    expect(input.closest('details')).not.toHaveAttribute('open')
    fireEvent.change(input, { target: { value: '2' } })
    expect(onCantidadRegaloChange).toHaveBeenCalledWith('pacaAgua', '2')
    fireEvent.click(screen.getByRole('button', { name: 'Quitar regalo', hidden: true }))
    expect(onCantidadRegaloChange).toHaveBeenCalledWith('pacaAgua', '0')
  })
  it('#795: quien no autoriza puede ver un regalo existente, sin control de ampliación', () => {
    render(<PedidoItemEditor {...baseProps([makeItem({ cantidad: 60, cantidadRegalo: 3 })])} onCantidadRegaloChange={vi.fn()} />)
    expect(screen.getByTestId('item-regalo-resumen-PACA_AGUA')).toBeInTheDocument()
    expect(screen.queryByTestId('item-regalo-PACA_AGUA')).not.toBeInTheDocument()
  })
  it('renderiza un producto por cada item recibido', () => {
    render(<PedidoItemEditor {...baseProps([makeItem({ prodId: 'pacaAgua' }), makeItem({ prodId: 'pacaHielo' })])} />)
    expect(screen.getByText('Paca de Agua (40u 300ml)')).toBeInTheDocument()
    expect(screen.getByText('Paca de Hielo (20u 600ml)')).toBeInTheDocument()
  })

  it('llama a onIncrement/onDecrement con el prodId correcto (nunca muta cantidad por sí mismo)', () => {
    const props = baseProps([makeItem({ prodId: 'pacaAgua', cantidad: 2 })])
    render(<PedidoItemEditor {...props} />)
    const buttons = screen.getAllByRole('button')
    // decrement es el primer botón, increment el segundo, dentro de la
    // fila de cantidad (no hay más botones para este item sin precio manual).
    fireEvent.click(buttons[0])
    expect(props.onDecrement).toHaveBeenCalledWith('pacaAgua')
    fireEvent.click(buttons[1])
    expect(props.onIncrement).toHaveBeenCalledWith('pacaAgua')
  })

  it('el botón de decrementar se deshabilita en cantidad 0', () => {
    render(<PedidoItemEditor {...baseProps([makeItem({ cantidad: 0 })])} />)
    const decrementBtn = screen.getAllByRole('button')[0]
    expect(decrementBtn).toBeDisabled()
  })

  it('muestra precio tachado + precio manual cuando hay override, y el badge "Especial" cuando el origen es cliente', () => {
    render(
      <PedidoItemEditor
        {...baseProps([
          makeItem({ cantidad: 1, precio: 8000, precioBase: 10000, precioManual: 8000, precioOrigen: 'cliente' }),
        ])}
      />,
    )
    expect(screen.getByText('$10.000')).toBeInTheDocument() // tachado (base)
    expect(screen.getByText('$8.000')).toBeInTheDocument() // precio unitario
    expect(screen.getByText('$8.000,00')).toBeInTheDocument() // importe monetario
    expect(screen.getByText('Especial')).toBeInTheDocument()
  })

  it('input de cantidad invoca onCantidadChange con el prodId y el valor tecleado', () => {
    const props = baseProps([makeItem({ prodId: 'pacaAgua', cantidad: 1 })])
    render(<PedidoItemEditor {...props} />)
    const cantidadInput = screen.getByDisplayValue('1')
    fireEvent.change(cantidadInput, { target: { value: '5' } })
    expect(props.onCantidadChange).toHaveBeenCalledWith('pacaAgua', '5')
  })

  it('warning de precio bajo (>50% de descuento) solo aparece sin confirmar, y "Confirmar" invoca onConfirmarPrecioBajo con el código canónico', () => {
    const props = baseProps([
      makeItem({ cantidad: 1, precioBase: 10000, precioManual: 4000, precioBajoConfirmado: false }),
    ])
    render(<PedidoItemEditor {...props} />)
    expect(screen.getByText(/% bajo/)).toBeInTheDocument()
    fireEvent.click(screen.getByText('Confirmar'))
    expect(props.onConfirmarPrecioBajo).toHaveBeenCalledWith('PACA_AGUA')
  })

  it('el warning de precio bajo desaparece cuando ya está confirmado', () => {
    render(
      <PedidoItemEditor
        {...baseProps([makeItem({ cantidad: 1, precioBase: 10000, precioManual: 4000, precioBajoConfirmado: true })])}
      />,
    )
    expect(screen.queryByText(/% bajo/)).not.toBeInTheDocument()
  })

  it('muestra los tiers de volumen solo cuando cantidad > 0 y hay tiers', () => {
    const tiers = [{ cantMin: 1, cantMax: 4, precio: 10000 }, { cantMin: 5, cantMax: null, precio: 9000 }]
    const { rerender } = render(<PedidoItemEditor {...baseProps([makeItem({ cantidad: 0, tiers })])} />)
    expect(screen.queryByText('1-4: $10,000')).not.toBeInTheDocument()

    rerender(<PedidoItemEditor {...baseProps([makeItem({ cantidad: 2, tiers })])} />)
    expect(screen.getByText('1-4: $10,000')).toBeInTheDocument()
    expect(screen.getByText('5+: $9,000')).toBeInTheDocument()
  })

  it('muestra el spinner de carga junto al precio cuando preciosLoading=true', () => {
    const { container } = render(
      <PedidoItemEditor {...baseProps()} preciosLoading={true} />,
    )
    expect(container.querySelector('.animate-spin')).toBeInTheDocument()
  })

  it('#795 permite escribir el precio preciso y muestra el importe después de multiplicar', () => {
    const props = baseProps([makeItem({cantidad:63,precio:2190.47619,precioManual:2190.47619})])
    render(<PedidoItemEditor {...props} />)
    const precio = screen.getByRole('spinbutton',{name:/Precio unitario de Paca de Agua/})
    expect(precio).toHaveValue(2190.47619)
    expect(precio).toBeValid()
    expect(screen.getByText('$2.190,47619')).toBeInTheDocument()
    expect(screen.getByText('$138.000,00')).toBeInTheDocument()
    fireEvent.change(precio,{target:{value:'2190.476191'}})
    expect(props.onPrecioManualChange).toHaveBeenCalledWith('PACA_AGUA',2190.476191)
  })

  it('#795 una entrada con precisión excesiva no rompe el editor ni presenta deuda cero', () => {
    render(<PedidoItemEditor {...baseProps([makeItem({cantidad:63,precio:2190.4761904,precioManual:2190.4761904})])} />)
    expect(screen.getByRole('spinbutton',{name:/Precio unitario de Paca de Agua/})).toBeInvalid()
    expect(screen.getByText('—')).toBeInTheDocument()
  })
})

// #1057 (F3 de #1060): el precio a mano solo lo ve quien tiene el permiso
describe('PedidoItemEditor · permiso para modificar precios', () => {
  it('sin el permiso no hay campo de precio: se ve «Precio de la tabla»', () => {
    render(<PedidoItemEditor {...baseProps([makeItem({ cantidad: 3 })])} puedeModificarPrecios={false} />)
    expect(screen.queryByTestId('item-precio-PACA_AGUA')).toBeNull()
    expect(screen.getByTestId('item-precio-tabla-PACA_AGUA')).toHaveTextContent('Precio de la tabla')
  })

  it('con el permiso se ve el campo y escribir delega al callback', () => {
    const props = baseProps([makeItem({ cantidad: 3 })])
    render(<PedidoItemEditor {...props} puedeModificarPrecios />)
    fireEvent.change(screen.getByTestId('item-precio-PACA_AGUA'), { target: { value: '2000' } })
    expect(props.onPrecioManualChange).toHaveBeenCalledWith('PACA_AGUA', 2000)
  })

  it('por defecto (sin indicar nada) el campo está oculto', () => {
    const { puedeModificarPrecios: _omitido, ...props } = baseProps([makeItem({ cantidad: 3 })])
    void _omitido
    render(<PedidoItemEditor {...props} />)
    expect(screen.queryByTestId('item-precio-PACA_AGUA')).toBeNull()
  })

  it('un pedido que ya tiene precio a mano lo muestra y avisa que solo lo cambia quien tiene el permiso', () => {
    render(<PedidoItemEditor {...baseProps([makeItem({ cantidad: 3, precio: 2000, precioManual: 2000, precioOrigen: 'manual' })])} puedeModificarPrecios={false} />)
    expect(screen.getByTestId('item-precio-tabla-PACA_AGUA')).toHaveTextContent('solo lo cambia quien tiene el permiso')
  })
})

describe('PedidoItemEditor · sin precio (#1075)', () => {
  it('precio null: muestra «—», no «$0», y el campo de precio no sugiere un valor', () => {
    const props = baseProps([makeItem({ cantidad: 2, precio: null, precioBase: 0 })])
    render(<PedidoItemEditor {...props} puedeModificarPrecios />)
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(2)
    expect(document.body.textContent).not.toMatch(/\$\s?0(?![.,\d])/)
    const campo = screen.getByTestId('item-precio-PACA_AGUA') as HTMLInputElement
    expect(campo.placeholder).toBe('')
  })
})

describe('PedidoItemEditor · etiqueta del precio de la tabla (#1057)', () => {
  const conTiers = (cantidad: number) => baseProps([makeItem({
    cantidad,
    tiers: [
      { cantMin: 1, cantMax: 3, precio: 2800 },
      { cantMin: 4, cantMax: 9, precio: 2500 },
      { cantMin: 10, cantMax: null, precio: 2300 },
    ],
  })])

  it('sin permiso y con canal: dice el canal y el rango vigente', () => {
    render(<PedidoItemEditor {...conTiers(5)} puedeModificarPrecios={false} canal="PUNTO" />)
    expect(screen.getByTestId('item-precio-tabla-PACA_AGUA')).toHaveTextContent('Precio de la tabla (Punto, 4–9 u.)')
  })

  it('rango abierto: «10+ u.» y canal Domicilio', () => {
    render(<PedidoItemEditor {...conTiers(12)} puedeModificarPrecios={false} canal="DOMICILIO" />)
    expect(screen.getByTestId('item-precio-tabla-PACA_AGUA')).toHaveTextContent('Precio de la tabla (Domicilio, 10+ u.)')
  })

  it('sin canal (formulario antiguo) queda «Precio de la tabla»', () => {
    render(<PedidoItemEditor {...conTiers(5)} puedeModificarPrecios={false} />)
    expect(screen.getByTestId('item-precio-tabla-PACA_AGUA')).toHaveTextContent(/^Precio de la tabla$/)
  })
})

describe('PedidoItemEditor · #1205 notas de precio mínimo', () => {
  it('muestra la nota gris de una línea vieja y la azul del admin autorizado', () => {
    const { rerender } = render(<PedidoItemEditor {...baseProps([makeItem({ cantidad: 2 })])}
      notasPrecioMinimo={{ pacaAgua: { tono: 'historica', texto: 'Precio guardado antes del mínimo ($2.300). Se mantiene mientras no cambies esta línea.' } }} />)
    const nota = screen.getByTestId('item-nota-minimo-PACA_AGUA')
    expect(nota).toHaveTextContent('Precio guardado antes del mínimo ($2.300)')
    expect(nota.className).toContain('bg-gray-100')
    rerender(<PedidoItemEditor {...baseProps([makeItem({ cantidad: 2 })])}
      notasPrecioMinimo={{ pacaAgua: { tono: 'autorizada', texto: 'Precio bajo el mínimo autorizado por ti. Queda registrado con tu nombre.' } }} />)
    expect(screen.getByTestId('item-nota-minimo-PACA_AGUA').className).toContain('bg-blue-50')
  })

  it('si la línea tiene alerta roja, la nota no se muestra', () => {
    render(<PedidoItemEditor {...baseProps([makeItem({ cantidad: 2 })])}
      alertasPrecioMinimo={{ pacaAgua: 'Mínimo para domicilio: $2.300 por unidad. Sube el precio para guardar.' }}
      notasPrecioMinimo={{ pacaAgua: { tono: 'historica', texto: 'x' } }} />)
    expect(screen.getByTestId('item-alerta-minimo-PACA_AGUA')).toBeInTheDocument()
    expect(screen.queryByTestId('item-nota-minimo-PACA_AGUA')).not.toBeInTheDocument()
  })
})
