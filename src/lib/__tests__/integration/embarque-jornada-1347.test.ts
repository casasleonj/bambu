import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma as db, resetAndSeed, disconnect } from './setup'
import { POST as enviar } from '@/app/api/embarques/[id]/enviar/route'
import { PUT as editar, DELETE as cancelar } from '@/app/api/embarques/[id]/route'
import { jornadaBogota, filtroJornadaEmbarque } from '@/lib/embarque-jornada'
import { rangoFechasBogota } from '@/lib/dates'
import { colisionConsecutivoDespacho } from '@/modules/embarques/domain/services/despacho-jornada.service'

vi.mock('next/cache', () => ({ unstable_cache: (fn: (...args: unknown[]) => unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async () => ({ user: { id: 'admin-test', role: 'ADMIN' } })),
  requireRole: vi.fn(async () => ({ user: { id: 'admin-test', role: 'ADMIN' } })),
  requireOwnership: vi.fn(async () => true),
}))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => {}) }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn(async () => {}) }))

const req = (id:string,method:string,body:unknown) => new NextRequest('http://localhost/api/embarques/'+id, {method,body:JSON.stringify(body),headers:{'Content-Type':'application/json'}})
const params = (id:string) => ({params:Promise.resolve({id})})
const trabajador = (nombre:string) => db.trabajador.create({data:{nombre,rol:'REPARTIDOR',activo:true,usaMoto:true,capacidadKg:500}})
let folio=1
const borrador = (trabajadorId:string, fecha = new Date('2026-01-01T15:00:00Z')) => db.embarque.create({data:{trabajadorId,fecha,numeroDia:folio++,estado:'ABIERTO'}})
const leer = (id:string) => db.embarque.findUniqueOrThrow({where:{id}})
const despacho = (id:string,offlineId?:string) => enviar(req(id,'POST',offlineId?{offlineId}:{}),params(id))
const despachoPut = (id:string,trabajadorId?:string) => editar(req(id,'PUT',{estado:'EN_RUTA',...(trabajadorId?{trabajadorId}:{})}),params(id))

