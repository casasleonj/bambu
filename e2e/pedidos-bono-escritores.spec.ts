// P0 — navegador real + API autenticada + PostgreSQL de laboratorio; sin simular respuestas financieras.
import type { Page } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { test, expect, loginAs, apiPost, createCliente, createTrabajador, BASE, appMain, usarStockSintetico } from './fixtures'
const db=new PrismaClient()
const bono=(monto:number)=>({metodo:'BONO',monto})
const cash=(monto:number)=>({metodo:'EFECTIVO',monto})
const saldo=async(id:string)=>Number((await db.cliente.findUniqueOrThrow({where:{id}})).saldoFavor)
async function login(page:Page){
  await page.route('**/api/cierre/last',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({cierre:{fecha:new Date(Date.now()-86400000).toISOString().split('T')[0]}})}))
  await loginAs(page,'admin')
}
async function cliente(page:Page,credit=0){
  const nombre=`QA BONO ${randomUUID().slice(0,8)}`
  const c=await createCliente(page,{nombre,telefono:`3${String(Date.now()).slice(-6)}${Math.floor(Math.random()*900+100)}`})
  const id=c.cliente?.id||c.data?.id;expect(id).toBeTruthy()
  // Saldo sintético en la base E2E provisionada; no es una operación real de caja.
  await db.cliente.update({where:{id},data:{saldoFavor:credit,limitePedidosFiados:20}})
  return {id,nombre}
}
async function mision(page:Page){
  const t=await createTrabajador(page),trabajadorId=t.trabajador?.id||t.data?.id
  const r=await apiPost(page,'/api/embarques',{trabajadorId,horaSalida:'08:00',carga:[{producto:'PACA_AGUA',cargadas:5}]})
  expect(r.status(),await r.text()).toBe(201);const e=await r.json();return e.embarque?.id||e.data?.id
}
async function crear(page:Page,clienteId:string){
  const ref=randomUUID(),r=await apiPost(page,'/api/pedidos',{clienteId,canal:'DOMICILIO',origen:'PEDIDO',items:[{producto:'PACA_AGUA',cantidad:1}],offlineId:ref})
  expect(r.status(),await r.text()).toBe(201);return db.pedido.findUniqueOrThrow({where:{offlineId:ref}})
}
async function despachar(page:Page,id:string){const r=await apiPost(page,`/api/embarques/${id}/enviar`,{});expect(r.ok(),await r.text()).toBe(true)}

