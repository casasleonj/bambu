// @tests #447 Fase A — tarjeta de pedido del cierre V2: entrega derivada, decisión obligatoria, dinero.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { useState, type ComponentProps } from 'react'
import { PedidoCuadreV2 } from '../pedido-cuadre-v2'
import { entregaCompleta, cantidadesNuevasIniciales, comandoEntregaCierre, lineasEntrega } from '../cierre-logic'
import type { Pedido, CuadrePedido, PagoItem } from '../types'

vi.mock('@/components/pedido-cliente-display', () => ({
  PedidoClienteDisplay: ({ nombreCli }: { nombreCli: string }) => <span>{nombreCli}</span>,
}))

const pedido: Pedido = {
  id: 'p1', numero: 11, clienteId: 'c1', nombreCli: 'Carlos', apellidoCli: 'Gómez', cliente: { id: 'c1', nombre: 'Carlos', telefono: '300' },
  tipo: 'DOMICILIO',
  cPacaAguaPed: 10, cPacaHieloPed: 0, cBotellonFabPed: 0, cBotellonDomPed: 0, cBolsaAguaPed: 0, cBolsaHieloPed: 0,
  cPacaAguaEnt: 0, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0,
  precioPacaAgua: 2300, precioPacaHielo: 0, precioBotellonFab: 0, precioBotellonDom: 0, precioBolsaAgua: 0, precioBolsaHielo: 0,
  total: 23000, totalPagado: 3000, saldo: 20000,
}

type Extra = Partial<Pick<ComponentProps<typeof PedidoCuadreV2>, 'deudas' | 'recibidoEnRuta' | 'repartidor' | 'embarqueNumero' | 'onPedirMas' | 'productosAdicionales'>>

function Harness({ onCuadre, extra = {}, pedidoOverride = pedido }: { onCuadre?: (c: CuadrePedido) => void; extra?: Extra; pedidoOverride?: Pedido }) {
  const [c, setC] = useState<CuadrePedido>({
    pedidoId: 'p1', entregado: 'COMPLETO', productosEntregados: entregaCompleta(pedidoOverride),
    preciosReales: { pacaAgua: 2300, pacaHielo: 0, botellonFab: 0, botellonDom: 0, bolsaAgua: 0, bolsaHielo: 0 },
    pagado: 'PARCIAL', pagos: [],
  })
  // Actualizaciones funcionales, igual que el padre real (varias seguidas en un mismo evento).
  const set = (fn: (prev: CuadrePedido) => CuadrePedido) =>
    setC((prev) => {
      const next = fn(prev)
      onCuadre?.(next)
      return next
    })
  return (
    <PedidoCuadreV2
      pedido={pedidoOverride}
      cuadre={c}
      embarquesAbiertos={[]}
      onUpdateCuadre={(_, u) => set((p) => ({ ...p, ...u }))}
      onUpdateProductoEntregado={(_, f, v) => set((p) => ({ ...p, productosEntregados: { ...p.productosEntregados, [f]: v } }))}
      onAgregarPago={() => set((p) => ({ ...p, pagos: [...p.pagos, { metodo: 'EFECTIVO', monto: 0 } as PagoItem] }))}
      onEliminarPago={(_, i) => set((p) => ({ ...p, pagos: p.pagos.filter((_x, k) => k !== i) }))}
      onUpdatePago={(_, i, f, v) => set((p) => ({ ...p, pagos: p.pagos.map((x, k) => (k === i ? { ...x, [f]: v } : x)) }))}
      {...extra}
    />
  )
}