describe('#1347 consecutivo de jornada en PostgreSQL', () => {
  beforeAll(async()=>resetAndSeed())
  afterAll(async()=>disconnect())
  it('A1/B1, borrador cancelado no consume, A2 por PUT y replay conserva el mismo registro',async()=>{
    const a=await trabajador('QA1347 A'),b=await trabajador('QA1347 B')
    const cancelado=await borrador(a.id),a1=await borrador(a.id),b1=await borrador(b.id)
    expect(a1.numeroViajeDia).toBeNull()
    expect((await cancelar(req(cancelado.id,'DELETE',{}),params(cancelado.id))).status).toBe(200)
    expect((await leer(cancelado.id)).numeroViajeDia).toBeNull()
    const ra=await despacho(a1.id,'qa1347-a1')
    expect(ra.status,await ra.clone().text()).toBe(200)
    const rb=await despachoPut(b1.id)
    expect(rb.status,await rb.clone().text()).toBe(200)
    const original=await leer(a1.id)
    expect(original.numeroViajeDia).toBe(1)
    expect((await leer(b1.id)).numeroViajeDia).toBe(1)
    expect(original.jornadaDespacho).toEqual(jornadaBogota(original.despachadoAt!))
    expect((await despacho(a1.id,'qa1347-a1')).status).toBe(200)
    expect((await leer(a1.id)).despachadoAt).toEqual(original.despachadoAt)
    // Simula el resultado de un cierre anterior, sin probar lógica de Caja aquí.
    await db.embarque.update({where:{id:a1.id},data:{estado:'CERRADO'}})
    const a2=await borrador(a.id)
    const r2=await despachoPut(a2.id)
    expect(r2.status,await r2.clone().text()).toBe(200)
    expect((await leer(a2.id)).numeroViajeDia).toBe(2)
    expect((await leer(a1.id)).numeroViajeDia).toBe(1)
  })
  it('concurrencia POST y PUT de dos viajes del mismo trabajador: uno solo en ruta',async()=>{
    const a=await trabajador('QA1347 concurrente')
    const x=await borrador(a.id),y=await borrador(a.id)
    const rs=await Promise.all([despacho(x.id),despachoPut(y.id)])
    expect(rs.map(r=>r.status).sort()).toEqual([200,400])
    const filas=await db.embarque.findMany({where:{trabajadorId:a.id}})
    expect(filas.filter(e=>e.estado==='EN_RUTA').map(e=>e.numeroViajeDia)).toEqual([1])
    expect(filas.filter(e=>e.estado==='ABIERTO').map(e=>e.numeroViajeDia)).toEqual([null])
  })
  it('despacho con cambio de trabajador usa el destino, no el anterior; histórico no se inventa',async()=>{
    const a=await trabajador('QA1347 origen'),b=await trabajador('QA1347 destino')
    const antiguo=await db.embarque.create({data:{trabajadorId:b.id,estado:'CERRADO',numeroDia:40,fecha:new Date('2026-01-01T15:00Z')}})
    expect(antiguo.numeroViajeDia).toBeNull()
    const e=await borrador(a.id)
    const r=await despachoPut(e.id,b.id)
    expect(r.status,await r.clone().text()).toBe(200)
    const guardado=await leer(e.id)
    expect(guardado.trabajadorId).toBe(b.id);expect(guardado.numeroViajeDia).toBe(1)
    const dia=guardado.jornadaDespacho!.toISOString().slice(0,10)
    const hoy=await db.embarque.findMany({where:{trabajadorId:b.id,...filtroJornadaEmbarque(rangoFechasBogota(dia,dia)!)}})
    expect(hoy.map(x=>x.id)).toContain(e.id)
    expect(hoy.map(x=>x.id)).not.toContain(antiguo.id)
    const anterior=await db.embarque.findMany({where:{trabajadorId:b.id,...filtroJornadaEmbarque(rangoFechasBogota('2026-01-01','2026-01-01')!)}})
    expect(anterior.map(x=>x.id)).toEqual([antiguo.id])
  })
  it('la primera salida de hoy no hereda el último número de una jornada anterior',async()=>{
    const a=await trabajador('QA1347 reinicio')
    await db.embarque.create({data:{trabajadorId:a.id,estado:'CERRADO',fecha:new Date('2026-01-01T15:00Z'),despachadoAt:new Date('2026-01-01T15:00Z'),jornadaDespacho:new Date('2026-01-01T00:00Z'),numeroViajeDia:8}})
    const e=await borrador(a.id)
    const r=await despacho(e.id)
    expect(r.status,await r.clone().text()).toBe(200)
    expect((await leer(e.id)).numeroViajeDia).toBe(1)
  })
  it('el contrato de DB impide número parcial, jornada incorrecta y duplicados',async()=>{
    const a=await trabajador('QA1347 restricciones')
    const base={trabajadorId:a.id,fecha:new Date('2026-01-02T10:00Z'),estado:'CERRADO' as const}
    await expect(db.embarque.create({data:{...base,numeroViajeDia:1}})).rejects.toThrow()
    await expect(db.embarque.create({data:{...base,despachadoAt:new Date('2026-01-02T04:59Z'),jornadaDespacho:new Date('2026-01-02T00:00Z'),numeroViajeDia:1}})).rejects.toThrow()
    const data={...base,despachadoAt:new Date('2026-01-02T05:00Z'),jornadaDespacho:new Date('2026-01-02T00:00Z'),numeroViajeDia:1}
    const primero=await db.embarque.create({data})
    const error=await db.embarque.create({data:{...data,numeroDia:2}}).then(()=>null,e=>e)
    expect(error).toMatchObject({code:'P2002'})
    expect(colisionConsecutivoDespacho(error)).toBe(true)
    expect((await leer(primero.id)).numeroViajeDia).toBe(1)
  })

})
