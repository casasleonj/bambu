/**
 * #447 (#443/#444): lo que un pedido ya tenía entregado en misiones ANTERIORES cuando entra a otra.
 *
 * Sin entrega viva no hay evento por pedido: la conciliación del cierre parte del acumulado del pedido (`cXEnt`),
 * que suma todas las misiones. Un parcial reprogramado (5 de 10 en A, 5 en B) contaba 10 en B y fabricaba un
 * «Sobrante sin explicar». Al salir de una misión con algo entregado, el cierre deja en `Historial` cuánto llevaba
 * por producto; la misión siguiente lo descuenta.
 *
 * Registros viejos (`ENTREGA_PARCIAL_CIERRE` sin embarque) solo traen el total: se usan únicamente si el pedido
 * tiene entregas de un solo producto. Sin registro no se descuenta nada (comportamiento anterior).
 */
import type { Prisma } from '@prisma/client'
import { leerEntregasConsulta, type EntregaConsulta } from './entregas-consulta'
import { entregaAnteriorAMision } from './entrega-prueba-temporal'

export const ACCION_ACUMULADO_SALIDA = 'ACUMULADO_SALIDA_MISION'
const ACCION_PARCIAL_VIEJA = 'ENTREGA_PARCIAL_CIERRE'

export const CAMPOS_ENTREGA = ['cPacaAguaEnt', 'cPacaHieloEnt', 'cBotellonFabEnt', 'cBotellonDomEnt', 'cBolsaAguaEnt', 'cBolsaHieloEnt'] as const
export type CampoEntrega = (typeof CAMPOS_ENTREGA)[number]
export type EntregadoPorCampo = Record<CampoEntrega, number>

type Cliente = Pick<Prisma.TransactionClient, 'historial'>

export const ceroEntregado = (): EntregadoPorCampo =>
  Object.fromEntries(CAMPOS_ENTREGA.map((c) => [c, 0])) as EntregadoPorCampo

const leerCampos = (p: Partial<Record<CampoEntrega, unknown>>): EntregadoPorCampo =>
  Object.fromEntries(CAMPOS_ENTREGA.map((c) => [c, Math.max(0, Number(p[c]) || 0)])) as EntregadoPorCampo

export const ENTREGA_MISION_SIN_EVIDENCIA = 'ENTREGA_MISION_SIN_EVIDENCIA'
export const MENSAJE_ENTREGA_MISION_SIN_EVIDENCIA = 'Las entregas y el acumulado de este embarque no coinciden. Revisa su historial antes de asignar, recargar o cerrar.'
export class EvidenciaEntregaMisionError extends Error {
  constructor() { super(ENTREGA_MISION_SIN_EVIDENCIA + ': ' + MENSAJE_ENTREGA_MISION_SIN_EVIDENCIA) }
}

type PruebaMision = { creadaAt: Date; hechos: ReadonlyMap<string, readonly EntregaConsulta[]>; ambiguos: Set<string> }
const productoCampo = { PACA_AGUA:'cPacaAguaEnt', PACA_HIELO:'cPacaHieloEnt', BOLSA_AGUA:'cBolsaAguaEnt', BOLSA_HIELO:'cBolsaHieloEnt' } as const

/** Solo se amplía un snapshot con un desglose completo y coherente. Una
 * evidencia acumulada no es un delta adicional: nunca se suma al snapshot. */
