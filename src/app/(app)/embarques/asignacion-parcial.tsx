'use client'
import { CantidadEditable } from './cantidad-editable'
import { cantidadFisicaProductoPedido, pedidoParaCargaPendiente, type PedidoCapacidadInput, type StockSnapshot } from '@/lib/embarque-capacidad'
import { PRODUCTOS_CARGA } from './embarques-client/nuevo-embarque/derivar-carga'

export type PedidoAsignable = PedidoCapacidadInput & { id:string; numero:number; nombreCli?:string; nombreNegocioCli?:string|null }
export type CantidadesElegidas = Record<string,{cantidad:number;regalo:number}>
export type ReservaEnvio = { pedidoId:string;items:Array<{itemId:string;cantidad:number;regalo:number}> }
export type AsignacionParcial = {reservaOperacionId:string;reservasParciales:ReservaEnvio[]}

const etiquetas:Record<string,string>={PACA_AGUA:'Agua',PACA_HIELO:'Hielo',BOTELLON:'Botellón',BOLSA_AGUA:'Bolsa de agua',BOLSA_HIELO:'Bolsa de hielo'}

export function calcularAsignacion(pedidos:PedidoAsignable[], cantidades:CantidadesElegidas, libre:StockSnapshot|null) {
  const reservasParciales:ReservaEnvio[]=[]
  const proyectados:PedidoCapacidadInput[]=[]
  let incorrecta=false
  const totales = Object.fromEntries(PRODUCTOS_CARGA.map(k=>[k,0])) as StockSnapshot
  for(const p of pedidos) {
    const pendiente=pedidoParaCargaPendiente(p)
    const items=(pendiente.items??[]).map(i=>{
      const max=i.cantPedido, regalo=i.cantRegaloPedido??0
      const elegido=i.id?cantidades[i.id]:undefined
      const cantidad=elegido?.cantidad??max, r=elegido?.regalo??regalo
      if(!Number.isSafeInteger(cantidad)||!Number.isSafeInteger(r)||cantidad<0||r<0||cantidad>max||r>regalo)incorrecta=true
      return {itemId:i.id,producto:i.producto,cantidad,regalo:r, max, maxRegalo:regalo}
    })
    const parcial=items.some(i=>i.cantidad!==i.max||i.regalo!==i.maxRegalo)
    if(parcial) {
      if(items.some(i=>!i.itemId)||!items.some(i=>i.cantidad+i.regalo>0))incorrecta=true
      reservasParciales.push({pedidoId:p.id,items:items.map(i=>({itemId:i.itemId??'',cantidad:i.cantidad,regalo:i.regalo}))})
    }
    const proy=parcial?{items:items.map(i=>({producto:i.producto,cantPedido:i.cantidad,cantRegaloPedido:i.regalo}))}:pendiente
    proyectados.push(proy)
    for(const k of PRODUCTOS_CARGA)totales[k]+=cantidadFisicaProductoPedido(proy,k)
  }
  const faltantes=libre?PRODUCTOS_CARGA.filter(k=>totales[k]>libre[k]).map(k=>({producto:k,cantidad:totales[k]-libre[k]})):[]
  return {reservasParciales,proyectados,totales,faltantes,incorrecta}
}

/** Sólo cambia lo que se enviará en esta salida, nunca el pedido original. */
export function AsignacionParcialEditor({pedidos,cantidades,onChange,libre,disabled=false}:{
  pedidos:PedidoAsignable[]; cantidades:CantidadesElegidas; onChange:(v:CantidadesElegidas)=>void
  libre:StockSnapshot|null;disabled?:boolean
}) {
  const proyeccion=calcularAsignacion(pedidos,cantidades,libre)
  return <section className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm" data-testid="asignacion-parcial">
    <h3 className="font-semibold">Cantidades que van en este embarque</h3>
    <p className="text-xs text-gray-700">El resto queda pendiente en el mismo pedido. Ajusta únicamente lo que llevará el repartidor.</p>
    {!libre&&<p className="text-xs text-amber-800">No hay carga libre verificada. Verifica la carga antes de asignar.</p>}
    {pedidos.map(p=><div key={p.id} className="rounded border bg-white p-2">
      <p className="font-medium">#{p.numero} · {p.nombreNegocioCli||p.nombreCli||'Cliente'}</p>
      {!(p.items?.length)&&<p className="text-xs text-amber-800">Falta el detalle de productos. Actualiza la lista.</p>}
      {(p.items??[]).map(i=>{
        const max=Math.max(0,i.cantPedido-(i.cantEntrega??0)), maxRegalo=Math.max(0,(i.cantRegaloPedido??0)-(i.cantRegaloEntrega??0))
        if(!max&&!maxRegalo)return null
        const value=i.id?cantidades[i.id]??{cantidad:max,regalo:maxRegalo}:{cantidad:max,regalo:maxRegalo}
        const actualizar=(cambio:Partial<typeof value>)=>{if(i.id)onChange({...cantidades,[i.id]:{...value,...cambio}})}
        return <div key={i.id??i.producto} className="mt-2 space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-sm">{etiquetas[i.producto]??i.producto} <span className="text-gray-500">de {max}</span></label>
            <CantidadEditable value={value.cantidad} min={0} max={max} disabled={disabled||!i.id} onCantidad={cantidad=>actualizar({cantidad})} data-testid={`reserva-${p.numero}-${i.producto}`} aria-label={`Asignar ${etiquetas[i.producto]??i.producto} pedido ${p.numero}`} className="w-20 rounded border p-2 text-center"/>
          </div>
          {maxRegalo>0&&<div className="flex flex-wrap items-center justify-between gap-2 text-xs"><span>Regalos de {maxRegalo}</span>
            <CantidadEditable value={value.regalo} min={0} max={maxRegalo} disabled={disabled||!i.id} onCantidad={regalo=>actualizar({regalo})} aria-label={`Asignar regalos pedido ${p.numero} ${i.producto}`} className="w-20 rounded border p-2 text-center"/>
          </div>}
          {(max-value.cantidad+maxRegalo-value.regalo)>0&&<p className="text-xs text-amber-800">Quedan pendientes: {max-value.cantidad} {etiquetas[i.producto]?.toLowerCase()??i.producto}{maxRegalo>value.regalo?` y ${maxRegalo-value.regalo} regalo(s)`:''}.</p>}
        </div>
      })}
    </div>)}
    {proyeccion.faltantes.length>0&&<p role="alert" className="text-red-700">Falta carga: {proyeccion.faltantes.map(f=>`${f.cantidad} ${etiquetas[f.producto].toLowerCase()}`).join(', ')}.</p>}
    {proyeccion.incorrecta&&<p role="alert" className="text-red-700">Cada pedido seleccionado debe llevar al menos una unidad válida. Si no llevará ninguna, quítalo de la selección.</p>}
  </section>
}
