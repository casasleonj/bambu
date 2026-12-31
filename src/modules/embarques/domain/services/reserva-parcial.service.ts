/** #1392. Contrato puro: una reserva limita la mercancía prometida en una
 * misión; no cambia cantidades contratadas, entregadas, precios ni pagos.
 * Sin reserva explícita, el flujo anterior conserva todo el remanente.
 * La aplicación persiste/valida el snapshot bajo PEDIDO -> EMBARQUE_CARGA.
 */
export type LineaObligacion = {
  id: string
  producto: string
  cantPedido: number
  cantEntrega: number
  cantRegaloPedido: number
  cantRegaloEntrega: number
}
export type SeleccionReserva = { itemId: string; cantidad: number; regalo: number }
export type LineaReserva = {
  itemId: string
  producto: string
  limiteEntrega: number
  limiteRegaloEntrega: number
}
export type ReservaParcial = { version: 1; embarqueId: string; lineas: LineaReserva[] }
const entero = (n: number) => Number.isSafeInteger(n) && n >= 0
export class ReservaParcialError extends Error {
  constructor(readonly code: 'RESERVA_INVALIDA' | 'RESERVA_SIN_UNIDADES' | 'RESERVA_OBSOLETA' | 'RESERVA_EXCEDIDA') {
    super(code)
  }
}
/** JSON persistido es evidencia, no dato confiable por ser truthy. */
export function leerReservaParcial(v:unknown):ReservaParcial|null {
  if(v==null)return null
  if(typeof v!=='object'||Array.isArray(v))throw new ReservaParcialError('RESERVA_OBSOLETA')
  const r=v as Record<string,unknown>
  if(r.version!==1||typeof r.embarqueId!=='string'||!r.embarqueId||!Array.isArray(r.lineas)||!r.lineas.length)
    throw new ReservaParcialError('RESERVA_OBSOLETA')
  const lineas=r.lineas.map(l=>{
    if(!l||typeof l!=='object'||Array.isArray(l)||typeof l.itemId!=='string'||!l.itemId||
      typeof l.producto!=='string'||!l.producto||!entero(l.limiteEntrega)||!entero(l.limiteRegaloEntrega))
      throw new ReservaParcialError('RESERVA_OBSOLETA')
    return {itemId:l.itemId,producto:l.producto,limiteEntrega:l.limiteEntrega,limiteRegaloEntrega:l.limiteRegaloEntrega}
  })
  return {version:1,embarqueId:r.embarqueId,lineas}
}
export function pendienteObligacion(i: LineaObligacion) {
  const nums = [i.cantPedido,i.cantEntrega,i.cantRegaloPedido,i.cantRegaloEntrega]
  if (!nums.every(entero) || i.cantEntrega > i.cantPedido || i.cantRegaloEntrega > i.cantRegaloPedido)
    throw new ReservaParcialError('RESERVA_INVALIDA')
  return { cantidad: i.cantPedido-i.cantEntrega, regalo:i.cantRegaloPedido-i.cantRegaloEntrega }
}
/** Todas las líneas deben aparecer, incluso una de hielo reservada en cero.
 * No existe fallback implícito para una selección parcial incompleta.
 */
export function construirReservaParcial(embarqueId:string, items:readonly LineaObligacion[], seleccion:readonly SeleccionReserva[]):ReservaParcial {
  if (!embarqueId || !items.length || items.length!==seleccion.length ||
      new Set(items.map(i=>i.id)).size!==items.length ||
      new Set(seleccion.map(i=>i.itemId)).size!==seleccion.length)
    throw new ReservaParcialError('RESERVA_INVALIDA')
  const lineas=items.map(i=>{
    const s=seleccion.find(x=>x.itemId===i.id),p=pendienteObligacion(i)
    if(!s||!entero(s.cantidad)||!entero(s.regalo)||s.cantidad>p.cantidad||s.regalo>p.regalo)
      throw new ReservaParcialError('RESERVA_INVALIDA')
    return {itemId:i.id,producto:i.producto,limiteEntrega:i.cantEntrega+s.cantidad,limiteRegaloEntrega:i.cantRegaloEntrega+s.regalo}
  })
  if(!seleccion.some(s=>s.cantidad+s.regalo>0))throw new ReservaParcialError('RESERVA_SIN_UNIDADES')
  return {version:1,embarqueId,lineas}
}
/** Límite acumulado a partir de evidencia de la entrega previa. El remanente
 * comercial que excede la reserva sigue pendiente para la siguiente misión.
 * Una edición concurrente de líneas/reemplazo no se interpreta como cero.
 */
export function pendienteReservado(reserva:ReservaParcial|null|undefined, embarqueId:string, items:readonly LineaObligacion[]) {
  if(!reserva)return items.map(i=>({itemId:i.id,producto:i.producto,...pendienteObligacion(i)}))
  if(reserva.version!==1||reserva.embarqueId!==embarqueId||reserva.lineas.length!==items.length||
      new Set(reserva.lineas.map(x=>x.itemId)).size!==reserva.lineas.length||
      new Set(items.map(x=>x.id)).size!==items.length)
    throw new ReservaParcialError('RESERVA_OBSOLETA')
  return items.map(i=>{
    const l=reserva.lineas.find(x=>x.itemId===i.id),p=pendienteObligacion(i)
    if(!l||l.producto!==i.producto||!entero(l.limiteEntrega)||!entero(l.limiteRegaloEntrega))
      throw new ReservaParcialError('RESERVA_OBSOLETA')
    return {itemId:i.id,producto:i.producto,
      cantidad:Math.min(p.cantidad,Math.max(0,l.limiteEntrega-i.cantEntrega)),
      regalo:Math.min(p.regalo,Math.max(0,l.limiteRegaloEntrega-i.cantRegaloEntrega))}
  })
}
export function exigirEntregaDentroDeReserva(reserva:ReservaParcial, embarqueId:string, items:readonly LineaObligacion[], entrega:readonly SeleccionReserva[]){
  const pendientes=pendienteReservado(reserva,embarqueId,items)
  if(new Set(entrega.map(e=>e.itemId)).size!==entrega.length)throw new ReservaParcialError('RESERVA_INVALIDA')
  for(const e of entrega){
    const p=pendientes.find(x=>x.itemId===e.itemId)
    if(!p||!entero(e.cantidad)||!entero(e.regalo)||e.cantidad>p.cantidad||e.regalo>p.regalo)
      throw new ReservaParcialError('RESERVA_EXCEDIDA')
  }
}

/** Adaptador para APIs legadas por SKU. No se admite ambigüedad de líneas. */
export function exigirEntregaProductoReservada(reserva:ReservaParcial, embarqueId:string, items:readonly LineaObligacion[], entrega:readonly {producto:string;cantidad:number;regalo:number}[]){
  if(new Set(items.map(i=>i.producto)).size!==items.length)throw new ReservaParcialError('RESERVA_OBSOLETA')
  const seleccion=entrega.map(e=>{
    const i=items.find(x=>x.producto===e.producto)
    if(!i)throw new ReservaParcialError('RESERVA_EXCEDIDA')
    return {itemId:i.id,cantidad:e.cantidad,regalo:e.regalo}
  })
  exigirEntregaDentroDeReserva(reserva,embarqueId,items,seleccion)
}
