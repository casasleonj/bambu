import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma, disconnect } from './setup'
import { logAudit } from '@/lib/audit'
import { EvaluarImpactoUbicacionUseCase } from '@/modules/pedidos/application/use-cases/EvaluarImpactoUbicacionUseCase'
let adminId = ''
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async () => ({ user: { id: adminId } })),
  requireRole: vi.fn(async () => ({ user: { id: adminId } })),
}))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn() }))
import { PUT } from '@/app/api/negocios/route'
import { renombrarBarrio } from '@/lib/barrios/barrio-service'

const req = (id: string, body: unknown) => new NextRequest(`http://x/api/negocios?id=${id}`, { method:'PUT', body:JSON.stringify(body),headers:{'content-type':'application/json'} })
const make = async (stamp: string) => {
  const key=randomUUID(), c=await testPrisma.cliente.create({data:{nombre:'QA1413',telefono:key}})
  const barrio=await testPrisma.barrio.create({data:{nombre:`QA barrio ${key}`,nombreNormalizado:key}})
  const n=await testPrisma.negocio.create({data:{clienteId:c.id,nombre:'QA1413 negocio',direccion:'Calle original',horarios:{create:{diaSemana:1,desde:'08:00',hasta:'12:00'}}}})
  await testPrisma.$executeRaw`UPDATE "Negocio" SET "updatedAt"=${stamp}::timestamptz WHERE id=${n.id}`
  return {n,barrio}
}
const stamp = '2026-12-26 18:45:39.347235+00'

