/** #1347: proyección de ENTREGA, separada del saldo físico del vehículo.
 * No atribuye ventas, cargos ni stock mediante el vínculo actual del pedido. */
import type { Prisma } from '@prisma/client'
import { emptyStock, type StockSnapshot } from '@/lib/embarque-capacidad'
import { leerEntregasConsulta, type EntregaConsulta } from '@/lib/entregas-consulta'
import { ACCION_ACUMULADO_SALIDA } from '@/lib/entregado-misiones-anteriores'
import { CAPTURA_ENTREGA_PEDIDO, leerMetadata } from '@/lib/entrega-fisica-viva'
import { PRODUCTOS_DISPONIBILIDAD } from './disponibilidad-fisica.service'

type Producto = keyof StockSnapshot
const esProducto = (p: string): p is Producto => (PRODUCTOS_DISPONIBILIDAD as string[]).includes(p)
export interface PedidoConOrigenEntrega {
  id: string
  embarqueId: string | null
  embarqueOrigenId?: string | null
  origen: string
  estadoEntrega: string
  items: Array<{ producto: string; cantEntrega: number; cantRegaloEntrega: number; cantRegaloPedido?: number }>
}
export interface MovimientoParaEntrega {
  embarqueId: string
  tipo: string
  producto: string
  cantidad: number
  metadata: unknown
  sustitucionEntrega?: readonly {id:string}[]
}
export interface EntregasAtribuidasMision {
  entregadasPedidos: StockSnapshot | null
  entregadasVentaLibre: StockSnapshot | null
}

/** null significa explícitamente sin salida de embarque; undefined, no consta. */
function origenFisico(hecho: Pick<EntregaConsulta,'embarqueSalidaId'|'embarqueId'|'regalosPedido'>): string | null | undefined {
  if (hecho.embarqueSalidaId !== undefined) return hecho.embarqueSalidaId
  return hecho.regalosPedido ? hecho.embarqueId : undefined
}
function objeto(v: unknown): Record<string,unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string,unknown> : null
}
function identidadAuditoria(accion: string, datos: string): string | undefined {
  let d: Record<string,unknown> | null
  try { d = objeto(JSON.parse(datos)) } catch { return undefined }
  if (!d) return undefined
  if (accion === 'CREATE') return d.origen === 'VENTA_LIBRE' && d.entregado === true && typeof d.embarqueId === 'string' ? d.embarqueId : undefined
  // La salida legada descubre el pedido, pero no certifica por sí sola el delta.
  if (accion === ACCION_ACUMULADO_SALIDA) return typeof d.embarqueId === 'string' ? d.embarqueId : undefined
  if (!['ENTREGA','ENTREGA_OFICINA'].includes(String(d.accion))) return undefined
  const hecho = objeto(d.consultaEntrega)
  if (!hecho || hecho.version !== 1) return undefined
  if (typeof hecho.embarqueSalidaId === 'string') return hecho.embarqueSalidaId
  if (hecho.embarqueSalidaId === undefined && hecho.regalosPedido === true && typeof hecho.embarqueId === 'string') return hecho.embarqueId
  return undefined
}
const tieneAcumulado = (p: PedidoConOrigenEntrega) => p.items.some(i=>i.cantEntrega > 0 || i.cantRegaloEntrega > 0) || (!p.items.length && !['CANCELADO','ANULADO'].includes(p.estadoEntrega))

/** La misma atribución para cantidades físicas y para valorar el pedido.
 * Un origen físico explícitamente nulo se conserva; nunca se reemplaza por el
 * vínculo comercial, ni por el trabajador o la fecha. */
export function resolverOrigenEntrega(h: EntregaConsulta, p: PedidoConOrigenEntrega,
  nacidasEntregadas: ReadonlyMap<string,string>): string | null | undefined {
  const explicito=origenFisico(h)
  if (explicito !== undefined) {
    if (h.regalosPedido && h.embarqueId && h.embarqueSalidaId !== undefined &&
        h.embarqueSalidaId !== h.embarqueId && h.embarqueSalidaId !== null) return undefined
    return explicito
  }
  // El lector canónico solo emite histórico con cantidades para la venta
  // completamente entregada al nacer, sin ajustes ni otro evento.
  if (p.origen === 'VENTA_LIBRE' && p.embarqueOrigenId &&
      h.fuente === 'HISTORICO' && h.id === `historico:${p.id}` && h.cantidades?.length && !h.incompleto &&
      (p.embarqueId === p.embarqueOrigenId || nacidasEntregadas.get(p.id) === p.embarqueOrigenId)) return p.embarqueOrigenId
  return undefined
}


