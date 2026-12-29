// @tests #1332 — una cantidad nueva no es la obligación total. Solo presentación, nunca efectos contables.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { PedidoCuadre } from '../pedido-cuadre'
import { PedidoCuadreV2 } from '../pedido-cuadre-v2'
import { CobroPedidoEditor } from '../cobro-pedido-editor'
import type { CuadrePedido, Pedido } from '../types'

vi.mock('@/hooks/use-productos-domicilio', () => ({ useProductosDomicilio: () => ({ productos: ['PACA_AGUA','PACA_HIELO','BOTELLON','BOLSA_AGUA','BOLSA_HIELO'].map(codigo => ({codigo})), loading: false }) }))

const CERO = { cPacaAguaEnt: 0, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 }
const PRECIOS = { pacaAgua: 2500, pacaHielo: 3000, botellonFab: 5000, botellonDom: 6000, bolsaAgua: 500, bolsaHielo: 600 }
const PEDIDO: Pedido = {
  id:'p1',numero:1,clienteId:'c1',nombreCli:'Cliente QA',cliente:{id:'c1',nombre:'Cliente QA',telefono:'300'},tipo:'DOMICILIO',
  cPacaAguaPed:5,cPacaHieloPed:0,cBotellonFabPed:0,cBotellonDomPed:0,cBolsaAguaPed:0,cBolsaHieloPed:0,
  ...CERO,precioPacaAgua:2500,precioPacaHielo:3000,precioBotellonFab:5000,precioBotellonDom:6000,precioBolsaAgua:500,precioBolsaHielo:600,total:12500,totalPagado:0,saldo:12500,
}
const CUADRE: CuadrePedido = {pedidoId:'p1',entregado:'COMPLETO',productosEntregados:CERO,preciosReales:PRECIOS,pagado:'NO_PAGADO',pagos:[]}
function props(pedido: Partial<Pedido>, cuadre: Partial<CuadrePedido>) {
 return {pedido:{...PEDIDO,...pedido},cuadre:{...CUADRE,...cuadre},embarquesAbiertos:[],onUpdateCuadre:vi.fn(),onUpdateProductoEntregado:vi.fn(),onUpdatePrecioReal:vi.fn(),onAgregarPago:vi.fn(),onEliminarPago:vi.fn(),onUpdatePago:vi.fn()}
}
function v1(pedido: Partial<Pedido>, cuadre: Partial<CuadrePedido>, isAdmin=false) { return render(<PedidoCuadre {...props(pedido,cuadre)} isAdmin={isAdmin}/>) }
const alerta = () => screen.queryByText(/difiere \d+%/i)

describe('#1332 advertencia de precio compara cantidades homogéneas', () => {
 it.each([false,true])('entregado 5/5, pago registrado, delta cero (admin=%s): no alerta', (admin) => {
   v1({cPacaAguaEnt:5,totalPagado:12500,saldo:0},{},admin)
   expect(alerta()).not.toBeInTheDocument()
 })
 it('3 previas y 1 nueva de 5: el faltante no es reducción de precio', () => {
   v1({cPacaAguaEnt:3},{entregado:'PARCIAL',productosEntregados:{...CERO,cPacaAguaEnt:1}})
   expect(alerta()).not.toBeInTheDocument()
 })
 it('sin previas, 2 de 5: entrega parcial no es una rebaja', () => {
   v1({},{entregado:'PARCIAL',productosEntregados:{...CERO,cPacaAguaEnt:2}})
   expect(alerta()).not.toBeInTheDocument()
 })
 it('total de obligación ajustado legítimamente no prueba diferencia de precio', () => {
   v1({total:9000,saldo:9000},{productosEntregados:{...CERO,cPacaAguaEnt:5}})
   expect(alerta()).not.toBeInTheDocument()
 })
 it('multicomponente: 2 aguas ya entregadas, nuevo 1 hielo, cantidades restantes no rebajan precio', () => {
   v1({cPacaAguaPed:2,cPacaAguaEnt:2,cPacaHieloPed:2,total:11000},{entregado:'PARCIAL',productosEntregados:{...CERO,cPacaHieloEnt:1}})
   expect(alerta()).not.toBeInTheDocument()
 })
 it('precio real que difiere >5% con las mismas unidades todavía avisa', () => {
   v1({},{productosEntregados:{...CERO,cPacaAguaEnt:5},preciosReales:{...PRECIOS,pacaAgua:2000}})
   expect(alerta()).toBeInTheDocument()
 })
})