describe('#1413 versiones de negocio con precisión PostgreSQL',()=>{
  beforeAll(async()=>{
    const db=await testPrisma.$queryRaw<{db:string;dir:string;port:string}[]>`SELECT current_database() db,current_setting('data_directory') dir,current_setting('port') port`
    const url=new URL(process.env.DATABASE_URL!)
    const ci=process.env.CI==='true'&&process.env.GITHUB_ACTIONS==='true'&&db[0].db==='bambu'&&db[0].port==='5432'
    const lab=db[0].db==='bambu_qa865_c1'&&db[0].port==='55470'&&/\/qa1413\.[A-Za-z0-9]+\/data$/.test(db[0].dir)
    expect(['localhost','127.0.0.1']).toContain(url.hostname);expect(ci||lab).toBe(true)
    adminId=(await testPrisma.user.create({data:{username:'qa1413-'+randomUUID(),password:'NO-LOGIN',rol:'ADMIN'}})).id
  })
  afterAll(async()=>{await disconnect()})
  it.each([stamp,'2026-12-26 18:45:39.347000+00'])('actualiza barrio y conserva horario, sin conflicto falso en %s',async fecha=>{
    const {n,barrio}=await make(fecha)
    const res=await PUT(req(n.id,{barrioId:barrio.id,barrio:'texto antiguo'}))
    expect(res.status,JSON.stringify(await res.json())).toBe(200)
    expect(await testPrisma.negocio.findUniqueOrThrow({where:{id:n.id},include:{horarios:true}})).toMatchObject({barrioId:barrio.id,barrio:barrio.nombre,direccion:'Calle original',horarios:[{diaSemana:1,desde:'08:00',hasta:'12:00'}]})
    expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({entidad:'Negocio',registroId:n.id,accion:'UPDATE'}))
  })
  it('con timestamp submilisegundo mantiene validación de barrio y horario inválidos',async()=>{
    const {n}=await make(stamp)
    let r=await PUT(req(n.id,{barrioId:'inexistente-'+randomUUID()}));expect(r.status).toBe(400)
    r=await PUT(req(n.id,{direccion:'no debe cambiar',horarios:[{diaSemana:2,desde:'12:00',hasta:'08:00'}]}));expect(r.status).toBe(400)
    expect(await testPrisma.negocio.findUniqueOrThrow({where:{id:n.id}})).toMatchObject({direccion:'Calle original',barrioId:null})
  })
  it.each(['2026-12-26 18:45:39.347235+00','2026-12-26 18:45:39.348000+00'])('un cambio real concurrente a %s se rechaza aun si conserva el mismo timestamp', async nuevaFecha=>{
    const {n,barrio}=await make(stamp)
    let aviso!:()=>void
    const adquirido=new Promise<void>(resolve=>{aviso=resolve})
    let dejar!:()=>void
    const continuar=new Promise<void>(resolve=>{dejar=resolve})
    const bloqueador=testPrisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM "Negocio" WHERE id=${n.id} FOR NO KEY UPDATE`
      aviso();await continuar
      await tx.$executeRaw`UPDATE "Negocio" SET direccion='Cambio de otro admin',"updatedAt"=${nuevaFecha}::timestamptz WHERE id=${n.id}`
    },{timeout:15000})
    await adquirido
    const pendiente=PUT(req(n.id,{barrioId:barrio.id,direccion:'No sobrescribir',horarios:[]}))
    try {
      await vi.waitFor(async()=>{
        const [w]=await testPrisma.$queryRaw<{n:bigint}[]>`SELECT count(*) n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FOR NO KEY UPDATE%' AND pid<>pg_backend_pid()`
        expect(Number(w.n)).toBeGreaterThanOrEqual(1)
      },{timeout:3000,interval:20})
    } finally { dejar(); await bloqueador }
    const res=await pendiente
    expect(res.status).toBe(409)
    expect(await testPrisma.negocio.findUniqueOrThrow({where:{id:n.id},include:{horarios:true}})).toMatchObject({direccion:'Cambio de otro admin',barrioId:null,horarios:[{diaSemana:1,desde:'08:00',hasta:'12:00'}]})
    expect(vi.mocked(logAudit).mock.calls.some(([a])=>a.registroId===n.id)).toBe(false)
  })

  it('dos PUT concurrentes sobre versión inicial idéntica: uno gana, el otro recibe 409',async()=>{
    const {n}=await make(stamp)
    let aviso!:()=>void
    const adquirido=new Promise<void>(resolve=>{aviso=resolve})
    let dejar!:()=>void
    const continuar=new Promise<void>(resolve=>{dejar=resolve})
    const bloqueador=testPrisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM "Negocio" WHERE id=${n.id} FOR NO KEY UPDATE`
      aviso();await continuar
    },{timeout:15000})
    await adquirido
    const a=PUT(req(n.id,{direccion:'Dirección A'})),b=PUT(req(n.id,{direccion:'Dirección B'}))
    try {
      await vi.waitFor(async()=>{
        const [w]=await testPrisma.$queryRaw<{n:bigint}[]>`SELECT count(*) n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FOR NO KEY UPDATE%' AND pid<>pg_backend_pid()`
        expect(Number(w.n)).toBeGreaterThanOrEqual(2)
      },{timeout:3000,interval:20})
    } finally {dejar();await bloqueador}
    const resultados=await Promise.all([a,b]);expect(resultados.map(r=>r.status).sort()).toEqual([200,409])
    const ganador=resultados[0].status===200?'Dirección A':'Dirección B'
    expect(await testPrisma.negocio.findUniqueOrThrow({where:{id:n.id}})).toMatchObject({direccion:ganador})
    expect(vi.mocked(logAudit).mock.calls.filter(([x])=>x.registroId===n.id)).toHaveLength(1)
  })
  it('vincular un barrio que está siendo renombrado guarda su nuevo nombre canónico',async()=>{
    const {n,barrio}=await make(stamp)
    let aviso!:()=>void
    const adquirido=new Promise<void>(resolve=>{aviso=resolve})
    let dejar!:()=>void
    const continuar=new Promise<void>(resolve=>{dejar=resolve})
    const nombre='QA barrio renombrado '+randomUUID()
    const bloqueador=testPrisma.$transaction(async tx=>{
      await tx.barrio.update({where:{id:barrio.id},data:{nombre,nombreNormalizado:nombre.toLowerCase()}})
      aviso();await continuar
    },{timeout:15000})
    await adquirido
    const pendiente=PUT(req(n.id,{barrioId:barrio.id,barrio:'anterior'}))
    try {
      await vi.waitFor(async()=>{
        const [w]=await testPrisma.$queryRaw<{n:bigint}[]>`SELECT count(*) n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FOR SHARE%' AND pid<>pg_backend_pid()`
        expect(Number(w.n)).toBeGreaterThanOrEqual(1)
      },{timeout:3000,interval:20})
    } finally {dejar();await bloqueador}
    expect((await pendiente).status).toBe(200)
    expect(await testPrisma.negocio.findUniqueOrThrow({where:{id:n.id}})).toMatchObject({barrioId:barrio.id,barrio:nombre})
  })
  it('un pedido con FK al negocio puede crearse mientras el PUT mantiene su lock',async()=>{
    const {n}=await make(stamp)
    let aviso!:()=>void, dejar!:()=>void
    const adquirido=new Promise<void>(resolve=>{aviso=resolve})
    const continuar=new Promise<void>(resolve=>{dejar=resolve})
    const original=EvaluarImpactoUbicacionUseCase.prototype.execute
    const spy=vi.spyOn(EvaluarImpactoUbicacionUseCase.prototype,'execute').mockImplementationOnce(async function(this: EvaluarImpactoUbicacionUseCase,input){
      aviso();await continuar
      return original.call(this,input)
    })
    const pendiente=PUT(req(n.id,{direccion:'Nueva dirección'}))
    try{
      await adquirido
      // El timeout convierte un bloqueo indebido de KEY SHARE en un RED concreto.
      const pedido=await testPrisma.$transaction(async tx=>{
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout='750ms'")
        return tx.pedido.create({data:{clienteId:n.clienteId,negocioId:n.id,total:2300,saldo:2300,estadoEntrega:'ENTREGADO'}})
      })
      expect(pedido.negocioId).toBe(n.id)
    }finally{dejar();await pendiente;spy.mockRestore()}
    expect((await pendiente).status).toBe(200)
  })
  it('renombre real Barrio → Negocio vinculado: conflicto legítimo 409, sin deadlock ni nombre desactualizado',async()=>{
    const {n,barrio}=await make(stamp)
    await testPrisma.negocio.update({where:{id:n.id},data:{barrioId:barrio.id,barrio:barrio.nombre}})
    let aviso!:()=>void,dejar!:()=>void
    const adquirido=new Promise<void>(resolve=>{aviso=resolve})
    const continuar=new Promise<void>(resolve=>{dejar=resolve})
    const bloqueador=testPrisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM "Negocio" WHERE id=${n.id} FOR NO KEY UPDATE`
      aviso();await continuar
    },{timeout:15000})
    await adquirido
    const nombre='QA renombre real '+randomUUID()
    const rename=renombrarBarrio(barrio.id,nombre)
    let put:ReturnType<typeof PUT>|undefined
    try{
      // El servicio real retiene Barrio y espera a Negocio; no un mock del UPDATE.
      await vi.waitFor(async()=>{
        const [w]=await testPrisma.$queryRaw<{n:bigint}[]>`SELECT count(*) n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE '%UPDATE%Negocio%' AND pid<>pg_backend_pid()`
        expect(Number(w.n)).toBeGreaterThanOrEqual(1)
      },{timeout:3000,interval:20})
      put=PUT(req(n.id,{barrioId:barrio.id,barrio:'Nombre viejo',direccion:'No sobrescribir'}))
      await vi.waitFor(async()=>{
        const [w]=await testPrisma.$queryRaw<{n:bigint}[]>`SELECT count(*) n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FOR SHARE%' AND pid<>pg_backend_pid()`
        expect(Number(w.n)).toBeGreaterThanOrEqual(1)
      },{timeout:3000,interval:20})
    }finally{dejar();await bloqueador;await rename;if(put)await put}
    expect((await put!).status).toBe(409)
    expect(await testPrisma.negocio.findUniqueOrThrow({where:{id:n.id}})).toMatchObject({barrioId:barrio.id,barrio:nombre,direccion:'Calle original'})
  })
  it('falla posterior a la escritura revierte barrio, dirección, horario y auditoría',async()=>{
    const {n,barrio}=await make(stamp)
    const spy=vi.spyOn(EvaluarImpactoUbicacionUseCase.prototype,'execute').mockRejectedValueOnce(new Error('QA rollback posterior'))
    try {
      expect((await PUT(req(n.id,{barrioId:barrio.id,direccion:'No persistir',horarios:[]}))).status).toBe(500)
      expect(await testPrisma.negocio.findUniqueOrThrow({where:{id:n.id},include:{horarios:true}})).toMatchObject({barrioId:null,direccion:'Calle original',horarios:[{diaSemana:1,desde:'08:00',hasta:'12:00'}]})
      expect(vi.mocked(logAudit).mock.calls.some(([a])=>a.registroId===n.id)).toBe(false)
    } finally {spy.mockRestore()}
  })

})
