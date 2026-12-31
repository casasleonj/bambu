/** #1347: valoración de lectura de las porciones del pedido. No crea una
 * segunda cartera. El total/saldo siguen siendo los del pedido y el reparto
 * de lo pagado usa el FIFO canónico. Una atribución incompleta no vale cero. */
import { leerReservaParcial, pendienteReservado } from './reserva-parcial.service'
import { asignarPagoFIFO, type EntregaExigibleCalc } from '@/lib/entregas-exigibles'
import { importeEntregaCentavos, importeLineaCentavos } from '@/shared/domain/unit-price'
import { valorEntregadoPedidoCentavos } from '@/lib/valor-entregado-pedido'
import type { EntregaConsulta } from '@/lib/entregas-consulta'
import { diaBogota } from '@/lib/cobro-clasificacion'

export interface PedidoComercialMision {
  id: string
  embarqueId: string | null
  estadoEntrega: string
  total: unknown
  totalPagado: unknown
  saldo: unknown
  totalTrasladado: unknown
  reservaParcialEmbarque?: unknown
  items: readonly {
    id?: string; producto: string; precio: unknown; cantPedido: number; cantEntrega: number
    cantRegaloPedido?: number; cantRegaloEntrega: number
  }[]
}

export type HechoComercialMision = EntregaConsulta & { misionId: string | null | undefined }

export interface PagoComercialMision {
  id: string
  fecha: Date
  metodo: string
  monto: unknown
  embarqueId: string | null
  /** El monto se conserva registrado incluso cuando el débito no tiene evidencia propia. */
  bonoVerificado?: boolean
  confirmacion?: string
  correcciones: readonly { montoRevertido: unknown }[]
}

export interface PorcionComercial {
  id: string
  misionId: string | null
  valorCentavos: number
  fecha: Date
  pendiente: boolean
}

const terminar = (estado: string) => ['CANCELADO', 'ANULADO'].includes(estado)
const pendienteOperativo = (estado: string) => !['CANCELADO', 'ANULADO', 'ENTREGADO', 'NO_ENTREGADO'].includes(estado)
const entero = (n: number) => Number.isSafeInteger(n) && n >= 0
const compararIds = (a: string,b: string) => a < b ? -1 : a > b ? 1 : 0
function centavos(v: unknown): number | null {
  if (v === null || v === undefined || typeof v === 'boolean') return null
  const n = Number(v)
  const c = Math.round(n * 100)
  return entero(c) && Math.abs(n * 100 - c) < 0.0001 ? c : null
}

/**
 * Valorar con el precio unitario vigente del pedido, igual que exigibles;
 * no con el precio actual del catálogo. El delta por entrega absorbe el
 * redondeo de la propia línea. No reconstruir un histórico de precios.
 * El último tramo representa la mercancía pendiente: su fecha extrema solo
 * es un orden de FIFO interno, no una hora atribuida al cliente.
 */
