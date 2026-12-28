import {describe,it,expect} from 'vitest'
import {cierresRevisables,cuadresRestaurables,leerBorradorCierre,evidenciaPedidoCierre} from '../borrador-cierre'
import type {FailedItem} from '@/lib/db/offline'
import type {Pedido} from '../types'
const pedido={id:'p1',total:23000,totalPagado:10000,saldo:13000,pagos:[{id:'pa1',metodo:'EFECTIVO',monto:10000,confirmacion:'CONFIRMADO'}]} as Pedido
const item:FailedItem={id:1,ownerId:'autor',url:'/api/embarques/e1/cerrar',method:'POST',offlineId:'o1',localEndpoint:'cerrar-embarque',body:'{}',attempts:1,lastError:'Cuadre cambió',errorCode:'PREVIEW_CIERRE_OBSOLETO',firstAttemptAt:new Date(),failedAt:new Date(),localDraft:{version:1,numero:23,cuadres:{p1:{}},pedidoNumeros:{p1:1},evidenciaPedidos:{p1:evidenciaPedidoCierre(pedido)!},retornos:{},ventasLibres:[],gastos:[],dineroEntregado:0,efectivoAnotado:true}}
describe('#1332 recuperar cierre obsoleto',()=>{
 it('sólo el mismo actor y embarque exacto; sin atribuir legacy',()=>{
  expect(cierresRevisables([item,{...item,ownerId:undefined}],undefined)).toEqual([])
  expect(cierresRevisables([item],'otro')).toEqual([])
  expect(cierresRevisables([item],'autor','e2')).toEqual([])
  expect(cierresRevisables([item,{...item,errorCode:undefined}],'autor','e1')).toEqual([item])
 })
 it('conserva $0 explícito y no restaura membresía cambiada',()=>{
  const d=leerBorradorCierre(item)!
  expect(d.efectivoAnotado).toBe(true)
  expect(d.dineroEntregado).toBe(0)
  expect(cuadresRestaurables(d,{p1:{} as never},[pedido],item.errorCode)).toBe(true)
  expect(cuadresRestaurables(d,{p1:{} as never},[pedido],'BONO_NO_ADMITIDO_CIERRE')).toBe(true)
  expect(cuadresRestaurables(d,{p1:{} as never},[{...pedido,totalPagado:12000}],'BONO_NO_ADMITIDO_CIERRE')).toBe(false)
  expect(cuadresRestaurables(d,{p1:{} as never,p2:{} as never},[pedido],item.errorCode)).toBe(false)
  expect(cuadresRestaurables(d,{},[pedido],item.errorCode)).toBe(false)
  expect(cuadresRestaurables(d,{p1:{} as never},[pedido],'PEDIDOS_SIN_RESOLVER')).toBe(false)
  expect(cierresRevisables([{...item,errorCode:'PEDIDOS_SIN_RESOLVER'}],'autor','e1')).toHaveLength(1)
  expect(leerBorradorCierre({...item,localDraft:undefined})).toBeNull()
  const changed={...pedido,pagos:[{...pedido.pagos![0],metodo:'NEQUI'}]}
  expect(cuadresRestaurables(d,{p1:{} as never},[changed],item.errorCode)).toBe(false)
  expect(cuadresRestaurables(d,{p1:{} as never},[{...pedido,pagos:[{...pedido.pagos![0],confirmacion:'REPORTADO'}]}],item.errorCode)).toBe(false)
  expect(cuadresRestaurables(d,{p1:{} as never},[{...pedido,cPacaAguaEnt:1}],item.errorCode)).toBe(false)
  expect(cuadresRestaurables({...d,evidenciaPedidos:{}},{p1:{} as never},[pedido],item.errorCode)).toBe(false)
  expect(cuadresRestaurables(d,{p1:{} as never},[{...pedido,pagos:undefined}],item.errorCode)).toBe(false)
 })
})
