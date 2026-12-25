'use client'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useComandoRuta } from '@/hooks/use-comando-ruta'
import { resolverComandoRuta,listarComandosRuta,EVENTO_COMANDO_RUTA,marcarRevisionComandoRuta,continuarVentaIndependiente,resultadoInciertoRuta,type AccionRuta } from '@/lib/db/comando-ruta'

/** Recuperación explícita en la misma sesión. No se reenvía al iniciar sesión
 * ni se muestra el contenido de una operación de otro usuario. */
export function ComandoRutaPendientePanel({ownerId,embarqueId,accion,onDone,targetId,scopeExacto}:{
  ownerId:string;embarqueId:string;accion:AccionRuta;onDone:()=>void;targetId?:string;scopeExacto?:string
}) {
  const {lectura}=useComandoRuta(ownerId,embarqueId,accion,true,targetId,scopeExacto)
  const [enviando,setEnviando]=useState(false)
  const enviandoRef=useRef(false)
  const [error,setError]=useState('')
  if(lectura.estado==='ajeno')return <p role="status" className="mx-3 my-2 rounded-lg bg-amber-50 p-3 text-sm">Hay una operación de {accion.replaceAll('-',' ')} pendiente de otra sesión. Debe verificarla su autor.</p>
  if(lectura.estado!=='propio')return null
  const c=lectura.comando
  const body=JSON.parse(c.body) as {items?:{producto:string;cantidad:number}[];itemsEntregados?:{producto:string;cantidad:number}[];carga?:{producto:string;cantidad:number}[];pagos?:{metodo:string;monto:number}[]}
  const unidades=(body.items??body.itemsEntregados??body.carga??[]).map(i=>i.cantidad+' '+i.producto.toLowerCase().replaceAll('_',' ')).join(' · ')
  const recibido=(body.pagos??[]).reduce((s,p)=>s+p.monto,0)
  const verificar=async()=>{
    if(enviandoRef.current||c.enRevisionAt)return
    enviandoRef.current=true
    setEnviando(true);setError('')
    try {
      const r=await fetch(c.url,{method:'POST',headers:{'Content-Type':'application/json','X-Bambu-Owner-Id':ownerId},credentials:'include',body:c.body,signal:AbortSignal.timeout(10000)})
      const data=await r.json()
      if(!r.ok||!data.success){
        if(!r.ok&&!resultadoInciertoRuta(r.status))await marcarRevisionComandoRuta(c,'La operación requiere revisar el resultado con la oficina.')
        setError(data.error?.message||'Todavía no se confirmó. Consulta a la oficina con esta referencia.');return
      }
      if(data.pagosNoAplicados){await marcarRevisionComandoRuta(c,'La entrega ya consta, pero el cobro no se registró. No vuelvas a cobrar.');return}
      await resolverComandoRuta(c)
      toast.success('Operación verificada. No se duplicó el registro.')
      onDone()
    }catch{setError('No se pudo confirmar. La misma operación sigue guardada.')}
    finally{enviandoRef.current=false;setEnviando(false)}
  }
  const continuar=async()=>{
    if(!window.confirm('La venta anterior seguirá en revisión con toda su evidencia. Continúa solo si es una venta distinta; no vuelvas a cobrar la anterior.'))return
    try{await continuarVentaIndependiente(c);toast.info('La venta anterior quedó en revisión.')}
    catch{setError('No se pudo conservar la revisión. No repitas la operación.')}
  }
  return <section className="mx-3 my-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm" role="status">
    <p className="font-medium">{c.enRevisionAt?'En revisión:':'Pendiente de verificar:'} {c.etiqueta ?? accion.replaceAll('-',' ')}</p>
    {unidades&&<p>{unidades}</p>}{recibido>0&&<p>Recibido anotado: {recibido.toLocaleString('es-CO',{style:'currency',currency:'COP',maximumFractionDigits:0})}</p>}
    <p>{c.enRevisionAt ? c.revisionMotivo || 'Consulta a la oficina; no repitas esta operación.' : 'No repitas esta operación mientras esté pendiente. Puedes continuar otras operaciones independientes.'}</p><p className="break-all text-xs">Ref. {c.offlineId}</p>
    {error&&<p role="alert" className="text-red-700">{error}</p>}
    {!c.enRevisionAt && <button type="button" disabled={enviando} onClick={verificar} className="mt-2 rounded-lg border bg-white px-3 py-2">{enviando?'Verificando…':'Verificar operación pendiente'}</button>}
    {c.enRevisionAt&&c.localEndpoint==='venta-libre'&&!c.targetId&&!c.scope.includes(':revision:')&&<button type="button" onClick={continuar} className="mt-2 rounded-lg border bg-white px-3 py-2">Continuar otra venta independiente</button>}
  </section>
}


export function ComandosRutaAnteriores({ownerId,embarqueActual,onDone}:{
  ownerId:string;embarqueActual?:string;onDone:()=>void
}){
  const [lista,setLista]=useState<{ownerId:string;datos:{embarqueId:string;accion:AccionRuta;targetId?:string;scopeExacto:string}[]}>({ownerId:'',datos:[]})
  useEffect(()=>{
    let vivo=true
    const actualizar=()=>{void listarComandosRuta(ownerId).then(datos=>{if(vivo)setLista({ownerId,datos})}).catch(()=>{})}
    actualizar()
    window.addEventListener(EVENTO_COMANDO_RUTA,actualizar)
    return ()=>{vivo=false;window.removeEventListener(EVENTO_COMANDO_RUTA,actualizar)}
  },[ownerId])
  const propios=(lista.ownerId===ownerId?lista.datos:[]).filter(c=>c.accion!=='recarga' && c.scopeExacto!==embarqueActual+':venta-libre')
  const anteriores=propios.filter(c=>c.embarqueId!==embarqueActual)
  const actuales=propios.filter(c=>c.embarqueId===embarqueActual)
  return <>
    {actuales.map(c=><ComandoRutaPendientePanel key={c.scopeExacto} {...c} ownerId={ownerId} onDone={onDone}/>)}
    {anteriores.length>0&&<section aria-label="Operaciones de viajes anteriores">
      <h2 className="px-3 text-sm font-semibold">Pendientes de viajes anteriores</h2>
      {anteriores.map(c=><ComandoRutaPendientePanel key={c.scopeExacto} {...c} ownerId={ownerId} onDone={onDone}/>)}
    </section>}
  </>
}
