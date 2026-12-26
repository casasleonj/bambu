import { describe, expect, it } from 'vitest'
import { refrescarCuadresPrecio, preciosDePedido, normalizarPedidoCierre, correccionHistoricaExacta, revisionServidorPrecioVigente, actorAutorizadoPrecio } from '../precio-inline'
import type { CuadrePedido, Pedido } from '../types'
const base = { id:'p1', numero:21, clienteId:'c1', negocioId:'n1', estado:'EN_RUTA', estadoEntrega:'EN_RUTA', estadoPago:'PARCIAL', total:25000, totalPagado:10000, saldo:15000, cPacaAguaPed:10,cPacaAguaEnt:3, precioPacaAgua:2500, items:[{producto:'PACA_AGUA',cantPedido:10,cantEntrega:3,precio:2500}], pagos:[{id:'g1',metodo:'NEQUI',monto:10000,confirmacion:'REPORTADO'}] } as Pedido
const cuadre = { pedidoId:'p1', entregado:'PARCIAL', productosEntregados:{cPacaAguaEnt:2}, pagos:[{metodo:'EFECTIVO',monto:4000}], preciosReales:preciosDePedido(base),pagado:'PARCIAL' } as CuadrePedido
describe('refresco de corrección inline #1332',()=>{
 it('actualiza precio y subtotal sin borrar cantidades o cobros anotados',()=>{
  const nuevo = {...base,total:23000,saldo:13000,precioPacaAgua:2300,items:[{...base.items![0],precio:2300}]}
  const resultado=refrescarCuadresPrecio([base],[nuevo],{p1:cuadre},'p1')
  expect(resultado).toMatchObject({estado:'ok',cuadres:{p1:{productosEntregados:{cPacaAguaEnt:2},pagos:cuadre.pagos,preciosReales:{pacaAgua:2300}}}})
 })
 it.each([
  {...base,cPacaAguaEnt:5}, {...base,negocioId:'otro'}, {...base,items:[{...base.items![0],cantRegaloEntrega:1}]},
  {...base,estadoEntrega:'CANCELADO'},
 ])('no reusa borrador con evidencia física o identidad distinta',nuevo=>{
  expect(refrescarCuadresPrecio([base],[nuevo],{p1:cuadre},'p1')).toEqual({estado:'cambio-contexto'})
 })
 it('no aplica anotaciones de otra cobertura',()=>{
  expect(refrescarCuadresPrecio([base],[],{p1:cuadre},'p1')).toEqual({estado:'cambio-contexto'})
 })
 it('exige revisión de cobro anotado si incluso con el mismo importe cambió la confirmación',()=>{
  const nuevo={...base,pagos:[{...base.pagos![0],confirmacion:'CONFIRMADO'}]}
  expect(refrescarCuadresPrecio([base],[nuevo],{p1:cuadre},'p1')).toMatchObject({estado:'ok',revisarCobros:true})
 })
 it('normaliza las cifras Decimal de API',()=>{
  expect(normalizarPedidoCierre({...base,total:'25000' as unknown as number,precioPacaAgua:'2500' as unknown as number})).toMatchObject({total:25000,precioPacaAgua:2500})
 })
})

describe('recuperar prueba positiva, sin atribuir a otro ni inferir ausencia',()=>{
 const registro={ownerId:'u',offlineId:'ref',body:JSON.stringify({producto:'PACA_AGUA',precioNuevo:2300,motivo:'acuerdo',offlineId:'ref'})}
 const fila={estado:'APLICADA',pedidoId:'p',offlineId:'ref',solicitadoPorId:'u',producto:'PACA_AGUA',precioNuevo:2300,motivo:'acuerdo'}
 it('solo acredita coincidencia exacta',()=>expect(correccionHistoricaExacta(registro,'p',[fila])).toBe(true))
 it('no acredita ausencia o registro distinto',()=>{
  for(const filas of [[],[{...fila,solicitadoPorId:'otro'}],[{...fila,pedidoId:'otro'}],[{...fila,precioNuevo:2200}],[{...fila,motivo:'otro'}],[{...fila,estado:'PENDIENTE'}],[{...fila,offlineId:'otro'}]])
    expect(correccionHistoricaExacta(registro,'p',filas)).toBe(false)
 })
 it('solo habilita un hash real de revisión',()=>{
  expect(revisionServidorPrecioVigente('a'.repeat(64))).toBe(true)
  expect([undefined,null,'','abc'].map(revisionServidorPrecioVigente)).toEqual([false,false,false,false])
 })
})

describe('permiso de precio confirmado por perfil actual',()=>{
 const admin={id:'a',rol:'ADMIN',activo:true,puedeModificarPrecios:true}
 it('solo ofrece precio a ADMIN activo con permiso',()=>{
  expect(actorAutorizadoPrecio({user:admin})).toBe('a')
  expect([null,{user:{...admin,puedeModificarPrecios:false}},{user:{...admin,activo:false}},{user:{...admin,rol:'ASISTENTE'}},{user:{...admin,id:null}}].map(actorAutorizadoPrecio)).toEqual([null,null,null,null,null])
 })
})
