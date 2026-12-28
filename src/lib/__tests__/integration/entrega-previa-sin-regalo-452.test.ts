import { afterAll,beforeAll,describe,expect,it,vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { testPrisma as db,resetAndSeed,disconnect,getAdminUser } from './setup'
import { leerResumenFisicoEmbarques } from '@/modules/embarques/domain/services/resumen-fisico.service'
import { calcularDisponibilidadFisicaPrisma } from '@/modules/embarques/domain/services/disponibilidad-fisica.service'
import { CerrarEmbarqueUseCase } from '@/modules/embarques/application/use-cases/CerrarEmbarqueUseCase'
import { PrismaEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository'
import { PrismaGastoEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaGastoEmbarqueRepository'
import { PrismaEmbarqueProductoRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueProductoRepository'
import { PrismaTransactionManager } from '@/modules/embarques/infrastructure/transactions/PrismaTransactionManager'
import { FLAG_ENTREGA_VIVA } from '@/lib/entrega-fisica-viva'
let adminId:string,trabajadorId:string
const creada=new Date('2026-01-06T21:56:00Z'), anterior=new Date('2026-01-05T00:48:44Z'), registro=new Date('2026-01-05T00:48:45Z')
describe('#452 entrega anterior oficina sin regalo',()=>{
 beforeAll(async()=>{await resetAndSeed();adminId=(await getAdminUser()).id;trabajadorId=(await db.trabajador.findFirstOrThrow()).id;vi.stubEnv(FLAG_ENTREGA_VIVA,'')})
 afterAll(async()=>{vi.unstubAllEnvs();await disconnect()})
 it('82 pedidos con precio, 5 entregados antes de crear, 80 cargadas: debería quedar 3 libre',async()=>{
  const e=await db.embarque.create({data:{trabajadorId,createdById:adminId,fecha:creada,createdAt:creada,estado:'EN_RUTA',pacasAgua:80}})
  const c=await db.embarqueCarga.create({data:{embarqueId:e.id,createdAt:creada,productos:{create:[{producto:'PACA_AGUA',cantidad:80}]}}})
  await db.embarqueProducto.create({data:{embarqueId:e.id,producto:'PACA_AGUA',cargadas:80}})
  await db.embarqueMovimiento.create({data:{embarqueId:e.id,cargaId:c.id,tipo:'CARGA',producto:'PACA_AGUA',cantidad:80,origen:'ALMACEN',destino:'VEHICULO',createdAt:creada}})
  const pedidos:{id:string;pendiente:number}[]=[]
  for(let i=0;i<5;i++){
    const cli=await db.cliente.create({data:{nombre:'QA sin regalo '+randomUUID(),telefono:randomUUID(),direccion:'QA'}})
    const cant=i===0?22:15,entrega=i===0?5:0,precio=2300
    const p=await db.pedido.create({data:{clienteId:cli.id,embarqueId:e.id,canal:'DOMICILIO',origen:'PEDIDO',estado:'EN_RUTA',estadoEntrega:'EN_RUTA',estadoPago:'PENDIENTE',total:precio*cant,totalPagado:0,saldo:precio*cant,fecha:anterior,createdAt:new Date(+anterior-3600000),entregadoAt:entrega?anterior:null,cPacaAguaPed:cant,cPacaAguaEnt:entrega,items:{create:{producto:'PACA_AGUA',cantPedido:cant,cantEntrega:entrega,precio,subtotal:precio*cant}}}})
    pedidos.push({id:p.id,pendiente:cant-entrega})
    if(i===0)await db.historial.create({data:{entidad:'Pedido',registroId:p.id,accion:'UPDATE',usuarioId:adminId,fecha:registro,datos:JSON.stringify({accion:'ENTREGA_OFICINA',consultaEntrega:{version:1,fecha:anterior.toISOString(),precisionFecha:'INSTANTE',eventoEntregaId:null,cantidades:[{producto:'PACA_AGUA',cantidad:5}]}})}})
  }
  const r=(await leerResumenFisicoEmbarques(db,[e.id])).get(e.id)!,w=await calcularDisponibilidadFisicaPrisma(db,e.id)
  expect(r.custodia?.PACA_AGUA).toBe(80);expect(r.disponibles?.PACA_AGUA).toBe(3);expect(w.disponible.PACA_AGUA).toBe(3)
  const input={id:e.id,pedidos:pedidos.map(p=>({pedidoId:p.id,entregado:'COMPLETO' as const,pagos:[],
    productosEntregados:{cPacaAguaEnt:p.pendiente,cPacaHieloEnt:0,cBotellonFabEnt:0,cBotellonDomEnt:0,cBolsaAguaEnt:0,cBolsaHieloEnt:0}})),
    productosRetorno:[{producto:'PACA_AGUA',devueltas:3,cambios:0,rotas:0}],dineroEntregado:0}
  const cerrar=()=>new CerrarEmbarqueUseCase(new PrismaEmbarqueRepository(),new PrismaGastoEmbarqueRepository(),
    new PrismaEmbarqueProductoRepository(),new PrismaTransactionManager(),adminId,'ADMIN')
  const previo=await cerrar().execute({...input,dryRun:true})
  expect(previo.discrepanciaTotal).toBe(0)
  expect((await db.embarque.findUniqueOrThrow({where:{id:e.id}})).estado).toBe('EN_RUTA')
  expect(await db.pago.count({where:{pedidoId:{in:pedidos.map(p=>p.id)}}})).toBe(0)
  const final=await cerrar().execute({...input,revisionConciliacion:previo.revisionConciliacion})
  expect(final.discrepanciaTotal).toBe(0)
  expect(await db.embarqueMovimiento.aggregate({where:{embarqueId:e.id,tipo:'ENTREGA',producto:'PACA_AGUA'},_sum:{cantidad:true}})).toMatchObject({_sum:{cantidad:77}})
  expect(await db.responsibilityCase.count({where:{embarqueId:e.id,tipo:'DISCREPANCIA_INVENTARIO'}})).toBe(0)
  expect(await db.pago.count({where:{pedidoId:{in:pedidos.map(p=>p.id)}}})).toBe(0)

 })
})