export function valorarPorcionesComerciales(p: PedidoComercialMision, hechos: readonly HechoComercialMision[]): PorcionComercial[] | null {
  if (terminar(p.estadoEntrega)) return []
  const total = centavos(p.total)
  if (total === null || !p.items.length) return null
  const lineas = new Map<string, typeof p.items[number]>()
  let sumaTotal = 0
  try {
    for (const i of p.items) {
      if (![i.cantPedido,i.cantEntrega,i.cantRegaloEntrega].every(entero) || i.cantEntrega > i.cantPedido ||
          i.precio === null || i.precio === undefined) return null
      // Si hay líneas homónimas, no se puede asignar un delta a una línea
      // comercial concreta ni su redondeo sin una identidad de línea.
      if (lineas.has(i.producto)) return null
      lineas.set(i.producto,i)
      sumaTotal += importeLineaCentavos(i.precio,i.cantPedido)
    }
    if (sumaTotal !== total) return null
    const resultado: PorcionComercial[] = []
    const acumulado = new Map<string,{ pagadas: number; regalos: number }>()
    const ordenados = [...hechos].sort((a,b)=>+a.fecha-+b.fecha || compararIds(a.id,b.id))
    if (new Set(ordenados.map(h=>h.id)).size !== ordenados.length || ordenados.some(h=>!Number.isFinite(+h.fecha))) return null
    // Precisión día no ordena entregas de misiones diferentes del mismo día.
    const porDia=new Map<string,{misiones:Set<string|null|undefined>; impreciso:boolean}>()
    for (const h of ordenados) {
      const dia=diaBogota(h.fecha)
      const d=porDia.get(dia)??{misiones:new Set(),impreciso:false}
      d.misiones.add(h.misionId);d.impreciso ||= h.precisionDia===true
      porDia.set(dia,d)
    }
    if([...porDia.values()].some(d=>d.impreciso&&d.misiones.size>1)) return null
    for (const h of ordenados) {
      if (h.pedidoId !== p.id || h.incompleto || !h.cantidades?.length || h.misionId === undefined ||
          !Number.isFinite(+h.fecha)) return null
      let valor = 0
      for (const l of h.cantidades) {
        const i = lineas.get(l.producto)
        if (!i || !entero(l.cantidad) || (l.cantidadRegalo === undefined && i.cantRegaloEntrega > 0)) return null
        const regalo = l.cantidadRegalo ?? 0
        if (!entero(regalo) || regalo > l.cantidad) return null
        const previa = acumulado.get(l.producto) ?? { pagadas:0, regalos:0 }
        const pagadas = l.cantidad-regalo
        valor += importeEntregaCentavos(i.precio,pagadas,previa.pagadas)
        acumulado.set(l.producto,{pagadas:previa.pagadas+pagadas,regalos:previa.regalos+regalo})
      }
      resultado.push({id:h.id,misionId:h.misionId,valorCentavos:valor,fecha:h.fecha,pendiente:false})
    }
    for (const i of p.items) {
      const a=acumulado.get(i.producto) ?? {pagadas:0,regalos:0}
      if (a.pagadas!==i.cantEntrega || a.regalos!==i.cantRegaloEntrega) return null
    }
    const entregado=resultado.reduce((s,r)=>s+r.valorCentavos,0)
    if (entregado!==valorEntregadoPedidoCentavos(p) || entregado>total) return null
    const pendiente=total-entregado
    if (pendiente>0) {
      const mision = pendienteOperativo(p.estadoEntrega) ? p.embarqueId : null
      const reserva = mision ? leerReservaParcial(p.reservaParcialEmbarque) : null
      const fecha = new Date(8_640_000_000_000_000)
      if (reserva && mision) {
        if (p.items.some(i => !i.id)) return null
        const asignadas = pendienteReservado(reserva, mision, p.items.map(i => ({
          id:i.id!, producto:i.producto, cantPedido:i.cantPedido, cantEntrega:i.cantEntrega,
          cantRegaloPedido:i.cantRegaloPedido??0,cantRegaloEntrega:i.cantRegaloEntrega,
        })))
        const valor = asignadas.reduce((sum,a)=>{
          const item = lineas.get(a.producto)!
          return sum + importeEntregaCentavos(item.precio,a.cantidad,item.cantEntrega)
        },0)
        if (valor < 0 || valor > pendiente) return null
        if (valor>0) resultado.push({id:`pendiente:${p.id}:0-mision`,misionId:mision,valorCentavos:valor,fecha,pendiente:true})
        if (pendiente>valor) resultado.push({id:`pendiente:${p.id}:1-resto`,misionId:null,valorCentavos:pendiente-valor,fecha,pendiente:true})
      } else resultado.push({id:`pendiente:${p.id}`,misionId:mision,valorCentavos:pendiente,fecha,pendiente:true})
    }
    return resultado
  } catch { return null }
}

export interface AplicacionComercial {
  porcion: PorcionComercial
  pago: PagoComercialMision
  centavos: number
}

/**
 * Distribución vigente por FIFO. Los espejos no se pasan como ingresos
 * distintos. Si el registro no concilia con el totalPagado, no se inventa
 * una fuente ni se fuerza un saldo. Un traslado al trabajador tampoco es pago.
 */
