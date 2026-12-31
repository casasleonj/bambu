/** #1347: lector opt-in y acotado de los datos financieros de las tarjetas.
 * Solo se invoca desde la misma transacción RepeatableRead y con IDs autorizados.
 * No se envían pedidos de cartera ni auditorías adicionales al navegador. */
import type { Prisma } from '@prisma/client'
import { filtroPagosCapturadosMision } from '@/lib/pagos-captura-mision'
import { idConsumoBonoAbono, idConsumoBonoPago, comprobarEvidenciaConsumoBono } from '@/lib/bono-saldo-favor'
import { resumirGastosPorMedio } from '@/lib/gastos-medios'
import { calcularCajaFinal, type PagoMetodoCierre } from '../../application/use-cases/cerrar-embarque-caja.helper'
import { CierreEmbarqueService } from './cierre-embarque.service'
import { resolverOrigenEntrega, type leerEntregasAtribuidasEnLote } from './resumen-entregas-mision.service'
import { repartirPagosComerciales, resumirPorcionesMision, valorarPorcionesComerciales,
  type PagoComercialMision, type PedidoComercialProyectado, type ResumenPorcionesMision } from './resumen-comercial-mision.service'

type Evidencia = Awaited<ReturnType<typeof leerEntregasAtribuidasEnLote>>
const porMision = <T extends { embarqueId: string | null }>(filas: readonly T[]) => {
  const m = new Map<string,T[]>()
  for(const f of filas) if(f.embarqueId) {
    const l=m.get(f.embarqueId)??[];l.push(f);m.set(f.embarqueId,l)
  }
  return m
}

export interface ResumenComercialEmbarque extends ResumenPorcionesMision {
  /** Fuente física de cobro, igual a la del cierre, sin duplicar abonos espejo.
   * No es el saldo comercial de las ventas ni un conteo de billetes. */
  ruta: {
    pagosPorMetodo: PagoMetodoCierre[]
    base: number
    gastosEfectivo: number
    gastosDigitales: number
    gastosSinMedio: number
    saldoFavorRecibido: number
    saldoFavorRecibidoEfectivo: number
    saldoFavorRecibidoDigital: number
    efectivoRegistrado: number
    efectivoEsperadoSegunRegistros: number
  }
}

export async function leerCapturasComercialesMision(db: Prisma.TransactionClient, ids:string[]) {
  const embarqueId={in:ids}
  const [pagos,ingresos,gastos,embarques]=await Promise.all([
    db.pago.findMany({where:filtroPagosCapturadosMision(embarqueId),select:{id:true,pedidoId:true,embarqueId:true,metodo:true,monto:true,confirmacion:true}}),
    db.ingresoSaldoFavor.findMany({where:{embarqueId},select:{embarqueId:true,metodo:true,monto:true}}),
    db.gasto.findMany({where:{embarqueId,anuladoAt:null},select:{embarqueId:true,monto:true,metodoPago:true}}),
    db.embarque.findMany({where:{id:embarqueId},select:{id:true,estado:true,despachadoAt:true,baseDinero:true,dineroEntregado:true}}),
  ])
  return {embarques,pagos:porMision(pagos),ingresos:porMision(ingresos),gastos:porMision(gastos),
    pedidosPagados:[...new Set(pagos.map(p=>p.pedidoId))]}
}

const correcciones={select:{montoRevertido:true}} as const
const abono={select:{id:true,clienteId:true,fecha:true,metodoPago:true,monto:true,correcciones}} as const
const selectPedido={
  id:true,clienteId:true,embarqueId:true,embarqueOrigenId:true,origen:true,estadoEntrega:true,total:true,totalPagado:true,saldo:true,totalTrasladado:true,reservaParcialEmbarque:true,
  items:{select:{id:true,producto:true,cantPedido:true,cantEntrega:true,cantRegaloPedido:true,cantRegaloEntrega:true,precio:true}},
  pagos:{select:{id:true,createdAt:true,metodo:true,monto:true,embarqueId:true,confirmacion:true,correcciones,
    abonoEspejo:{select:{id:true,clienteId:true,metodoPago:true,monto:true,correcciones}}}},
  abonos:{...abono,where:{pagoOrigenId:null}},
  factura:{select:{abonos:{...abono,where:{pedidoId:null,pagoOrigenId:null}}}}
} satisfies Prisma.PedidoSelect

/** Lote completo, incluso más de 50/100 pedidos. Solo los pagos de su pedido
 * y abonos independientes, no los dos espejos del mismo ingreso. */
