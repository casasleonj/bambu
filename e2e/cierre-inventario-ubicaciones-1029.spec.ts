// @tests #1029 — Caja: mercancía localizada en fábrica y embarque no es faltante.
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { test, expect, loginAs, goto, BASE, resetTestDatabase } from './fixtures'
const db=new PrismaClient()

test.beforeEach(()=>{
  // La preparación de historial sólo es válida en un laboratorio local.
  expect(['localhost','127.0.0.1','[::1]']).toContain(new URL(process.env.DATABASE_URL??'').hostname)
  expect(['localhost','127.0.0.1','[::1]']).toContain(new URL(BASE).hostname)
  resetTestDatabase()
})
test.afterAll(()=>db.$disconnect())

test('arrastre devuelto: distingue diferencia del cálculo y faltante físico',async({page},info)=>{
  const fecha=new Date().toLocaleDateString('en-CA',{timeZone:'America/Bogota'})
  const inicio=new Date(fecha+'T00:00:00-05:00')
  const anterior=new Date(+inicio-86400000)
  const hora=(n:number)=>new Date(+inicio+n)
  await db.cierreDia.deleteMany({})
  for(const [clave,valor] of [['STOCK_INI_AGUA','142'],['STOCK_INI_HIELO','0'],['STOCK_INI_BOTELLON','0'],[`BASE_DIA_${fecha}`,'50000']])
    await db.config.upsert({where:{clave},update:{valor},create:{clave,valor}})
  const admin=await db.user.findUniqueOrThrow({where:{username:'admin'}})
  const rep=await db.trabajador.create({data:{nombre:'Repartidor QA '+randomUUID().slice(0,5),rol:'REPARTIDOR',usaMoto:true,capacidadKg:500}})
  const sellador=await db.trabajador.create({data:{nombre:'Sellador QA '+randomUUID().slice(0,5),rol:'SELLADOR',tipoPago:'COMISION'}})
  const m=await db.embarque.create({data:{trabajadorId:rep.id,createdById:admin.id,fecha:anterior,createdAt:anterior,estado:'CERRADO',pacasAgua:8,devueltasAgua:8,
    despachadoAt:anterior,jornadaDespacho:new Date(anterior.toLocaleDateString('en-CA',{timeZone:'America/Bogota'})),numeroViajeDia:1,horaLlegada:hora(5),productos:{create:{producto:'PACA_AGUA',cargadas:8,devueltas:8}}}})
  const carga=await db.embarqueCarga.create({data:{embarqueId:m.id,createdAt:anterior,productos:{create:{producto:'PACA_AGUA',cantidad:8}}}})
  await db.embarqueMovimiento.create({data:{embarqueId:m.id,cargaId:carga.id,tipo:'CARGA',producto:'PACA_AGUA',cantidad:8,destino:'VEHICULO',createdAt:anterior}})
  await db.produccion.create({data:{fecha:inicio,trabajadorId:sellador.id,turno:'MANANA',createdAt:hora(10),comSellTotal:0,items:{create:[
    {producto:'PACA_AGUA',conteoA:0,conteoB:0,producido:0,stockIni:142,comSellador:0,stockFinFisico:140,conteoFinalAt:hora(10)},
    {producto:'PACA_HIELO',conteoA:0,conteoB:0,producido:0,stockIni:0,comSellador:0,stockFinFisico:0,conteoFinalAt:hora(10)},
  ]}}})
  await loginAs(page,'admin')
  const arrastre=await page.request.get(BASE+'/api/cierre?fecha='+fecha)
  expect(arrastre.ok()).toBe(true)
  const resultado=await arrastre.json()
  expect(resultado.status).toBe('COMPLETO')
  const ubic=resultado.cierre.inventarioUbicaciones.porProducto.PACA_AGUA
  expect(ubic).toMatchObject({fabrica:140,enRuta:0,cargadasSinSalir:0,diferencia:null,motivos:expect.arrayContaining(['ARRASTRE_ANTERIOR'])})
  const dif=ubic.fabrica-ubic.esperado
  expect(dif).not.toBe(0)
  await goto(page,'/cierre?fecha='+fecha)
  const tarjeta=page.getByTestId('stock-tarjeta').filter({has:page.getByRole('heading',{name:'Agua',exact:true})})
  for(const width of [1280,390,320]){
    await page.setViewportSize({width,height:900})
    await expect(tarjeta.getByTestId('stock-diferencia-real')).toHaveText('Diferencia sin verificar')
    await expect(tarjeta.getByTestId('stock-ubicacion-sin-verificar')).toBeVisible()
    await expect(tarjeta.getByText('No cuadra',{exact:true})).toHaveCount(0)
    const revision=page.getByTestId('cierre-diferencia-calculo')
    await expect(revision).toHaveText(`Agua: Diferencia del cálculo del cierre: ${dif<0?'−'+(-dif):'+'+dif}. No confirma un faltante físico.`)
    await expect(page.getByLabel(/Explica la revisión del inventario al corte/)).toBeVisible()
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true)
    await revision.evaluate(el=>el.scrollIntoView({block:'center'}))
    await revision.screenshot({path:info.outputPath(`inventario-arrastre-revision-${width}.png`)})
  }
  expect(await db.cierreDia.count()).toBe(0)
  // Certificar también el caso persistido y su lectura por el usuario, sin
  // crear un descuento ni ajustar inventario por una diferencia no comprobada.
  const inicial=resultado.cierre.stockInicialSugerido
  const cerrado=await page.request.post(BASE+'/api/cierre',{data:{
    fecha,baseDia:50000,salarios:0,stockIniAgua:inicial.stockIniAgua,prodAgua:0,stockFinAgua:140,stockIniHielo:0,prodHielo:0,stockFinHielo:0,
    stockInicialEsperado:{stockIniAgua:inicial.stockIniAgua,stockIniHielo:0,stockIniBotellon:0},sinProduccion:false,
    justificacionInventario:'Revisar el arrastre',conteosReporte:{tubularesAgua:0,tubularesHielo:0,reempaquesAgua:0},
    reporte:JSON.stringify({arqueo:{50000:1}})
  }})
  expect(cerrado.status(),await cerrado.text()).toBe(201)
  const caso=await db.responsibilityCase.findFirstOrThrow({where:{tipo:'DISCREPANCIA_INVENTARIO'}})
  expect(caso.montoEstimado).toBeNull()
  const registro=await db.cierreDia.findUniqueOrThrow({where:{fecha:inicio}})
  expect(registro.stockFinAgua).toBe(140)
  expect(registro.reporte).not.toHaveProperty('inventarioUbicaciones')
  await goto(page,'/embarques/revisar')
  const fila=page.getByTestId('caso-por-revisar').filter({hasText:'Revisar el arrastre'})
  for(const width of [1280,390,320]){
    await page.setViewportSize({width,height:900})
    await expect(fila.getByText('Inventario por verificar',{exact:true})).toBeVisible()
    await expect(fila).toContainText('No confirma un faltante físico')
    await expect(fila.getByRole('button',{name:/Descontar/})).toHaveCount(0)
    await expect(page.getByText(/1 por verificar/)).toBeVisible()
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true)
    await fila.scrollIntoViewIfNeeded()
    await fila.screenshot({path:info.outputPath(`inventario-caso-por-verificar-${width}.png`)})
    await fila.getByRole('button',{name:'Marcar revisado'}).click()
    const dialog=page.getByRole('dialog')
    await expect(dialog.getByLabel('Solo marcar revisado, sin ajuste')).toBeChecked()
    await expect(dialog.getByLabel('Confirmé un error de conteo: corregir el inventario')).toBeVisible()
    await expect(dialog.getByText('Faltaban de verdad: solo marcar revisado')).toHaveCount(0)
    await dialog.getByRole('button',{name:'Cancelar',exact:true}).click()
  }
  expect((await db.responsibilityCase.findUniqueOrThrow({where:{id:caso.id}})).estado).toBe('ABIERTA')
  expect(await db.ajusteInventario.count({where:{casoId:caso.id}})).toBe(0)
})

