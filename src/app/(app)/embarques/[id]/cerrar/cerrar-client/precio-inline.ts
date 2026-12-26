import type { CuadrePedido, Pedido } from './types'

export function normalizarPedidoCierre(p: Pedido): Pedido {
  return {...p, precioPacaAgua:Number(p.precioPacaAgua||0), precioPacaHielo:Number(p.precioPacaHielo||0),
    precioBotellonFab:Number(p.precioBotellonFab||0), precioBotellonDom:Number(p.precioBotellonDom||0),
    precioBolsaAgua:Number(p.precioBolsaAgua||0), precioBolsaHielo:Number(p.precioBolsaHielo||0),
    total:Number(p.total||0), totalPagado:Number(p.totalPagado||0), saldo:Number(p.saldo||0)}
}
export function preciosDePedido(p: Pedido): CuadrePedido['preciosReales'] {
  return {pacaAgua:p.precioPacaAgua,pacaHielo:p.precioPacaHielo,botellonFab:p.precioBotellonFab,
    botellonDom:p.precioBotellonDom,bolsaAgua:p.precioBolsaAgua,bolsaHielo:p.precioBolsaHielo}
}
function evidenciaFisica(p: Pedido) {
  return JSON.stringify([p.id,p.clienteId,p.negocioId,p.estado,p.estadoEntrega,
    p.cPacaAguaPed,p.cPacaHieloPed,p.cBotellonFabPed,p.cBotellonDomPed,p.cBolsaAguaPed,p.cBolsaHieloPed,
    p.cPacaAguaEnt,p.cPacaHieloEnt,p.cBotellonFabEnt,p.cBotellonDomEnt,p.cBolsaAguaEnt,p.cBolsaHieloEnt,
    (p.items??[]).map(i=>JSON.stringify([i.producto,i.cantPedido,i.cantEntrega,i.cantRegaloPedido,i.cantRegaloEntrega])).sort()])
}
function evidenciaCobro(p: Pedido) {
  if(!Array.isArray(p.pagos)) return null
  return JSON.stringify([p.totalPagado,p.estadoPago,p.pagos.map(pg=>JSON.stringify([pg.id,pg.metodo,Number(pg.monto),pg.confirmacion])).sort()])
}
export function refrescarCuadresPrecio(anteriores: Pedido[], actuales: Pedido[], cuadres: Record<string,CuadrePedido>, objetivoId:string):
 {estado:'cambio-contexto'} | {estado:'ok'; cuadres:Record<string,CuadrePedido>; revisarCobros:boolean} {
  if(anteriores.length!==actuales.length)return {estado:'cambio-contexto'}
  const nuevos:Record<string,CuadrePedido>={}
  let revisarCobros=false
  for(const anterior of anteriores){
    const p=actuales.find(x=>x.id===anterior.id)
    if(!p || evidenciaFisica(p)!==evidenciaFisica(anterior))return {estado:'cambio-contexto'}
    const c=cuadres[p.id]
    if(!c)continue
    const cambioCobro=evidenciaCobro(p)===null || evidenciaCobro(anterior)===null || evidenciaCobro(p)!==evidenciaCobro(anterior)
    const cambioOtroPrecio=p.id!==objetivoId && JSON.stringify(preciosDePedido(p))!==JSON.stringify(preciosDePedido(anterior))
    if(cambioOtroPrecio || (c.pagos.some(g=>g.monto>0) && cambioCobro))revisarCobros=true
    nuevos[p.id]={...c, preciosReales:preciosDePedido(p)}
  }
  return {estado:'ok',cuadres:nuevos,revisarCobros}
}

/** Solo una constancia positiva exacta acredita un resultado. La ausencia
 * en historial no prueba que una petición anterior no siga en vuelo. */
export function correccionHistoricaExacta(registro:{ownerId:string;offlineId:string;body:string}, pedidoId:string, filas:unknown):boolean {
  if(!Array.isArray(filas))return false
  let cmd: {producto?:unknown;precioNuevo?:unknown;motivo?:unknown;offlineId?:unknown}
  try { cmd=JSON.parse(registro.body) } catch {return false}
  if(!cmd || cmd.offlineId!==registro.offlineId || typeof cmd.producto!=='string' || typeof cmd.precioNuevo!=='number'||typeof cmd.motivo!=='string')return false
  const motivo=cmd.motivo.trim()
  return filas.some((f:unknown)=>{
    if(!f || typeof f!=='object')return false
    const c=f as Record<string,unknown>
    return c.estado==='APLICADA' && c.pedidoId===pedidoId && c.offlineId===registro.offlineId && c.solicitadoPorId===registro.ownerId &&
      c.producto===cmd.producto && Number(c.precioNuevo)===cmd.precioNuevo && c.motivo===motivo
  })
}

export const revisionServidorPrecioVigente=(revision:unknown)=>typeof revision==='string' && /^[a-f0-9]{64}$/.test(revision)

/** Permiso vigente del perfil (no asumirlo por el rol de la sesión ni por un 403). */
export function actorAutorizadoPrecio(perfil:unknown):string|null {
  if(!perfil || typeof perfil!=='object' || !('user' in perfil))return null
  const u=perfil.user
  if(!u || typeof u!=='object')return null
  const d=u as Record<string,unknown>
  return d.rol==='ADMIN' && d.activo===true && d.puedeModificarPrecios===true && typeof d.id==='string' ? d.id : null
}
