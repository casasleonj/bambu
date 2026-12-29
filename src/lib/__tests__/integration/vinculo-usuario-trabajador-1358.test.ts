// @tests #1358 — entradas reales de administración y vínculo 1:1 en PostgreSQL aislado.
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'crypto'
import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
const mockAuth = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))
import { POST as altaUsuario } from '@/app/api/users/route'
import { PUT as editarUsuario } from '@/app/api/users/[id]/route'
import { POST as desdeTrabajador } from '@/app/api/trabajadores/[id]/vincular-usuario/route'

let adminId: string
const nuevo = () => `qa1358-${randomUUID()}`
const req = (url: string, method: string, data: object) => new NextRequest(`http://localhost${url}`, {
  method, body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' },
})
const params = (id: string) => ({ params: Promise.resolve({ id }) })
const cuenta = () => testPrisma.user.create({ data: { username: nuevo(), password: 'hash-sintetico', rol: 'REPARTIDOR', nombre: 'Demo', apellido: 'QA' } })
const trabajador = (activo = true, usaMoto = true, capacidadKg = 500) => testPrisma.trabajador.create({ data: { nombre: nuevo(), rol: 'REPARTIDOR', activo, usaMoto, capacidadKg } })
const editar = (usuarioId: string, trabajadorId: string) => editarUsuario(req(`/api/users/${usuarioId}`, 'PUT', { trabajadorId }), params(usuarioId))
const vincular = (usuarioId: string, trabajadorId: string) => desdeTrabajador(req(`/api/trabajadores/${trabajadorId}/vincular-usuario`, 'POST', { usuarioId }), params(trabajadorId))
const asAdmin = () => mockAuth.mockResolvedValue({ user: { id: adminId, role: 'ADMIN' } })

beforeAll(async () => { await resetAndSeed(); adminId = (await getAdminUser()).id; asAdmin() }, 120_000)
afterAll(disconnect)