describe('#1332 V2 no confunde saldo reportado con dinero confirmado', () => {
 it('saldo cero con Nequi nuevo no dice Pagado completo', () => {
   render(<PedidoCuadreV2 {...props({}, {productosEntregados:{...CERO,cPacaAguaEnt:5},pagos:[{metodo:'EFECTIVO',monto:7500},{metodo:'NEQUI',monto:5000}]})}/> )
   expect(screen.getByTestId('queda-por-cobrar')).not.toHaveTextContent('Pagado completo')
   expect(screen.getByTestId('queda-por-cobrar')).toHaveTextContent(/digital por verificar/i)
 })
 it('saldo de pedido parcialmente entregado no etiqueta como fiado lo pendiente de entregar', () => {
   render(<PedidoCuadreV2 {...props({cPacaAguaEnt:2},{entregado:'PARCIAL',productosEntregados:{...CERO,cPacaAguaEnt:1}})}/> )
   expect(screen.getByTestId('queda-por-cobrar')).not.toHaveTextContent(/fiado/i)
 })
})

describe('#795 gift evidence in the close', () => {
  it.each([false,true])('paid units complete but gift pending is visibly partial and read-only (V2=%s)', (v2) => {
    const Wrapper=v2?PedidoCuadreV2:PedidoCuadre
    const datos=props({cPacaAguaEnt:5,items:[{producto:'PACA_AGUA',cantRegaloPedido:1,cantRegaloEntrega:0}]},{})
    render(<Wrapper {...datos} isAdmin={false} onPedirMas={vi.fn()} productosAdicionales={['PACA_AGUA']}/>)
    expect(screen.getByTestId('estado-derivado')).toHaveTextContent('Entrega parcial')
    expect(screen.getByTestId('linea-entregada-PACA_AGUA')).toHaveTextContent('Entregado 5 de 5')
    expect(screen.getByTestId('linea-entregada-PACA_AGUA')).toHaveTextContent('Sin unidades por registrar')
    expect(screen.getByTestId('regalo-registrado')).toHaveTextContent('0 pacas de agua entregadas de 1')
    expect(screen.getByTestId('regalo-registrado')).toHaveTextContent('$0')
    expect(screen.queryByLabelText('Entrega ahora Paca de agua')).toBeNull()
    expect(screen.queryByTestId('cuadre-pedir-mas-PACA_AGUA')).toBeNull()
    expect(screen.getByRole('link',{name:'Abrir pedido'})).toHaveAttribute('href','/pedidos?openPedido=p1')
    expect(datos.onUpdateProductoEntregado).not.toHaveBeenCalled()
  })
  it('paid and gift delivery complete keeps zero-priced gift and no false warning', () => {
    v1({cPacaAguaEnt:5,items:[{producto:'PACA_AGUA',cantRegaloPedido:1,cantRegaloEntrega:1}]},{})
    expect(screen.getByTestId('estado-derivado')).toHaveTextContent('Entrega completa')
    expect(screen.getByTestId('regalo-registrado')).toHaveTextContent('$0')
    expect(alerta()).toBeNull()
  })
})

describe('#1332 inline reutiliza permiso y línea canónica',()=>{
 it.each([false,true])('fila operable solo si autorizado (V2=%s)',v2=>{
   const Wrapper=v2?PedidoCuadreV2:PedidoCuadre
   const abrir=vi.fn()
   const datos=props({items:[{producto:'PACA_AGUA',cantPedido:5,precio:2500}]},{})
   const {rerender}=render(<Wrapper {...datos} isAdmin={true}/>)
   expect(screen.queryByTestId('cuadre-precio-PACA_AGUA')).toBeNull()
   rerender(<Wrapper {...datos} isAdmin={true} onEditarPrecio={abrir}/>)
   fireEvent.click(screen.getByTestId('cuadre-precio-PACA_AGUA'))
   expect(abrir).toHaveBeenCalledWith('PACA_AGUA')
   expect(screen.queryByTestId('cuadre-precio-PACA_HIELO')).toBeNull()
   rerender(<Wrapper {...props({}, {})} isAdmin={true} onEditarPrecio={abrir}/>)
   expect(screen.queryByTestId('cuadre-precio-PACA_AGUA')).toBeNull()
 })
})