/** #1375: un hecho canónico completo, registrado y ocurrido antes de CREAR
 * esta misión, no puede ser una salida de ella. Esto excluye solo la misión
 * consultada; no demuestra el origen físico (ni lo convierte en null). Un
 * día impreciso debe terminar antes del nacimiento de la misión. Un origen
 * explícito o contradictorio nunca se corrige por inferencia temporal. */
export function entregaAnteriorAMision(h: EntregaConsulta, creadaAt: Date | undefined): boolean {
  if (!creadaAt || !h.registradoAt || h.fuente !== 'AUDITORIA' || h.incompleto || !h.cantidades?.length ||
      h.embarqueSalidaId !== undefined || h.embarqueId !== undefined || !Number.isFinite(+h.fecha) ||
      !Number.isFinite(+h.registradoAt) || !Number.isFinite(+creadaAt) || +h.registradoAt >= +creadaAt) return false
  if (!h.cantidades.every(l=>Number.isSafeInteger(l.cantidad) && l.cantidad >= 0)) return false
  if (h.precisionDia === true) {
    const inicio = new Date(`${h.fecha.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })}T00:00:00-05:00`)
    return +h.registradoAt >= +inicio && +inicio + 86400000 <= +creadaAt
  }
  return h.precisionDia === false && +h.fecha <= +h.registradoAt && +h.fecha < +creadaAt
}

/** Para el lector legado con regalos: no basta un hecho antiguo aislado.
 * Todas las cantidades acumuladas por producto y naturaleza (precio/regalo)
 * deben tener evidencia completa, de misiones ajenas o de un hecho propio
 * que YA forma parte de la proyección física legada (evitar omitir entregas). */
export function acumuladoConOrigenVerificable(p: PedidoConOrigenEntrega,
  hechos: readonly EntregaConsulta[], embarqueId: string, creadaAt: Date, nacidasEntregadas: ReadonlyMap<string,string>,
  hechosPropiosContados: ReadonlySet<string> = new Set()): boolean {
  const acumulado = new Map<string,{precio:number;regalo:number}>()
  for (const i of p.items) {
    if (!Number.isSafeInteger(i.cantEntrega) || i.cantEntrega < 0 || !Number.isSafeInteger(i.cantRegaloEntrega) || i.cantRegaloEntrega < 0) return false
    const a = acumulado.get(i.producto) ?? {precio:0,regalo:0}
    acumulado.set(i.producto,{precio:a.precio+i.cantEntrega,regalo:a.regalo+i.cantRegaloEntrega})
  }
  const conRegaloEntregado = new Set([...acumulado].filter(([,a])=>a.regalo>0).map(([producto])=>producto))
  if (!hechos.length || new Set(hechos.map(h=>h.id)).size !== hechos.length) return false
  for (const h of hechos) {
    const origen = resolverOrigenEntrega(h,p,nacidasEntregadas)
    if (h.pedidoId!==p.id || h.incompleto || !h.cantidades?.length ||
        (origen===embarqueId && !hechosPropiosContados.has(h.id)) ||
        (origen===undefined && !entregaAnteriorAMision(h,creadaAt))) return false
    for (const l of h.cantidades) {
      const a=acumulado.get(l.producto), regalo=l.cantidadRegalo??0
      if (!a || !Number.isSafeInteger(l.cantidad) || l.cantidad < 0 || !Number.isSafeInteger(regalo) || regalo < 0 || regalo > l.cantidad ||
          (l.cantidadRegalo===undefined && conRegaloEntregado.has(l.producto))) return false
      a.precio-=l.cantidad-regalo; a.regalo-=regalo
      if (a.precio<0 || a.regalo<0) return false
    }
  }
  return [...acumulado.values()].every(a=>a.precio===0&&a.regalo===0)
}

