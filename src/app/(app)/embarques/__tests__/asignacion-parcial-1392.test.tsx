import {describe,it,expect} from 'vitest'
import {render,screen,fireEvent} from '@testing-library/react'
import {useState} from 'react'
import {AsignacionParcialEditor,calcularAsignacion,type CantidadesElegidas,type PedidoAsignable} from '../asignacion-parcial'
import {emptyStock} from '@/lib/embarque-capacidad'
const pedidos:PedidoAsignable[]=[
 {id:'r',numero:1,nombreCli:'Rocío',items:[{id:'ra',producto:'PACA_AGUA',cantPedido:6,cantEntrega:0}]},
 {id:'c',numero:2,nombreCli:'Claudia',items:[{id:'ca',producto:'PACA_AGUA',cantPedido:4,cantEntrega:0}]},
 {id:'k',numero:3,nombreCli:'Kelly',items:[{id:'ka',producto:'PACA_AGUA',cantPedido:18,cantEntrega:0},{id:'kh',producto:'PACA_HIELO',cantPedido:2,cantEntrega:0}]},
]
const carga={...emptyStock(),PACA_AGUA:18}
describe('#1392 selector por producto',()=>{
 it('no trunca automáticamente; confirma los límites de la carga al seleccionar',()=>{
  expect(calcularAsignacion(pedidos,{},carga).faltantes).toEqual([{producto:'PACA_AGUA',cantidad:10},{producto:'PACA_HIELO',cantidad:2}])
  const p=calcularAsignacion(pedidos,{ra:{cantidad:4,regalo:0},ka:{cantidad:10,regalo:0},kh:{cantidad:0,regalo:0}},carga)
  expect(p.faltantes).toEqual([])
  expect(p.incorrecta).toBe(false)
  expect(p.totales).toMatchObject({PACA_AGUA:18,PACA_HIELO:0})
  expect(p.reservasParciales).toHaveLength(2)
  expect(p.reservasParciales[1].items).toEqual([{itemId:'ka',cantidad:10,regalo:0},{itemId:'kh',cantidad:0,regalo:0}])
  expect(pedidos[2].items?.[1].cantPedido).toBe(2)
 })
 it('muestra lo pendiente al editar sin alterar obligación ni crear pedido hijo',()=>{
  function Demo(){const [cantidades,setCantidades]=useState<CantidadesElegidas>({});return <AsignacionParcialEditor pedidos={pedidos} cantidades={cantidades} onChange={setCantidades} libre={carga}/>}
  render(<Demo/>)
  fireEvent.change(screen.getByTestId('reserva-1-PACA_AGUA'),{target:{value:'4'}})
  fireEvent.change(screen.getByTestId('reserva-3-PACA_AGUA'),{target:{value:'10'}})
  fireEvent.change(screen.getByTestId('reserva-3-PACA_HIELO'),{target:{value:'0'}})
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('Quedan pendientes: 8 agua.')).toBeTruthy()
  expect(screen.getByText('Quedan pendientes: 2 hielo.')).toBeTruthy()
 })
 it('conserva una línea completada con cantidad cero durante la siguiente asignación parcial',()=>{
  const p:PedidoAsignable={id:'k',numero:3,items:[{id:'ka',producto:'PACA_AGUA',cantPedido:18,cantEntrega:18},{id:'kh',producto:'PACA_HIELO',cantPedido:2,cantEntrega:0}]}
  const resultado=calcularAsignacion([p],{kh:{cantidad:1,regalo:0}},{...emptyStock(),PACA_HIELO:1})
  expect(resultado.incorrecta).toBe(false)
  expect(resultado.reservasParciales[0].items).toEqual([{itemId:'ka',cantidad:0,regalo:0},{itemId:'kh',cantidad:1,regalo:0}])
 })
 it('bloquea pedido vacío, sobreasignación o una línea sin identidad alterada',()=>{
  expect(calcularAsignacion(pedidos,{ra:{cantidad:0,regalo:0}},carga).incorrecta).toBe(true)
  expect(calcularAsignacion(pedidos,{ka:{cantidad:19,regalo:0}},carga).incorrecta).toBe(true)
 })
})