export function repartirPagosComerciales(p: PedidoComercialMision, porciones: readonly PorcionComercial[], pagos: readonly PagoComercialMision[]): AplicacionComercial[] | null {
  if (terminar(p.estadoEntrega)) return []
  const total = centavos(p.total), pagado = centavos(p.totalPagado), saldo = centavos(p.saldo), trasladado=centavos(p.totalTrasladado)
  if (total===null || pagado===null || saldo===null || trasladado!==0 || pagado+saldo!==total ||
      porciones.reduce((s,e)=>s+e.valorCentavos,0)!==total ||
      new Set(pagos.map(g=>g.id)).size!==pagos.length) return null
  const vigentes = pagos.map(pago=>{
    const bruto=centavos(pago.monto), correcciones=pago.correcciones.map(c=>centavos(c.montoRevertido))
    if(bruto===null || correcciones.some(c=>c===null) || !Number.isFinite(+pago.fecha)) return null
    const neto=bruto-correcciones.reduce<number>((s,c)=>s+(c??0),0)
    return entero(neto)?{pago,neto}:null
  })
  if(vigentes.some(g=>g===null) || vigentes.reduce((s,g)=>s+(g?.neto??0),0)!==pagado) return null
  const calc: EntregaExigibleCalc[]=porciones.map(e=>({id:e.id,entregadoAt:e.fecha,valorEntregado:e.valorCentavos/100,asignado:0}))
  const porId=new Map(porciones.map(e=>[e.id,e]))
  const aplicaciones: AplicacionComercial[]=[]
  for(const g of vigentes.filter((g):g is NonNullable<typeof g>=>g!==null).sort((a,b)=>+a.pago.fecha-+b.pago.fecha||compararIds(a.pago.id,b.pago.id))) {
    const {deltas,sobrante}=asignarPagoFIFO(calc,g.neto/100)
    if(sobrante!==0) return null
    for(const e of calc) {
      const delta=deltas.get(e.id)
      if(delta===undefined) continue
      const c=centavos(delta)
      if(c===null) return null
      e.asignado=(Math.round(e.asignado*100)+c)/100
      aplicaciones.push({porcion:porId.get(e.id)!,pago:g.pago,centavos:c})
    }
  }
  return aplicaciones
}

export interface PedidoComercialProyectado {
  pedido: PedidoComercialMision
  porciones: readonly PorcionComercial[] | null
  aplicaciones: readonly AplicacionComercial[] | null
}

export interface ResumenTramoComercial {
  valor: number | null
  /** Pagos no BONO asignados a esta porción, fuera de esta misión. */
  pagadoFueraRuta: number | null
  /** Digital previo reportado, discrepante o sin confirmación identificable. */
  digitalPrevioPorVerificar: number | null
  /** Solo monto canónico, si pertenece a una única porción; su medio no consta. */
  pagadoSinDesglose: number | null
  cobroRutaEfectivo: number | null
  cobroRutaDigital: number | null
  saldoFavorRegistrado: number | null
  saldoFavorSinVerificar: number | null
  /** Saldo contractual de la porción, no equivale a efectivo esperado en caja.
   * Un saldo a favor sin evidencia no autoriza afirmar que se cubrió. */
  porCobrar: number | null
}

export interface ResumenPorcionesMision {
  pendientes: ResumenTramoComercial | null
  ventas: ResumenTramoComercial | null
  /** Cobros netos aplicados a una entrega anterior a la salida, no todos los
   * pagos del pedido ajeno. Sin evidencia de jornada/atribución: null. */
  cobroOtrasEntregas: { efectivo: number; digital: number } | null
}
const digital = (metodo:string) => ['NEQUI','DAVIPLATA','TRANSFERENCIA'].includes(metodo)
type Acumulado = { valor:number; fuera:number; digitalPrevio:number; sinDesglose:number | null; efectivo:number; digital:number; bono:number; noVerificado:number; pagado:number; valorVerificado:boolean; repartoVerificado:boolean }
const tramoVacio=():Acumulado=>({valor:0,fuera:0,digitalPrevio:0,sinDesglose:0,efectivo:0,digital:0,bono:0,noVerificado:0,pagado:0,valorVerificado:true,repartoVerificado:true})
const cerrarTramo=(t:Acumulado):ResumenTramoComercial=>{
  const reparto=t.valorVerificado&&t.repartoVerificado
  return {
    valor:t.valorVerificado?t.valor/100:null,
    pagadoFueraRuta:reparto?t.fuera/100:null,
    digitalPrevioPorVerificar:reparto?t.digitalPrevio/100:null,
    pagadoSinDesglose:t.sinDesglose!==null?t.sinDesglose/100:null,
    cobroRutaEfectivo:reparto?t.efectivo/100:null,
    cobroRutaDigital:reparto?t.digital/100:null,
    saldoFavorRegistrado:reparto?t.bono/100:null,
    saldoFavorSinVerificar:reparto?t.noVerificado/100:null,
    porCobrar:reparto&&t.noVerificado===0?(t.valor-t.pagado)/100:null,
  }
}

