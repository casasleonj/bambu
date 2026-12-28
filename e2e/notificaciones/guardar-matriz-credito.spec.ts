// @tests Guardado real de 14 eventos desde Notificaciones, persistencia, roles y
// privacidad de solicitud de crédito. No enviar push ni usar datos reales.
import type { Page } from '@playwright/test'
import { PrismaClient, NotificationEventType } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { test, expect, BASE, loginAs, resetTestDatabase, goto } from '../fixtures'

const db = new PrismaClient()
const eventos = Object.values(NotificationEventType)
const loopback = ['localhost','127.0.0.1','[::1]']
const ruta = '/admin/notificaciones'
const api = '/api/notification-rules'

function exigirLaboratorio() {
  const app = new URL(BASE), pg = new URL(process.env.DATABASE_URL ?? '')
  const direct = new URL(process.env.DIRECT_URL || pg.toString())
  if (![app.hostname,pg.hostname,direct.hostname].every(h=>loopback.includes(h)))
    throw new Error('Este spec solo permite navegador y PostgreSQL de laboratorio local.')
}
const leer = () => db.notificationRule.findMany({
  orderBy:{eventType:'asc'},include:{targetUsers:{orderBy:{userId:'asc'}}},
})
const forma = (rows:Awaited<ReturnType<typeof leer>>) => rows.map(r=>({
  eventType:r.eventType,enabled:r.enabled,roles:[...r.roles].sort(),targetUserIds:r.targetUsers.map(u=>u.userId).sort(),
}))

// En recarga de Next/RSC puede coexistir temporalmente una copia no visible
// fuera del main con el contenido activo. No usar first()/nth(): eso también
// ocultaría una duplicación visual real. Esperar exactamente las 14 tarjetas
// visibles, verificar el conjunto sin repetidos y que estén en el main.
async function esperarMatrizVisible(page: Page) {
  const visibles=page.locator('[data-testid^="notification-rule-"]:visible')
  await expect(visibles).toHaveCount(eventos.length, { timeout:15000 })
  const esperados=eventos.map(e=>'notification-rule-'+e).sort()
  await expect.poll(async()=>visibles.evaluateAll(nodos=>nodos.map(n=>n.getAttribute('data-testid')).sort()),
    {timeout:15000}).toEqual(esperados)
  const main=page.getByRole('main')
  await expect(main.locator('[data-testid^="notification-rule-"]:visible')).toHaveCount(eventos.length)
  for(const evento of eventos) {
    await expect(page.getByTestId('notification-rule-'+evento).filter({visible:true})).toHaveCount(1)
  }
  return main
}

test.describe.configure({mode:'serial'})
test.beforeAll(()=>{
  exigirLaboratorio()
  resetTestDatabase()
})
test.afterAll(async()=>{await db.$disconnect()})

