'use client'
import { useCallback, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { CargaPorConciliar } from '@/lib/conciliar-carga-admin'

const LABEL: Record<string,string> = {PACA_AGUA:'Agua',PACA_HIELO:'Hielo',BOTELLON:'Botellones'}
function ConciliarUna({c,onConciliada}:{c:CargaPorConciliar;onConciliada:()=>void}) {
  const [eleccion,setEleccion]=useState<'HISTORIAL'|'REGISTRO'|''>('')
  const [carga,setCarga]=useState('')
  const [evidencia,setEvidencia]=useState('')
  const [guardando,setGuardando]=useState(false)
  const [error,setError]=useState('')
  // Los reintentos de la misma operación conservan su referencia.
  const [referencia,setReferencia]=useState(()=>crypto.randomUUID())
  const delta=c.espejo-c.historial
  async function guardar(){
    if(!eleccion || guardando || evidencia.trim().length<10) return
    setGuardando(true);setError('')
    try{
      const res=await fetch('/api/inventario/cargas-por-conciliar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({embarqueId:c.embarqueId,producto:c.producto,eleccion,...(eleccion==='REGISTRO'?{cargaId:carga}:{}),evidencia:evidencia.trim(),huella:c.huella,referencia})})
      const json=await res.json()
      if(!res.ok||!json.success) throw new Error(json.error?.message??'No se pudo conciliar.')
      onConciliada()
    }catch(e){setError(e instanceof Error?e.message:'No se pudo conciliar.')}
    finally{setGuardando(false)}
  }
  function cambiar(){setReferencia(crypto.randomUUID());setError('')}
  return <div className="rounded-lg border bg-white p-3 space-y-2">
    <p className="font-semibold">Embarque {c.numeroDia} · {c.repartidor} · {LABEL[c.producto]}</p>
    <p className="text-xs text-muted-foreground">{c.fecha}</p>
    <p className="text-sm">Registro del embarque: <b>{c.espejo}</b> · Historial de carga: <b>{c.historial}</b></p>
    {c.invalida ? <p role="alert" className="text-sm text-amber-900">El historial tiene otra inconsistencia. No es posible conciliar sin recuperar la evidencia.</p>:<>
      <fieldset disabled={guardando} className="space-y-2">
        <legend className="text-sm font-medium">¿Cuál cantidad confirma el comprobante?</legend>
        <label className="flex gap-2 items-start text-sm"><input type="radio" name={c.embarqueId+c.producto} checked={eleccion==='HISTORIAL'} onChange={()=>{setEleccion('HISTORIAL');setCarga('');cambiar()}}/> {c.historial} · Historial de carga</label>
        <label className="flex gap-2 items-start text-sm"><input type="radio" name={c.embarqueId+c.producto} checked={eleccion==='REGISTRO'} onChange={()=>{setEleccion('REGISTRO');setCarga(c.cargas.length===1?c.cargas[0].id:'');cambiar()}}/> {c.espejo} · Registro del embarque</label>
        {eleccion==='REGISTRO' && <label className="block text-sm">Carga exacta que confirma el documento
          <select aria-label="Carga exacta" className="block mt-1 border rounded p-2 w-full" value={carga} onChange={e=>{setCarga(e.target.value);cambiar()}}>
            <option value="">Seleccionar</option>{c.cargas.map((x,i)=><option key={x.id} value={x.id} disabled={x.cantidad+delta<0}>Carga {i+1} · {new Date(x.fecha).toLocaleString('es-CO',{timeZone:'America/Bogota'})} · {x.cantidad} → {x.cantidad+delta}</option>)}
          </select>
        </label>}
        <label className="block text-sm">Evidencia revisada (comprobante, registro o documento)
          <textarea className="block mt-1 border rounded p-2 w-full" rows={2} maxLength={500} value={evidencia} onChange={e=>{setEvidencia(e.target.value);cambiar()}} placeholder="Referencia y qué cantidad confirma" />
        </label>
      </fieldset>
      <p className="text-xs text-muted-foreground">No se registrará una venta, movimiento de mercancía ni faltante. Los cierres históricos conservan sus cifras.</p>
      <Button type="button" onClick={()=>void guardar()} disabled={guardando||!eleccion||eleccion==='REGISTRO'&&!carga||evidencia.trim().length<10}>{guardando?'Guardando…':'Confirmar conciliación'}</Button>
      {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
    </>}
  </div>
}

export function ConciliarCargasPanel({fecha,onActualizada}:{fecha:string;onActualizada:()=>void}) {
  const [abierto,setAbierto]=useState(false)
  const [cargas,setCargas]=useState<CargaPorConciliar[]>([])
  const [cargando,setCargando]=useState(false)
  const [error,setError]=useState('')
  const leer=useCallback(async()=>{
    setCargando(true);setError('')
    try{
      const res=await fetch('/api/inventario/cargas-por-conciliar?fecha='+encodeURIComponent(fecha))
      const json=await res.json()
      if(!res.ok||!json.success) throw new Error(json.error?.message??'No se pudo consultar.')
      setCargas(json.cargas)
    }catch(e){setError(e instanceof Error?e.message:'No se pudo consultar.')}
    finally{setCargando(false)}
  },[fecha])
  return <section className="rounded-lg bg-amber-50 p-3 space-y-2" data-testid="conciliar-cargas-panel">
    <Button type="button" variant="outline" aria-expanded={abierto} onClick={()=>{if(!abierto)void leer();setAbierto(!abierto)}}>{abierto?'Ocultar cargas':'Revisar cargas contradictorias'}</Button>
    {abierto&&<>
      {cargando?<p role="status" className="text-sm">Consultando…</p>:error?<p role="alert" className="text-sm">{error} <button type="button" className="underline" onClick={()=>void leer()}>Reintentar</button></p>:cargas.length?cargas.map(c=><ConciliarUna key={c.embarqueId+c.producto+c.huella} c={c} onConciliada={()=>{onActualizada();void leer()}}/>):<p className="text-sm">No hay cargas contradictorias para este período. Si persiste la advertencia, revisa el historial de inventario.</p>}
    </>}
  </section>
}