/** Los valores de entregas y de lo pendiente son disjuntos. No se confunden
 * cobros de otras entregas con ventas del viaje ni se imputan sobrantes al pedido.
 * Los cobros físicos brutos se leen aparte del mismo origen usado en cierre. */
export function resumirPorcionesMision(input:{
  embarqueId:string; estado:string; despachadoAt:Date|null
  actuales:ReadonlySet<string>; candidatos:ReadonlySet<string>
  entregaVerificada:boolean; pedidos:readonly PedidoComercialProyectado[]
  idsPagosRuta:ReadonlySet<string>
}):ResumenPorcionesMision {
  const pendientes=tramoVacio(), ventas=tramoVacio()
  const terminal=['CERRADO','CANCELADO'].includes(input.estado)
  ventas.valorVerificado=input.entregaVerificada
  let otrosEfectivo=0,otrosDigital=0,otrosVerificado=true
  const pagosEncontrados=new Set<string>()
  for(const {pedido:p,porciones,aplicaciones} of input.pedidos) {
    if(terminar(p.estadoEntrega)) continue
    const actual=input.actuales.has(p.id)&&pendienteOperativo(p.estadoEntrega)
    const candidato=input.candidatos.has(p.id)
    if(!porciones) {
      if(actual) { pendientes.valorVerificado=false; pendientes.sinDesglose=null }
      if(candidato) { ventas.valorVerificado=false; ventas.sinDesglose=null }
      continue
    }
    const propias=porciones.filter(e=>e.misionId===input.embarqueId)
    for(const e of propias) {
      if(e.pendiente&&terminal) continue
      const tramo=e.pendiente?pendientes:ventas
      tramo.valor+=e.valorCentavos
      if(aplicaciones===null) {
        tramo.repartoVerificado=false
        // El pedido tiene un monto pagado canónico, pero no necesariamente
        // un movimiento de saldo a favor auditable (#696). Solo si su única
        // porción coincide con toda la obligación podemos mostrar el monto
        // registrado sin atribuirle un medio de pago ni inventar un cobro.
        const pagado=centavos(p.totalPagado), saldo=centavos(p.saldo), total=centavos(p.total)
        if(porciones.length===1 && total!==null && pagado!==null && saldo!==null &&
          centavos(p.totalTrasladado)===0 && pagado+saldo===total && total===e.valorCentavos && tramo.sinDesglose!==null) {
          tramo.sinDesglose+=pagado
        } else tramo.sinDesglose=null
      }
    }
    if(!aplicaciones) continue
    for(const a of aplicaciones) {
      const propia=a.porcion.misionId===input.embarqueId
      if(propia&&!(a.porcion.pendiente&&terminal)) {
        const t=a.porcion.pendiente?pendientes:ventas
        t.pagado+=a.centavos
        if(a.pago.metodo==='BONO') {
          t.bono+=a.centavos
          if(!a.pago.bonoVerificado) t.noVerificado+=a.centavos
        } else if(a.pago.embarqueId!==input.embarqueId) {
          t.fuera+=a.centavos
          if(digital(a.pago.metodo)&&a.pago.confirmacion!=='CONFIRMADO') t.digitalPrevio+=a.centavos
        }
        else if(a.pago.metodo==='EFECTIVO') t.efectivo+=a.centavos
        else if(digital(a.pago.metodo)) t.digital+=a.centavos
        else t.repartoVerificado=false
      }
      if(a.pago.embarqueId!==input.embarqueId||a.pago.metodo==='BONO') continue
      pagosEncontrados.add(a.pago.id)
      if(propia) continue
      if(!a.porcion.pendiente && input.despachadoAt && a.porcion.fecha<input.despachadoAt) {
        if(a.pago.metodo==='EFECTIVO') otrosEfectivo+=a.centavos
        else if(digital(a.pago.metodo)) otrosDigital+=a.centavos
        else otrosVerificado=false
      }
      // Un anticipo a mercancía que aún no sale no se llama deuda anterior.
    }
  }
  if([...input.idsPagosRuta].some(id=>!pagosEncontrados.has(id))) otrosVerificado=false
  return {
    pendientes:terminal?null:cerrarTramo(pendientes),
    ventas:input.estado==='CANCELADO'?null:cerrarTramo(ventas),
    cobroOtrasEntregas:otrosVerificado?{efectivo:otrosEfectivo/100,digital:otrosDigital/100}:null,
  }
}
