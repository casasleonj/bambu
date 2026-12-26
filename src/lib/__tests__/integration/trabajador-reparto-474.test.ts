// @tests #474 — elegibilidad física compartida, sin cambio de cargo, acceso ni sueldo.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Trabajador } from '@prisma/client'
import { randomUUID } from 'crypto'
vi.mock('next/cache', () => ({ unstable_cache: (fn: (...args: unknown[]) => unknown) => fn, revalidateTag: vi.fn() }))
const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))
import { testPrisma as db, resetAndSeed, disconnect, getAdminUser } from './setup'
import { DELETE as desactivarTrabajador } from '@/app/api/trabajadores/[id]/route'
import { GET as trabajadoresGET } from '@/app/api/trabajadores/route'
import { POST as crearEmbarque } from '@/app/api/embarques/route'
import { PUT as cambiarEmbarque } from '@/app/api/embarques/[id]/route'
import { POST as enviarEmbarque } from '@/app/api/embarques/[id]/enviar/route'
import { POST as crearRuta } from '@/app/api/rutas/route'
import { PrismaTrabajadorEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaTrabajadorEmbarqueRepository'
import { PrismaPlanificadorRepository } from '@/modules/planificador/infrastructure/PrismaPlanificadorRepository'
import { obtenerRepartidoresActivos } from '@/lib/route-analysis'
import { todayStringBogota } from '@/lib/dates'

const req = (path: string, method = 'GET', body?: unknown) => new NextRequest('http://localhost'+path, {
  method, ...(body !== undefined ? {headers: {'Content-Type':'application/json'}, body:JSON.stringify(body)} : {}),
})
const params = (id: string) => ({params: Promise.resolve({id})})
describe('#474 — selectores y asignación de oficina sobre PostgreSQL real', () => {
  let adminId: string
  let asistId: string
  let repId: string
  let aptos: Trabajador[]
  let sinMoto: Trabajador
  let inactivo: Trabajador
  let pocaCapacidad: Trabajador
  async function worker(rol: Trabajador['rol'], cambios: Partial<Pick<Trabajador, 'activo'|'usaMoto'|'capacidadKg'|'tipoPago'>> = {}) {
    return db.trabajador.create({data: {
      nombre:'QA474 '+rol+' '+randomUUID().slice(0,8), rol, activo:true, usaMoto:true, capacidadKg:500,
      tipoPago:'FIJO', ...cambios,
    }})
  }
  function auth(id: string, role: string) {
    mockAuth.mockResolvedValue({user:{id,role},expires:'2099-01-01T00:00:00Z'})
  }
  function body(trabajadorId: string, offlineId = randomUUID()) {
    return {trabajadorId,horaSalida:'08:00',carga:[{producto:'PACA_AGUA',cargadas:5}],offlineId}
  }
  beforeAll(async () => {
    await resetAndSeed()
    adminId=(await getAdminUser()).id
    asistId=(await db.user.findUniqueOrThrow({where:{username:'asistente'}})).id
    repId=(await db.user.findUniqueOrThrow({where:{username:'repartidor'}})).id
    aptos=await Promise.all([worker('SELLADOR',{tipoPago:'COMISION'}),worker('EMPACADOR'),worker('ENTUBADOR',{tipoPago:'MIXTO'})])
    sinMoto=await worker('REPARTIDOR',{usaMoto:false})
    inactivo=await worker('REPARTIDOR',{activo:false})
    pocaCapacidad=await worker('EMPACADOR',{capacidadKg:1})
  })
  beforeEach(()=>auth(adminId,'ADMIN'))
  afterAll(async()=>disconnect())

  it('operativo incluye tres cargos con moto, excluye no moto/inactivo; filtro de cargo histórico sin cambio', async () => {
    const idsValidos=aptos.map(t=>t.id)
    for (const [id,role] of [[adminId,'ADMIN'],[asistId,'ASISTENTE']]) {
      auth(id,role)
      const response=await trabajadoresGET(req('/api/trabajadores?paraReparto=true'))
      expect(response.status).toBe(200)
      const ids=(await response.json()).trabajadores.map((t:Trabajador)=>t.id)
      expect(ids).toEqual(expect.arrayContaining(idsValidos))
      expect(ids).not.toContain(sinMoto.id)
      expect(ids).not.toContain(inactivo.id)
    }
    const all=await trabajadoresGET(req('/api/trabajadores?rol=REPARTIDOR&activo=all'))
    const ids=(await all.json()).trabajadores.map((t:Trabajador)=>t.id)
    expect(ids).toEqual(expect.arrayContaining([sinMoto.id,inactivo.id]))
    for(const id of idsValidos) expect(ids).not.toContain(id)
    const listas=[
      await new PrismaTrabajadorEmbarqueRepository().findRepartidoresDisponibles(new Date()),
      (await new PrismaPlanificadorRepository().cargarDatos(todayStringBogota())).repartidoresDisponibles,
      await obtenerRepartidoresActivos(),
    ]
    for(const lista of listas) {
      const ids=lista.map(t=>t.id)
      expect(ids).toEqual(expect.arrayContaining(idsValidos))
      expect(ids).not.toContain(sinMoto.id)
      expect(ids).not.toContain(inactivo.id)
    }
  })

  it('ADMIN y ASISTENTE crean embarque con distintos cargos, sin mutar cargo, tipo de pago o cuenta',async()=>{
    for(const [i,t] of aptos.entries()){
      auth(i===1?asistId:adminId,i===1?'ASISTENTE':'ADMIN')
      const r=await crearEmbarque(req('/api/embarques','POST',body(t.id)))
      expect(r.status,await r.clone().text()).toBe(201)
      const guardado=await db.trabajador.findUniqueOrThrow({where:{id:t.id}})
      expect(guardado).toEqual(t)
      expect(guardado.userId).toBeNull()
    }
    auth(repId,'REPARTIDOR')
    expect((await crearEmbarque(req('/api/embarques','POST',body(pocaCapacidad.id)))).status).toBe(403)
  })

  it('asignación rechaza no moto, inactivo o capacidad insuficiente; no crea embarques',async()=>{
    for(const t of [sinMoto,inactivo,pocaCapacidad]){
      const b=body(t.id)
      const r=await crearEmbarque(req('/api/embarques','POST',b))
      expect(r.status,await r.clone().text()).toBe(400)
      expect(await db.embarque.count({where:{offlineId:b.offlineId}})).toBe(0)
    }
  })

  it('reasignar a otro cargo válido sí; deactivado después no despacha, conserva borrador',async()=>{
    const primero=await worker('SELLADOR')
    const segundo=await worker('EMPACADOR')
    const r=await crearEmbarque(req('/api/embarques','POST',body(primero.id)))
    expect(r.status,await r.clone().text()).toBe(201)
    const {embarque:{id}}=await r.json()
    const edit=(trabajadorId:string)=>cambiarEmbarque(req('/api/embarques/'+id,'PUT',{trabajadorId}),params(id))
    for(const t of [sinMoto,inactivo,pocaCapacidad]){
      expect((await edit(t.id)).status).toBe(400)
      expect((await db.embarque.findUniqueOrThrow({where:{id}})).trabajadorId).toBe(primero.id)
    }
    const reassign=await edit(segundo.id)
    expect(reassign.status,await reassign.clone().text()).toBe(200)
    await db.trabajador.update({where:{id:segundo.id},data:{activo:false}})
    const productosAntes=await db.embarqueProducto.findMany({where:{embarqueId:id}})
    const cargasAntes=await db.embarqueCarga.findMany({where:{embarqueId:id}})
    const editarNota=await cambiarEmbarque(req('/api/embarques/'+id,'PUT',{obs:'QA nota sin cambiar carga',trabajadorId:segundo.id,carga:[{producto:'PACA_AGUA',cargadas:5}]}),params(id))
    expect(editarNota.status,await editarNota.clone().text()).toBe(200)
    expect(await db.embarqueProducto.findMany({where:{embarqueId:id}})).toEqual(productosAntes)
    expect(await db.embarqueCarga.findMany({where:{embarqueId:id}})).toEqual(cargasAntes)
    expect((await db.embarque.findUniqueOrThrow({where:{id}})).obs).toBe('QA nota sin cambiar carga')
    const agregarCarga=await cambiarEmbarque(req('/api/embarques/'+id,'PUT',{carga:[{producto:'PACA_AGUA',cargadas:6}]}),params(id))
    expect(agregarCarga.status).toBe(400)
    expect(await db.embarqueProducto.findMany({where:{embarqueId:id}})).toEqual(productosAntes)
    const enviar=await enviarEmbarque(req('/api/embarques/'+id+'/enviar','POST',{}),params(id))
    expect(enviar.status,await enviar.clone().text()).toBe(400)
    const transition=await cambiarEmbarque(req('/api/embarques/'+id,'PUT',{estado:'EN_RUTA'}),params(id))
    expect(transition.status,await transition.clone().text()).toBe(400)
    expect(await db.embarque.findUniqueOrThrow({where:{id}})).toMatchObject({estado:'ABIERTO',trabajadorId:segundo.id})
    expect((await edit(primero.id)).status).toBe(200)
  })

  it('desactivar y crear misión se serializan: ambos órdenes y carrera no dejan misión activa de un desactivado',async()=>{
    const baja=(id:string)=>desactivarTrabajador(req('/api/trabajadores/'+id,'DELETE'),params(id))
    const alta=(id:string)=>crearEmbarque(req('/api/embarques','POST',{...body(id),carga:[{producto:'PACA_AGUA',cargadas:1}]}))
    const primeroBaja=await worker('EMPACADOR')
    expect((await baja(primeroBaja.id)).status).toBe(200)
    expect((await alta(primeroBaja.id)).status).toBe(400)
    const primeroRuta=await worker('SELLADOR')
    expect((await alta(primeroRuta.id)).status).toBe(201)
    expect((await baja(primeroRuta.id)).status).toBe(400)
    for(let i=0;i<3;i++){
      const t=await worker('ENTUBADOR')
      const [a,b]=await Promise.all([alta(t.id),baja(t.id)])
      expect([[201,400],[400,200]]).toContainEqual([a.status,b.status])
      const activo=(await db.trabajador.findUniqueOrThrow({where:{id:t.id}})).activo
      const misiones=await db.embarque.count({where:{trabajadorId:t.id,estado:{in:['ABIERTO','EN_RUTA']}}})
      expect([activo,misiones]).toEqual(a.status===201?[true,1]:[false,0])
    }
  })

  it('ruta habitual conserva selección de trabajador física y permisos anteriores',async()=>{
    const bien=await crearRuta(req('/api/rutas','POST',{nombre:'QA474 ruta buena',repartidorId:aptos[1].id,repartidorRespaldoId:aptos[2].id}))
    expect(bien.status,await bien.clone().text()).toBe(201)
    const mal=await crearRuta(req('/api/rutas','POST',{nombre:'QA474 ruta inválida',repartidorId:sinMoto.id}))
    expect(mal.status,await mal.clone().text()).toBe(400)
    expect(await db.ruta.count({where:{nombre:'QA474 ruta inválida'}})).toBe(0)
    auth(asistId,'ASISTENTE')
    expect((await crearRuta(req('/api/rutas','POST',{nombre:'QA474 no autorizada',repartidorId:aptos[0].id}))).status).toBe(403)
  })
})
