import { randomUUID } from 'node:crypto'
import { describe, expect, it, beforeAll, afterAll, vi } from 'vitest'
import { testPrisma as db, resetAndSeed, disconnect, getAdminUser, getSeededCliente } from './setup'
import { CerrarEmbarqueUseCase } from '@/modules/embarques/application/use-cases/CerrarEmbarqueUseCase'
import { PrismaEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository'
import { PrismaGastoEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaGastoEmbarqueRepository'
import { PrismaEmbarqueProductoRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueProductoRepository'
import { PrismaTransactionManager } from '@/modules/embarques/infrastructure/transactions/PrismaTransactionManager'
import { cargarResumenCasosPendientesEmbarques } from '@/lib/embarques-casos-pendientes'

import { NextRequest } from 'next/server'
import { POST, DELETE } from '@/app/api/embarques/[id]/gastos/route'
import { POST as CERRAR } from '@/app/api/embarques/[id]/cerrar/route'
import { GET as DETALLE } from '@/app/api/embarques/[id]/route'
vi.mock('@/lib/auth-check', () => ({
  requireAuth: async () => ({ user: { id: actorUserId ?? adminId, role: actorRole } }),
  requireRole: async () => null,
  requireOwnership: async () => true,
}))
let adminId:string
let actorRole = 'ADMIN'
let actorUserId:string|undefined
function cierre(repo=new PrismaEmbarqueRepository()) { return new CerrarEmbarqueUseCase(repo,new PrismaGastoEmbarqueRepository(),new PrismaEmbarqueProductoRepository(),new PrismaTransactionManager(),adminId,'ADMIN') }
async function mision(baseDinero=30000) {
  const t=await db.trabajador.create({data:{nombre:'QA1332 B',rol:'REPARTIDOR',usaMoto:true}})
  return db.embarque.create({data:{trabajadorId:t.id,estado:'EN_RUTA',fecha:new Date(),baseDinero}})
}

async function vincularRepartidor(trabajadorId:string) {
  const seed=await db.user.findUniqueOrThrow({where:{username:'repartidor'}})
  const usuario=await db.user.create({data:{username:'qa1332-'+randomUUID(),password:seed.password,nombre:'QA1332',rol:'REPARTIDOR'}})
  await db.trabajador.update({where:{id:trabajadorId},data:{userId:usuario.id}})
  return usuario.id
}
async function leerDetalle(id:string,full:boolean) {
  const res=await DETALLE(new NextRequest('http://localhost/api/embarques/'+id+(full?'?full=true':'')),{params:Promise.resolve({id})})
  expect(res.status).toBe(200)
  return (await res.json()).embarque.pedidos
}

describe('#1332 B conciliación unificada real',()=>{
  beforeAll(async()=>{ await resetAndSeed(); adminId=(await getAdminUser()).id })
  afterAll(disconnect)
  it('el cierre pendiente no se ejecuta con una cookie de un actor distinto',async()=>{
    const e=await mision()
    const response=await CERRAR(new NextRequest('http://localhost/api/embarques/'+e.id+'/cerrar',{method:'POST',headers:{'X-Bambu-Owner-Id':'otro-actor'},body:JSON.stringify({pedidos:[],dineroEntregado:30000})}),{params:Promise.resolve({id:e.id})})
    expect(response.status).toBe(403)
    expect((await db.embarque.findUniqueOrThrow({where:{id:e.id}})).estado).toBe('EN_RUTA')
    expect(await db.responsibilityCase.count({where:{embarqueId:e.id}})).toBe(0)
  })
  it('lectura de evidencia de cobros por pedido sólo en full oficina, no a repartidor',async()=>{
    const e=await mision()
    const cliente=await getSeededCliente()
    const p=await db.pedido.create({data:{clienteId:cliente.id,embarqueId:e.id,canal:'DOMICILIO',origen:'PEDIDO',estadoEntrega:'EN_RUTA',estado:'EN_RUTA',estadoPago:'PARCIAL',total:23000,totalPagado:5000,saldo:18000,cPacaAguaPed:10,precioPacaAgua:2300,items:{create:[{producto:'PACA_AGUA',cantPedido:10,cantEntrega:0,precio:2300,subtotal:23000}]}}})
    const pg=await db.pago.create({data:{pedidoId:p.id,metodo:'NEQUI',monto:5000,confirmacion:'REPORTADO'}})
    const leer=async(full:boolean)=> (await leerDetalle(e.id,full)).find((x:{id:string})=>x.id===p.id)
    try {
      expect((await leer(true)).pagos).toEqual([expect.objectContaining({id:pg.id,metodo:'NEQUI',confirmacion:'REPORTADO',monto:'5000'})])
      expect((await leer(false)).pagos).toBeUndefined()
      actorRole='ASISTENTE';expect((await leer(true)).pagos).toHaveLength(1)
      actorRole='REPARTIDOR'
      expect((await DETALLE(new NextRequest('http://localhost/api/embarques/'+e.id+'?full=true'),{params:Promise.resolve({id:e.id})})).status).toBe(403)
      actorUserId=await vincularRepartidor(e.trabajadorId)
      expect((await leer(true)).pagos).toBeUndefined()
      expect((await leer(true)).saldo).toBe(18000)
    } finally { actorRole='ADMIN';actorUserId=undefined }
  })
  it('C1b: lectura de oficina respeta negocio, override, hora y deuda exigible de su propia cuenta', async()=>{
    const e=await mision()
    const cliente=await db.cliente.create({data:{nombre:'Titular QA C1b',telefono:'qa-c1b-'+e.id,barrio:'Titular',direccion:'Calle titular',lat:10,lng:-73}})
    const negocio=await db.negocio.create({data:{clienteId:cliente.id,nombre:'Negocio QA',barrio:'San José',direccion:'Calle negocio',lat:10.1,lng:-73.1}})
    const dia=new Date('2026-11-05T17:00:00Z')
    const base={clienteId:cliente.id,negocioId:negocio.id,fecha:dia,canal:'DOMICILIO' as const,origen:'PEDIDO' as const,estadoEntrega:'ENTREGADO' as const,estado:'ENTREGADO' as const,estadoPago:'PENDIENTE' as const,total:8000,totalPagado:0,saldo:8000,cPacaAguaPed:4,cPacaAguaEnt:4,precioPacaAgua:2000}
    const deuda=await db.pedido.create({data:base})
    await db.pedido.create({data:{...base,negocioId:null,total:9000,saldo:9000}})
    const orden=await db.pedido.create({data:{...base,embarqueId:e.id,estadoEntrega:'EN_RUTA',estado:'EN_RUTA',total:23000,saldo:23000,cPacaAguaPed:10,cPacaAguaEnt:0,precioPacaAgua:2300,entregaNoAntesDe:'10:30',fechaEntrega:dia}})
    const override=await db.pedido.create({data:{...base,embarqueId:e.id,estadoEntrega:'EN_RUTA',estado:'EN_RUTA',total:23000,saldo:23000,cPacaAguaPed:10,cPacaAguaEnt:0,precioPacaAgua:2300,direccionEntrega:'Otro sitio',barrioEntrega:'Otro barrio'}})
    const leer=async(full:boolean)=> leerDetalle(e.id,full)
    try{
      for(const rol of ['ADMIN','ASISTENTE']){
        actorRole=rol
        const filas=await leer(true)
        const p=filas.find((x:{id:string})=>x.id===orden.id)
        expect(p).toMatchObject({barrioCli:'San José',entregaNoAntesDe:'10:30',fiadosAnteriores:{total:8000,propio:0,pedidos:1,origenes:[{id:deuda.id,numero:deuda.numero,importe:8000}]}})
        expect(p.ubicacionEntregaUrl).toContain('10.100000,-73.100000')
        expect(filas.find((x:{id:string})=>x.id===override.id)).toMatchObject({barrioCli:'Otro barrio',ubicacionEntregaUrl:null})
        expect((await leer(false)).find((x:{id:string})=>x.id===orden.id).fiadosAnteriores).toBeUndefined()
      }
      actorRole='REPARTIDOR';actorUserId=await vincularRepartidor(e.trabajadorId)
      const filasPropias=await leer(true)
      const propia=filasPropias.find((x:{id:string})=>x.id===orden.id)
      expect(propia.fiadosAnteriores).toBeUndefined()
      expect(propia.entregaNoAntesDe).toBe('10:30')
      expect(propia).toMatchObject({direccionTexto:'Calle negocio',barrioTexto:'San José'})
      expect(filasPropias.find((x:{id:string})=>x.id===override.id)).toMatchObject({direccionTexto:'Otro sitio',barrioTexto:'Otro barrio'})
      expect(propia.pagos).toBeUndefined()
    } finally {actorRole='ADMIN';actorUserId=undefined}
  })
  it('C1b: la deuda propia sin otros pedidos es fiado solo cuando #796 verifica el corte', async()=>{
    const e=await mision()
    const crear=async(nombre:string,entregadoAt:Date|null)=>{
      const c=await db.cliente.create({data:{nombre,telefono:randomUUID()}})
      return db.pedido.create({data:{clienteId:c.id,embarqueId:e.id,fecha:entregadoAt??new Date(),entregadoAt,estadoEntrega:'ENTREGADO',estado:'ENTREGADO',estadoPago:'PARCIAL',total:23000,totalPagado:10000,saldo:13000,cPacaAguaPed:10,cPacaAguaEnt:10,precioPacaAgua:2300}})
    }
    const anterior=await crear('QA anterior',new Date('2026-11-05T17:00:00Z'))
    const actual=await crear('QA hoy',new Date())
    const desconocido=await crear('QA fecha desconocida',null)
    const respuesta=await DETALLE(new NextRequest('http://localhost/api/embarques/'+e.id+'?full=true'),{params:Promise.resolve({id:e.id})})
    expect(respuesta.status).toBe(200)
    const filas=(await respuesta.json()).embarque.pedidos
    const leer=(id:string)=>filas.find((p:{id:string})=>p.id===id)
    expect(leer(anterior.id).fiadoVigente).toBe(13000)
    expect(leer(anterior.id).fiadosAnteriores).toBeUndefined()
    expect(leer(actual.id).fiadoVigente).toBeUndefined()
    expect(leer(desconocido.id).fiadoVigente).toBeUndefined()
    expect(leer(actual.id).saldo).toBe(13000)
  })
  it('gasto previamente registrado de ruta más gastos nuevos: no omite ni duplica; digital no reduce efectivo',async()=>{
    const e=await mision()
    await db.gasto.create({data:{embarqueId:e.id,categoria:'Gasolina',descripcion:'Gasto previo de ruta',monto:5000,responsable:e.trabajadorId}})
    await db.gasto.create({data:{embarqueId:e.id,categoria:'Peajes',descripcion:'Gasto digital de ruta',monto:1000,metodoPago:'NEQUI',responsable:e.trabajadorId}})
    const input={id:e.id,pedidos:[],gastos:[{categoria:'Peajes',monto:2000}],dineroEntregado:23000}
    const prev=await cierre().execute({...input,dryRun:true})
    expect(await db.gasto.count({where:{embarqueId:e.id}})).toBe(2)
    expect(prev.caja.efectivoReal).toBe(23000)
    expect(prev.caja.sobranteFaltante).toBe(0)
    expect(prev.responsibilityCases).toHaveLength(0)
    const real=await cierre().execute({...input,revisionConciliacion:prev.revisionConciliacion})
    expect(real.revisionConciliacion).toBe(prev.revisionConciliacion)
    expect(real.caja).toEqual(prev.caja)
    expect(await db.gasto.count({where:{embarqueId:e.id}})).toBe(3)
  })
  it('preview previo a nuevo gasto no autoriza el cierre con un resultado diferente; rollback íntegro',async()=>{
    const e=await mision()
    const input={id:e.id,pedidos:[],dineroEntregado:30000,offlineId:'qa1332-preview-obsoleto'}
    const prev=await cierre().execute({...input,offlineId:undefined,dryRun:true}) as Awaited<ReturnType<CerrarEmbarqueUseCase['execute']>> & {revisionConciliacion?:string}
    await db.gasto.create({data:{embarqueId:e.id,categoria:'Gasolina',descripcion:'Gasto después de preview',monto:5000,responsable:e.trabajadorId}})
    await expect(cierre().execute({...input,...{revisionConciliacion:prev.revisionConciliacion ?? 'a'.repeat(64)}})).rejects.toThrow(/PREVIEW_CIERRE_OBSOLETO/)
    expect((await db.embarque.findUniqueOrThrow({where:{id:e.id}})).estado).toBe('EN_RUTA')
    expect(await db.gasto.count({where:{embarqueId:e.id}})).toBe(1)
    expect(await db.responsibilityCase.count({where:{embarqueId:e.id}})).toBe(0)
  })
  it('gasto POST concurrente no entra al embarque después de calcular el cierre', async () => {
    const e=await mision()
    let reached!:()=>void, release!:()=>void
    const atUpdate=new Promise<void>(resolve=>{reached=resolve})
    const gate=new Promise<void>(resolve=>{release=resolve})
    class ControlledRepo extends PrismaEmbarqueRepository {
      override async update(...args: Parameters<PrismaEmbarqueRepository['update']>) {
        reached(); await gate
        return super.update(...args)
      }
    }
    const closing=cierre(new ControlledRepo()).execute({id:e.id,pedidos:[],dineroEntregado:30000})
    await Promise.race([atUpdate, closing.then(()=>{throw new Error('No se alcanzó el punto de carrera')})])
    const posting=POST(new NextRequest('http://localhost/api/embarques/'+e.id+'/gastos',{method:'POST',body:JSON.stringify({categoria:'Gasolina',monto:2000})}),{params:Promise.resolve({id:e.id})})
    await new Promise(resolve=>setTimeout(resolve,350))
    release()
    const [actual, response]=await Promise.all([closing,posting])
    expect(response.status).toBe(400)
    expect(actual.caja.sobranteFaltante).toBe(0)
    expect(await db.gasto.count({where:{embarqueId:e.id}})).toBe(0)
  })
  it('DELETE histórico espera el cierre en curso, sin prohibir corrección contable posterior',async()=>{
    const e=await mision()
    const gasto=await db.gasto.create({data:{embarqueId:e.id,categoria:'Gasolina',descripcion:'Gasto QA',monto:2000,responsable:e.trabajadorId}})
    let reached!:()=>void,release!:()=>void
    const atUpdate=new Promise<void>(resolve=>{reached=resolve})
    const gate=new Promise<void>(resolve=>{release=resolve})
    class ControlledRepo extends PrismaEmbarqueRepository {
      override async update(...args:Parameters<PrismaEmbarqueRepository['update']>){reached();await gate;return super.update(...args)}
    }
    const closing=cierre(new ControlledRepo()).execute({id:e.id,pedidos:[],dineroEntregado:28000})
    await Promise.race([atUpdate,closing.then(()=>{throw new Error('No se alcanzó la carrera')})])
    let eliminado=false
    const deletion=DELETE(new NextRequest('http://localhost/api/embarques/'+e.id+'/gastos?gastoId='+gasto.id,{method:'DELETE'}),{params:Promise.resolve({id:e.id})}).then(r=>{eliminado=true;return r})
    await new Promise(resolve=>setTimeout(resolve,350))
    const antesDelCierre=eliminado
    release()
    const [actual,res]=await Promise.all([closing,deletion])
    expect(antesDelCierre).toBe(false)
    expect(actual.caja.sobranteFaltante).toBe(0)
    expect(res.status).toBe(200) // Política histórica: sigue permitida la corrección posterior.
    expect(await db.gasto.count({where:{id:gasto.id}})).toBe(0)
  })
  it('DELETE anterior al cierre invalida el cuadre y no guarda un faltante/sobrante obsoleto', async()=>{
    const e=await mision()
    const gasto=await db.gasto.create({data:{embarqueId:e.id,categoria:'Gasolina',descripcion:'QA',monto:2000,responsable:e.trabajadorId}})
    const input={id:e.id,pedidos:[],dineroEntregado:28000}
    const previo=await cierre().execute({...input,dryRun:true})
    const response=await DELETE(new NextRequest('http://localhost/api/embarques/'+e.id+'/gastos?gastoId='+gasto.id,{method:'DELETE'}),{params:Promise.resolve({id:e.id})})
    expect(response.status).toBe(200)
    await expect(cierre().execute({...input,revisionConciliacion:previo.revisionConciliacion})).rejects.toThrow(/PREVIEW_CIERRE_OBSOLETO/)
    expect(await db.responsibilityCase.count({where:{embarqueId:e.id}})).toBe(0)
    expect((await db.embarque.findUniqueOrThrow({where:{id:e.id}})).estado).toBe('EN_RUTA')
  })
  it('la revisión distingue métodos y estado digital aunque el total de caja no cambie', async () => {
    const e=await mision()
    const cliente=await getSeededCliente()
    const p=await db.pedido.create({data:{clienteId:cliente.id, canal:'DOMICILIO',origen:'PEDIDO',estadoEntrega:'ENTREGADO',estado:'ENTREGADO',estadoPago:'PAGADO',total:23000,totalPagado:23000,saldo:0,cPacaAguaPed:10,cPacaAguaEnt:10,precioPacaAgua:2300,items:{create:[{producto:'PACA_AGUA',cantPedido:10,cantEntrega:10,precio:2300,subtotal:23000}]}}})
    const pago=await db.pago.create({data:{pedidoId:p.id,embarqueId:e.id,metodo:'NEQUI',monto:5000,confirmacion:'REPORTADO'}})
    await db.pago.create({data:{pedidoId:p.id,embarqueId:e.id,metodo:'EFECTIVO',monto:18000,confirmacion:'CONFIRMADO'}})
    const input={id:e.id,pedidos:[],dineroEntregado:48000}
    const anterior=await cierre().execute({...input,dryRun:true})
    expect(anterior.caja.pagosPorMetodo).toContainEqual({metodo:'NEQUI',total:5000,confirmado:0,reportado:5000,discrepante:0,sinEstado:0})
    await db.pago.update({where:{id:pago.id},data:{confirmacion:'CONFIRMADO'}})
    const ahora=await cierre().execute({...input,dryRun:true})
    expect(ahora.caja.efectivoReal).toBe(anterior.caja.efectivoReal)
    expect(ahora.caja.otrosPagos).toEqual(anterior.caja.otrosPagos)
    expect(ahora.revisionConciliacion).not.toBe(anterior.revisionConciliacion)
    await expect(cierre().execute({...input,revisionConciliacion:anterior.revisionConciliacion})).rejects.toThrow(/PREVIEW_CIERRE_OBSOLETO/)
    expect((await db.embarque.findUniqueOrThrow({where:{id:e.id}})).estado).toBe('EN_RUTA')
    const real=await cierre().execute({...input,revisionConciliacion:ahora.revisionConciliacion,offlineId:'qa1332-revision-replay'})
    expect(real.revisionConciliacion).toBe(ahora.revisionConciliacion)
    const replay=await cierre().execute({...input,revisionConciliacion:ahora.revisionConciliacion,offlineId:'qa1332-revision-replay'})
    expect(replay.deduped).toBe(true)
    expect(await db.pago.count({where:{embarqueId:e.id}})).toBe(2)
  })
  it.each([0,1,100,4999,5000,20000])('faltante %s COP: dry-run no persiste; cierre deja caso exactamente cuando procede',async faltante=>{
    const e=await mision()
    const input={id:e.id,pedidos:[],dineroEntregado:30000-faltante,offlineId:`qa1332-faltante-${faltante}`}
    const previo=await cierre().execute({...input,offlineId:undefined,dryRun:true})
    expect(previo.caja.sobranteFaltante).toBe(-faltante || 0)
    expect(await db.responsibilityCase.count({where:{embarqueId:e.id}})).toBe(0)
    const real=await cierre().execute(input)
    expect(real.responsibilityCases.filter(c=>c.tipo==='FALTANTE_CAJA')).toHaveLength(faltante?1:0)
    expect(await db.deudaTrabajador.count({where:{embarqueId:e.id}})).toBe(0)
    const mapa=await cargarResumenCasosPendientesEmbarques(db,[e.id],'ADMIN')
    if(faltante){ expect(mapa.get(e.id)?.faltanteCaja).toEqual({cantidad:1,monto:faltante});expect(real.responsibilityCases[0].montoEstimado).toBe(faltante) }
    else expect(mapa.has(e.id)).toBe(false)
    expect((await cargarResumenCasosPendientesEmbarques(db,[e.id],'REPARTIDOR')).size).toBe(0)
  })
  it('reintento concurrente con offlineId idéntico deja un solo faltante, no deuda',async()=>{
    const e=await mision()
    const input={id:e.id,pedidos:[],dineroEntregado:29900,offlineId:'qa1332-replay'}
    const results=await Promise.all([cierre().execute(input),cierre().execute(input)])
    expect(results.filter(r=>r.deduped)).toHaveLength(1)
    expect(await db.responsibilityCase.count({where:{embarqueId:e.id,tipo:'FALTANTE_CAJA'}})).toBe(1)
    expect(await db.deudaTrabajador.count({where:{embarqueId:e.id}})).toBe(0)
  })
  it('justificación y diferencia sub-peso no abren caso; sobrante conserva umbral anterior',async()=>{
    const e=await mision(); const r=await cierre().execute({id:e.id,pedidos:[],dineroEntregado:10000,justificacionFaltante:'Explicado'})
    expect(r.responsibilityCases).toHaveLength(0)
    const f=await mision(); const menor=await cierre().execute({id:f.id,pedidos:[],dineroEntregado:29999.01})
    expect(menor.caja.sobranteFaltante).toBe(-.99); expect(menor.responsibilityCases).toHaveLength(0)
    const s=await mision();const sobre=await cierre().execute({id:s.id,pedidos:[],dineroEntregado:35000})
    expect(sobre.responsibilityCases).toHaveLength(0);expect(sobre.senales?.map(x=>x.codigo)).toContain('SOBRANTE_CAJA_SIN_NOTA')
  })
})
