import type { Prisma } from '@prisma/client'
import { dayInBogota } from './date-helpers'
import type { InventarioCierre } from './inventario-cierre'
import type { StockInicialDetallado } from './stock-inicial'
import { PRODUCTOS_INVENTARIO, type ProductoInventario, type PorProducto } from './salidas-fabrica'
import { leerResumenFisicoEmbarques, type ResumenFisicoEmbarque } from '@/modules/embarques/domain/services/resumen-fisico.service'

export type MotivoUbicaciones = 'CORTE_HISTORICO' | 'ARRASTRE_ANTERIOR' | 'FABRICA_SIN_CONTEO' | 'FABRICA_SIN_EVIDENCIA' | 'INICIAL_INCIERTO' | 'ENTREGAS_APROXIMADAS' | 'ORIGEN_ENTREGA_INCIERTO' | 'CUSTODIA_SIN_EVIDENCIA'
export interface CustodiaUbicacion {
  embarqueId:string
  numero:number
  repartidor:string
  estado:'ABIERTO'|'EN_RUTA'
  viaje:number|null
  jornada:string|null
  anterior:boolean
  unidades:number|null
}
export interface InventarioUbicacion {
  esperado:number
  fabrica:number|null
  enRuta:number|null
  cargadasSinSalir:number|null
  localizado:number|null
  diferencia:number|null
  motivos:MotivoUbicaciones[]
  detalle:CustodiaUbicacion[]
  entregasPorGestion?: {pedidos:number;embarques:number;sinIndicar:number}
}
export interface InventarioUbicaciones {
  fecha:string
  corte:string
  porProducto: Record<ProductoInventario,InventarioUbicacion>
}

interface Mision {
  id:string
  numero:number
  trabajador:{nombre:string}
  estado:string
  numeroViajeDia:number|null
  jornadaDespacho:Date|null
  anterior:boolean
}
interface Proyeccion {
  fecha:string
  corte:Date
  inventario:InventarioCierre
  inicial:StockInicialDetallado
  esperado:PorProducto
  aproximadas:ReadonlySet<ProductoInventario>
  origenIncierto:ReadonlySet<ProductoInventario>
  entregasPorGestion?: Record<ProductoInventario, NonNullable<InventarioUbicacion["entregasPorGestion"]>>
  historico:boolean
  arrastres:ReadonlySet<ProductoInventario>
  misiones:readonly Mision[]
  resumenes:ReadonlyMap<string,ResumenFisicoEmbarque>
}

/** No altera el conteo/stock de fábrica. Una cifra localizada sólo tiene
 * sentido si las dos ubicaciones son conocidas; el cuadre exige además
 * que el inicial y las salidas pertenezcan al mismo corte físico. */
export function proyectarInventarioUbicaciones(input:Proyeccion):InventarioUbicaciones {
  const porProducto = {} as InventarioUbicaciones['porProducto']
  for(const p of PRODUCTOS_INVENTARIO){
    const motivos:MotivoUbicaciones[]=[]
    const c = input.inventario[p]
    const fabrica = c && !c.incierta && c.negativoPor===0 && !c.conteoAtAproximada && Date.parse(c.conteoAt)<=+input.corte ? c.valor : null
    const corteDesconocido=input.historico&&input.arrastres.has(p)
    if(corteDesconocido)motivos.push('CORTE_HISTORICO')
    if(input.arrastres.has(p))motivos.push('ARRASTRE_ANTERIOR')
    if(!c)motivos.push('FABRICA_SIN_CONTEO')
    else if(fabrica===null)motivos.push('FABRICA_SIN_EVIDENCIA')
    const inicial = p==='PACA_AGUA'?input.inicial.stockIniAgua:p==='PACA_HIELO'?input.inicial.stockIniHielo:input.inicial.stockIniBotellon
    if(!Number.isSafeInteger(inicial)||inicial<0||input.inicial.incertidumbreFisica?.includes(p)||input.inicial.incertidumbreProduccion?.[p]||input.inicial.entregasAproximadas>0)motivos.push('INICIAL_INCIERTO')
    if(input.aproximadas.has(p))motivos.push('ENTREGAS_APROXIMADAS')
    if(input.origenIncierto.has(p))motivos.push('ORIGEN_ENTREGA_INCIERTO')
    let enRuta:number|null=corteDesconocido?null:0
    let cargadasSinSalir:number|null=corteDesconocido?null:0
    const detalle:CustodiaUbicacion[]=[]
    for(const m of input.misiones){
      if(m.estado!=='ABIERTO'&&m.estado!=='EN_RUTA')continue
      const r=input.resumenes.get(m.id)
      const unidades=!input.historico&&r?.verificacion==='VERIFICADA'&&r.custodia&&r.custodia[p]>=0?r.custodia[p]:null
      if(m.estado==='EN_RUTA')enRuta=enRuta===null||unidades===null?null:enRuta+unidades
      else cargadasSinSalir=cargadasSinSalir===null||unidades===null?null:cargadasSinSalir+unidades
      if(unidades!==0)detalle.push({embarqueId:m.id,numero:m.numero,repartidor:m.trabajador.nombre,estado:m.estado,
        viaje:m.numeroViajeDia,jornada:m.jornadaDespacho?.toISOString().slice(0,10)??null,anterior:m.anterior,unidades})
    }
    if(!input.historico&&(enRuta===null||cargadasSinSalir===null))motivos.push('CUSTODIA_SIN_EVIDENCIA')
    const localizado=fabrica===null||enRuta===null||cargadasSinSalir===null?null:fabrica+enRuta+cargadasSinSalir
    porProducto[p]={esperado:input.esperado[p],fabrica,enRuta,cargadasSinSalir,localizado,
      diferencia:motivos.length===0&&localizado!==null?localizado-input.esperado[p]:null,motivos,detalle,
      ...(input.entregasPorGestion ? {entregasPorGestion:input.entregasPorGestion[p]} : {})}
  }
  return {fecha:input.fecha,corte:input.corte.toISOString(),porProducto}
}

