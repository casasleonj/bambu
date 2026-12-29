import { CantidadEditable } from '../../../cantidad-editable'
import { useEffect, useRef, useState } from 'react'
import { getProductoIconConfig } from '@/lib/producto-iconos'
import type { VentaLibre, Pedido } from './types'
import { CobroPedidoEditor } from './cobro-pedido-editor'
import { formatCurrency } from '@/lib/utils'
import { calcularMontoPagado } from './types'
import { validarVentaLibre, totalVentaLibre, type PreciosVentaLibre } from './cierre-logic'
import { PRODUCT_CODES, type ProductCode } from '@/modules/embarques/domain/value-objects/Carga'

const CAMPOS = { PACA_AGUA:'cPacaAgua', PACA_HIELO:'cPacaHielo', BOTELLON:'cBotellonDom', BOLSA_AGUA:'cBolsaAgua', BOLSA_HIELO:'cBolsaHielo' } as const
export function cantidadInicialAdicional(producto?: string): Partial<VentaLibre> {
  return producto && (PRODUCT_CODES as readonly string[]).includes(producto)
    ? { [CAMPOS[producto as ProductCode]]: 1 } : {}
}
export const esAdicional = (v: VentaLibre) => v.preciosAdicionalEsperados !== undefined
export function itemsAdicionales(v: VentaLibre) {
  return PRODUCT_CODES.map(producto=>({producto,cantidad:v[CAMPOS[producto]] + (producto==='BOTELLON'?v.cBotellonFab:0)})).filter(i=>i.cantidad>0)
}
export function claveAdicional(v: VentaLibre) { return JSON.stringify(itemsAdicionales(v)) }
export function preciosAdicionales(v:VentaLibre):PreciosVentaLibre { return Object.fromEntries((v.preciosAdicionalEsperados??[]).map(p=>[p.producto,p.precio])) }
function cotizacionCompleta(v: VentaLibre): boolean {
  const items=itemsAdicionales(v)
  return items.length>0 && !!v.preciosAdicionalEsperados?.length && !!v.disponibleAdicional &&
    items.every(i=>{
      const linea=v.preciosAdicionalEsperados?.find(p=>p.producto===i.producto)
      const libre=v.disponibleAdicional?.[i.producto]
      return typeof linea?.precio==='number' && Number.isFinite(linea.precio) && linea.precio>=0 &&
        typeof libre==='number' && Number.isFinite(libre) && libre>=i.cantidad
    })
}
export function motivosAdicionales(ventas: VentaLibre[]): string[] {
  const extras=ventas.filter(esAdicional)
  const cantidades=ventas.flatMap(itemsAdicionales)
  return extras.flatMap(v=>{
    if (!cotizacionCompleta(v)) return ['Verifica los productos y disponibilidad del adicional.']
    const faltan=itemsAdicionales(v).some(i=>cantidades.filter(c=>c.producto===i.producto).reduce((s,c)=>s+c.cantidad,0)>Math.max(0,v.disponibleAdicional?.[i.producto]??0))
    return [...(faltan?['No hay mercancía libre suficiente para todos los adicionales y ventas libres.']:[]),...validarVentaLibre(v,totalVentaLibre(v,preciosAdicionales(v)))]
  })
}