/** Solo los hechos canónicos atribuidos a esta misión. El origen comercial de
 * una venta libre NO demuestra de cuál embarque se despachó. Para un pedido
 * que se vendió en A y se entrega en B, B registra entrega de pedido. */
export function proyectarEntregasAtribuidas({ embarqueId, creadaAt, candidatos, explicitos, nacidasEntregadas, pedidos, hechos, movimientos }: {
  embarqueId:string
  creadaAt?: Date
  candidatos: ReadonlySet<string>
  explicitos: ReadonlySet<string>
  nacidasEntregadas: ReadonlyMap<string,string>
  pedidos: ReadonlyMap<string,PedidoConOrigenEntrega>
  hechos: readonly EntregaConsulta[]
  movimientos: readonly MovimientoParaEntrega[]
}): EntregasAtribuidasMision {
  const entregadasPedidos = emptyStock(), entregadasVentaLibre = emptyStock()
  const sinVerificar = { entregadasPedidos: null, entregadasVentaLibre: null }
  const porPedido = new Map<string,EntregaConsulta[]>()
  for (const h of hechos) {
    if (!candidatos.has(h.pedidoId)) continue
    const items = porPedido.get(h.pedidoId) ?? []
    items.push(h); porPedido.set(h.pedidoId, items)
  }
  for (const id of candidatos) {
    const p=pedidos.get(id), filas=porPedido.get(id) ?? []
    if (!p) return sinVerificar
    const origen = (h: EntregaConsulta) => resolverOrigenEntrega(h,p,nacidasEntregadas)
    const propias=filas.filter(h=>origen(h) === embarqueId)
    // Una parte no atribuida podría pertenecer a esta misión. No repartirla
    // por la fecha, la asignación actual ni por el origen comercial.
    if (filas.some(h=>origen(h) === undefined && !entregaAnteriorAMision(h,creadaAt) && (h.incompleto || !h.cantidades || h.cantidades.some(l=>l.cantidad>0)))) return sinVerificar
    if (!filas.length && tieneAcumulado(p)) return sinVerificar
    if (explicitos.has(id) && !propias.length) return sinVerificar
    // Un pedido liberado con evidencia de pertenencia pero sin ninguna entrega
    // actual verificable (p.ej. snapshot legado) tampoco prueba cero.
    if (p.embarqueId !== embarqueId && !propias.length && !filas.length) return sinVerificar
    for (const h of propias) {
      if (h.incompleto || !h.cantidades?.length) return sinVerificar
      if (h.regalosPedido && h.embarqueId && h.embarqueSalidaId !== undefined && h.embarqueSalidaId !== h.embarqueId) return sinVerificar
      if (p.origen === 'VENTA_LIBRE' && !p.embarqueOrigenId) return sinVerificar
      const destino = p.origen === 'VENTA_LIBRE' && p.embarqueOrigenId === embarqueId ? entregadasVentaLibre : entregadasPedidos
      for (const l of h.cantidades) {
        if (!esProducto(l.producto) || !Number.isSafeInteger(l.cantidad) || l.cantidad < 0) return sinVerificar
        destino[l.producto] += l.cantidad // incluye el regalo una sola vez
      }
    }
  }
  // Una salida agregada de ENTREGA/VENTA_RUTA sin identidad comercial puede
  // ser un cierre histórico o un botellón manual. Si no está cubierta por
  // hechos verificables, no la presentamos falsamente como una venta ni cero.
  const salidas = emptyStock()
  for (const m of movimientos) {
    const meta=leerMetadata(m.metadata)
    if (meta.posCierre || m.sustitucionEntrega?.length || !esProducto(m.producto)) continue
    if (m.tipo === 'ENTREGA' || m.tipo === 'VENTA_RUTA' || (m.tipo === 'PROMOCION' && meta.captura === CAPTURA_ENTREGA_PEDIDO)) {
      if (Number.isSafeInteger(m.cantidad) && m.cantidad>0) salidas[m.producto] += m.cantidad
    }
  }
  if (PRODUCTOS_DISPONIBILIDAD.some(p=>salidas[p] > entregadasPedidos[p] + entregadasVentaLibre[p])) return sinVerificar
  return { entregadasPedidos, entregadasVentaLibre }
}

