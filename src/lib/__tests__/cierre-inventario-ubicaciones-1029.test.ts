import { describe,it,expect } from 'vitest'
import { proyectarInventarioUbicaciones } from '@/lib/cierre-inventario-ubicaciones'
import type { InventarioProductoCierre } from '@/lib/inventario-cierre'
import { emptyStock } from '@/lib/embarque-capacidad'
import type { ResumenFisicoEmbarque } from '@/modules/embarques/domain/services/resumen-fisico.service'
type Input=Parameters<typeof proyectarInventarioUbicaciones>[0]
const fabrica=(valor:number,extra:Partial<InventarioProductoCierre>={}):InventarioProductoCierre=>({producto:'PACA_AGUA',conteo:valor,conteoAt:'2026-12-28T15:00:00Z',conteoAtAproximada:false,sellador:null,selladorId:null,turno:'MANANA',produccionId:'prod',salidas:0,entradas:0,calculado:valor,valor,negativoPor:0,esCalculado:false,conteosDelDia:[],...extra})
const m=(id:string,estado:string='EN_RUTA',anterior=false):Input['misiones'][number]=>({id,numero:1,trabajador:{nombre:id},estado,numeroViajeDia:estado==='EN_RUTA'?2:null,jornadaDespacho:estado==='EN_RUTA'?new Date('2026-12-28'):null,anterior})
const fisica=(id:string,agua:number,hielo=0,estado:'ABIERTO'|'EN_RUTA'='EN_RUTA'):ResumenFisicoEmbarque=>{
 const stock={...emptyStock(),PACA_AGUA:agua,PACA_HIELO:hielo}
 return {embarqueId:id,estado,cargaDeclarada:stock,cargadas:stock,recargas:emptyStock(),comprometidas:emptyStock(),asignadasPedidos:emptyStock(),entregadasPedidos:emptyStock(),entregadasVentaLibre:emptyStock(),custodia:stock,disponibles:stock,deficit:emptyStock(),salidas:{ledger:emptyStock(),pedidos:emptyStock()},devueltasRegistradas:emptyStock(),verificacion:'VERIFICADA'}
}
const base=():Input=>({fecha:'2026-12-28',corte:new Date('2026-12-28T17:00:00Z'),inventario:{PACA_AGUA:fabrica(62),PACA_HIELO:fabrica(10,{producto:'PACA_HIELO'}),BOTELLON:fabrica(0,{producto:'BOTELLON'})},
 inicial:{stockIniAgua:142,stockIniHielo:10,stockIniBotellon:0,fuente:{PACA_AGUA:'CIERRE_PREVIO',PACA_HIELO:'CIERRE_PREVIO',BOTELLON:'CIERRE_PREVIO'},entregasAproximadas:0,ultimoCierreDia:'2026-12-27',diaAncla:{PACA_AGUA:'2026-12-27',PACA_HIELO:'2026-12-27',BOTELLON:'2026-12-27'}},
 esperado:{PACA_AGUA:142,PACA_HIELO:10,BOTELLON:0},aproximadas:new Set(),origenIncierto:new Set(),historico:false,arrastres:new Set(),misiones:[m('David')],resumenes:new Map([['David',fisica('David',80)]])})