describe('PedidoCuadreV2', () => {
  it('arranca completo, sin decisión pendiente y con el dinero explicado', () => {
    render(<Harness />)
    expect(screen.getByTestId('estado-derivado')).toHaveTextContent('Entrega completa')
    // El borrador puede alcanzar el total, pero sigue siendo editable.
    expect(screen.queryByTestId('linea-entregada-PACA_AGUA')).toBeNull()
    expect(screen.getByLabelText('Entrega ahora Paca de agua')).toBeEnabled()
    expect(screen.queryByTestId('decision-pendiente')).toBeNull()
    expect(screen.getByTestId('queda-por-cobrar')).toHaveTextContent(/Saldo pendiente/)
  })

  it('15 de 15 ya entregados y pagados: estado y pago separado, sin input ni duplicar; adicional disponible', () => {
    const onPedirMas = vi.fn(), onCuadre = vi.fn()
    render(<Harness pedidoOverride={{ ...pedido, cPacaAguaPed:15, cPacaAguaEnt:15, total:34500, totalPagado:34500, saldo:0, estadoEntrega:'ENTREGADO', estadoPago:'PAGADO' }} onCuadre={onCuadre} extra={{onPedirMas,productosAdicionales:['PACA_AGUA']}}/>)
    expect(screen.getByTestId('linea-entregada-PACA_AGUA')).toHaveTextContent('Entregado 15 de 15')
    expect(screen.getByTestId('linea-entregada-PACA_AGUA')).toHaveTextContent('Sin unidades por registrar')
    expect(screen.queryByLabelText('Entrega ahora Paca de agua')).toBeNull()
    expect(screen.getByTestId('estado-derivado')).toHaveTextContent('Entrega completa')
    expect(screen.getByTestId('estado-pago-cuadre')).toHaveTextContent('Pago registrado')
    expect(onCuadre).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('cuadre-pedir-mas-PACA_AGUA'))
    expect(onPedirMas).toHaveBeenCalledWith('PACA_AGUA')
    expect(onCuadre).not.toHaveBeenCalled()
  })

  it('15 entregados de 16: conserva input de la unidad pendiente y el pago independiente', () => {
    render(<Harness pedidoOverride={{ ...pedido, cPacaAguaPed:16, cPacaAguaEnt:15, total:36800, totalPagado:36800, saldo:0, estadoEntrega:'PARCIAL', estadoPago:'PAGADO' }}/>)
    expect(screen.queryByTestId('linea-entregada-PACA_AGUA')).toBeNull()
    const input = screen.getByLabelText('Entrega ahora Paca de agua')
    expect(input).toBeEnabled()
    expect(input).toHaveAttribute('max','1')
    fireEvent.change(input,{target:{value:'0'}})
    expect(screen.getByTestId('estado-derivado')).toHaveTextContent('Entrega parcial')
    expect(screen.getByTestId('estado-pago-cuadre')).toHaveTextContent('Pago registrado')
  })

  it('sobreentrega histórica no se presenta como cantidad completa exacta', () => {
    render(<Harness pedidoOverride={{...pedido,cPacaAguaPed:15,cPacaAguaEnt:16,estadoEntrega:'ENTREGADO'}} />)
    expect(screen.queryByTestId('linea-entregada-PACA_AGUA')).toBeNull()
    expect(screen.getByTestId('estado-derivado')).toHaveTextContent('Entrega parcial')
  })

  it('la línea con precio completa no oculta regalo ni producto pendiente', () => {
    render(<Harness pedidoOverride={{...pedido,cPacaAguaPed:15,cPacaAguaEnt:15,cPacaHieloPed:1,items:[{producto:'PACA_AGUA',cantPedido:15,cantRegaloPedido:1,cantRegaloEntrega:0},{producto:'PACA_HIELO',cantPedido:1}]}} />)
    expect(screen.getByTestId('linea-entregada-PACA_AGUA')).toHaveTextContent('Entregado 15 de 15')
    expect(screen.getByTestId('regalo-registrado')).toHaveTextContent('0 pacas de agua entregadas de 1')
    expect(screen.getByLabelText('Entrega ahora Paca de hielo')).toBeEnabled()
    expect(screen.queryByTestId('linea-entregada-PACA_HIELO')).toBeNull()
    expect(screen.getByTestId('estado-derivado')).toHaveTextContent('Entrega parcial')
    expect(screen.getByRole('link',{name:'Abrir pedido'})).toBeVisible()
  })

  it('al bajar la cantidad el estado pasa a Parcial y exige decidir qué pasa con lo que falta', () => {
    render(<Harness />)
    fireEvent.change(screen.getByLabelText('Entrega ahora Paca de agua'), { target: { value: '5' } })
    expect(screen.getByTestId('estado-derivado')).toHaveTextContent('Entrega parcial')
    expect(screen.getByTestId('linea-falta')).toHaveTextContent('Faltan 5')
    const decision = screen.getByTestId('decision-pendiente')
    expect(within(decision).getByText('Elige una opción para continuar.')).toBeInTheDocument()
    expect(decision).toHaveTextContent('Pendiente de autorización en oficina')
    fireEvent.click(within(decision).getByLabelText(/Otra visita/))
    expect(within(screen.getByTestId('decision-pendiente')).queryByText('Elige una opción para continuar.')).toBeNull()
  })

  it('el campo no deja pasar del pendiente (el exceso es venta libre)', () => {
    render(<Harness />)
    fireEvent.change(screen.getByLabelText('Entrega ahora Paca de agua'), { target: { value: '15' } })
    expect(screen.getByLabelText('Entrega ahora Paca de agua')).toHaveValue(10)
    expect(screen.getByLabelText('Entrega ahora Paca de agua')).toHaveAttribute('max','10')
  })

  it('la fila conserva el tope original y abre adicional explícito sin mutar entrega', () => {
    const onPedirMas = vi.fn()
    render(<Harness extra={{onPedirMas,productosAdicionales:['PACA_AGUA']}} />)
    const input=screen.getByLabelText('Entrega ahora Paca de agua')
    fireEvent.change(input,{target:{value:'11'}})
    expect(input).toHaveValue(10)
    fireEvent.click(screen.getByRole('button',{name:'El cliente pidió más · Paca de agua'}))
    expect(onPedirMas).toHaveBeenCalledWith('PACA_AGUA')
    expect(input).toHaveValue(10)
  })

  it('BOTELLON legado Fab y Dom: una línea física, un CTA y la suma de ambas modalidades',()=>{
    const onPedirMas=vi.fn()
    const mixto={...pedido,cPacaAguaPed:0,cBotellonFabPed:2,cBotellonDomPed:3,precioBotellonFab:7000,precioBotellonDom:7000}
    const lineas=lineasEntrega(mixto,entregaCompleta(mixto))
    expect(lineas).toHaveLength(1)
    expect(lineas[0]).toMatchObject({codigo:'BOTELLON',pidio:5,ahora:5,key:'cBotellonFabEnt'})
    render(<Harness pedidoOverride={mixto} extra={{onPedirMas,productosAdicionales:['BOTELLON']}}/>)
    expect(screen.getAllByTestId('cuadre-pedir-mas-BOTELLON')).toHaveLength(1)
    fireEvent.click(screen.getByTestId('cuadre-pedir-mas-BOTELLON'))
    expect(onPedirMas).toHaveBeenCalledExactlyOnceWith('BOTELLON')
    expect(screen.getByLabelText('Entrega ahora Botellón')).toHaveValue(5)
  })
  it('regalo conserva el bloqueo original y permite otro producto legítimo', () => {
    const onPedirMas=vi.fn()
    const conRegalo={...pedido,cPacaHieloPed:2,items:[
      {producto:'PACA_AGUA',cantPedido:10,cantRegaloPedido:1,cantRegaloEntrega:0},
      {producto:'PACA_HIELO',cantPedido:2},
    ]}
    render(<Harness pedidoOverride={conRegalo} extra={{onPedirMas,productosAdicionales:['PACA_AGUA','PACA_HIELO']}}/>)
    expect(screen.getByLabelText('Entrega ahora Paca de agua')).toBeDisabled()
    expect(screen.queryByTestId('cuadre-pedir-mas-PACA_AGUA')).toBeNull()
    expect(screen.getByRole('link',{name:'Abrir pedido'})).toBeVisible()
    fireEvent.click(screen.getByTestId('cuadre-pedir-mas-PACA_HIELO'))
    expect(onPedirMas).toHaveBeenCalledWith('PACA_HIELO')
  })

  it('volver a la cantidad completa limpia la decisión', () => {
    const vistos: CuadrePedido[] = []
    render(<Harness onCuadre={(c) => vistos.push(c)} />)
    fireEvent.change(screen.getByLabelText('Entrega ahora Paca de agua'), { target: { value: '5' } })
    fireEvent.click(screen.getByLabelText(/Otra visita/))
    fireEvent.change(screen.getByLabelText('Entrega ahora Paca de agua'), { target: { value: '10' } })
    expect(vistos.at(-1)?.decisionPendiente).toBeUndefined()
    expect(screen.queryByTestId('decision-pendiente')).toBeNull()
  })

  it('selección explícita y monto editable cubren saldo; un cobro de más avisa', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', {name:/Efectivo/}))
    fireEvent.change(screen.getByLabelText('Monto cobrado'), { target: {value:'20000'} })
    expect(screen.getByLabelText('Monto cobrado')).toHaveValue(20000)
    expect(screen.getByTestId('queda-por-cobrar')).toHaveTextContent(/Saldo pendiente:.*0/)
    fireEvent.change(screen.getByLabelText('Monto cobrado'), { target: { value: '25000' } })
    expect(screen.getByTestId('cobro-excede')).toBeInTheDocument()
    expect(screen.getByTestId('estado-pago-cuadre')).toHaveTextContent('Revisar cobro')
    expect(screen.getByTestId('queda-por-cobrar')).not.toHaveClass('bg-green-100')
  })

  it('«No entregué nada» conserva anticipo registrado sin ofrecer cobro nuevo', () => {
    render(<Harness />)
    fireEvent.change(screen.getByLabelText('Entrega ahora Paca de agua'), { target:{value:'0'} })
    expect(screen.getByTestId('estado-derivado')).toHaveTextContent('Por entregar')
    expect(screen.getByTestId('panel-dinero')).toHaveTextContent('Pagos registrados antes')
    expect(screen.queryByRole('button',{name:/Efectivo/})).toBeNull()
  })


  it('no assumes delivery on opening a new close: zero new units, backend NO_ENTREGADO', () => {
    const cant = cantidadesNuevasIniciales()
    expect(comandoEntregaCierre(pedido,lineasEntrega(pedido,cant)).estado).toBe('NO_ENTREGADO')
    expect(Object.values(cant)).toEqual([0,0,0,0,0,0])
  })

  it('mixed explicit payment: no auto cash, amounts update, two methods and digital warning', () => {
    const vistos: CuadrePedido[] = []
    render(<Harness onCuadre={c=>vistos.push(c)} />)
    fireEvent.click(screen.getByRole('button',{name:/Efectivo/}))
    fireEvent.change(screen.getByLabelText('Monto cobrado'),{target:{value:'7500'}})
    fireEvent.blur(screen.getByLabelText('Monto cobrado'))
    fireEvent.click(screen.getByText('Detalle / pagos mixtos'))
    fireEvent.click(screen.getByRole('button',{name:/Nequi/}))
    fireEvent.change(screen.getByLabelText('Monto cobrado'),{target:{value:'12500'}})
    expect(vistos.at(-1)?.pagos).toEqual([{metodo:'EFECTIVO',monto:7500},{metodo:'NEQUI',monto:12500}])
    expect(screen.getByTestId('queda-por-cobrar')).toHaveTextContent(/Pago digital por verificar/)
    expect(screen.getByTestId('queda-por-cobrar')).not.toHaveTextContent('Pagado completo')
  })

  describe('#1224: otras deudas y lo recibido en la calle', () => {
    const deudas = {
      anteriores: [{ id: 'v1', numero: 1001, fecha: '2026-12-01T15:00:00.000Z', total: 10000, totalPagado: 0, saldo: 10000, factura: null }],
      posteriores: [],
    }
    const extra: Extra = { deudas, repartidor: 'Juan', embarqueNumero: 45 }

    it('muestra lo que debía de antes y reparte el cobro del más antiguo al de hoy, con quién lo recibió', () => {
      render(<Harness extra={extra} />)
      expect(screen.getByTestId('cuadre-debia-antes')).toHaveTextContent('Carlos Gómez debía de antes')
      expect(screen.queryByTestId('cobrar-saldo')).toBeNull()
      fireEvent.click(screen.getByRole('button',{name:/Efectivo/}))
      fireEvent.change(screen.getByLabelText('Monto cobrado'), { target: { value: '15000' } })
      expect(screen.getByTestId('cuadre-reparto-1001')).toHaveTextContent('Abono previsto')
      expect(screen.getByTestId('cuadre-reparto-1001')).toHaveTextContent(/saldo previsto.*0/)
      expect(screen.getByTestId('cuadre-reparto')).toHaveTextContent('Hoy')
      expect(screen.getByTestId('cuadre-recibido-por')).toHaveTextContent('Recibido por Juan · embarque #45')
      expect(screen.queryByTestId('cobro-excede')).toBeNull()
      expect(screen.getByTestId('queda-por-cobrar')).toHaveTextContent(/Saldo pendiente/)
    })

    it('lo que sobra queda a favor del cliente y no se marca como cobro de más', () => {
      render(<Harness extra={extra} />)
      fireEvent.click(screen.getByRole('button',{name:/Efectivo/}))
      fireEvent.change(screen.getByLabelText('Monto cobrado'), { target: { value: '35000' } })
      expect(screen.getByTestId('cuadre-sobrante')).toHaveTextContent(/Sobran.*5.000/)
      expect(screen.queryByTestId('cobro-excede')).toBeNull()
    })

    it('avisa lo que el repartidor ya recibió en la calle y lo suma al efectivo que debe entregar', () => {
      const recibidoEnRuta = { total: 12000, efectivo: 12000, alPedido: 2000, abonos: [{ pedidoId: 'v1', numero: 1001, monto: 10000 }], saldoFavor: 0 }
      render(<Harness extra={{ ...extra, recibidoEnRuta }} />)
      const aviso = screen.getByTestId('cuadre-recibido-ruta')
      expect(aviso).toHaveTextContent('Juan ya recibió')
      expect(aviso).toHaveTextContent('en la calle por esta entrega')
      expect(aviso).toHaveTextContent('Se abonaron a #1001')
      expect(screen.getByText('Cobro nuevo en el cierre')).toBeInTheDocument()
      expect(screen.getByText(/Efectivo que debe entregar Juan por este pedido/)).toHaveTextContent('12.000')
    })

    it('sin otras deudas, oculta «Cobrar el saldo» si la hoja ya registró dinero por este pedido (no se cobra dos veces)', () => {
      const sinDeudas: Extra = { deudas: { anteriores: [], posteriores: [] }, repartidor: 'Juan', embarqueNumero: 45 }
      const { unmount } = render(<Harness extra={sinDeudas} />)
      expect(screen.getByRole('button',{name:/Efectivo/})).toBeInTheDocument()
      expect(screen.queryByTestId('cobrar-saldo')).toBeNull()
      unmount()
      const recibidoEnRuta = { total: 12000, efectivo: 12000, alPedido: 0, abonos: [{ pedidoId: 'v1', numero: 1001, monto: 12000 }], saldoFavor: 0 }
      render(<Harness extra={{ ...sinDeudas, recibidoEnRuta }} />)
      expect(screen.getByTestId('cuadre-recibido-ruta')).toBeInTheDocument()
      expect(screen.queryByTestId('cobrar-saldo')).toBeNull()
    })
  })
})
