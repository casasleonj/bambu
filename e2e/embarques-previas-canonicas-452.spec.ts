// @tests #452/#1375: las entregas de oficina anteriores a la misión no salen otra vez de la moto.
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { test, expect, loginAs, appMain, BASE, resetTestDatabase } from './fixtures'

const db=new PrismaClient()
test.beforeAll(()=>{
  // Fixture de persistencia histórica: jamás contra un entorno remoto.
  const url=new URL(process.env.DATABASE_URL ?? '')
  expect(['localhost','127.0.0.1','[::1]']).toContain(url.hostname)
  expect(['localhost','127.0.0.1','[::1]']).toContain(new URL(BASE).hostname)
  resetTestDatabase()
})
test.afterAll(()=>db.$disconnect())

test('oficina antes de crear: vehículo 80, asignado 77 y libre 3 en escritorio y móvil',async({page},testInfo)=>{
  const admin=await db.user.findUniqueOrThrow({where:{username:'admin'}})
  const trabajador=await db.trabajador.create({data:{nombre:'QA 452 '+randomUUID().slice(0,8),rol:'REPARTIDOR',usaMoto:true,capacidadKg:500}})
  // Fecha de creación histórica para cubrir estrictamente el fallback legado;
  // la jornada elegida en UI es la actual para localizar la tarjeta.
  const creada=new Date('2026-01-06T21:56:00Z'), anterior=new Date('2026-01-05T00:48:44Z')
  const e=await db.embarque.create({data:{trabajadorId:trabajador.id,createdById:admin.id,fecha:new Date(),createdAt:creada,estado:'EN_RUTA',pacasAgua:80}})
  const c=await db.embarqueCarga.create({data:{embarqueId:e.id,createdAt:creada,productos:{create:[{producto:'PACA_AGUA',cantidad:80}]}}})
  await db.embarqueProducto.create({data:{embarqueId:e.id,producto:'PACA_AGUA',cargadas:80}})
  await db.embarqueMovimiento.create({data:{embarqueId:e.id,cargaId:c.id,tipo:'CARGA',producto:'PACA_AGUA',cantidad:80,origen:'ALMACEN',destino:'VEHICULO',createdAt:creada}})
  for(const [i,cant] of [22,15,15,15,15].entries()){
    const cliente=await db.cliente.create({data:{nombre:'QA pedido 452 '+randomUUID().slice(0,8),telefono:randomUUID(),direccion:'QA'}})
    const entregadas=i===0?5:0
    const p=await db.pedido.create({data:{clienteId:cliente.id,embarqueId:e.id,canal:'DOMICILIO',origen:'PEDIDO',estado:'EN_RUTA',estadoEntrega:'EN_RUTA',estadoPago:'PENDIENTE',
      total:2300*cant,totalPagado:0,saldo:2300*cant,fecha:anterior,createdAt:new Date(+anterior-3600000),entregadoAt:entregadas?anterior:null,cPacaAguaPed:cant,cPacaAguaEnt:entregadas,
      items:{create:{producto:'PACA_AGUA',cantPedido:cant,cantEntrega:entregadas,precio:2300,subtotal:2300*cant}}}})
    if(entregadas)await db.historial.create({data:{entidad:'Pedido',registroId:p.id,accion:'UPDATE',usuarioId:admin.id,fecha:new Date(+anterior+1000),
      datos:JSON.stringify({accion:'ENTREGA_OFICINA',consultaEntrega:{version:1,fecha:anterior.toISOString(),precisionFecha:'INSTANTE',eventoEntregaId:null,cantidades:[{producto:'PACA_AGUA',cantidad:5}]}})}})
  }
  const ayer=new Date(Date.now()-86400000).toISOString().slice(0,10)
  await page.route('**/api/cierre/last',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({cierre:{fecha:ayer}})}))
  await loginAs(page,'admin')
  const respuesta=await page.request.get(BASE+'/api/embarques/'+e.id+'?full=true&resumenFisico=true')
  expect(respuesta.ok()).toBe(true)
  const body=await respuesta.json(), resumen=(body.embarque??body.data??body).resumenFisico
  expect(resumen).toMatchObject({verificacion:'VERIFICADA',cargadas:{PACA_AGUA:80},custodia:{PACA_AGUA:80},comprometidas:{PACA_AGUA:77},disponibles:{PACA_AGUA:3}})
  for(const viewport of [{width:1280,height:850},{width:390,height:844}]){
    await page.setViewportSize(viewport)
    await page.goto(BASE+'/embarques/'+e.id,{waitUntil:'domcontentloaded'})
    const fisico=appMain(page).getByTestId('resumen-carga-fisica').filter({visible:true})
    await expect(fisico).toHaveCount(1)
    await expect(fisico.getByTestId('total-Cargadas')).toHaveText('80')
    await expect(fisico.getByTestId('total-A bordo')).toHaveText('80')
    await expect(fisico.getByTestId('total-Pendientes de entrega')).toHaveText('77')
    await expect(fisico.getByTestId('total-Disponible para venta libre')).toHaveText('3')
    await expect(fisico.getByText(/carga física no verificada/i)).toHaveCount(0)
    await expect(page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).resolves.toBe(true)
    await page.screenshot({path:testInfo.outputPath('carga-80-77-3-'+viewport.width+'.png')})
  }
  expect(await db.embarqueMovimiento.count({where:{embarqueId:e.id}})).toBe(1)
})