/** Referencia temporal: no se usa el lector de estado presente para un día
 * pasado. Se preserva el flujo anterior cuando no hay evidencia de custodia
 * que cruza un corte; si la hubo, la ubicación histórica no es reconstruible
 * por este lector. Esta consulta no cambia ningún estado ni la regla POST. */
export async function leerInventarioUbicaciones(db:Prisma.TransactionClient, args:Omit<Proyeccion,'historico'|'arrastres'|'misiones'|'resumenes'>,inicio:Date,fin:Date, ahora:Date) {
  const historico=dayInBogota(ahora)!==args.fecha
  const activo={estado:{in:['ABIERTO','EN_RUTA'] as ('ABIERTO'|'EN_RUTA')[]}}
  const atraviesa=(corte:Date):Prisma.EmbarqueWhereInput=>({
    AND:[
      {OR:[{cargas:{some:{createdAt:{lt:corte}}}},{despachadoAt:{lt:corte}},{createdAt:{lt:corte},cargas:{none:{}}}]},
      {OR:[activo,{estado:'CERRADO',horaLlegada:{gte:corte}},{estado:'CERRADO',horaLlegada:null,updatedAt:{gte:corte}},{estado:'CANCELADO',updatedAt:{gte:corte}}]},
    ],
  })
  const [previas, actuales, alFin]=await Promise.all([
    db.embarque.findMany({where:atraviesa(inicio),select:{id:true,pacasAgua:true,pacasHielo:true,productos:{select:{producto:true,cargadas:true}},cargas:{where:{createdAt:{lt:inicio}},select:{productos:{select:{producto:true,cantidad:true}}}}}}),
    historico?Promise.resolve([]):db.embarque.findMany({where:activo,select:{id:true,numero:true,estado:true,numeroViajeDia:true,jornadaDespacho:true,trabajador:{select:{nombre:true}}},orderBy:[{createdAt:'asc'},{id:'asc'}]}),
    historico?db.embarque.findMany({where:atraviesa(fin),select:{id:true,pacasAgua:true,pacasHielo:true,productos:{select:{producto:true,cargadas:true}},cargas:{where:{createdAt:{lt:fin}},select:{productos:{select:{producto:true,cantidad:true}}}}}}):Promise.resolve([]),
  ])
  const arrastres=new Set<ProductoInventario>()
  for(const m of [...previas,...alFin]){
    const skus=new Set<string>([
      ...m.productos.filter(p=>p.cargadas>0).map(p=>p.producto),
      ...m.cargas.flatMap(c=>c.productos.filter(p=>p.cantidad>0).map(p=>p.producto)),
      ...(m.pacasAgua>0?['PACA_AGUA']:[]),...(m.pacasHielo>0?['PACA_HIELO']:[]),
    ])
    for(const sku of PRODUCTOS_INVENTARIO)if(skus.has(sku)||!skus.size)arrastres.add(sku)
  }
  // El día histórico sin misión cruzando el corte sigue usando su regla
  // habitual; no reinterpretar ni borrar el inventario de todos los días.
  if(historico&&!arrastres.size)return undefined
  // En el día actual sin custodia ni arrastre se conserva el flujo anterior.
  if(!historico&&!actuales.length&&!arrastres.size)return undefined
  const anteriores=new Set(previas.map(m=>m.id))
  const resumenes=historico?new Map<string,ResumenFisicoEmbarque>():await leerResumenFisicoEmbarques(db,actuales.map(m=>m.id),false)
  return proyectarInventarioUbicaciones({...args,historico,arrastres,misiones:actuales.map(m=>({...m,anterior:anteriores.has(m.id)})),resumenes})
}
