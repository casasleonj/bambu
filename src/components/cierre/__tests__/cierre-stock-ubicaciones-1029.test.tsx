import {describe,it,expect,vi} from 'vitest'
import {fireEvent,render,screen} from '@testing-library/react'
import CierreStockBlock from '../cierre-stock-block'
import type {InventarioUbicacion} from '@/lib/cierre-inventario-ubicaciones'
const u:InventarioUbicacion={esperado:142,fabrica:62,enRuta:80,cargadasSinSalir:0,localizado:142,diferencia:0,motivos:[],
 detalle:[{embarqueId:'e1',repartidor:'David',numero:10,estado:'EN_RUTA',viaje:2,jornada:'2026-12-28',anterior:false,unidades:80}]}
const props={label:'Agua',icon:<span/>,ini:142,prod:0,vend:0,perdidas:0,fin:62,hayProduccion:true}
describe('#1029 tarjeta por ubicación',()=>{
 it('142=62+80 cuadrado por ubicación, conserva input de fábrica y sin faltante',()=>{
  const cambiar=vi.fn();render(<CierreStockBlock {...props} ubicacion={u} onFinChange={cambiar}/>)
  expect(screen.getByText('Cuadra por ubicación')).toBeInTheDocument()
  expect(screen.getByText('Stock en fábrica')).toBeInTheDocument()
  expect(screen.getByText('Stock en ruta')).toBeInTheDocument()
  expect(screen.getByTestId('stock-fabrica')).toHaveTextContent('62')
  expect(screen.getByTestId('stock-ruta')).toHaveTextContent('80')
  expect(screen.getByText('Stock total:')).toBeInTheDocument()
  expect(screen.getByText('Fábrica + ruta')).toBeInTheDocument()
  expect(screen.getByTestId('stock-localizado')).toHaveTextContent('142')
  expect(screen.getByTestId('stock-diferencia-real')).toHaveTextContent('Diferencia: 0')
  expect(screen.getByRole('link',{name:'David · Embarque 2'})).toHaveAttribute('href','/embarques/e1')
  const conteo=screen.getByLabelText('Cantidad contada en fábrica:')
  expect(conteo).toHaveValue(62)
  fireEvent.change(conteo,{target:{value:'61'}})
  expect(screen.getByText('No cuadraría')).toBeInTheDocument()
  expect(screen.getByText('Stock total (consulta):')).toBeInTheDocument()
  expect(screen.getByTestId('stock-diferencia-real')).toHaveTextContent('Diferencia: −1')
  expect(cambiar).not.toHaveBeenCalled()
 })
 it('no recalcula con prop antigua de fábrica si DTO ya llegó más reciente',()=>{
  render(<CierreStockBlock {...props} fin={20} ubicacion={u}/>)
  expect(screen.getByLabelText('Cantidad contada en fábrica:')).toHaveValue(62)
  expect(screen.getByText('Cuadra por ubicación')).toBeInTheDocument()
 })
 it('unknown no es falta, no pinta rojo ni verde; expone razón',()=>{
  render(<CierreStockBlock {...props} ubicacion={{...u,enRuta:null,localizado:null,diferencia:null,motivos:['CUSTODIA_SIN_EVIDENCIA']}}/>)
  expect(screen.getByTestId('stock-ubicacion-sin-verificar')).toBeInTheDocument()
  expect(screen.getByTestId('stock-diferencia-real')).toHaveTextContent('Diferencia sin verificar')
  expect(screen.getByTestId('stock-tarjeta')).toHaveAttribute('data-cuadre','normal')
  expect(screen.queryByText('No cuadra')).not.toBeInTheDocument()
  expect(screen.getByText(/No es un faltante comprobado/)).toBeInTheDocument()
 })
 it('desglosa el origen de gestión sin presentarlo como ubicación física',()=>{
  render(<CierreStockBlock {...props} ubicacion={{...u,entregasPorGestion:{pedidos:115,embarques:95,sinIndicar:7}}}/>)
  expect(screen.getByTestId('stock-entregas-gestion')).toHaveTextContent('Pedidos 115 · Embarques 95 · Sin indicar 7')
  expect(screen.getByTestId('stock-localizado')).toHaveTextContent('142')
 })
 it('preparación no es viaje ni ruido cuando cero',()=>{
  render(<CierreStockBlock {...props} ubicacion={{...u,enRuta:60,cargadasSinSalir:20,detalle:[{...u.detalle[0],estado:'ABIERTO',viaje:null,unidades:20}]}}/>)
  expect(screen.getByTestId('stock-preparacion')).toHaveTextContent('20')
  expect(screen.getByText('Fábrica + ruta + preparaciones')).toBeInTheDocument()
  expect(screen.getByRole('link',{name:'David · Preparación'})).toBeInTheDocument()
 })
})
