import {describe,it,expect} from 'vitest'
import {ampliarPreviasCanonicas,ceroEntregado} from '@/lib/entregado-misiones-anteriores'
import type {EntregaConsulta} from '@/lib/entregas-consulta'
const creadaAt=new Date('2026-01-06T12:00:00Z')
const anterior=new Date('2026-01-05T12:00:00Z')
const propio=new Date('2026-01-06T13:00:00Z')
const h=(id:string,cantidad:number,campos:Partial<EntregaConsulta>={}):EntregaConsulta=>({
 id,pedidoId:'p',fecha:anterior,registradoAt:new Date(+anterior+1000),repartidorId:null,fuente:'AUDITORIA',
 precisionDia:false,cantidades:[{producto:'PACA_AGUA',cantidad}],...campos
})
const a=(n:number)=>({...ceroEntregado(),cPacaAguaEnt:n})
function agregar(hechos:EntregaConsulta[],actual:number,snapshot:number|null,hasta?:Date){
 const ambiguos=new Set<string>()
 const r=ampliarPreviasCanonicas('p','m',a(actual),snapshot===null?null:a(snapshot),{creadaAt,hechos:new Map([['p',hechos]]),ambiguos},hasta)
 return [r?.cPacaAguaEnt??null,ambiguos.size]
}
describe('#452 evidencia canónica previa sin regalo',()=>{
 it('5 en oficina antes de crear, no se descuenta de carga actual',()=>expect(agregar([h('1',5)],5,null)).toEqual([5,0]))
 it('snapshot solapado no se suma, completo o parcial',()=>{
  expect(agregar([h('1',5)],5,5)).toEqual([5,0])
  expect(agregar([h('1',5)],5,2)).toEqual([5,0])
 })
 it('mezcla oficina + otra misión anterior y salida propia; snapshot cubre total o uno',()=>{
  const hechos=[h('1',3),h('2',2,{embarqueSalidaId:'ant',embarqueId:'ant'}),h('3',4,{fecha:propio,registradoAt:new Date(+propio+1000),embarqueSalidaId:'m'})]
  expect(agregar(hechos,9,2)).toEqual([5,0])
  expect(agregar(hechos,9,5)).toEqual([5,0])
  expect(agregar(hechos,9,6)).toEqual([6,1])
 })
 it('acumulado reducido, desconocido, origen contradictorio o hecho repetido no amplían disponibilidad',()=>{
  expect(agregar([h('1',5)],4,2)).toEqual([2,1])
  expect(agregar([h('1',5,{incompleto:true})],5,2)).toEqual([2,1])
  expect(agregar([h('1',5),h('2',3,{embarqueSalidaId:'otro',embarqueId:'m'})],8,2)).toEqual([2,1])
  expect(agregar([h('1',5),h('1',5)],10,2)).toEqual([2,1])
 })
 it('registro retroactivo posterior a creación no concede disponibilidad',()=>expect(agregar([h('1',5,{registradoAt:propio})],5,2)).toEqual([2,0]))
 it('liberado: ignora lo registrado después de soltarse, exige acumulado entonces exacto',()=>{
  expect(agregar([h('1',5),h('2',3,{fecha:propio,registradoAt:new Date(+propio+1000),embarqueSalidaId:'m'}),
    h('3',4,{fecha:new Date(+propio+7200000),registradoAt:new Date(+propio+7201000),embarqueSalidaId:'otra'})],8,0,new Date(+propio+3600000))).toEqual([5,0])
 })
 it('hecho del mismo instante del snapshot de salida se conserva: una transacción registra ambos',()=>{
  const mismo=new Date(+propio+1000)
  expect(agregar([h('1',5),h('2',3,{fecha:propio,registradoAt:mismo,embarqueSalidaId:'m'})],8,0,mismo)).toEqual([5,0])
 })
 it('regalos no ingresan en esta proyección',()=>expect(agregar([h('1',5,{cantidades:[{producto:'PACA_AGUA',cantidad:5,cantidadRegalo:1}]})],5,2)).toEqual([2,1]))
})