export function ampliarPreviasCanonicas(pedidoId:string, embarqueId:string, actual:EntregadoPorCampo,
  snapshot:EntregadoPorCampo|null, prueba:PruebaMision|undefined, hasta?:Date):EntregadoPorCampo|null {
  if (!prueba || hasta && +hasta<+prueba.creadaAt) return snapshot
  const hechos = prueba.hechos.get(pedidoId) ?? []
  const sinOrigen=(h:EntregaConsulta)=>({...h,embarqueSalidaId:undefined,embarqueId:undefined})
  const contradicho=(h:EntregaConsulta)=>h.embarqueSalidaId!==undefined && h.embarqueSalidaId!==null && h.embarqueId!==undefined && h.embarqueId!==h.embarqueSalidaId
  const previo=(h:EntregaConsulta)=>!contradicho(h) && h.embarqueSalidaId!==embarqueId && h.embarqueId!==embarqueId &&
    entregaAnteriorAMision(sinOrigen(h),prueba.creadaAt)
  // Una pista temporal incompleta activa incertidumbre, no disponibilidad nueva.
  if (!hechos.some(h=>previo({...h,incompleto:false}))) return snapshot
  const total = ceroEntregado(), anteriores = ceroEntregado()
  let botTotal=0, botPrevio=0
  const marcar = () => { prueba.ambiguos.add(pedidoId); return snapshot }
  const sumar = (h:EntregaConsulta, previo:boolean) => {
    if (h.incompleto || !h.cantidades?.length) return false
    for(const l of h.cantidades) {
      if(!Number.isSafeInteger(l.cantidad)||l.cantidad<0||(l.cantidadRegalo??0)!==0) return false
      if(l.producto==='BOTELLON') {botTotal+=l.cantidad;if(previo)botPrevio+=l.cantidad;continue}
      const campo=productoCampo[l.producto as keyof typeof productoCampo]
      if(!campo)return false
      total[campo]+=l.cantidad;if(previo)anteriores[campo]+=l.cantidad
    }
    return true
  }
  if(new Set(hechos.map(h=>h.id)).size!==hechos.length)return marcar()
  for(const h of hechos){
    if(h.pedidoId!==pedidoId)return marcar()
    if(hasta && h.registradoAt && +h.registradoAt>+hasta)continue // no usar hechos registrados después de soltar
    const temprano=previo(h)
    const origen=h.embarqueSalidaId!==undefined?h.embarqueSalidaId:h.regalosPedido?h.embarqueId:undefined
    if(contradicho(h) || !temprano && origen===undefined || origen===embarqueId && entregaAnteriorAMision(sinOrigen(h),prueba.creadaAt))return marcar()
    // Si es explícitamente de otra misión, requiere también prueba temporal:
    // no toda entrega externa ocurrió antes de asignar esta misión.
    if(!temprano && origen!==embarqueId){
      if(!temprano)return marcar()
    }
    if(!sumar(h,temprano||origen!==embarqueId))return marcar()
  }
  const botActual=actual.cBotellonFabEnt+actual.cBotellonDomEnt
  if(botTotal!==botActual || CAMPOS_ENTREGA.filter(c=>c!=='cBotellonFabEnt'&&c!=='cBotellonDomEnt').some(c=>total[c]!==actual[c]))return marcar()
  anteriores.cBotellonFabEnt=Math.min(botPrevio,actual.cBotellonFabEnt)
  anteriores.cBotellonDomEnt=botPrevio-anteriores.cBotellonFabEnt
  if(snapshot && (snapshot.cBotellonFabEnt+snapshot.cBotellonDomEnt>botPrevio||
    CAMPOS_ENTREGA.filter(c=>c!=='cBotellonFabEnt'&&c!=='cBotellonDomEnt').some(c=>snapshot[c]>anteriores[c])))return marcar()
  return anteriores
}

export async function leerHechosPreviasCanonicas(client: Pick<Prisma.TransactionClient,'historial'|'embarqueMovimiento'|'pedido'>,
  ids:readonly string[]):Promise<Map<string,EntregaConsulta[]>> {
  const map = new Map<string,EntregaConsulta[]>()
  for(let i=0;i<ids.length;i+=100){
    for(const h of await leerEntregasConsulta(client,{ids:ids.slice(i,i+100),incluirRegistroAuditoria:true})){
      const hs=map.get(h.pedidoId)??[];hs.push(h);map.set(h.pedidoId,hs)
    }
  }
  return map
}