describe('#1332 C1b estados de entrega y cobro separados', () => {
  it.each([false,true])('las cantidades y el pago del borrador tienen badges distintos (V2=%s)', v2 => {
    const Wrapper = v2 ? PedidoCuadreV2 : PedidoCuadre
    render(<Wrapper {...props({}, {productosEntregados:{...CERO,cPacaAguaEnt:5},pagos:[{metodo:'EFECTIVO',monto:5000}]})} isAdmin={true}/>)
    expect(screen.getByTestId('estado-derivado')).toHaveTextContent('Entrega completa')
    expect(screen.getByTestId('estado-pago-cuadre')).toHaveTextContent('Pago parcial')
    expect(screen.getByTestId('cambios-por-confirmar')).toHaveTextContent('Cambios por confirmar')
    expect(screen.getByTestId('queda-por-cobrar')).toHaveTextContent('7.500')
  })
  it('anticipo registrado sin entrega no es dinero nuevo ni borrador', () => {
    v1({totalPagado:12500,saldo:0,estadoPago:'ANTICIPADO',estadoEntrega:'EN_RUTA'},{})
    expect(screen.getByTestId('estado-pago-cuadre')).toHaveTextContent('Pago adelantado')
    expect(screen.queryByTestId('cambios-por-confirmar')).not.toBeInTheDocument()
    expect(screen.getByTestId('panel-dinero')).toHaveTextContent('Pagos registrados antes')
    expect(screen.queryByLabelText('Monto cobrado')).not.toBeInTheDocument()
  })
  it('pago registrado con entrega parcial no lo cobra otra vez', () => {
    v1({cPacaAguaEnt:2,totalPagado:12500,saldo:0,estadoPago:'PAGADO'},{})
    expect(screen.getByTestId('estado-pago-cuadre')).toHaveTextContent('Pago registrado')
    expect(screen.getByTestId('estado-derivado')).toHaveTextContent('Entrega parcial')
    expect(screen.queryByTestId('cambios-por-confirmar')).not.toBeInTheDocument()
  })
  it('digital anotado completo queda por verificar', () => {
    v1({}, {productosEntregados:{...CERO,cPacaAguaEnt:5},pagos:[{metodo:'NEQUI',monto:12500}]})
    expect(screen.getByTestId('estado-pago-cuadre')).toHaveTextContent(/por verificar/i)
    expect(screen.getByTestId('cambios-por-confirmar')).toBeInTheDocument()
  })
})