const agua=(input:Input)=>proyectarInventarioUbicaciones(input).porProducto.PACA_AGUA
describe('#1029 inventario localizado',()=>{
 it('incertidumbre de producción conserva diferencia no verificable por producto aun con custodia conocida',()=>{
  const a=base();a.inicial.incertidumbreProduccion={PACA_AGUA:'2026-12-22'}
  const r=proyectarInventarioUbicaciones(a).porProducto
  expect(r.PACA_AGUA).toMatchObject({localizado:142,diferencia:null,motivos:expect.arrayContaining(['INICIAL_INCIERTO'])})
  expect(r.PACA_HIELO).toMatchObject({diferencia:0,motivos:[]})
 })
 it('142=62+80; muestra repartidor/viaje sin falso faltante',()=>expect(agua(base())).toMatchObject({esperado:142,fabrica:62,enRuta:80,cargadasSinSalir:0,localizado:142,diferencia:0,motivos:[],detalle:[{repartidor:'David',viaje:2,unidades:80}]}))
 it('parcial y recarga no cambian total global incorrectamente',()=>{
  const a=base();a.esperado.PACA_AGUA=132;a.resumenes=new Map([['David',fisica('David',70)]])
  expect(agua(a)).toMatchObject({fabrica:62,enRuta:70,localizado:132,diferencia:0})
  a.inventario.PACA_AGUA=fabrica(57);a.resumenes=new Map([['David',fisica('David',75)]])
  expect(agua(a)).toMatchObject({fabrica:57,enRuta:75,localizado:132,diferencia:0})
 })
 it('preparación y dos viajes: separado, no vuelve a descontar la carga',()=>{
  const a=base();a.misiones=[m('David'),m('Ana','ABIERTO')];a.resumenes=new Map([['David',fisica('David',60,1)],['Ana',fisica('Ana',20,4,'ABIERTO')]])
  a.esperado.PACA_HIELO=15
  const r=proyectarInventarioUbicaciones(a).porProducto
  expect(r.PACA_AGUA).toMatchObject({enRuta:60,cargadasSinSalir:20,diferencia:0,detalle:[{estado:'EN_RUTA',viaje:2},{estado:'ABIERTO',viaje:null}]})
  expect(r.PACA_HIELO).toMatchObject({fabrica:10,enRuta:1,cargadasSinSalir:4,localizado:15,diferencia:0})
 })
 it('diferencia real -1, no -80',()=>{const a=base();a.resumenes=new Map([['David',fisica('David',79)]]);expect(agua(a).diferencia).toBe(-1)})
 it('arrastre anterior conserva los números localizados pero no supone inicial global',()=>{
  const a=base();a.arrastres=new Set(['PACA_AGUA']);a.misiones=[m('David','EN_RUTA',true)]
  expect(agua(a)).toMatchObject({localizado:142,diferencia:null,motivos:['ARRASTRE_ANTERIOR'],detalle:[{anterior:true}]})
 })
 it('día histórico no usa custodia actual del lector aunque parezca cuadrar',()=>{
  const a=base();a.historico=true;a.arrastres=new Set(['PACA_AGUA'])
  expect(agua(a)).toMatchObject({fabrica:62,enRuta:null,cargadasSinSalir:null,localizado:null,diferencia:null,motivos:expect.arrayContaining(['CORTE_HISTORICO'])})
 })
 it('desconocido, negativo y origen sin verificar jamás son 0',()=>{
  const a=base();a.resumenes=new Map([['David',{...fisica('David',80),verificacion:'NO_VERIFICADA',custodia:null}]])
  expect(agua(a)).toMatchObject({enRuta:null,diferencia:null,motivos:['CUSTODIA_SIN_EVIDENCIA']})
  const b=base();b.inventario.PACA_AGUA=fabrica(0,{negativoPor:3,calculado:-3})
  expect(agua(b)).toMatchObject({fabrica:null,diferencia:null,motivos:['FABRICA_SIN_EVIDENCIA']})
  const c=base();c.origenIncierto=new Set(['PACA_AGUA']);expect(agua(c)).toMatchObject({diferencia:null,motivos:['ORIGEN_ENTREGA_INCIERTO']})
  const d=base();d.inventario.PACA_AGUA=fabrica(62,{conteoAtAproximada:true});expect(agua(d)).toMatchObject({fabrica:null,diferencia:null,motivos:['FABRICA_SIN_EVIDENCIA']})
 })
 it('inicial incierto o unidad aproximada aunque localizado=esperado no se declara cuadrado',()=>{
  const a=base();a.inicial.incertidumbreFisica=['PACA_AGUA'];a.aproximadas=new Set(['PACA_AGUA'])
  expect(agua(a)).toMatchObject({localizado:142,diferencia:null,motivos:['INICIAL_INCIERTO','ENTREGAS_APROXIMADAS']})
 })
})