test.describe('BONO respaldado en Pedidos y venta libre',()=>{
  usarStockSintetico()
  test.afterAll(async()=>db.$disconnect())
  test.describe('creación Hub V2',()=>{
    // El formulario legacy no tiene estos test IDs; las pruebas API y del
    // detalle compartido siguen ejecutándose tanto en legacy como en Hub.
    test.skip(process.env.NEXT_PUBLIC_PEDIDOS_V2!=='true','requiere Hub activo')
    test('creación Hub no permite BONO manual, conserva crédito automático',async({page})=>{
    await login(page);await page.setViewportSize({width:1280,height:800})
    const c=await cliente(page,5000)
    await page.goto(`${BASE}/pedidos`)
    await appMain(page).getByTestId('fab-main').click();await page.getByTestId('fab-pedido-envio').click()
    await page.getByTestId('cliente-search-input').fill(c.nombre);await page.getByTestId('cliente-search-result').filter({hasText:c.nombre}).click()
    await page.getByTestId('workspace-inc-PACA_AGUA').click()
    const dinero=page.getByTestId('workspace-dinero');await expect(dinero).toBeVisible()
    await expect(dinero.getByTestId('dinero-pagar-completo-EFECTIVO')).toBeVisible();await expect(dinero.getByTestId('dinero-pagar-completo-BONO')).toHaveCount(0)
    await dinero.getByTestId('dinero-pago-parcial').click();await expect(dinero.getByTestId('dinero-agregar-NEQUI')).toBeVisible();await expect(dinero.getByTestId('dinero-agregar-BONO')).toHaveCount(0)
    await expect(page.getByTestId('workspace-commit')).toBeEnabled({timeout:20000})
    await page.getByTestId('workspace-commit').click();await expect(page.getByTestId('pedidos-workspace')).toHaveCount(0)
    await expect(async()=>{const rows=await db.pedido.findMany({where:{clienteId:c.id},include:{pagos:true}});expect(rows).toHaveLength(1);expect(Number(rows[0].totalPagado)).toBe(Number(rows[0].total));expect(rows[0].pagos).toHaveLength(0);expect(await saldo(c.id)).toBe(5000-Number(rows[0].total))}).toPass({timeout:20000})
    const cuerpo={clienteId:c.id,canal:'DOMICILIO',origen:'PEDIDO',items:[{producto:'PACA_AGUA',cantidad:1}],pagos:[bono(3000)],offlineId:randomUUID()}
    for(const path of ['/api/pedidos/preview','/api/pedidos']){const r=await apiPost(page,path,cuerpo);expect(r.status(),await r.text()).toBe(422);expect((await r.json()).error.code).toBe('BONO_MANUAL_NO_ADMITIDO')}
    expect(await db.pedido.count({where:{clienteId:c.id}})).toBe(1)
    })
  })
  test('entrega: insuficiente rechaza y una vez respaldado se registra y se ve en el pedido',async({page})=>{
    await login(page);await page.setViewportSize({width:390,height:844})
    const c=await cliente(page),p=await crear(page,c.id),id=await mision(page),total=Number(p.total)
    const a=await apiPost(page,`/api/pedidos/${p.id}/enviar`,{embarqueId:id});expect(a.status(),await a.text()).toBe(201);await despachar(page,id)
    const body={itemsEntregados:[{producto:'PACA_AGUA',cantidad:1}],pagos:[bono(total)],embarqueId:id,embarqueEntregaId:id,offlineId:randomUUID()}
    const path=`/api/pedidos/${p.id}/entrega`
    const r=await apiPost(page,path,body);expect(r.status(),await r.text()).toBe(409);expect((await r.json()).error.code).toBe('SALDO_FAVOR_INSUFICIENTE')
    expect(await db.pago.count({where:{pedidoId:p.id}})).toBe(0);expect((await db.pedido.findUniqueOrThrow({where:{id:p.id}})).cPacaAguaEnt).toBe(0)
    await db.cliente.update({where:{id:c.id},data:{saldoFavor:total}})
    for(let i=0;i<2;i++){const x=await apiPost(page,path,body);expect(x.ok(),await x.text()).toBe(true)}
    expect(await saldo(c.id)).toBe(0);expect(await db.pago.count({where:{pedidoId:p.id,metodo:'BONO'}})).toBe(1)
    const fila=await db.pedido.findUniqueOrThrow({where:{id:p.id}});expect(fila.cPacaAguaEnt).toBe(1);expect(Number(fila.saldo)).toBe(0)
    await page.goto(`${BASE}/pedidos?openPedido=${p.id}`);await expect(appMain(page).getByTestId('pedido-detalle')).toBeVisible({timeout:20000})
    await expect(appMain(page).getByTestId('pedido-detalle')).toContainText(/Pagado|pagado/i)
  })
  test('venta libre identificada usa BONO real; anónima rechaza BONO y acepta efectivo sin crear excedente ficticio',async({page})=>{
    await login(page)
    const c=await cliente(page,6000),id=await mision(page);await despachar(page,id)
    const total=Number((await crear(page,(await cliente(page)).id)).total)
    const venta=(clienteId:string,pagos:{metodo:string,monto:number}[])=>({clienteId,embarqueId:id,items:[{producto:'PACA_AGUA',cantidad:1}],gpsLat:6.2,gpsLng:-75.5,fotoEntrega:'qa-foto-sintetica.jpg',pagos,offlineId:randomUUID()})
    const path='/api/pedidos/venta-libre'
    const sobre=await apiPost(page,path,venta(c.id,[bono(total+100)]));expect(sobre.status(),await sobre.text()).toBe(422);expect((await sobre.json()).error.code).toBe('BONO_EXCEDE_TOTAL');expect(await saldo(c.id)).toBe(6000)
    const identificado=venta(c.id,[bono(total)])
    const ok=await apiPost(page,path,identificado);expect(ok.status(),await ok.text()).toBe(201);expect(await saldo(c.id)).toBe(6000-total)
    const cf='CONSUMIDOR_FINAL',antes=await saldo(cf)
    const anonError=await apiPost(page,path,venta(cf,[bono(total)]));expect(anonError.status(),await anonError.text()).toBe(422);expect((await anonError.json()).error.code).toBe('BONO_SIN_CLIENTE')
    const anon=venta(cf,[cash(total)]),efectivo=await apiPost(page,path,anon);expect(efectivo.status(),await efectivo.text()).toBe(201);expect(await saldo(cf)).toBe(antes)
    const filas=await db.pedido.findMany({where:{embarqueOrigenId:id,origen:'VENTA_LIBRE'},include:{pagos:true}});expect(filas).toHaveLength(2)
    expect(filas.flatMap(p=>p.pagos.map(pg=>[pg.metodo,Number(pg.monto)])).sort()).toEqual([['BONO',total],['EFECTIVO',total]])
    await page.goto(`${BASE}/embarques/${id}`)
    // Next puede conservar una copia de streaming oculta fuera del contenido real.
    const etiqueta = appMain(page).getByText('Ventas libres', { exact: true }).filter({ visible: true })
    await expect(etiqueta).toHaveCount(1, { timeout: 20000 })
    await expect(etiqueta).toBeVisible()
    await expect(etiqueta.locator('..').getByText('2', { exact: true })).toBeVisible()
  })
})