async function leerPedidosComerciales(db: Prisma.TransactionClient,ids:readonly string[], evidencia:Evidencia) {
  const resultado=new Map<string,PedidoComercialProyectado>()
  for(let i=0;i<ids.length;i+=200) {
    const pedidos=await db.pedido.findMany({where:{id:{in:[...ids.slice(i,i+200)]}},select:selectPedido})
    const claves=new Set<string>()
    for(const p of pedidos) {
      for(const g of p.pagos) if(g.metodo==='BONO') {
        claves.add(g.abonoEspejo?idConsumoBonoAbono(g.abonoEspejo.id):idConsumoBonoPago(g.id))
      }
      for(const a of [...p.abonos,...(p.factura?.abonos??[])]) if(a.metodoPago==='BONO') claves.add(idConsumoBonoAbono(a.id))
    }
    const auditorias=new Map<string,{entidad:string;registroId:string;datos:string}>()
    const idsBono=[...claves]
    for(let j=0;j<idsBono.length;j+=200) {
      const filas=await db.historial.findMany({where:{id:{in:idsBono.slice(j,j+200)}},select:{id:true,entidad:true,registroId:true,datos:true}})
      for(const f of filas) auditorias.set(f.id,f)
    }
    const verificar=(clave:string,entidad:'Pago'|'Abono',movimiento:{id:string;clienteId:string;monto:unknown})=>{
      try {return comprobarEvidenciaConsumoBono(auditorias.get(clave),entidad,movimiento)}
      catch {return false} // no autoriza afirmar cobertura cuando falta evidencia válida
    }
    for(const p of pedidos) {
      const abonos=[...new Map([...p.abonos,...(p.factura?.abonos??[])].map(a=>[a.id,a])).values()]
      const pagos:PagoComercialMision[]=[
        ...p.pagos.map(g=>({id:g.id,fecha:g.createdAt,metodo:g.metodo,monto:g.monto,embarqueId:g.embarqueId,confirmacion:g.confirmacion,
          correcciones:[...g.correcciones,...(g.abonoEspejo?.correcciones??[])],
          bonoVerificado:g.metodo==='BONO'&&(g.abonoEspejo
            ? g.abonoEspejo.clienteId===p.clienteId && g.abonoEspejo.metodoPago==='BONO' && Number(g.abonoEspejo.monto)===Number(g.monto) &&
              verificar(idConsumoBonoAbono(g.abonoEspejo.id),'Abono',g.abonoEspejo)
            : verificar(idConsumoBonoPago(g.id),'Pago',{...g,clienteId:p.clienteId}))})),
        ...abonos.map(a=>({id:`abono:${a.id}`,fecha:a.fecha,metodo:a.metodoPago,monto:a.monto,embarqueId:null,correcciones:a.correcciones,
          bonoVerificado:a.metodoPago==='BONO'&&a.clienteId===p.clienteId&&verificar(idConsumoBonoAbono(a.id),'Abono',a)})),
      ]
      const hechos=(evidencia.hechosPorPedido.get(p.id)??[]).map(h=>({...h,misionId:resolverOrigenEntrega(h,p,evidencia.nacidasEntregadas)}))
      const porciones=valorarPorcionesComerciales(p,hechos)
      const aplicaciones=porciones?repartirPagosComerciales(p,porciones,pagos):null
      resultado.set(p.id,{pedido:p,porciones,aplicaciones})
    }
  }
  return resultado
}

export async function leerResumenComercialMisiones(db:Prisma.TransactionClient, embarques:readonly {id:string;estado:string;despachadoAt:Date|null;baseDinero:unknown;dineroEntregado:unknown}[],
  actuales:ReadonlyMap<string,readonly {id:string}[]>, evidencia:Evidencia,
  capturas:Awaited<ReturnType<typeof leerCapturasComercialesMision>>) {
  const ids=[...new Set([...actuales.values()].flatMap(l=>l.map(p=>p.id)).concat([...evidencia.candidatos.values()].flatMap(s=>[...s]),capturas.pedidosPagados))]
  const proyectados=await leerPedidosComerciales(db,ids,evidencia)
  const resultado=new Map<string,ResumenComercialEmbarque>()
  for(const e of embarques) {
    const actual=new Set((actuales.get(e.id)??[]).map(p=>p.id))
    const candidatos=evidencia.candidatos.get(e.id)??new Set<string>()
    const pagos=capturas.pagos.get(e.id)??[], ingresos=capturas.ingresos.get(e.id)??[]
    const implicados=[...new Set([...actual,...candidatos,...pagos.map(g=>g.pedidoId)])]
    const entrega=evidencia.resumenes.get(e.id)
    const proy=resumirPorcionesMision({embarqueId:e.id,estado:e.estado,despachadoAt:e.despachadoAt,actuales:actual,candidatos,
      entregaVerificada:!!entrega?.entregadasPedidos&&!!entrega.entregadasVentaLibre,
      pedidos:implicados.flatMap(id=>proyectados.has(id)?[proyectados.get(id)!]:[]),idsPagosRuta:new Set(pagos.filter(g=>g.metodo!=='BONO').map(g=>g.id))})
    // Una fila que desaparece no debe convertirse en cero; RepeatableRead hace
    // estable la lectura, y la guarda cubre datos históricos incompletos.
    if([...actual].some(id=>!proyectados.has(id))) proy.pendientes=null
    if([...candidatos].some(id=>!proyectados.has(id))) proy.ventas=null
    const movimientos=[...pagos.map(g=>({metodo:g.metodo,monto:Number(g.monto),confirmacion:g.confirmacion})),
      ...ingresos.map(g=>({metodo:g.metodo,monto:Number(g.monto)}))]
    const gastos=resumirGastosPorMedio(capturas.gastos.get(e.id)??[])
    const caja=calcularCajaFinal(new CierreEmbarqueService(),Number(e.baseDinero),movimientos,gastos.gastosCajaCalculados,Number(e.dineroEntregado))
    resultado.set(e.id,{...proy,ruta:{pagosPorMetodo:caja.pagosPorMetodo,base:caja.base,
      gastosEfectivo:gastos.gastosEfectivo,gastosDigitales:gastos.gastosDigitales,gastosSinMedio:gastos.gastosSinMedio,
      saldoFavorRecibido:ingresos.reduce((s,g)=>s+Math.round(Number(g.monto)*100),0)/100,
      saldoFavorRecibidoEfectivo:ingresos.filter(g=>g.metodo==='EFECTIVO').reduce((s,g)=>s+Math.round(Number(g.monto)*100),0)/100,
      saldoFavorRecibidoDigital:ingresos.filter(g=>['NEQUI','DAVIPLATA','TRANSFERENCIA'].includes(g.metodo)).reduce((s,g)=>s+Math.round(Number(g.monto)*100),0)/100,
      efectivoRegistrado:caja.efectivoEsperado,efectivoEsperadoSegunRegistros:caja.efectivoReal}})
  }
  return resultado
}
