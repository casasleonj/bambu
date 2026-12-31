import {describe,it,expect} from 'vitest'
import {construirReservaParcial,pendienteReservado,exigirEntregaDentroDeReserva,type LineaObligacion} from '../reserva-parcial.service'
const item=(id:string,producto:string,cantPedido:number,cantEntrega=0,cantRegaloPedido=0,cantRegaloEntrega=0):LineaObligacion=>({id,producto,cantPedido,cantEntrega,cantRegaloPedido,cantRegaloEntrega})
const agua=item('a','PACA_AGUA',18),hielo=item('h','PACA_HIELO',2),items=[agua,hielo]
const seleccion=[{itemId:'a',cantidad:10,regalo:0},{itemId:'h',cantidad:0,regalo:0}]
describe('#1392 reserva parcial de obligaciones',()=>{
 it('permite 10 de agua y cero hielo sin cambiar obligación de 18 y 2',()=>{
  const r=construirReservaParcial('e',items,seleccion)
  expect(pendienteReservado(r,'e',items).map(x=>x.cantidad)).toEqual([10,0])
  expect(pendienteReservado(null,'e',items).map(x=>x.cantidad)).toEqual([18,2])
  expect(items).toEqual([agua,hielo])
 })
 it('descuenta entregas previas de otra misión una sola vez',()=>{
  const prev=[item('a','PACA_AGUA',18,7),hielo],r=construirReservaParcial('e',prev,seleccion)
  expect(r.lineas[0].limiteEntrega).toBe(17)
  expect(pendienteReservado(r,'e',[item('a','PACA_AGUA',18,11),hielo])[0].cantidad).toBe(6)
  expect(pendienteReservado(r,'e',[item('a','PACA_AGUA',18,17),hielo])[0].cantidad).toBe(0)
 })
 it('no permite inventar hielo ni la entrega de 11 cuando se reservaron diez',()=>{
  const r=construirReservaParcial('e',items,seleccion)
  expect(()=>exigirEntregaDentroDeReserva(r,'e',items,[{itemId:'h',cantidad:1,regalo:0}])).toThrow('RESERVA_EXCEDIDA')
  expect(()=>exigirEntregaDentroDeReserva(r,'e',items,[{itemId:'a',cantidad:11,regalo:0}])).toThrow('RESERVA_EXCEDIDA')
  expect(()=>exigirEntregaDentroDeReserva(r,'e',items,seleccion)).not.toThrow()
 })
 it('cero de todos, línea ausente, duplicados y negativos no son reservas válidas',()=>{
  expect(()=>construirReservaParcial('e',items,[{itemId:'a',cantidad:0,regalo:0},seleccion[1]])).toThrow('RESERVA_SIN_UNIDADES')
  for(const s of [[seleccion[0]],[seleccion[0],seleccion[0]],[{itemId:'a',cantidad:-1,regalo:0},seleccion[1]],[{itemId:'a',cantidad:19,regalo:0},seleccion[1]]])expect(()=>construirReservaParcial('e',items,s)).toThrow('RESERVA_INVALIDA')
 })
 it('regalo separado: no lo convierte en entrega pagada',()=>{
  const p=item('a','PACA_AGUA',3,0,2,0),r=construirReservaParcial('e',[p],[{itemId:'a',cantidad:2,regalo:1}])
  expect(pendienteReservado(r,'e',[p])[0]).toMatchObject({cantidad:2,regalo:1})
  expect(()=>exigirEntregaDentroDeReserva(r,'e',[p],[{itemId:'a',cantidad:3,regalo:0}])).toThrow('RESERVA_EXCEDIDA')
 })
 it('no reutiliza una reserva de otra misión o de una línea sustituida',()=>{
  const r=construirReservaParcial('e',items,seleccion)
  expect(()=>pendienteReservado(r,'otra',items)).toThrow('RESERVA_OBSOLETA')
  expect(()=>pendienteReservado(r,'e',[item('otra','PACA_AGUA',18),hielo])).toThrow('RESERVA_OBSOLETA')
 })
})

import {proyectarDisponibilidadFisica} from '../disponibilidad-fisica.service'
it('caso operativo mixto: 18 cargadas = 4 + 4 + 10, sin hielo ni déficit falso',()=>{
 const e={id:'e',estado:'ABIERTO',createdAt:new Date('2026-12-30T12:00:00Z')}
 const r1=[item('r1','PACA_AGUA',6)],r2=[item('r2','PACA_AGUA',4)],r3=[item('r3a','PACA_AGUA',18),item('r3h','PACA_HIELO',2)]
 const pedidos=[
  {id:'p1',origen:'PEDIDO',estadoEntrega:'EN_RUTA',items:r1,reservaParcialEmbarque:construirReservaParcial('e',r1,[{itemId:'r1',cantidad:4,regalo:0}])},
  {id:'p2',origen:'PEDIDO',estadoEntrega:'EN_RUTA',items:r2},
  {id:'p3',origen:'PEDIDO',estadoEntrega:'EN_RUTA',items:r3,reservaParcialEmbarque:construirReservaParcial('e',r3,[{itemId:'r3a',cantidad:10,regalo:0},{itemId:'r3h',cantidad:0,regalo:0}])},
 ]
 const d=proyectarDisponibilidadFisica({embarque:e,cargas:[{producto:'PACA_AGUA',cantidad:18}],movimientos:[],atribuidos:0,pedidos})
 expect(d.custodia.PACA_AGUA).toBe(18)
 expect(d.comprometido).toMatchObject({PACA_AGUA:18,PACA_HIELO:0})
 expect(d.disponible).toMatchObject({PACA_AGUA:0,PACA_HIELO:0})
 expect(d.sobrecomprometidos).toEqual([])
 expect(r1[0].cantPedido+r2[0].cantPedido+r3[0].cantPedido).toBe(28)
 expect(r3[1].cantPedido).toBe(2)
 const legado=proyectarDisponibilidadFisica({embarque:e,cargas:[{producto:'PACA_AGUA',cantidad:18}],movimientos:[],atribuidos:0,pedidos:pedidos.map(p=>({...p,reservaParcialEmbarque:undefined}))})
 expect(legado.disponible).toMatchObject({PACA_AGUA:-10,PACA_HIELO:-2})
})