describe('#1332 C1b enlaces, deuda y programación', () => {
  it('usa folio, no índice, y un destino exacto sin quitar el borrador', () => {
    render(<PedidoCuadreV2 {...props({numero:4519,barrioCli:'San José',ubicacionEntregaUrl:'https://www.google.com/maps/search/?api=1&query=10.1,-73.1',entregaNoAntesDe:'10:30',estadoEntrega:'EN_RUTA'}, {})} enlacesPermitidos />)
    expect(screen.getByRole('link',{name:/Pedido #4519/})).toHaveAttribute('href','/pedidos?openPedido=p1')
    expect(screen.getByRole('link',{name:/Pedido #4519/})).toHaveAttribute('target','_blank')
    expect(screen.getByRole('link',{name:'Cómo llegar'})).toHaveAttribute('target','_blank')
    expect(screen.getByTestId('operacion-hora-p1')).toHaveTextContent('Hora 10:30')
    expect(screen.queryByText('Cambios por confirmar')).not.toBeInTheDocument()
  })
  it('no fabrica pin ni enlaces de oficina si no están disponibles', () => {
    render(<PedidoCuadreV2 {...props({barrioCli:'San José'}, {})} />)
    expect(screen.queryByRole('link',{name:/Pedido #/})).toBeNull()
    expect(screen.queryByRole('link',{name:'Cómo llegar'})).toBeNull()
  })
  it('la consulta de deuda fallida muestra el error y no cero falso', () => {
    render(<PedidoCuadreV2 {...props({fiadosConsultaError:true}, {})} enlacesPermitidos />)
    expect(screen.getByRole('status')).toHaveTextContent('Cobros sin verificar')
  })
  it('la deuda del badge excluye el mismo pedido y el link conserva el borrador', () => {
    render(<PedidoCuadreV2 {...props({negocioId:'n1',fiadosAnteriores:{total:8000,propio:0,totalCliente:8000,pedidos:2,productos:[{producto:'PACA_AGUA',cantidad:3}],negocio:'Tienda QA',origenes:[{id:'d1',numero:4328,importe:5000},{id:'d2',numero:4362,importe:3000}],pagoPorConfirmar:true}}, {})} enlacesPermitidos />)
    fireEvent.click(screen.getByText('Cobro pendiente'))
    expect(screen.getByRole('region',{name:'Detalle de otros cobros pendientes'})).toHaveTextContent('Pedido #4328')
    expect(screen.getByRole('region',{name:'Detalle de otros cobros pendientes'})).toHaveTextContent('Pedido #4362')
    expect(screen.getByRole('link',{name:/Ver fiados/})).toHaveAttribute('href','/pedidos?tab=fiados&fiadosCliente=c1&fiadosNegocio=n1')
    expect(screen.getByRole('link',{name:/Ver fiados/})).toHaveAttribute('target','_blank')
  })
  it('la evidencia digital histórica discrepante gana incluso con saldo cero', () => {
    v1({cPacaAguaEnt:5,totalPagado:12500,saldo:0,estadoPago:'PAGADO',pagos:[{id:'pg1',metodo:'NEQUI',monto:12500,confirmacion:'DISCREPANTE'}]}, {})
    expect(screen.getByTestId('estado-pago-cuadre')).toHaveTextContent('Pago discrepante')
  })
  it('no afirma pago completo si la lectura de reparto no está verificada', () => {
    render(<PedidoCuadreV2 {...props({}, {productosEntregados:{...CERO,cPacaAguaEnt:5},pagos:[{metodo:'EFECTIVO',monto:12500}]})} repartoVerificado={false} />)
    expect(screen.getByTestId('estado-pago-cuadre')).toHaveTextContent('Cobro por verificar')
    expect(screen.getByTestId('queda-por-cobrar')).toHaveTextContent('Saldo por verificar')
  })
})

describe('#1332 C1b revisión adversarial del estado visual', () => {
  it('un cobro nuevo sin entrega es no aplicable, nunca adelanto', () => {
    const datos=props({}, {productosEntregados:CERO,pagos:[{metodo:'EFECTIVO',monto:12500}]})
    render(<PedidoCuadreV2 {...datos}/>)
    expect(screen.getByTestId('estado-pago-cuadre')).toHaveTextContent('Cobro no aplicable')
    expect(screen.getByTestId('queda-por-cobrar')).toHaveTextContent('12.500')
    fireEvent.click(screen.getByRole('button',{name:'Quitar pago EFECTIVO'}))
    expect(datos.onUpdateCuadre).toHaveBeenCalledWith('p1',{pagos:[]})
    expect(screen.queryByRole('button',{name:/Editar importe/})).toBeNull()
  })
  it('sin entrega retira solo el monto anotado, sin habilitar edición ni nuevos métodos', () => {
    const pagos=[{metodo:'EFECTIVO',monto:1000},{metodo:'NEQUI',monto:2000}]
    const datos=props({}, {productosEntregados:CERO,pagos})
    render(<PedidoCuadreV2 {...datos}/>)
    expect(screen.queryByRole('button',{name:/Editar importe/})).toBeNull()
    expect(screen.queryByRole('button',{name:/Detalle \/ pagos mixtos/})).toBeNull()
    expect(screen.queryByRole('button',{name:/Efectivo/})).toBeNull()
    fireEvent.click(screen.getByRole('button',{name:'Quitar pago EFECTIVO'}))
    expect(datos.onUpdateCuadre).toHaveBeenCalledExactlyOnceWith('p1',{pagos:[pagos[1]]})
    expect(datos.cuadre.pagos).toEqual(pagos)
    expect(screen.getByTestId('estado-pago-cuadre')).toHaveTextContent('Cobro no aplicable')
  })
  it('el editor bloqueado normal conserva montos y no permite quitarlos', () => {
    const onChange=vi.fn()
    render(<CobroPedidoEditor pagos={[{metodo:'EFECTIVO',monto:1000}]} onChange={onChange} disabled />)
    expect(screen.queryByRole('button',{name:/Quitar pago|Editar importe|Detalle \/ pagos mixtos/})).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })
  it('un saldo persistido solo es fiado si el corte real lo clasifica', () => {
    const base={cPacaAguaEnt:5,totalPagado:5000,saldo:7500,estadoEntrega:'ENTREGADO',estadoPago:'PARCIAL'}
    const {rerender}=v1(base,{})
    expect(screen.getByTestId('estado-pago-cuadre')).toHaveTextContent('Pago parcial')
    rerender(<PedidoCuadre {...props({...base,fiadoVigente:7500},{})} isAdmin />)
    expect(screen.getByTestId('estado-pago-cuadre')).toHaveTextContent('Fiado')
    rerender(<PedidoCuadre {...props({...base,fiadoVigente:7500},{pagos:[{metodo:'EFECTIVO',monto:7500}]})} isAdmin />)
    expect(screen.getByTestId('estado-pago-cuadre')).not.toHaveTextContent('Fiado')
  })
  it('respeta tolerancia común de un centavo solo en estado visual, no cambia saldo', () => {
    v1({}, {productosEntregados:{...CERO,cPacaAguaEnt:5},pagos:[{metodo:'EFECTIVO',monto:12499.99}]})
    expect(screen.getByTestId('estado-pago-cuadre')).toHaveTextContent('Pago completo')
    expect(screen.getByTestId('queda-por-cobrar')).toHaveClass('bg-green-100')
    expect(screen.getByTestId('queda-por-cobrar')).toHaveTextContent(/Diferencia de redondeo:.*0,01/)
  })
  it.each([[12499.98,'0,02'],[12499,'1']])('saldo significativo de %s conserva importe %s y aviso', (recibido, residual)=>{
    v1({}, {productosEntregados:{...CERO,cPacaAguaEnt:5},pagos:[{metodo:'EFECTIVO',monto:Number(recibido)}]})
    expect(screen.getByTestId('estado-pago-cuadre')).toHaveTextContent('Pago parcial')
    expect(screen.getByTestId('queda-por-cobrar')).toHaveClass('bg-amber-100')
    expect(screen.getByTestId('queda-por-cobrar')).toHaveTextContent(String(residual))
    expect(screen.getByTestId('queda-por-cobrar')).not.toHaveTextContent('Diferencia de redondeo')
  })
  it('cobra primero deudas anteriores y el pago actual sigue parcial', () => {
    const datos=props({cPacaAguaPed:10,total:23000,saldo:23000,precioPacaAgua:2300},{productosEntregados:{...CERO,cPacaAguaEnt:10},pagos:[{metodo:'EFECTIVO',monto:10000}]})
    render(<PedidoCuadreV2 {...datos} deudas={{anteriores:[{id:'a',numero:4328,fecha:'2026-11-05',total:8000,totalPagado:0,saldo:8000,factura:null}],posteriores:[]}}/>)
    expect(screen.getByTestId('estado-pago-cuadre')).toHaveTextContent('Pago parcial')
    expect(screen.getByTestId('queda-por-cobrar')).toHaveTextContent('21.000')
    expect(screen.getByTestId('cuadre-reparto')).toHaveTextContent('8.000')
  })
})

describe('#1332 C1b nombre y enlaces reales, no mocks', () => {
  it('negocio y titular con igual nombre conservan destinos identificados por ID', () => {
    const {rerender}=render(<PedidoCuadreV2 {...props({nombreCli:'QA Tienda',negocioId:'n1',nombreNegocioCli:'QA Tienda'}, {})} enlacesPermitidos />)
    const negocio=screen.getByTestId('pedido-ficha-cliente')
    expect(negocio).toHaveAttribute('href','/clientes?openCliente=c1&openNegocio=n1')
    expect(negocio).toHaveAttribute('target','_blank')
    expect(negocio).toHaveAttribute('rel','noopener noreferrer')
    rerender(<PedidoCuadreV2 {...props({nombreCli:'QA Tienda',negocioId:null}, {})} enlacesPermitidos/>)
    expect(screen.getByTestId('pedido-ficha-cliente')).toHaveAttribute('href','/clientes?openCliente=c1')
  })
  it.each(['offline-c1','CONSUMIDOR_FINAL'])('destino %s no abre una ficha inexistente o anónima',clienteId=>{
    render(<PedidoCuadreV2 {...props({clienteId}, {})} enlacesPermitidos />)
    expect(screen.queryByTestId('pedido-ficha-cliente')).toBeNull()
  })
  it.each(['false','true'])('confirmación OFF/ON=%s no oculta un pago digital reportado registrado', flag=>{
    vi.stubEnv('NEXT_PUBLIC_PAGO_CONFIRMACION',flag)
    try{
      v1({cPacaAguaEnt:5,totalPagado:12500,saldo:0,estadoPago:'PAGADO',pagos:[{id:'pg1',metodo:'DAVIPLATA',monto:12500,confirmacion:'REPORTADO'}]}, {})
      expect(screen.getByTestId('estado-pago-cuadre')).toHaveTextContent('Pago por verificar')
      expect(screen.getByTestId('queda-por-cobrar')).toHaveTextContent('Pago reportado antes, por verificar')
    } finally {vi.unstubAllEnvs()}
  })
})

it.each([false,true])('el editor se monta dentro de la línea seleccionada, no después de la tabla (V2=%s)', v2 => {
  const Wrapper = v2 ? PedidoCuadreV2 : PedidoCuadre
  render(<Wrapper {...props({items:[{producto:'PACA_AGUA',cantPedido:5,precio:2500}]},{})}
    isAdmin editorPrecio={{ producto:'PACA_AGUA', render: celdas => <div data-testid="editor-en-fila">{celdas.producto}{celdas.cantidad}{celdas.subtotal}</div> }} />)
  expect(screen.getByTestId('linea-PACA_AGUA')).toContainElement(screen.getByTestId('editor-en-fila'))
})
