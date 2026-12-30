// @tests Matriz de 14 eventos y privacidad de SOLICITADA con PostgreSQL real.
// Guardias requireAuth/requireRole y handlers reales: solo se simula la fuente
// Auth.js de la sesión para no necesitar un servidor Next en integración.
// Nunca se llama notifyEvent ni se envía un push.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NotificationEventType, type RolUsuario } from '@prisma/client'
import { NextRequest } from 'next/server'
import { testPrisma, disconnect, uniqueId } from './setup'
import { NOTIFICATION_EVENT_META } from '@/lib/notifications/event-types'
import { resolveRecipients } from '@/lib/notifications/resolve-recipients'

const authState = vi.hoisted(() => ({
  session: null as { user: { id: string; role: string; mustChangePassword: boolean }; expires: string } | null,
}))
vi.mock('@/lib/auth', () => ({ auth: async () => authState.session }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => {}) }))
import { GET, PUT } from '@/app/api/notification-rules/route'

const eventos = Object.values(NotificationEventType)
const loopback = ['localhost', '127.0.0.1', '[::1]']
function exigirLaboratorio() {
  const url = new URL(process.env.DATABASE_URL ?? '')
  if (process.env.NODE_ENV !== 'test' || !loopback.includes(url.hostname))
    throw new Error('Estas pruebas permiten únicamente PostgreSQL local de laboratorio.')
}
type Actor = { id: string; rol: RolUsuario }
const ids: string[] = []
let snapshotInicial: Awaited<ReturnType<typeof leerMatriz>> = []
let preparado = false
const actores: Record<string, Actor> = {}
async function crear(tipo: string, rol: RolUsuario, activo: boolean, puedeAutorizarExcepcionCredito: boolean) {
  const u = await testPrisma.user.create({ data: {
    username: uniqueId('qa-notif-' + tipo), password: 'sintetico-no-login',
    nombre: 'QA notificación ' + tipo, rol, activo, puedeAutorizarExcepcionCredito,
  } })
  ids.push(u.id)
  actores[tipo] = { id: u.id, rol }
  return u.id
}
function sesion(nombre?: string) {
  const actor = nombre ? actores[nombre] : null
  authState.session = actor ? {
    user: { id: actor.id, role: actor.rol, mustChangePassword: false },
    expires: '2099-01-01T00:00:00Z',
  } : null
}
const leerMatriz = () => testPrisma.notificationRule.findMany({
  orderBy: { eventType: 'asc' }, include: { targetUsers: { orderBy: { userId: 'asc' } } },
})
const forma = (rows: Awaited<ReturnType<typeof leerMatriz>>) => rows.map(r=>({
  eventType: r.eventType, enabled: r.enabled, roles:[...r.roles].sort(),
  targetUserIds: r.targetUsers.map(u=>u.userId).sort(),
}))
const req = (rules: unknown) => new NextRequest('http://localhost/api/notification-rules', {
  method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({rules}),
})