type Producto = {codigo:string;nombre:string}
type Cotizacion = { libre: boolean; precios: Array<{producto:string;precio:number}>|null; disponible:Record<string,number>; negocioId:string|null }
export function AdicionalCierre({ pedido, embarqueId, venta, productos, originales = {}, accionFilaDisponible = false, onAgregar, onCambiar, onCotizar, onQuitar }: {
  pedido: Pedido; embarqueId:string; venta?:VentaLibre; productos:Producto[]; originales?:Record<string,number>; accionFilaDisponible?:boolean;
  onAgregar:()=>void; onCambiar:(c:Partial<VentaLibre>)=>void;
  onCotizar:(id:string, clave:string, cotizacion:Partial<VentaLibre>)=>void; onQuitar:()=>void
}) {
  const opciones = productos.filter((p):p is Producto&{codigo:ProductCode}=>(PRODUCT_CODES as readonly string[]).includes(p.codigo))
  const [error,setError]=useState('')
  const [reintento,setReintento]=useState(0)
  const [editandoCantidad,setEditandoCantidad]=useState<ProductCode|null>(null)
  const panelRef = useRef<HTMLElement>(null)
  const tituloRef = useRef<HTMLHeadingElement>(null)
  const antesAbierto = useRef(!!venta)
  const abierto = !!venta
  useEffect(() => {
    if (abierto && !antesAbierto.current) {
      // El botón de la fila desaparece al abrir el editor: trasladar el foco
      // al título y mostrarlo, sin abrir teclado ni saltar al volver de otro paso.
      panelRef.current?.scrollIntoView?.({ block:'nearest' })
      tituloRef.current?.focus({ preventScroll:true })
    }
    antesAbierto.current = abierto
  }, [abierto])
  const clave=venta?claveAdicional(venta):''
  useEffect(()=>{
    if(!clave || clave==='[]') return
    const abort=new AbortController()
    const t=setTimeout(async()=>{
      try{
        const r=await fetch(`/api/pedidos/${encodeURIComponent(pedido.id)}/extra-ruta/preview`,{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({embarqueId,items:JSON.parse(clave)}),signal:abort.signal})
        const data=await r.json() as Cotizacion & {error?:string|{message?:string}}
        if(abort.signal.aborted)return
        if (!r.ok || data.negocioId !== (pedido.negocioId ?? null)) throw new Error((typeof data.error==='string'?data.error:data.error?.message)||'No se pudo verificar el adicional.')
        if (!data.libre) {
          const solicitados = JSON.parse(clave) as Array<{producto:string;cantidad:number}>
          const detalle = solicitados.flatMap(i => {
            const libre = data.disponible?.[i.producto]
            if (typeof libre !== 'number' || !Number.isFinite(libre) || libre >= i.cantidad) return []
            return [`${getProductoIconConfig(i.producto).label}: ${Math.max(0,libre)} disponibles`]
          }).join(' · ')
          throw new Error('No hay mercancía libre suficiente.' + (detalle ? ' ' + detalle + '.' : ''))
        }
        const solicitado=JSON.parse(clave) as Array<{producto:string;cantidad:number}>
        if (!data.precios?.length || !solicitado.every(i=>{
          const p=data.precios?.find(x=>x.producto===i.producto)
          const libre=data.disponible?.[i.producto]
          return typeof p?.precio==='number' && Number.isFinite(p.precio) && p.precio>=0 &&
            typeof libre==='number' && Number.isFinite(libre) && libre>=i.cantidad
        })) throw new Error('No se pudo verificar el precio y la disponibilidad del adicional.')
        onCotizar(pedido.id,clave,{preciosAdicionalEsperados:data.precios,disponibleAdicional:data.disponible});setError('')
      }catch(e){if(!abort.signal.aborted){onCotizar(pedido.id,clave,{preciosAdicionalEsperados:[],disponibleAdicional:undefined});setError(e instanceof Error?e.message:'No se pudo verificar el adicional.')}}
    },250)
    return ()=>{clearTimeout(t);abort.abort()}
  },[clave,embarqueId,pedido.id,pedido.negocioId,onCotizar,reintento])
  if(!opciones.length && !venta)return null
  if(!venta)return <button type="button" onClick={onAgregar} className="mb-3 min-h-11 text-sm font-medium text-blue-700 underline underline-offset-2">{accionFilaDisponible ? '+ Otro producto' : 'El cliente pidió más'}</button>
  const lineas=itemsAdicionales(venta)
  // El campo no desaparece cuando el usuario borra una cantidad para
  // escribir otra: cero ya invalida la cotización, pero conserva el foco.
  const visibles = editandoCantidad && !lineas.some(i=>i.producto===editandoCantidad)
    ? [...lineas, { producto: editandoCantidad, cantidad: 0 }]
    : lineas
  const precios=preciosAdicionales(venta)
  const total=totalVentaLibre(venta,precios)
  const verificado=cotizacionCompleta(venta)
  const recibido=calcularMontoPagado(venta.pagos)
  const excede=verificado && recibido>total+0.01
  function cambiar(producto:ProductCode,cantidad:number){
    if(!Number.isFinite(cantidad))return
    setError('');onCambiar({[CAMPOS[producto]]:Math.max(0,Math.min(10000,Math.trunc(cantidad))),preciosAdicionalEsperados:[],disponibleAdicional:undefined})
  }
  return <section ref={panelRef} className="mb-3 space-y-2 rounded-lg border p-3" data-testid={`adicional-cierre-${pedido.numero}`}>
    <div className="flex flex-wrap justify-between gap-2"><h3 ref={tituloRef} tabIndex={-1} className="font-semibold text-sm">El cliente pidió más</h3><button type="button" onClick={()=>{setError('');setEditandoCantidad(null);onQuitar()}} className="text-sm text-red-700 min-h-11">Quitar adicional</button></div>
    <p className="text-xs text-gray-600">Venta adicional de este cliente o negocio, vinculada al pedido. Se registra al confirmar el cierre; no modifica el pedido ni su factura original.</p>
    <div className="flex items-center gap-2"><label className="text-sm flex-1 min-w-0">Producto adicional<select aria-label="Producto adicional" className="block w-full border rounded-lg h-11 text-sm" value="" onChange={e=>{const code=e.target.value as ProductCode|'';if(code)cambiar(code,1)}}><option value="">Seleccionar producto</option>{opciones.filter(p=>!visibles.some(i=>i.producto===p.codigo)).map(p=><option key={p.codigo} value={p.codigo}>{p.nombre}</option>)}</select></label></div>
    {visibles.map(i=><div className="grid grid-cols-[minmax(0,1fr)_64px_minmax(0,1fr)] gap-x-2 gap-y-1 items-center text-sm" key={i.producto}>
      <span className="min-w-0 break-words">{opciones.find(p=>p.codigo===i.producto)?.nombre??i.producto}</span>
      <label className="text-xs">Cantidad
        <CantidadEditable min={0} max={10000} aria-label={`Cantidad adicional ${i.producto}`} value={i.cantidad}
          onFocus={()=>setEditandoCantidad(i.producto)} onBlur={()=>setEditandoCantidad(null)}
          onCantidad={v=>cambiar(i.producto,v)} className="block min-w-0 w-full border rounded-lg h-10 px-2" />
      </label>
      <span className="text-right text-xs">{verificado?`${formatCurrency(precios[i.producto]??0)} c/u`:'Precio por verificar'}</span>
      {i.cantidad>0 && <div className="col-span-3 text-xs text-slate-700" data-testid={`adicional-unidades-${i.producto}`}>
        Por registrar: {originales[i.producto]??0} del pedido + {i.cantidad} adicional = {(originales[i.producto]??0)+i.cantidad} unidades por registrar en este cierre.
        {verificado && <span className="block text-emerald-800" data-testid={`adicional-libre-${i.producto}`}>Disponible antes del adicional: {venta.disponibleAdicional![i.producto]}.</span>}
      </div>}
    </div>)}
    {lineas.length>0 && !verificado && !error && <p role="status" className="text-sm text-gray-600">Verificando precio y mercancía libre…</p>}
    {error && <div role="alert" className="rounded bg-amber-50 p-2 text-sm text-amber-900">{error} <button type="button" onClick={()=>{setError('');setReintento(n=>n+1)}} className="underline">Reintentar</button></div>}
    {verificado && <div className="rounded bg-gray-50 p-2 text-sm flex justify-between"><span>Venta adicional</span><strong>{formatCurrency(total)}</strong></div>}
    {lineas.length>0 && <p className="text-xs text-gray-600">Solo dinero no registrado antes; no repitas el cobro del pedido original.</p>}
    {!lineas.length && recibido>0 && <p role="status" className="text-xs text-amber-800">Hay un cobro anotado sin unidades adicionales. Corrige las cantidades y verifica el precio, o retira el monto antes de continuar.</p>}
    {(lineas.length>0 || recibido>0) && <CobroPedidoEditor titulo="Cobro del adicional" pagos={venta.pagos} onChange={pagos=>onCambiar({pagos})} disabled={!verificado} permitirQuitarBorrador={!verificado}/>}
    {excede ? <p role="alert" className="rounded bg-amber-50 p-2 text-sm text-amber-900">El cobro del adicional supera su valor en {formatCurrency(recibido-total)}. Revisa el monto anotado.</p> : verificado && <div className="text-sm flex justify-between"><span>Saldo pendiente del adicional</span><strong>{formatCurrency(Math.max(0,total-recibido))}</strong></div>}
  </section>
}
