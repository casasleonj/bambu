import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { CerrarEmbarqueInput } from '../../application/dto'
import type { PedidoRawInput } from './procesar-pedido.service'
import { leerCapacidadComprometida, CompromisoFisicoError } from './compromiso-fisico.service'
import { PRODUCTOS_DISPONIBILIDAD } from './disponibilidad-fisica.service'
import { isConsumidorFinalCanonical } from '@/lib/cliente-canonical'

/** Solo C2: el enlace histórico de una venta libre por sí solo no certifica
 * que fue anotada como adicional de una fila del mismo embarque. */
export async function validarAdicionalesCierre(tx: Prisma.TransactionClient, input: CerrarEmbarqueInput, pedidos: readonly PedidoRawInput[], rol?: string) {
  const ventas = input.ventasLibres ?? []
  const extras = ventas.filter(v => v.preciosAdicionalEsperados !== undefined)
  if (!extras.length) return
  if(!input.dryRun && !input.offlineId?.trim()) throw new Error('ADICIONAL_REPLAY_DISTINTO: El adicional necesita una referencia de cierre.')
  if (rol !== 'ADMIN' && rol !== 'ASISTENTE') throw new Error('ADICIONAL_ORIGEN_INVALIDO: No puedes registrar adicionales en este cierre.')
  const codigos = [...new Set(extras.flatMap(v=>PRODUCTOS_DISPONIBILIDAD.filter(p=>cantidadesVenta(v)[p]>0)))]
  const activos = new Set((await tx.producto.findMany({where:{codigo:{in:codigos},activo:true,aplicaDomicilio:true},select:{codigo:true}})).map(p=>p.codigo))
  if(codigos.some(c=>!activos.has(c))) throw new Error('ADICIONAL_ORIGEN_INVALIDO: El producto adicional no está habilitado para domicilio.')
  const vistos = new Set<string>()
  for (const extra of extras) {
    const origen = pedidos.find(p => p.id === extra.pedidoOrigenId)
    if (!origen || origen.embarqueId !== input.id || origen.clienteId !== extra.clienteId || origen.negocioId !== (extra.negocioId ?? null) ||
        isConsumidorFinalCanonical(origen.clienteId) || ['CANCELADO','ANULADO'].includes(origen.estadoEntrega) || ['CANCELADO','ANULADO'].includes(origen.estado))
      throw new Error('ADICIONAL_ORIGEN_INVALIDO: El adicional debe pertenecer al mismo pedido, cliente y negocio de este embarque.')
    if (origen.reservaParcialEmbarque) throw new Error('ADICIONAL_ORIGEN_INVALIDO: El pedido tiene cantidades pendientes de asignación. Replanifica el pedido original antes de crear un adicional.')
    if (vistos.has(origen.id)) throw new Error('ADICIONAL_DUPLICADO: Agrupa los productos adicionales de cada pedido en una sola venta.')
    vistos.add(origen.id)
    if (extra.cBotellonFab > 0 || !Object.values(cantidadesVenta(extra)).some(q=>q>0))
      throw new Error('ADICIONAL_ORIGEN_INVALIDO: Revisa los productos adicionales de domicilio.')
    // #1348: no habilitar un medio que no tiene débito de saldo acreditado en este flujo nuevo.
    if (extra.pagos.some(p=>p.metodo==='BONO' && p.monto>0)) throw new Error('ADICIONAL_PAGO_INVALIDO: El saldo a favor no se puede aplicar desde este cierre.')
  }
  // El use case ya tomó PEDIDO y EMBARQUE_CARGA. Nunca se promueve una
  // reasignación desde aquí. Todos los borradores compiten por la misma carga.
  let capacidad
  try { capacidad = await leerCapacidadComprometida(tx, input.id) }
  catch (e) { if (e instanceof CompromisoFisicoError) throw new Error('ADICIONAL_SIN_DISPONIBILIDAD: '+e.message); throw e }
  if (!capacidad) throw new Error('ADICIONAL_SIN_DISPONIBILIDAD: No hay carga física verificada para el adicional.')
  const cuantias = ventas.map(cantidadesVenta)
  for (const producto of PRODUCTOS_DISPONIBILIDAD) {
    const total = cuantias.reduce((s,c)=>s+c[producto],0)
    if (total > Math.max(0,capacidad.disponible[producto]))
      throw new Error('ADICIONAL_SIN_DISPONIBILIDAD: No alcanza la mercancía libre en el embarque. Revisa los adicionales y ventas libres.')
  }
}

function cantidadesVenta(v: NonNullable<CerrarEmbarqueInput['ventasLibres']>[number]) {
  return { PACA_AGUA:v.cPacaAgua||0, PACA_HIELO:v.cPacaHielo||0, BOTELLON:(v.cBotellonFab||0)+(v.cBotellonDom||0), BOLSA_AGUA:v.cBolsaAgua||0, BOLSA_HIELO:v.cBolsaHielo||0 }
}

/** Comparación cotización vs precios actuales, nunca usa el precio del cliente para escribir. */
export function coincidenPreciosCotizados(esperados: readonly {producto:string;precio:number}[], reales: readonly {codigo:string;precio:number}[]) {
  const map = new Map(esperados.map(p=>[p.producto,p.precio]))
  return map.size === esperados.length && map.size === reales.length && reales.every(r=>map.get(r.codigo)===r.precio)
}
export function cotejarPreciosAdicional(esperados: readonly {producto:string;precio:number}[], reales: readonly {codigo:string;precio:number}[]) {
  if (!coincidenPreciosCotizados(esperados, reales))
    throw new Error('ADICIONAL_PRECIO_CAMBIO: Cambió el precio del adicional. Revisa los precios antes de cerrar.')
}

/** La evidencia usa el cierre entero y actor, nunca el precio propuesto como autoridad.
 * Los campos llegan normalizados por el mismo adaptador para preview y ejecución. */
export function huellaAdicionalCierre(input:CerrarEmbarqueInput,actor?:string):string|undefined {
  if(!input.ventasLibres?.some(v=>v.preciosAdicionalEsperados!==undefined)) return undefined
  return createHash('sha256').update(JSON.stringify({actor,comando:input},(_k,v:unknown)=>v && typeof v==='object' && !Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))):v)).digest('hex')
}

export async function verificarReplayAdicional(tx:Prisma.TransactionClient,input:CerrarEmbarqueInput,actor?:string) {
  const huella=huellaAdicionalCierre(input,actor)
  const evidencia=await tx.historial.findFirst({where:{entidad:'Embarque',registroId:input.id,accion:'UPDATE',datos:{contains:'"huellaAdicionalCierre":'}},select:{datos:true}})
  if(!evidencia && !huella) return // cierre legado: contrato anterior
  const esperado:unknown=evidencia?.datos?JSON.parse(evidencia.datos):null
  if(!huella || !esperado || typeof esperado!=='object' || !('huellaAdicionalCierre' in esperado) || esperado.huellaAdicionalCierre!==huella)
    throw new Error('ADICIONAL_REPLAY_DISTINTO: Esta referencia de cierre ya corresponde a otros datos. Revisa el embarque cerrado.')
}