describe('Notificaciones — persistencia y permiso actual', () => {
  beforeAll(async () => {
    exigirLaboratorio()
    snapshotInicial = await leerMatriz()
    preparado = true
    await crear('admin-sin-permiso','ADMIN',true,false)
    await crear('admin-elegible','ADMIN',true,true)
    await crear('asistente-elegible','ASISTENTE',true,true)
    await crear('revocado','ASISTENTE',true,true)
    await crear('inactivo','ADMIN',false,true)
    await crear('contador','CONTADOR',true,true)
    await crear('repartidor','REPARTIDOR',true,true)
    await crear('admin-por-rol','ADMIN',true,true)
  })

  afterAll(async () => {
    if (preparado) {
      // Restaurar preferencias originales y borrar solo usuarios sintéticos.
      await testPrisma.$transaction(async tx=>{
        const actuales=await tx.notificationRule.findMany({select:{id:true}})
        await tx.notificationRuleTargetUser.deleteMany({where:{ruleId:{in:actuales.map(r=>r.id)}}})
        await tx.notificationRule.deleteMany({where:{eventType:{notIn:snapshotInicial.map(r=>r.eventType)}}})
        for(const r of snapshotInicial){
          const restaurada=await tx.notificationRule.upsert({
            where:{eventType:r.eventType},
            update:{enabled:r.enabled,roles:r.roles,updatedAt:r.updatedAt},
            create:{id:r.id,eventType:r.eventType,enabled:r.enabled,roles:r.roles,createdAt:r.createdAt,updatedAt:r.updatedAt},
          })
          if(r.targetUsers.length) await tx.notificationRuleTargetUser.createMany({data:r.targetUsers.map(t=>({id:t.id,ruleId:restaurada.id,userId:t.userId}))})
        }
        await tx.user.deleteMany({where:{id:{in:ids}}})
      })
    }
    await disconnect()
  })

  it('guarda y recupera los 14 eventos con guards reales; los no-admin no pueden leer/editar reglas', async () => {
    expect(eventos).toHaveLength(14)
    expect([...eventos].sort()).toEqual(Object.keys(NOTIFICATION_EVENT_META).sort())
    const matriz=eventos.map(eventType=>({
      eventType, enabled:eventType!=='CASO_ALTA',
      roles:eventType==='EXCEPCION_CREDITO_SOLICITADA'?['ADMIN','ASISTENTE','CONTADOR']:[],
      targetUserIds:eventType==='EXCEPCION_CREDITO_SOLICITADA'
        ? ids.filter(id=>id!==actores['admin-por-rol'].id)
        : eventType==='EXCEPCION_CREDITO_RESUELTA'||eventType==='PEDIDO_ENTREGADO'
          ? [actores.repartidor.id] : [],
    }))
    sesion('admin-sin-permiso') // Configurar reglas no concede permiso de crédito.
    const r=await PUT(req(matriz))
    expect(r.status,await r.clone().text()).toBe(200)
    expect((await r.json()).rules).toHaveLength(14)
    const guardadas=await leerMatriz()
    expect(guardadas).toHaveLength(14)
    for(const regla of matriz){
      const p=guardadas.find(x=>x.eventType===regla.eventType)!
      expect(p.enabled).toBe(regla.enabled)
      expect([...p.roles].sort()).toEqual([...regla.roles].sort())
      expect(p.targetUsers.map(t=>t.userId).sort()).toEqual([...regla.targetUserIds].sort())
    }
    const lectura=await GET()
    expect(lectura.status).toBe(200)
    expect((await lectura.json()).rules).toHaveLength(14)
    const esperado=forma(guardadas)
    for(const usuario of ['asistente-elegible','contador','repartidor']){
      sesion(usuario)
      expect((await GET()).status).toBe(403)
      expect((await PUT(req(matriz))).status).toBe(403)
    }
    sesion()
    expect((await GET()).status).toBe(401)
    expect((await PUT(req(matriz))).status).toBe(401)
    expect(forma(await leerMatriz())).toEqual(esperado)

    sesion('admin-sin-permiso')
    // Error al persistir un FK al final de la matriz: no quedan cambios parciales.
    const corrupta=matriz.map((r,i)=>i===0?{...r,enabled:!r.enabled}:i===matriz.length-1?{...r,targetUserIds:[uniqueId('qa-id-inexistente')]}:r)
    expect((await PUT(req(corrupta))).status).toBe(500)
    expect(forma(await leerMatriz())).toEqual(esperado)
  })

  it('SQL vivo de SOLICITADA excluye inactivos, revocados y roles ajenos, sin borrar preferencias', async () => {
    const regla=await testPrisma.notificationRule.findUniqueOrThrow({where:{eventType:'EXCEPCION_CREDITO_SOLICITADA'},include:{targetUsers:true}})
    const legacyIds=regla.targetUsers.map(t=>t.userId).sort()
    const propios=(xs:string[])=>xs.filter(x=>ids.includes(x)).sort()
    expect(propios(await resolveRecipients('EXCEPCION_CREDITO_SOLICITADA'))).toEqual([
      actores['admin-elegible'].id,actores['asistente-elegible'].id,actores.revocado.id,actores['admin-por-rol'].id,
    ].sort())
    await testPrisma.user.update({where:{id:actores.revocado.id},data:{puedeAutorizarExcepcionCredito:false}})
    await testPrisma.user.update({where:{id:actores['asistente-elegible'].id},data:{activo:false}})
    await testPrisma.user.update({where:{id:actores['admin-elegible'].id},data:{rol:'CONTADOR'}})
    expect(propios(await resolveRecipients('EXCEPCION_CREDITO_SOLICITADA'))).toEqual([actores['admin-por-rol'].id])
    const intacta=await testPrisma.notificationRule.findUniqueOrThrow({where:{id:regla.id},include:{targetUsers:true}})
    expect(intacta.targetUsers.map(t=>t.userId).sort()).toEqual(legacyIds)
    expect(intacta.roles).toEqual(regla.roles)
    // Ninguna ampliación a RESUELTA u otros eventos explícitos.
    expect(await resolveRecipients('EXCEPCION_CREDITO_RESUELTA')).toEqual([actores.repartidor.id])
    expect(await resolveRecipients('PEDIDO_ENTREGADO')).toEqual([actores.repartidor.id])
    await testPrisma.notificationRule.update({where:{id:regla.id},data:{enabled:false}})
    expect(await resolveRecipients('EXCEPCION_CREDITO_SOLICITADA')).toEqual([])
  })
})