describe('#1358 vínculo inicial', () => {
  it('crea cuenta y vínculo de forma atómica; si el trabajador está ocupado no crea otra cuenta', async () => {
    const t = await trabajador(); const nombre = nuevo()
    const alta = { username: nombre, password: 'qa-sintetica', rol: 'REPARTIDOR', nombre: 'Demo', apellido: 'QA', trabajadorId: t.id }
    expect((await altaUsuario(req('/api/users', 'POST', alta))).status).toBe(201)
    const u = await testPrisma.user.findUniqueOrThrow({ where: { username: nombre } })
    expect((await testPrisma.trabajador.findUniqueOrThrow({ where: { id: t.id } })).userId).toBe(u.id)
    const otra = nuevo(); expect((await altaUsuario(req('/api/users', 'POST', { ...alta, username: otra }))).status).toBe(409)
    expect(await testPrisma.user.count({ where: { username: otra } })).toBe(0)
  })
  it('edición y acción de trabajador reutilizan el vínculo; reintento no duplica audit ni cambia credencial/cargo', async () => {
    const u = await cuenta(); const t = await trabajador()
    expect((await editar(u.id, t.id)).status).toBe(200)
    const repetido = await vincular(u.id, t.id); expect(repetido.status).toBe(200)
    expect((await repetido.json()).cambiado).toBe(false)
    const hist = await testPrisma.historial.findMany({ where: { entidad: 'Trabajador', registroId: t.id, usuarioId: adminId } })
    const eventos = hist.filter(h => JSON.parse(h.datos).accion === 'VINCULO_USUARIO_INICIAL')
    expect(eventos).toHaveLength(1); expect(JSON.parse(eventos[0].datos)).toMatchObject({ antes: { usuarioId: null }, despues: { usuarioId: u.id } })
    const actual = await testPrisma.user.findUniqueOrThrow({ where: { id: u.id } })
    expect(actual).toMatchObject({ rol: u.rol, password: u.password, credencialVersion: u.credencialVersion })
    expect(await testPrisma.trabajador.findUniqueOrThrow({ where: { id: t.id } })).toMatchObject({ rol: t.rol, usaMoto: t.usaMoto, userId: u.id })
    expect((await editar(u.id, (await trabajador()).id)).status).toBe(409)
  })
  it('concurrencia: dos usuarios por un trabajador, y un usuario por dos trabajadores, solo uno gana', async () => {
    const a = await cuenta(), b = await cuenta(), t = await trabajador()
    const r = await Promise.all([vincular(a.id,t.id), vincular(b.id,t.id)])
    expect(r.map(x=>x.status).sort()).toEqual([200,409])
    const u = await cuenta(), x = await trabajador(), y = await trabajador()
    const s = await Promise.all([editar(u.id,x.id), vincular(u.id,y.id)])
    expect(s.map(x=>x.status).sort()).toEqual([200,409])
    expect(await testPrisma.trabajador.count({ where: { userId: u.id } })).toBe(1)
  })
  it('editar permisos o rol no mueve identidad; evita acceso de repartidor no elegible y transición en misión activa', async () => {
    const u = await testPrisma.user.create({ data: { username: nuevo(), password:'hash-sintetico', rol:'SELLADOR', nombre:'Demo' } })
    const sinMoto = await trabajador(true,false)
    expect((await vincular(u.id,sinMoto.id)).status).toBe(200)
    const cambiar = (id:string, body:object) => editarUsuario(req(`/api/users/${id}`,'PUT',body),params(id))
    expect((await cambiar(u.id,{rol:'REPARTIDOR'})).status).toBe(409)
    expect((await testPrisma.user.findUniqueOrThrow({where:{id:u.id}})).rol).toBe('SELLADOR')
    expect((await cambiar(u.id,{nombre:'Demo actualizado'})).status).toBe(200)
    expect((await testPrisma.trabajador.findUniqueOrThrow({where:{id:sinMoto.id}})).userId).toBe(u.id)
    const rep = await cuenta(), t = await trabajador()
    expect((await vincular(rep.id,t.id)).status).toBe(200)
    const emb = await testPrisma.embarque.create({ data: { trabajadorId:t.id, estado:'EN_RUTA' } })
    expect((await cambiar(rep.id,{rol:'SELLADOR'})).status).toBe(409)
    expect((await testPrisma.user.findUniqueOrThrow({where:{id:rep.id}})).rol).toBe('REPARTIDOR')
    expect((await testPrisma.embarque.findUniqueOrThrow({where:{id:emb.id}})).trabajadorId).toBe(t.id)
    expect((await testPrisma.trabajador.findUniqueOrThrow({where:{id:t.id}})).userId).toBe(rep.id)
  })
  it('capacidad inválida rechaza las tres entradas de reparto sin alterar cuenta, trabajador ni audit', async () => {
    const u = await cuenta(), t = await trabajador(true,true,0)
    expect((await vincular(u.id,t.id)).status).toBe(409)
    expect((await editar(u.id,t.id)).status).toBe(409)
    const nombre=nuevo()
    expect((await altaUsuario(req('/api/users','POST',{username:nombre,password:'qa-sintetica',rol:'REPARTIDOR',nombre:'Demo',apellido:'QA',trabajadorId:t.id}))).status).toBe(409)
    expect(await testPrisma.user.count({where:{username:nombre}})).toBe(0)
    expect((await testPrisma.trabajador.findUniqueOrThrow({where:{id:t.id}})).userId).toBeNull()
  })
  it('no combina vínculo con cambio de rol o activación; después de guardar el usuario sí permite vincular', async () => {
    const u=await cuenta(), t=await trabajador()
    const cambiar=(id:string,body:object)=>editarUsuario(req(`/api/users/${id}`,'PUT',body),params(id))
    await testPrisma.user.update({where:{id:u.id},data:{activo:false}})
    expect((await cambiar(u.id,{activo:true,trabajadorId:t.id})).status).toBe(409)
    expect((await testPrisma.user.findUniqueOrThrow({where:{id:u.id}})).activo).toBe(false)
    expect((await testPrisma.trabajador.findUniqueOrThrow({where:{id:t.id}})).userId).toBeNull()
    expect((await cambiar(u.id,{activo:true})).status).toBe(200)
    expect((await cambiar(u.id,{rol:'SELLADOR',trabajadorId:t.id})).status).toBe(409)
    expect((await testPrisma.user.findUniqueOrThrow({where:{id:u.id}})).rol).toBe('REPARTIDOR')
    expect((await editar(u.id,t.id)).status).toBe(200)
  })
  it('no permite inactivo, sin moto, embarque activo ni un rol ajeno; preserva asignación', async () => {
    const u = await cuenta(), inactivo = await trabajador(false), sinMoto = await trabajador(true,false), ruta = await trabajador()
    const emb = await testPrisma.embarque.create({ data: { trabajadorId: ruta.id, estado: 'EN_RUTA' } })
    for (const t of [inactivo,sinMoto,ruta]) expect((await vincular(u.id,t.id)).status).toBe(409)
    expect(await testPrisma.embarque.findUniqueOrThrow({ where: { id: emb.id } })).toMatchObject({ trabajadorId: ruta.id, estado: 'EN_RUTA' })
    const libre = await trabajador()
    try {
      for (const role of ['REPARTIDOR','ASISTENTE','CONTADOR','SELLADOR']) {
        mockAuth.mockResolvedValue({ user: { id: u.id, role } })
        expect((await vincular(u.id, libre.id)).status).toBe(403)
        expect((await editar(u.id, libre.id)).status).toBe(403)
        expect((await altaUsuario(req('/api/users','POST',{username: nuevo(), trabajadorId: libre.id}))).status).toBe(403)
      }
      expect((await testPrisma.trabajador.findUniqueOrThrow({where:{id: libre.id}})).userId).toBeNull()
    } finally { asAdmin() }
  })
})