test('142=62+80: muestra las ubicaciones, conserva consulta y bloquea cerrar mientras está en ruta',async({page},info)=>{
  const fecha=new Date().toLocaleDateString('en-CA',{timeZone:'America/Bogota'})
  const inicio=new Date(fecha+'T00:00:00-05:00')
  const hora=(n:number)=>new Date(+inicio+n)
  await db.cierreDia.deleteMany({})
  for(const [clave,valor] of [['STOCK_INI_AGUA','142'],['STOCK_INI_HIELO','0'],['STOCK_INI_BOTELLON','0'],[`BASE_DIA_${fecha}`,'50000']])
    await db.config.upsert({where:{clave},update:{valor},create:{clave,valor}})
  const admin=await db.user.findUniqueOrThrow({where:{username:'admin'}})
  const rep=await db.trabajador.create({data:{nombre:'Repartidor QA '+randomUUID().slice(0,5),rol:'REPARTIDOR',usaMoto:true,capacidadKg:500}})
  const sellador=await db.trabajador.create({data:{nombre:'Sellador QA '+randomUUID().slice(0,5),rol:'SELLADOR',tipoPago:'COMISION'}})
  const m=await db.embarque.create({data:{trabajadorId:rep.id,createdById:admin.id,fecha:inicio,createdAt:hora(6),estado:'EN_RUTA',pacasAgua:80,
    despachadoAt:hora(7),jornadaDespacho:new Date(fecha),numeroViajeDia:1,productos:{create:{producto:'PACA_AGUA',cargadas:80}}}})
  const carga=await db.embarqueCarga.create({data:{embarqueId:m.id,createdAt:hora(6),productos:{create:{producto:'PACA_AGUA',cantidad:80}}}})
  await db.embarqueMovimiento.create({data:{embarqueId:m.id,cargaId:carga.id,tipo:'CARGA',producto:'PACA_AGUA',cantidad:80,destino:'VEHICULO',createdAt:hora(6)}})
  const produccion=await db.produccion.create({data:{fecha:inicio,trabajadorId:sellador.id,turno:'MANANA',createdAt:hora(10),comSellTotal:0,items:{create:[
    {producto:'PACA_AGUA',conteoA:0,conteoB:0,producido:0,stockIni:142,comSellador:0,stockFinFisico:62,conteoFinalAt:hora(10)},
    {producto:'PACA_HIELO',conteoA:0,conteoB:0,producido:0,stockIni:0,comSellador:0,stockFinFisico:0,conteoFinalAt:hora(10)},
  ]}}})
  await loginAs(page,'admin')
  const res=await page.request.get(BASE+'/api/cierre?fecha='+fecha)
  expect(res.ok()).toBe(true)
  expect(await res.json()).toMatchObject({status:'INCOMPLETO',cierre:{produccion:{stockFinAgua:62},inventarioUbicaciones:{porProducto:{PACA_AGUA:{
    esperado:142,fabrica:62,enRuta:80,localizado:142,diferencia:0,motivos:[]}}}}})
  await goto(page,'/cierre?fecha='+fecha)
  const tarjeta=page.getByTestId('stock-tarjeta').filter({has:page.getByRole('heading',{name:'Agua',exact:true})})
  await expect(tarjeta).toHaveCount(1)
  for(const width of [1280,390,320]){
    await page.setViewportSize({width,height:900})
    await expect(tarjeta.getByTestId('stock-esperado')).toContainText('142')
    await expect(tarjeta.getByText('Stock en fábrica',{exact:true})).toBeVisible()
    await expect(tarjeta.getByText('Stock en ruta',{exact:true})).toBeVisible()
    await expect(tarjeta.getByTestId('stock-fabrica')).toHaveText('62')
    await expect(tarjeta.getByTestId('stock-ruta')).toHaveText('80')
    await expect(tarjeta.getByText('Stock total: 142',{exact:true})).toBeVisible()
    await expect(tarjeta.getByTestId('stock-localizado')).toHaveText('142')
    await expect(tarjeta.getByText('Fábrica + ruta',{exact:true})).toBeVisible()
    await expect(tarjeta.getByTestId('stock-diferencia-real')).toHaveText('Diferencia: 0')
    await expect(tarjeta.getByText('Cuadra por ubicación')).toBeVisible()
    await expect(tarjeta.getByRole('link',{name:rep.nombre+' · Embarque 1'})).toHaveAttribute('href','/embarques/'+m.id)
    await expect(tarjeta.getByText('No cuadra',{exact:true})).toHaveCount(0)
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true)
    await tarjeta.evaluate(el=>el.scrollIntoView({block:'center'}))
    await tarjeta.screenshot({path:info.outputPath(`inventario-ubicaciones-${width}.png`)})
  }
  await expect(page.getByRole('button',{name:'Cerrar Día',exact:true})).toBeDisabled()
  const input=tarjeta.getByLabel('Cantidad contada en fábrica:')
  await expect(input).toHaveValue('62')
  await input.fill('61')
  await expect(tarjeta.getByText('No cuadraría')).toBeVisible()
  await expect(tarjeta.getByTestId('stock-diferencia-real')).toContainText('−1')
  expect((await db.produccion.findUniqueOrThrow({where:{id:produccion.id},include:{items:true}})).items.find(i=>i.producto==='PACA_AGUA')?.stockFinFisico).toBe(62)
  await input.fill('62');await input.blur()
  await expect(tarjeta.getByText('Cuadra por ubicación')).toBeVisible()
  expect(await db.cierreDia.count()).toBe(0)
  // Diferencia física real, no consulta hipotética: una unidad menos en la
  // foto de fábrica del laboratorio. La deuda y la carga no cambian.
  await db.produccionItem.updateMany({where:{produccionId:produccion.id,producto:'PACA_AGUA'},data:{stockFinFisico:61}})
  await page.reload()
  await expect(tarjeta.getByTestId('stock-fabrica')).toHaveText('61')
  await expect(tarjeta.getByTestId('stock-ruta')).toHaveText('80')
  await expect(tarjeta.getByTestId('stock-localizado')).toHaveText('141')
  await expect(tarjeta.getByTestId('stock-diferencia-real')).toContainText('−1')
  await tarjeta.screenshot({path:info.outputPath('inventario-diferencia-real-320.png')})
  await page.setViewportSize({width:1280,height:900})
  await tarjeta.screenshot({path:info.outputPath('inventario-diferencia-real-1280.png')})
  await db.produccionItem.updateMany({where:{produccionId:produccion.id,producto:'PACA_AGUA'},data:{stockFinFisico:62}})
  // Verificar retorno con el navegador real, sin escribir desde la consulta.
  await db.embarque.update({where:{id:m.id},data:{estado:'CERRADO',horaLlegada:hora(40),devueltasAgua:80}})
  await db.embarqueProducto.update({where:{embarqueId_producto:{embarqueId:m.id,producto:'PACA_AGUA'}},data:{devueltas:80}})
  await page.reload()
  await expect(tarjeta.getByTestId('stock-ubicaciones')).toHaveCount(0)
  await expect(tarjeta.getByLabel('Tu conteo final:')).toHaveValue('142')
  expect(await db.cierreDia.count()).toBe(0)
  // Restauración de este fixture sintético exclusivamente para la inspección
  // adicional con Agent Browser de la pantalla inicial con embarque pendiente.
  await db.embarque.update({where:{id:m.id},data:{estado:'EN_RUTA',horaLlegada:null,devueltasAgua:0}})
  await db.embarqueProducto.update({where:{embarqueId_producto:{embarqueId:m.id,producto:'PACA_AGUA'}},data:{devueltas:0}})
  await page.reload()
  await expect(tarjeta.getByTestId('stock-localizado')).toHaveText('142')
  // #1409: entrega de oficina registrada después del conteo, sin misión en la auditoría.
  const cliente=await db.cliente.create({data:{nombre:'Cliente QA '+randomUUID(),telefono:randomUUID(),direccion:'QA'}})
  const p=await db.pedido.create({data:{clienteId:cliente.id,canal:'DOMICILIO',origen:'PEDIDO',fecha:hora(8),createdAt:hora(8),entregadoAt:hora(20),estado:'ENTREGADO',estadoEntrega:'ENTREGADO',estadoPago:'PENDIENTE',total:27600,saldo:27600,totalPagado:0,cPacaAguaPed:12,cPacaAguaEnt:12,items:{create:{producto:'PACA_AGUA',cantPedido:12,cantEntrega:12,precio:2300,subtotal:27600}}}})
  await db.historial.create({data:{entidad:'Pedido',registroId:p.id,accion:'UPDATE',usuarioId:admin.id,fecha:hora(21),datos:JSON.stringify({accion:'ENTREGA_OFICINA',saleDeEmbarqueId:null,parcial:false,consultaEntrega:{version:1,fecha:hora(20).toISOString(),precisionFecha:'INSTANTE',eventoEntregaId:null,cantidades:[{producto:'PACA_AGUA',cantidad:12}]}})}})
  await page.reload()
  for(const width of [1280,390,320]){
    await page.setViewportSize({width,height:900})
    await expect(tarjeta.getByTestId('stock-fabrica')).toHaveText('50')
    await expect(tarjeta.getByTestId('stock-localizado')).toHaveText('130')
    await expect(tarjeta.getByTestId('stock-diferencia-real')).toHaveText('Diferencia: 0')
    await expect(tarjeta.getByTestId('stock-entregas-gestion')).toContainText('Pedidos 12 · Embarques 0')
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true)
    await tarjeta.scrollIntoViewIfNeeded()
    await tarjeta.screenshot({path:info.outputPath(`stock-origen-1409-${width}.png`)})
  }
})