/** Al salir de la misión `embarqueId` con algo entregado: deja lo acumulado por producto. */
export async function registrarAcumuladoAlSalir(
  client: Cliente, pedido: { id: string; numero?: number | null }, embarqueId: string,
  acumulado: Partial<Record<CampoEntrega, unknown>>, usuarioId?: string | null,
): Promise<void> {
  const a = leerCampos(acumulado)
  if (CAMPOS_ENTREGA.every((c) => a[c] === 0)) return
  await client.historial.create({
    data: {
      entidad: 'Pedido', registroId: pedido.id, accion: ACCION_ACUMULADO_SALIDA,
      datos: JSON.stringify({ pedidoNumero: pedido.numero ?? null, embarqueId, acumulado: a }),
      usuarioId: usuarioId ?? null,
    },
  })
}

function parse(datos: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(datos)
    return v && typeof v === 'object' ? v as Record<string, unknown> : null
  } catch {
    return null
  }
}

/**
 * Lo entregado en misiones anteriores a `embarqueId`, por pedido. Nunca supera el acumulado actual del pedido
 * (una corrección posterior a la baja no deja negativos).
 */
export async function leerEntregadoMisionesAnteriores(
  client: Cliente, embarqueId: string,
  pedidos: Array<{ id: string } & Partial<Record<CampoEntrega, unknown>>>,
  botellonFisico = false,
): Promise<Map<string, EntregadoPorCampo>> {
  const res = new Map<string, EntregadoPorCampo>()
  if (pedidos.length === 0) return res
  const filas = await client.historial.findMany({
    where: { entidad: 'Pedido', registroId: { in: pedidos.map((p) => p.id) }, accion: { in: [ACCION_ACUMULADO_SALIDA, ACCION_PARCIAL_VIEJA] } },
    select: { registroId: true, accion: true, datos: true, fecha: true },
    orderBy: [{ fecha: 'desc' }, { id: 'desc' }],
  })
  return proyectarPrevias(embarqueId, pedidos, agrupar(filas), botellonFisico)
}

function proyectarPrevias(
  embarqueId: string, pedidos: Array<{ id: string } & Partial<Record<CampoEntrega, unknown>>>,
  porPedido: Map<string, Fila[]>, botellonFisico: boolean, prueba?:PruebaMision,
): Map<string, EntregadoPorCampo> {
  const res = new Map<string, EntregadoPorCampo>()
  for (const p of pedidos) {
    const actual=leerCampos(p)
    const base = ampliarPreviasCanonicas(p.id,embarqueId,actual,baseDesdeFilas(porPedido.get(p.id) ?? [], embarqueId, actual, botellonFisico),prueba)
    if (base) res.set(p.id, base)
  }
  return res
}

type Fila = { registroId: string; accion: string; datos: string; fecha: Date }

function agrupar<T extends Fila>(filas: T[]): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const f of filas) {
    const grupo = m.get(f.registroId)
    if (grupo) grupo.push(f)
    else m.set(f.registroId, [f])
  }
  return m
}

/** Lo que el pedido traía de otras misiones según sus registros (más nuevo primero), sin pasar de `actual`. */
function baseDesdeFilas(filas: Fila[], embarqueId: string, actual: EntregadoPorCampo, botellonFisico = false): EntregadoPorCampo | null {
  for (const f of filas) {
    const d = parse(f.datos)
    if (!d) continue
    if (f.accion === ACCION_ACUMULADO_SALIDA) {
      if (d.embarqueId === embarqueId || typeof d.acumulado !== 'object' || !d.acumulado) continue
      const a = leerCampos(d.acumulado as Record<string, unknown>)
      const base = Object.fromEntries(CAMPOS_ENTREGA.map((c) => [c, Math.min(a[c], actual[c])])) as EntregadoPorCampo
      if (botellonFisico) {
        // Una unidad física sigue siendo BOTELLON aunque el espejo histórico
        // la haya clasificado en otro canal. No trasladar dinero ni pedidos.
        const total = Math.min(a.cBotellonFabEnt + a.cBotellonDomEnt, actual.cBotellonFabEnt + actual.cBotellonDomEnt)
        base.cBotellonFabEnt = Math.min(total, actual.cBotellonFabEnt)
        base.cBotellonDomEnt = total - base.cBotellonFabEnt
      }
      return base
    }
    // Registro viejo: solo el total. Los nuevos llevan embarque y van con su ACUMULADO_SALIDA_MISION.
    if ('embarqueId' in d || d.completo === true) continue
    const total = Math.max(0, Number(d.entregadoAcumulado) || 0)
    const conEntrega = CAMPOS_ENTREGA.filter((c) => actual[c] > 0)
    if (total > 0 && conEntrega.length === 1) {
      const base = ceroEntregado()
      base[conEntrega[0]] = Math.min(total, actual[conEntrega[0]])
      return base
    }
    return null
  }
  return null
}

