import { describe,it,expect,vi,beforeEach } from 'vitest'
import type { ComandoRutaPendiente } from '../offline'
const datos=vi.hoisted(()=>new Map<string,ComandoRutaPendiente>())
vi.mock('../offline',()=>({offlineDb:{comandosRuta:{get:async(k:string)=>datos.get(k),add:async(c:ComandoRutaPendiente)=>{if(datos.has(c.scope))throw Error('PK');datos.set(c.scope,c)},put:async(c:ComandoRutaPendiente)=>{datos.set(c.scope,c)},delete:async(k:string)=>{datos.delete(k)},where:()=>({equals:(ownerId:string)=>({toArray:async()=>[...datos.values()].filter(c=>c.ownerId===ownerId)})})},transaction:async(_m:string,_t:unknown,f:()=>Promise<unknown>)=>f()}}))
import { leerComandoRuta,listarComandosRuta,conservarComandoRuta,resolverComandoRuta,resultadoInciertoRuta,marcarRevisionComandoRuta,continuarVentaIndependiente } from '../comando-ruta'
beforeEach(()=>datos.clear())
describe('comando de ruta recuperable (#429/#452)',()=>{
 const comando={ownerId:'a',embarqueId:'e',accion:'venta-libre' as const,url:'/api/pedidos/venta-libre',offlineId:'k',body:{offlineId:'k',items:[{producto:'PACA_AGUA',cantidad:3}]}}
 it('persistir, releer tras cambio de sesión, impedir payload/dueño diferente; solo resolver original',async()=>{
  const c=await conservarComandoRuta(comando)
  expect(await leerComandoRuta('b','e','venta-libre')).toEqual({estado:'ajeno'})
  expect(await listarComandosRuta('b')).toEqual([])
  expect(await listarComandosRuta('a')).toEqual([{embarqueId:'e',accion:'venta-libre',targetId:undefined,scopeExacto:'e:venta-libre'}])
  expect(await leerComandoRuta('a','e','venta-libre')).toEqual({estado:'propio',comando:c})
  await expect(conservarComandoRuta({...comando,ownerId:'b'})).rejects.toThrow()
  await expect(conservarComandoRuta({...comando,offlineId:'otro'})).rejects.toThrow()
  await expect(conservarComandoRuta({...comando,body:{offlineId:'k',items:[]}})).rejects.toThrow()
  expect(await conservarComandoRuta(comando)).toEqual(c)
  await resolverComandoRuta({...c,ownerId:'b'})
  expect((await leerComandoRuta('a','e','venta-libre')).estado).toBe('propio')
  await resolverComandoRuta(c)
  expect(await leerComandoRuta('a','e','venta-libre')).toEqual({estado:'libre'})
 })
 it('no mezcla acciones ni misiones; identifica 5xx/0 vs rechazo definitivo',async()=>{
  await conservarComandoRuta(comando)
  expect(await leerComandoRuta('b','otra','venta-libre')).toEqual({estado:'libre'})
  expect(await leerComandoRuta('b','e','entregar-pedido')).toEqual({estado:'libre'})
  expect([0,500,503,400,401,409,422].map(resultadoInciertoRuta)).toEqual([true,true,true,false,true,false,false])
 })
})

it('mismo pedido en revisión permanece protegido, otros pedidos y otra venta anónima independiente pueden continuar',async()=>{
 const base={ownerId:'a',embarqueId:'e',accion:'entregar-pedido' as const,url:'/api/pedidos/p1/entrega',offlineId:'k1',body:{offlineId:'k1'},targetId:'p1'}
 const a=await conservarComandoRuta(base)
 await marcarRevisionComandoRuta(a,'Cobro requiere revisión')
 expect((await leerComandoRuta('a','e','entregar-pedido','p1')).estado).toBe('propio')
 await expect(conservarComandoRuta({...base,offlineId:'nuevo'})).rejects.toThrow()
 const b=await conservarComandoRuta({...base,targetId:'p2',offlineId:'k2',url:'/api/pedidos/p2/entrega'})
 expect(b.scope).not.toBe(a.scope)
 const venta=await conservarComandoRuta({...base,accion:'venta-libre',targetId:undefined,offlineId:'v1',url:'/api/pedidos/venta-libre'})
 await marcarRevisionComandoRuta(venta,'Venta requiere revisar')
 const registro=await leerComandoRuta('a','e','venta-libre')
 if(registro.estado!=='propio')throw Error('Sin registro')
 await continuarVentaIndependiente(registro.comando)
 expect((await leerComandoRuta('a','e','venta-libre')).estado).toBe('libre')
 const nuevas=await listarComandosRuta('a')
 expect(nuevas.some(x=>x.scopeExacto.endsWith(':revision:v1'))).toBe(true)
 expect(nuevas.some(x=>x.targetId==='p1')).toBe(true)
})

it('recarga incierta o en revisión bloquea otra recarga, sin bloquear entrega independiente',async()=>{
 const c=await conservarComandoRuta({ownerId:'admin',embarqueId:'m',accion:'recarga',url:'/api/embarques/m/recarga',offlineId:'recarga',body:{offlineId:'recarga'}})
 await marcarRevisionComandoRuta(c,'Revisar stock físico')
 await expect(conservarComandoRuta({ownerId:'admin',embarqueId:'m',accion:'recarga',url:c.url,offlineId:'otra',body:{offlineId:'otra'}})).rejects.toThrow()
 expect(await leerComandoRuta('rep','m','entregar-pedido','p')).toEqual({estado:'libre'})
})

it('corrección de oficina conserva referencia y no aparece en operaciones de reparto',async()=>{
 const cmd={ownerId:'admin',embarqueId:'m',accion:'corregir-precio' as const,url:'/api/pedidos/p1/corregir-precio',offlineId:'precio',body:{offlineId:'precio',precioNuevo:2300}}
 const c=await conservarComandoRuta(cmd)
 expect(await leerComandoRuta('asis','m','corregir-precio')).toEqual({estado:'ajeno'})
 expect(await listarComandosRuta('admin')).toEqual([])
 expect(await conservarComandoRuta(cmd)).toEqual(c)
 await expect(conservarComandoRuta({...cmd,body:{...cmd.body,precioNuevo:2500}})).rejects.toThrow()
 await resolverComandoRuta(c)
 expect(await leerComandoRuta('admin','m','corregir-precio')).toEqual({estado:'libre'})
})
