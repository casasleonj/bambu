import type { ComandoRutaPendiente } from '../offline'
import type { AccionRuta, LecturaComandoRuta } from '../comando-ruta'
const registros=new Map<string,ComandoRutaPendiente>()
export const limpiarPruebasRuta=()=>registros.clear()
export const EVENTO_COMANDO_RUTA='bambu:comando-ruta'
const clave=(m:string,a:AccionRuta,t?:string)=>m+':'+a+(t?':'+t:'')
const aviso=()=>window.dispatchEvent(new Event(EVENTO_COMANDO_RUTA))
export async function leerComandoRuta(ownerId:string,embarqueId:string,accion:AccionRuta,targetId?:string,scopeExacto?:string):Promise<LecturaComandoRuta>{
 const c=registros.get(scopeExacto??clave(embarqueId,accion,targetId));return c ? c.ownerId===ownerId?{estado:'propio',comando:c}:{estado:'ajeno'}:{estado:'libre'}
}
export async function conservarComandoRuta(i:{ownerId:string;embarqueId:string;accion:AccionRuta;url:string;body:unknown;offlineId:string;targetId?:string;etiqueta?:string}){
 const c:ComandoRutaPendiente={scope:clave(i.embarqueId,i.accion,i.targetId),embarqueId:i.embarqueId,ownerId:i.ownerId,url:i.url,offlineId:i.offlineId,body:JSON.stringify(i.body),localEndpoint:i.accion,targetId:i.targetId,etiqueta:i.etiqueta,createdAt:new Date()}
 const p=registros.get(c.scope)
 if(p&&(p.offlineId!==c.offlineId||p.body!==c.body||p.ownerId!==c.ownerId))throw Error('Pendiente')
 registros.set(c.scope,p??c);aviso();return p??c
}
export async function resolverComandoRuta(c:ComandoRutaPendiente){registros.delete(c.scope);aviso()}
export const resultadoInciertoRuta=(s:number)=>!Number.isFinite(s)||s<400||s>=500||[401,403,429].includes(s)
export async function marcarRevisionComandoRuta(c:ComandoRutaPendiente,motivo:string){registros.set(c.scope,{...c,enRevisionAt:new Date(),revisionMotivo:motivo});aviso()}
export async function continuarVentaIndependiente(c:ComandoRutaPendiente){registros.delete(c.scope);registros.set(c.scope+':revision:'+c.offlineId,{...c,scope:c.scope+':revision:'+c.offlineId});aviso()}

export async function listarComandosRuta(ownerId:string){
 return [...registros.values()].filter(c=>c.ownerId===ownerId).map(c=>({embarqueId:c.embarqueId??c.scope.split(':')[0],accion:c.localEndpoint as AccionRuta,targetId:c.targetId,scopeExacto:c.scope}))
}