/**
 * QA ronda 4 (R4.2): una entrega PARCIAL en la calle suelta el pedido del embarque en ese momento (PR-1: queda
 * re-planificable), así que el cierre ya no lo ve entre sus pedidos aunque las unidades sí salieron del vehículo.
 * Suma lo que esos pedidos se llevaron en ESTA misión: lo acumulado al soltarse menos lo que traían de antes.
 * Los pedidos con regalo se excluyen (sus entregas en la misión se leen aparte con su desglose).
 */
export async function leerEntregadoPedidosSoltados(
  client: Cliente & Pick<Prisma.TransactionClient, 'pedidoItem'>, embarqueId: string, idsEnEmbarque: string[],
  botellonFisico = false,
): Promise<EntregadoPorCampo> {
  const total = ceroEntregado()
  const propias = (await client.historial.findMany({
    where: { entidad: 'Pedido', accion: ACCION_ACUMULADO_SALIDA, datos: { contains: embarqueId }, registroId: { notIn: idsEnEmbarque } },
    select: { registroId: true, accion: true, datos: true, fecha: true },
    orderBy: [{ fecha: 'desc' }, { id: 'desc' }],
  })).filter((f) => parse(f.datos)?.embarqueId === embarqueId)
  if (propias.length === 0) return total
  const ultima = new Map<string, Fila>()
  for (const f of propias) if (!ultima.has(f.registroId)) ultima.set(f.registroId, f)

  const conRegalo = new Set((await client.pedidoItem.findMany({
    where: { pedidoId: { in: [...ultima.keys()] }, cantRegaloPedido: { gt: 0 } }, select: { pedidoId: true },
  })).map((i) => i.pedidoId))
  const anteriores = agrupar(await client.historial.findMany({
    where: { entidad: 'Pedido', registroId: { in: [...ultima.keys()] }, accion: { in: [ACCION_ACUMULADO_SALIDA, ACCION_PARCIAL_VIEJA] } },
    select: { registroId: true, accion: true, datos: true, fecha: true },
    orderBy: [{ fecha: 'desc' }, { id: 'desc' }],
  }))
  return proyectarSoltados(embarqueId, ultima, conRegalo, anteriores, botellonFisico)
}

function proyectarSoltados(
  embarqueId: string, ultima: Map<string, Fila>, conRegalo: Set<string>,
  anteriores: Map<string, Fila[]>, botellonFisico: boolean, prueba?:PruebaMision,
): EntregadoPorCampo {
  const total = ceroEntregado()
  for (const [pedidoId, f] of ultima) {
    if (conRegalo.has(pedidoId)) continue
    const alSoltarse = leerCampos(((parse(f.datos)?.acumulado) ?? {}) as Record<string, unknown>)
    const previas = (anteriores.get(pedidoId) ?? []).filter((x) => x.fecha < f.fecha)
    const base = ampliarPreviasCanonicas(pedidoId,embarqueId,alSoltarse,baseDesdeFilas(previas, embarqueId, alSoltarse, botellonFisico),prueba,f.fecha) ?? ceroEntregado()
    for (const c of CAMPOS_ENTREGA) total[c] += Math.max(0, alSoltarse[c] - base[c])
  }
  return total
}

/** #1347: la misma atribución previa/soltada, para misiones de una página.
 * Las consultas de historial son por lote; el JSON legado se contrasta por
 * identidad exacta (no se atribuye por coincidencia textual parcial). */
