import { offlineDb, type ComandoRutaPendiente } from './offline'

export type AccionRuta = 'venta-libre' | 'entregar-pedido' | 'recarga' | 'corregir-precio'
const scope = (embarqueId: string, accion: AccionRuta,targetId?:string) => embarqueId + ':' + accion + (targetId?':'+targetId:'')
export const EVENTO_COMANDO_RUTA = 'bambu:comando-ruta'
const avisar = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENTO_COMANDO_RUTA)) }

export type LecturaComandoRuta = { estado: 'libre' | 'ajeno' } | { estado: 'propio'; comando: ComandoRutaPendiente }

export async function leerComandoRuta(ownerId: string, embarqueId: string, accion: AccionRuta,targetId?:string,scopeExacto?:string): Promise<LecturaComandoRuta> {
  if (!ownerId || !embarqueId) throw new Error('No se pudo verificar la sesión del comando.')
  const c = await offlineDb.comandosRuta.get(scopeExacto??scope(embarqueId, accion,targetId))
  if (!c) return { estado: 'libre' }
  if (c.ownerId !== ownerId) return { estado: 'ajeno' }
  return { estado: 'propio', comando: c }
}

/** Solo índices/identificadores propios; no se devuelven fotos ni payloads
 * de misiones ajenas ni se envía nada automáticamente. */
export async function listarComandosRuta(ownerId:string):Promise<{embarqueId:string;accion:AccionRuta;targetId?:string;scopeExacto:string}[]>{
  if(!ownerId)return []
  const registros=await offlineDb.comandosRuta.where('ownerId').equals(ownerId).toArray()
  return registros.filter(c=>c.localEndpoint!=='corregir-precio').sort((a,b)=>+a.createdAt-+b.createdAt).map(c=>({
    embarqueId:c.embarqueId??c.scope.split(':')[0],
    accion:c.localEndpoint as AccionRuta,targetId:c.targetId,scopeExacto:c.scope,
  }))
}

/** Persistir ANTES del envío; no depende del resultado del request ni de si el
 * operador recarga la página. La clave de alcance arbitra también entre pestañas. */
export async function conservarComandoRuta(input: {
  ownerId: string; embarqueId: string; accion: AccionRuta; url: string
  body: unknown; offlineId: string; targetId?: string; etiqueta?: string
}): Promise<ComandoRutaPendiente> {
  if (!input.ownerId || !input.embarqueId || !input.offlineId) throw new Error('No se pudo identificar el comando.')
  const registro: ComandoRutaPendiente = {
    scope: scope(input.embarqueId, input.accion,input.targetId), ownerId: input.ownerId,embarqueId:input.embarqueId,
    url: input.url, body: JSON.stringify(input.body), offlineId: input.offlineId,
    localEndpoint: input.accion, targetId: input.targetId, etiqueta: input.etiqueta, createdAt: new Date(),
  }
  const c = await offlineDb.transaction('rw', offlineDb.comandosRuta, async () => {
    const previo = await offlineDb.comandosRuta.get(registro.scope)
    if (previo) {
      if(previo.enRevisionAt)throw new Error('Esta operación está en revisión. No vuelvas a registrar el mismo pedido o cobro.')
      if (previo.ownerId !== registro.ownerId || previo.offlineId !== registro.offlineId ||
        previo.url !== registro.url || previo.body !== registro.body)
        throw new Error('Hay una operación pendiente de verificar. No registres otra antes de revisar su resultado.')
      return previo
    }
    await offlineDb.comandosRuta.add(registro)
    return registro
  })
  avisar()
  return c
}

export async function resolverComandoRuta(registro: ComandoRutaPendiente): Promise<void> {
  await offlineDb.transaction('rw', offlineDb.comandosRuta, async () => {
    const actual = await offlineDb.comandosRuta.get(registro.scope)
    if (actual?.ownerId === registro.ownerId && actual.offlineId === registro.offlineId && actual.url === registro.url && actual.body === registro.body)
      await offlineDb.comandosRuta.delete(registro.scope)
  })
  avisar()
}

/** Fallos 0 y 5xx no prueban que el servidor no haya guardado.
 * Un rechazo inicial 4xx sí permite corregir; un reintento de estado incierto no. */
export const resultadoInciertoRuta = (status: number) => !Number.isFinite(status) || status < 400 || status >= 500 || [401,403,429].includes(status)

/** El conflicto no acredita que la operación se haya guardado ni que no.
 * Conserva evidencia exacta y bloquea únicamente el mismo pedido/origen o la recarga. */
export async function marcarRevisionComandoRuta(registro:ComandoRutaPendiente,motivo:string):Promise<void>{
 await offlineDb.transaction('rw',offlineDb.comandosRuta,async()=>{
  const c=await offlineDb.comandosRuta.get(registro.scope)
  if(c && c.ownerId===registro.ownerId && c.offlineId===registro.offlineId && c.body===registro.body && c.url===registro.url)
   await offlineDb.comandosRuta.put({...c,enRevisionAt:c.enRevisionAt??new Date(),revisionMotivo:motivo})
 })
 avisar()
}

/** Solo una venta anónima no tiene pedido/origen que proteger. Tras confirmar
 * que se continuará una operación independiente, guardar la revisión con
 * referencia propia y liberar el espacio de nueva venta; jamás borrar evidencia. */
export async function continuarVentaIndependiente(registro:ComandoRutaPendiente):Promise<void>{
 if(registro.localEndpoint!=='venta-libre'||registro.targetId||!registro.enRevisionAt||registro.scope.includes(':revision:'))throw new Error('La operación ligada no puede liberarse sin revisión de oficina.')
 await offlineDb.transaction('rw',offlineDb.comandosRuta,async()=>{
  const c=await offlineDb.comandosRuta.get(registro.scope)
  if(!c||c.ownerId!==registro.ownerId||c.offlineId!==registro.offlineId||c.body!==registro.body||!c.enRevisionAt)return
  await offlineDb.comandosRuta.put({...c,scope:c.scope+':revision:'+c.offlineId})
  await offlineDb.comandosRuta.delete(c.scope)
 })
 avisar()
}
