// #1375 — con evidencia canónica previa a crear una misión, no declarar salidas de esa misión.
import { afterAll,afterEach,beforeAll,describe,expect,it,vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { testPrisma as db,resetAndSeed,disconnect,getAdminUser } from './setup'
import { leerResumenFisicoEmbarques } from '@/modules/embarques/domain/services/resumen-fisico.service'
import { calcularDisponibilidadFisicaPrisma } from '@/modules/embarques/domain/services/disponibilidad-fisica.service'
import { registrarAcumuladoAlSalir } from '@/lib/entregado-misiones-anteriores'
import { FLAG_ENTREGA_VIVA } from '@/lib/entrega-fisica-viva'
let adminId:string,trabajadorId:string, secuencia=1
const creada=new Date('2026-01-06T21:56:00Z'), anterior=new Date('2026-01-05T00:48:44Z'), registro=new Date('2026-01-05T00:48:45Z')
async function crearEscenario({fecha=anterior,registrado=registro,precision='INSTANTE',linea={producto:'PACA_AGUA',cantidad:5,cantidadConPrecio:5,cantidadRegalo:0},extra={}}:{fecha?:Date;registrado?:Date;precision?:string;linea?:Record<string,unknown>;extra?:Record<string,unknown>}={}){
  const e=await db.embarque.create({data:{trabajadorId,createdById:adminId,fecha:creada,createdAt:creada,numeroDia:secuencia++,estado:'EN_RUTA',pacasAgua:80}})
  const c=await db.embarqueCarga.create({data:{embarqueId:e.id,createdAt:creada,productos:{create:[{producto:'PACA_AGUA',cantidad:80}]}}})
  await db.embarqueProducto.create({data:{embarqueId:e.id,producto:'PACA_AGUA',cargadas:80}})
  await db.embarqueMovimiento.create({data:{embarqueId:e.id,cargaId:c.id,tipo:'CARGA',producto:'PACA_AGUA',cantidad:80,origen:'ALMACEN',destino:'VEHICULO',createdAt:creada}})
  const pedidos=[]
  for(let i=0;i<5;i++){
    const cliente=await db.cliente.create({data:{nombre:'QA entrega previa '+randomUUID(),telefono:randomUUID(),direccion:'QA'}})
    const cant=i===0?21:15,entrega=i===0?5:0,precio=2300
    const p=await db.pedido.create({data:{clienteId:cliente.id,embarqueId:e.id,canal:'DOMICILIO',origen:'PEDIDO',estado:'EN_RUTA',estadoEntrega:'EN_RUTA',estadoPago:'PENDIENTE',total:precio*cant,totalPagado:0,saldo:precio*cant,fecha:anterior,createdAt:new Date(+anterior-3600000),entregadoAt:entrega?fecha:null,cPacaAguaPed:cant,cPacaAguaEnt:entrega,
      items:{create:{producto:'PACA_AGUA',cantPedido:cant,cantEntrega:entrega,precio,subtotal:precio*cant,...(i===0?{cantRegaloPedido:1,cantRegaloEntrega:0,regaloAutorizadoPorId:adminId,regaloAutorizadoEn:anterior,regaloMotivo:'QA promoción sintética'}:{})}}}})
    pedidos.push(p)
  }
  await db.historial.create({data:{entidad:'Pedido',registroId:pedidos[0].id,accion:'UPDATE',usuarioId:adminId,fecha:registrado,datos:JSON.stringify({accion:'ENTREGA_OFICINA',consultaEntrega:{version:1,fecha:fecha.toISOString(),precisionFecha:precision,regalosPedido:true,eventoEntregaId:null,cantidades:[linea],...extra}})}})
  return {id:e.id,p:pedidos[0]}
}
const leer=async(id:string)=>db.$transaction(tx=>leerResumenFisicoEmbarques(tx,[id],true),{isolationLevel:'RepeatableRead'})
describe('#1375 evidencia temporal de entrega con regalo',()=>{
  beforeAll(async()=>{await resetAndSeed();adminId=(await getAdminUser()).id;trabajadorId=(await db.trabajador.findFirstOrThrow()).id})
  afterAll(disconnect);afterEach(()=>vi.unstubAllEnvs())
  it('registro realista de oficina antes de crear: 80/77/3, sin modificar existencias, pedidos, pagos o historial',async()=>{
    vi.stubEnv(FLAG_ENTREGA_VIVA,'')
    const x=await crearEscenario()
    const antes=await Promise.all([db.embarque.findUniqueOrThrow({where:{id:x.id}}),db.pedido.findMany({where:{embarqueId:x.id},include:{items:true,pagos:true}}),db.embarqueMovimiento.findMany({where:{embarqueId:x.id}}),db.historial.findMany({where:{registroId:x.p.id}})])
    const fila=(await leer(x.id)).get(x.id)!
    expect(fila).toMatchObject({cargadas:{PACA_AGUA:80},comprometidas:{PACA_AGUA:77},asignadasPedidos:{PACA_AGUA:77},entregadasPedidos:{PACA_AGUA:0},entregadasVentaLibre:{PACA_AGUA:0},custodia:{PACA_AGUA:80},disponibles:{PACA_AGUA:3},verificacion:'VERIFICADA'})
    expect(fila.motivosNoVerificacion).toBeUndefined()
    // El lector de escritura ya excluía esas entregas de regalo no propias; no se cambia.
    const individual=await calcularDisponibilidadFisicaPrisma(db,x.id)
    expect(individual.custodia.PACA_AGUA).toBe(80);expect(individual.comprometido.PACA_AGUA).toBe(77);expect(individual.disponible.PACA_AGUA).toBe(3)
    // No afirmar origen financiero/venta histórica por el mero tiempo.
    expect(fila.comercial?.pendientes?.valor).toBeNull()
    const despues=await Promise.all([db.embarque.findUniqueOrThrow({where:{id:x.id}}),db.pedido.findMany({where:{embarqueId:x.id},include:{items:true,pagos:true}}),db.embarqueMovimiento.findMany({where:{embarqueId:x.id}}),db.historial.findMany({where:{registroId:x.p.id}})])
    expect(despues).toEqual(antes)
  })
  it.each([false,true])('parcial propio dos + anterior tres acreditados, soltado=%s: conserva todas las salidas',async soltado=>{
    vi.stubEnv(FLAG_ENTREGA_VIVA,'')
    const x=await crearEscenario({linea:{producto:'PACA_AGUA',cantidad:3,cantidadConPrecio:3,cantidadRegalo:0}})
    const fecha=new Date('2026-01-06T22:10:00Z')
    await db.historial.create({data:{entidad:'Pedido',registroId:x.p.id,accion:'UPDATE',fecha,usuarioId:adminId,datos:JSON.stringify({accion:'ENTREGA_OFICINA',consultaEntrega:{version:1,fecha:fecha.toISOString(),precisionFecha:'INSTANTE',regalosPedido:true,embarqueId:x.id,embarqueSalidaId:x.id,eventoEntregaId:null,cantidades:[{producto:'PACA_AGUA',cantidad:2,cantidadConPrecio:2,cantidadRegalo:0}]}})}})
    if(soltado)await db.pedido.update({where:{id:x.p.id},data:{embarqueId:null,estado:'PENDIENTE',estadoEntrega:'PENDIENTE'}})
    const r=(await leer(x.id)).get(x.id)!, d=await calcularDisponibilidadFisicaPrisma(db,x.id)
    expect(r).toMatchObject({verificacion:'VERIFICADA',custodia:{PACA_AGUA:78},comprometidas:{PACA_AGUA:soltado?60:77},disponibles:{PACA_AGUA:soltado?18:1},entregadasPedidos:{PACA_AGUA:2}})
    expect(r.disponibles?.PACA_AGUA).toBe(d.disponible.PACA_AGUA)
  })
  it('pedido con regalo liberado y snapshot explícito, sin hecho propio, requiere revisión',async()=>{
    vi.stubEnv(FLAG_ENTREGA_VIVA,'')
    const x=await crearEscenario()
    await registrarAcumuladoAlSalir(db,x.p,x.id,{cPacaAguaEnt:5},adminId)
    await db.pedido.update({where:{id:x.p.id},data:{embarqueId:null,estado:'PENDIENTE',estadoEntrega:'PENDIENTE'}})
    const r=(await leer(x.id)).get(x.id)!
    expect(r).toMatchObject({verificacion:'NO_VERIFICADA',custodia:null,disponibles:null,comprometidas:{PACA_AGUA:60},entregadasPedidos:null,motivosNoVerificacion:['ENTREGA_SIN_EVIDENCIA']})
  })
  it('un hecho propio no certifica una parte desconocida posterior a crear el viaje',async()=>{
    vi.stubEnv(FLAG_ENTREGA_VIVA,'')
    const x=await crearEscenario({fecha:new Date('2026-01-06T22:20:00Z'),registrado:new Date('2026-01-06T22:20:01Z'),linea:{producto:'PACA_AGUA',cantidad:3,cantidadConPrecio:3,cantidadRegalo:0}})
    const fecha=new Date('2026-01-06T22:10:00Z')
    await db.historial.create({data:{entidad:'Pedido',registroId:x.p.id,accion:'UPDATE',fecha,usuarioId:adminId,datos:JSON.stringify({accion:'ENTREGA_OFICINA',consultaEntrega:{version:1,fecha:fecha.toISOString(),precisionFecha:'INSTANTE',regalosPedido:true,embarqueId:x.id,embarqueSalidaId:x.id,eventoEntregaId:null,cantidades:[{producto:'PACA_AGUA',cantidad:2,cantidadConPrecio:2,cantidadRegalo:0}]}})}})
    const r=(await leer(x.id)).get(x.id)!
    expect(r).toMatchObject({verificacion:'NO_VERIFICADA',custodia:null,disponibles:null,motivosNoVerificacion:['ENTREGA_SIN_EVIDENCIA']})
  })
  it.each([
    {registrado:new Date('2026-01-06T22:00:00Z')},
    {fecha:new Date('2026-01-06T12:00:00-05:00'),precision:'DIA'},
    {linea:{producto:'PACA_AGUA',cantidad:5,cantidadConPrecio:4,cantidadRegalo:1}},
    {extra:{embarqueId:'origen-a',embarqueSalidaId:'origen-b'}},
  ])('evidencia insuficiente no permite prometer mercancía %j',async opciones=>{
    vi.stubEnv(FLAG_ENTREGA_VIVA,'')
    const x=await crearEscenario(opciones), fila=(await leer(x.id)).get(x.id)!
    expect(fila).toMatchObject({cargadas:{PACA_AGUA:80},comprometidas:{PACA_AGUA:77},disponibles:null,custodia:null,verificacion:'NO_VERIFICADA',motivosNoVerificacion:['ENTREGA_SIN_EVIDENCIA']})
  })
})