test('múltiples productos y carga sin evidencia: conservar cantidades, no otorgar stock',async({page},testInfo)=>{
  const admin=await db.user.findUniqueOrThrow({where:{username:'admin'}})
  const trabajador=await db.trabajador.create({data:{nombre:'QA carga mixta '+randomUUID().slice(0,8),rol:'REPARTIDOR',usaMoto:true,capacidadKg:500}})
  const e=await db.embarque.create({data:{trabajadorId:trabajador.id,createdById:admin.id,fecha:new Date(),estado:'ABIERTO',pacasAgua:20,pacasHielo:5}})
  const c=await db.embarqueCarga.create({data:{embarqueId:e.id,productos:{create:[{producto:'PACA_AGUA',cantidad:20},{producto:'PACA_HIELO',cantidad:5}]}}})
  for(const [producto,cantidad] of [['PACA_AGUA',20],['PACA_HIELO',5]] as const){
    await db.embarqueProducto.create({data:{embarqueId:e.id,producto,cargadas:cantidad}})
    await db.embarqueMovimiento.create({data:{embarqueId:e.id,cargaId:c.id,tipo:'CARGA',producto,cantidad,origen:'ALMACEN',destino:'VEHICULO'}})
  }
  const otro=await db.trabajador.create({data:{nombre:'QA carga desconocida '+randomUUID().slice(0,8),rol:'REPARTIDOR',usaMoto:true,capacidadKg:500}})
  const sinRegistro=await db.embarque.create({data:{trabajadorId:otro.id,createdById:admin.id,fecha:new Date(),estado:'ABIERTO',pacasAgua:9}})
  const ayer=new Date(Date.now()-86400000).toISOString().slice(0,10)
  await page.route('**/api/cierre/last',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({cierre:{fecha:ayer}})}))
  await loginAs(page,'admin')
  for(const viewport of [{width:1280,height:850},{width:390,height:844}]){
    await page.setViewportSize(viewport)
    await page.goto(BASE+'/embarques/'+e.id,{waitUntil:'domcontentloaded'})
    const fisico=appMain(page).getByTestId('resumen-carga-fisica').filter({visible:true})
    await expect(fisico.getByTestId('total-Cargadas')).toHaveText('25')
    await expect(fisico.getByTestId('total-Disponible para venta libre')).toHaveText('25')
    for(const [p,n] of [['PACA_AGUA','20'],['PACA_HIELO','5']] as const){
      const fila=fisico.getByTestId('resumen-carga-producto-'+p)
      await expect(fila.locator('dt').filter({hasText:/^Cargadas$/}).locator('..').locator('dd')).toHaveText(n)
    }
    await expect(fisico.getByTestId('resumen-carga-producto-BOTELLON')).toHaveCount(0)
    await expect(page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).resolves.toBe(true)
    await page.screenshot({path:testInfo.outputPath('carga-mixta-'+viewport.width+'.png')})
    const unknown=await page.request.get(BASE+'/api/embarques/'+sinRegistro.id+'?full=true&resumenFisico=true')
    expect(unknown.ok()).toBe(true)
    const body=await unknown.json()
    expect((body.embarque??body.data??body).resumenFisico).toMatchObject({verificacion:'NO_VERIFICADA',disponibles:null,motivosNoVerificacion:['CARGA_SIN_REGISTRO']})
    await page.goto(BASE+'/embarques/'+sinRegistro.id,{waitUntil:'domcontentloaded'})
    await expect(fisico.getByTestId('total-Carga declarada')).toHaveText('9')
    await expect(fisico.getByTestId('total-Disponible para venta libre')).toContainText('No verificado')
    await expect(fisico.getByText('No hay registro de carga física.')).toBeVisible()
    await expect(fisico.getByTestId('resumen-carga-verificacion')).toHaveCount(1)
    await expect(page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).resolves.toBe(true)
    await page.screenshot({path:testInfo.outputPath('carga-desconocida-'+viewport.width+'.png')})
  }
  expect(await db.embarqueMovimiento.count({where:{embarqueId:sinRegistro.id}})).toBe(0)
})