/** Descubre identidades de pedidos liberados por el ledger o auditoría antes
 * de leer el historial canónico. Los IDs de misión ya están autorizados.
 * Las consultas se acotan por lote/IDs, no son N+1 por tarjeta ni por pedido. */
export async function leerEntregasAtribuidasEnLote(db: Prisma.TransactionClient, ids: readonly string[], actuales: readonly PedidoConOrigenEntrega[], movimientos: readonly MovimientoParaEntrega[], pedidosAdicionales: readonly string[] = [], fechasCreacion: ReadonlyMap<string,Date> = new Map()) {
  const candidatos = new Map(ids.map(id=>[id,new Set<string>()]))
  const explicitos = new Map(ids.map(id=>[id,new Set<string>()]))
  const nacidasEntregadas = new Map<string,string>()
  const pedidos = new Map(actuales.map(p=>[p.id,p]))
  // Los pendientes sin acumulado no necesitan leer todas sus auditorías;
  // las capturas explícitas y liberadas se descubren aparte.
  for (const p of actuales) if (p.embarqueId && tieneAcumulado(p)) candidatos.get(p.embarqueId)?.add(p.id)
  for (const m of movimientos) {
    const meta=leerMetadata(m.metadata)
    if (meta.captura === CAPTURA_ENTREGA_PEDIDO && meta.pedidoId && !meta.posCierre && !m.sustitucionEntrega?.length) {
      candidatos.get(m.embarqueId)?.add(meta.pedidoId)
      explicitos.get(m.embarqueId)?.add(meta.pedidoId)
    }
  }
  if (ids.length) {
    const auditorias=await db.historial.findMany({where:{entidad:'Pedido',accion:{in:['UPDATE','CREATE',ACCION_ACUMULADO_SALIDA]},OR:ids.map(id=>({datos:{contains:id}}))},select:{registroId:true,accion:true,datos:true}})
    for (const a of auditorias) {
      const id=identidadAuditoria(a.accion,a.datos)
      if (id && candidatos.has(id)) {
        candidatos.get(id)!.add(a.registroId); explicitos.get(id)!.add(a.registroId)
        if (a.accion === 'CREATE') nacidasEntregadas.set(a.registroId,id)
      }
    }
  }
  const todos=[...new Set([...candidatos.values()].flatMap(s=>[...s]).concat(pedidosAdicionales))]
  const hechos: EntregaConsulta[]=[]
  for(let i=0;i<todos.length;i+=200) {
    const lote=todos.slice(i,i+200), faltan=lote.filter(id=>!pedidos.has(id))
    const [capturas, recuperados]=await Promise.all([
      leerEntregasConsulta(db,{ids:lote,incluirRegistroAuditoria:true}),
      faltan.length ? db.pedido.findMany({where:{id:{in:faltan}},select:{id:true,embarqueId:true,embarqueOrigenId:true,origen:true,estadoEntrega:true,items:{select:{producto:true,cantEntrega:true,cantRegaloEntrega:true,cantRegaloPedido:true}}}}) : [],
    ])
    hechos.push(...capturas)
    for (const p of recuperados) pedidos.set(p.id,p)
  }
  const hechosPorPedido=new Map<string,EntregaConsulta[]>()
  for (const h of hechos) { const hs=hechosPorPedido.get(h.pedidoId) ?? [];hs.push(h);hechosPorPedido.set(h.pedidoId,hs) }
  const porMision=new Map<string,MovimientoParaEntrega[]>()
  for (const m of movimientos) { const ms=porMision.get(m.embarqueId) ?? [];ms.push(m);porMision.set(m.embarqueId,ms) }
  const resumenes = new Map(ids.map(embarqueId=>[embarqueId,proyectarEntregasAtribuidas({embarqueId,creadaAt:fechasCreacion.get(embarqueId),candidatos:candidatos.get(embarqueId)!,explicitos:explicitos.get(embarqueId)!,nacidasEntregadas,pedidos,hechos:[...candidatos.get(embarqueId)!].flatMap(id=>hechosPorPedido.get(id) ?? []),movimientos:porMision.get(embarqueId) ?? []})]))
  // Solo para consumidores internos en la misma foto de lectura. No serializar
  // pedidos, candidatos ni historiales en la respuesta de tarjetas.
  return { resumenes, candidatos, hechosPorPedido, pedidos, nacidasEntregadas }
}