export async function leerEntregasLegadasMisiones(
  client: Cliente & Pick<Prisma.TransactionClient, 'pedidoItem'>,
  misiones: ReadonlyArray<{
    embarqueId: string
    pedidos: Array<{ id: string } & Partial<Record<CampoEntrega, unknown>>>
    idsEnEmbarque: string[]
    creadaAt?:Date
  }>,
  botellonFisico = false,
  obtenerHechos?: (ids:string[])=>Promise<ReadonlyMap<string,readonly EntregaConsulta[]>>,
) {
  if (!misiones.length) return new Map<string, { previas: Map<string, EntregadoPorCampo>; soltados: EntregadoPorCampo; ambiguos:Set<string> }>()
  const actuales = new Map(misiones.map(m => [m.embarqueId, new Set(m.idsEnEmbarque)]))
  const propias = await client.historial.findMany({
    where: { entidad: 'Pedido', accion: ACCION_ACUMULADO_SALIDA,
      OR: misiones.map(m => ({ datos: { contains: m.embarqueId } })) },
    select: { registroId: true, accion: true, datos: true, fecha: true },
    orderBy: [{ fecha: 'desc' }, { id: 'desc' }],
  })
  const porMision = new Map<string, Map<string, Fila>>()
  for (const f of propias) {
    const id = parse(f.datos)?.embarqueId
    if (typeof id !== 'string' || !actuales.has(id) || actuales.get(id)!.has(f.registroId)) continue
    const ultima = porMision.get(id) ?? new Map<string, Fila>()
    if (!ultima.has(f.registroId)) ultima.set(f.registroId, f)
    porMision.set(id, ultima)
  }
  const soltados = [...new Set([...porMision.values()].flatMap(m => [...m.keys()]))]
  const ids = [...new Set([...soltados, ...misiones.flatMap(m => m.pedidos.map(p => p.id))])]
  const [regalos, filas] = await Promise.all([
    soltados.length ? client.pedidoItem.findMany({ where: { pedidoId: { in: soltados }, cantRegaloPedido: { gt: 0 } }, select: { pedidoId: true } }) : [],
    ids.length ? client.historial.findMany({
      where: { entidad: 'Pedido', registroId: { in: ids }, accion: { in: [ACCION_ACUMULADO_SALIDA, ACCION_PARCIAL_VIEJA] } },
      select: { registroId: true, accion: true, datos: true, fecha: true },
      orderBy: [{ fecha: 'desc' }, { id: 'desc' }],
    }) : [],
  ])
  const conRegalo = new Set(regalos.map(g => g.pedidoId))
  const hechos = agrupar(filas)
  const candidatos=[...new Set([...soltados.filter(id=>!conRegalo.has(id)),...misiones.flatMap(m=>m.pedidos.filter(p=>CAMPOS_ENTREGA.some(c=>Number(p[c])>0)).map(p=>p.id))])]
  const canonicos=obtenerHechos && candidatos.length ? await obtenerHechos(candidatos):undefined
  return new Map(misiones.map(m => {
    const ambiguos=new Set<string>()
    const prueba=canonicos&&m.creadaAt?{creadaAt:m.creadaAt,hechos:canonicos,ambiguos}:undefined
    return [m.embarqueId, {
      previas: proyectarPrevias(m.embarqueId, m.pedidos, hechos, botellonFisico,prueba),
      soltados: proyectarSoltados(m.embarqueId, porMision.get(m.embarqueId) ?? new Map(), conRegalo, hechos, botellonFisico,prueba),
      ambiguos,
    }]
  }))
}

/** El pedido con su acumulado menos lo de misiones anteriores (lo que cuenta para ESTA misión). */
export function restarMisionesAnteriores<T extends Partial<Record<CampoEntrega, unknown>>>(pedido: T, previas?: Partial<EntregadoPorCampo> | null): T {
  if (!previas) return pedido
  const out = { ...pedido } as Record<string, unknown>
  for (const c of CAMPOS_ENTREGA) out[c] = Math.max(0, (Number(pedido[c]) || 0) - (Number(previas[c]) || 0))
  return out as T
}