test('admin guarda matriz completa, persiste elecciones y asistente no puede modificarla',async({page,browser})=>{
  test.setTimeout(120000)
  // Ningún dispositivo suscrito en este laboratorio; nunca activar Web Push.
  expect(await db.pushSubscription.count()).toBe(0)
  const inicial=await leer()
  const ids:string[]=[]
  try {
    const etiqueta=randomUUID().slice(0,8)
    const admin=await db.user.create({data:{username:'qa-notif-admin-'+etiqueta,password:'no-login-sintetico',nombre:'QA Autorizador '+etiqueta,rol:'ADMIN',activo:true,puedeAutorizarExcepcionCredito:true}})
    const asistente=await db.user.create({data:{username:'qa-notif-asis-'+etiqueta,password:'no-login-sintetico',nombre:'QA Sin Permiso '+etiqueta,rol:'ASISTENTE',activo:true,puedeAutorizarExcepcionCredito:false}})
    const contador=await db.user.create({data:{username:'qa-notif-cont-'+etiqueta,password:'no-login-sintetico',nombre:'QA Contador '+etiqueta,rol:'CONTADOR',activo:true,puedeAutorizarExcepcionCredito:true}})
    const repartidor=await db.user.create({data:{username:'qa-notif-rep-'+etiqueta,password:'no-login-sintetico',nombre:'QA Repartidor '+etiqueta,rol:'REPARTIDOR',activo:true,puedeAutorizarExcepcionCredito:true}})
    ids.push(admin.id,asistente.id,contador.id,repartidor.id)

    // Preferencia legada no elegible: se conserva, no se envía ni se oculta
    // silenciosamente el motivo de que no reciba el aviso.
    const legado=await db.notificationRule.upsert({
      where:{eventType:'EXCEPCION_CREDITO_SOLICITADA'},
      update:{enabled:false,roles:['CONTADOR']},
      create:{eventType:'EXCEPCION_CREDITO_SOLICITADA',enabled:false,roles:['CONTADOR']},
    })
    await db.notificationRuleTargetUser.deleteMany({where:{ruleId:legado.id}})
    await db.notificationRuleTargetUser.createMany({data:[asistente.id,repartidor.id].map(userId=>({userId,ruleId:legado.id}))})
    const antes=await leer()
    await loginAs(page,'admin')
    await goto(page,ruta)
    const main=await esperarMatrizVisible(page)
    const solicitud=main.getByTestId('notification-rule-EXCEPCION_CREDITO_SOLICITADA').filter({visible:true})
    await expect(solicitud.getByLabel('Activo')).not.toBeChecked()
    await expect(solicitud.getByText(/Se conservan sus preferencias/)).toBeVisible()
    await expect(solicitud.getByTestId('user-'+admin.id+'-EXCEPCION_CREDITO_SOLICITADA')).toBeVisible()
    for(const u of [asistente,contador,repartidor])
      await expect(solicitud.getByTestId('user-'+u.id+'-EXCEPCION_CREDITO_SOLICITADA')).toHaveCount(0)
    await expect(solicitud.getByLabel('Contador')).toHaveCount(0)
    await solicitud.getByLabel('Activo').check()
    await solicitud.getByLabel('Asistente').check()
    await solicitud.getByTestId('user-'+admin.id+'-EXCEPCION_CREDITO_SOLICITADA').check()
    const otro=main.getByTestId('notification-rule-PEDIDO_ENTREGADO').filter({visible:true})
    // El filtro especial NO modifica las opciones de los demás eventos.
    await otro.getByTestId('user-'+repartidor.id+'-PEDIDO_ENTREGADO').check()

    const guardado=page.waitForResponse(r=>r.url().endsWith(api)&&r.request().method()==='PUT')
    await main.getByTestId('btn-guardar-notificaciones').filter({visible:true}).click()
    const res=await guardado
    expect(res.status(),await res.text()).toBe(200)
    const enviada=res.request().postDataJSON().rules as Array<{eventType:string;enabled:boolean;roles:string[];targetUserIds:string[]}>
    expect(enviada).toHaveLength(14)
    await expect(page.getByText('Reglas de notificación guardadas',{exact:true})).toBeVisible()
    const actual=await leer()
    expect(actual).toHaveLength(14)
    for(const r of enviada){
      const guardada=actual.find(g=>g.eventType===r.eventType)!
      expect(guardada.enabled).toBe(r.enabled)
      expect([...guardada.roles].sort()).toEqual([...r.roles].sort())
      expect(guardada.targetUsers.map(t=>t.userId).sort()).toEqual([...r.targetUserIds].sort())
      if(!['EXCEPCION_CREDITO_SOLICITADA','PEDIDO_ENTREGADO'].includes(r.eventType)){
        const previa=antes.find(a=>a.eventType===r.eventType)
        expect(r.enabled).toBe(previa?.enabled??true)
        expect([...r.roles].sort()).toEqual([...(previa?.roles??[])].sort())
        expect([...r.targetUserIds].sort()).toEqual((previa?.targetUsers??[]).map(t=>t.userId).sort())
      }
    }
    const g=actual.find(r=>r.eventType==='EXCEPCION_CREDITO_SOLICITADA')!
    expect(g.roles.sort()).toEqual(['ASISTENTE','CONTADOR'])
    expect(g.targetUsers.map(t=>t.userId).sort()).toEqual([asistente.id,repartidor.id,admin.id].sort())
    const lectura=await page.request.get(BASE+api)
    expect(lectura.status()).toBe(200)
    expect((await lectura.json()).rules).toHaveLength(14)
    await page.reload()
    const mainRecargado=await esperarMatrizVisible(page)
    const solicitudRecargada=mainRecargado.getByTestId('notification-rule-EXCEPCION_CREDITO_SOLICITADA').filter({visible:true})
    const activo=solicitudRecargada.getByTestId('toggle-enabled-EXCEPCION_CREDITO_SOLICITADA').filter({visible:true})
    await expect(activo).toHaveCount(1)
    await expect(activo).toBeChecked()
    await expect(solicitudRecargada.getByTestId('user-'+admin.id+'-EXCEPCION_CREDITO_SOLICITADA').filter({visible:true})).toBeChecked()
    await expect(solicitudRecargada.getByText(/Se conservan sus preferencias/)).toBeVisible()
    // Diagnóstico de recarga: no cuenta como duplicado visible el nodo de un
    // segmento SSR oculto, pero cualquier tarjeta visible repetida falla arriba.
    console.log('[qa-notif] tarjetas visibles tras recarga:', await page.locator('[data-testid^="notification-rule-"]:visible').count(),
      'nodos DOM:', await page.locator('[data-testid^="notification-rule-"]').count())

    const contexto=await browser.newContext()
    try{
      const otra=await contexto.newPage()
      expect((await otra.request.get(BASE+api)).status()).toBe(401)
      await loginAs(otra,'asistente')
      await goto(otra,ruta)
      await expect(otra).not.toHaveURL(new RegExp(ruta+'$'))
      await expect(otra.getByTestId('btn-guardar-notificaciones')).toHaveCount(0)
      expect((await otra.request.get(BASE+api)).status()).toBe(403)
      expect((await otra.request.put(BASE+api,{data:{rules:enviada}})).status()).toBe(403)
      expect(forma(await leer())).toEqual(forma(actual))
    }finally{await contexto.close()}
    expect(await db.pushSubscription.count()).toBe(0)
  }finally{
    await db.$transaction(async tx=>{
      const actuales=await tx.notificationRule.findMany({select:{id:true}})
      await tx.notificationRuleTargetUser.deleteMany({where:{ruleId:{in:actuales.map(r=>r.id)}}})
      await tx.notificationRule.deleteMany({where:{eventType:{notIn:inicial.map(r=>r.eventType)}}})
      for(const r of inicial){
        const restaurada=await tx.notificationRule.upsert({
          where:{eventType:r.eventType},update:{enabled:r.enabled,roles:r.roles,updatedAt:r.updatedAt},
          create:{id:r.id,eventType:r.eventType,enabled:r.enabled,roles:r.roles,createdAt:r.createdAt,updatedAt:r.updatedAt},
        })
        if(r.targetUsers.length)await tx.notificationRuleTargetUser.createMany({data:r.targetUsers.map(t=>({id:t.id,ruleId:restaurada.id,userId:t.userId}))})
      }
      await tx.user.deleteMany({where:{id:{in:ids}}})
    })
  }
})
