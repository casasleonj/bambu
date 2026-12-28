// #1348: rechazo real del servidor, recuperación del borrador y cierre efectivo sin duplicar.
import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { test, expect, loginAs, apiPost, createTrabajador, createCliente, BASE, usarStockSintetico } from './fixtures'

async function preparar(page: Page) {
  await page.route('**/api/cierre/last', route => route.fulfill({status:200, contentType:'application/json', body:JSON.stringify({cierre:{fecha:new Date(Date.now()-86400000).toISOString().split('T')[0]}})}))
  await loginAs(page,'admin')
  const cliente=await createCliente(page), trabajador=await createTrabajador(page)
  const clienteId=cliente.cliente?.id||cliente.data?.id, trabajadorId=trabajador.trabajador?.id||trabajador.data?.id
  expect(clienteId).toBeTruthy(); expect(trabajadorId).toBeTruthy()
  const e=await apiPost(page,'/api/embarques',{trabajadorId,horaSalida:'08:00',carga:[{producto:'PACA_AGUA',cargadas:1}]})
  expect(e.status(),await e.text()).toBe(201); const ed=await e.json(), embarqueId=ed.embarque?.id||ed.data?.id
  const p=await apiPost(page,'/api/pedidos',{clienteId,canal:'DOMICILIO',ventaRapida:false,items:[{producto:'PACA_AGUA',cantidad:1}]})
  expect(p.status(),await p.text()).toBe(201); const pd=await p.json(), pedidoId=pd.pedido?.id||pd.data?.id
  const a=await apiPost(page,`/api/pedidos/${pedidoId}/enviar`,{embarqueId}); expect(a.status(),await a.text()).toBe(201)
  const d=await apiPost(page,`/api/embarques/${embarqueId}/enviar`,{}); expect(d.ok(),await d.text()).toBe(true)
  const leer=async()=>{const r=await page.request.get(`${BASE}/api/pedidos/${pedidoId}`);expect(r.ok()).toBe(true);const b=await r.json();return b.pedido||b.data}
  const estado=async()=>{const r=await page.request.get(`${BASE}/api/embarques/${embarqueId}`);expect(r.ok()).toBe(true);const b=await r.json();return (b.embarque||b.data).estado}
  const total=Number((await leer()).total)
  return {embarqueId,pedidoId,total,leer,estado}
}

async function avanzar(page:Page,total:number){
  for(let i=0;i<3;i++)await page.getByTestId('siguiente-paso').click()
  await page.locator('#dinero-entregado').fill(String(total))
  await expect(page.getByTestId('confirmar-cierre')).toBeEnabled({timeout:15000})
}
async function confirmar(page:Page){
  await page.getByTestId('confirmar-cierre').click()
  await page.getByTestId('confirm-modal').getByRole('button',{name:/Confirmar|Cerrando/}).click()
}

test.describe('Cierre BONUS #1348',()=>{
  test.skip(process.env.NEXT_PUBLIC_CIERRE_V2!=='true','requiere Cierre V2 activo')
  usarStockSintetico()
  for(const width of [1280,390]) test(`rechaza BONO en servidor y recupera anotaciones para cerrar ${width}px`,async({page})=>{
    await page.setViewportSize({width,height:800})
    const x=await preparar(page)
    const url=`/api/embarques/${x.embarqueId}/cerrar`
    const previo=await x.leer()
    const manipulado={offlineId:randomUUID(),pedidos:[{pedidoId:x.pedidoId,entregado:'COMPLETO',pagado:'COMPLETO',productosEntregados:{cPacaAguaEnt:1},pagos:[{metodo:'BONO',monto:x.total}]}],productos:[{producto:'PACA_AGUA',devueltas:0,cambios:0,rotas:0}],dineroEntregado:0}
    for(const ruta of [url+'/preview',url]){
      const res=await apiPost(page,ruta,manipulado);expect(res.status(),await res.text()).toBe(409);expect((await res.json()).error.code).toBe('BONO_NO_ADMITIDO_CIERRE')
    }
    expect(await x.estado()).toBe('EN_RUTA');expect(Number((await x.leer()).totalPagado)).toBe(Number(previo.totalPagado))
    await page.goto(`${BASE}/embarques/${x.embarqueId}/cerrar`,{waitUntil:'domcontentloaded'})
    const card=page.getByTestId(/^cuadre-v2-/)
    await card.getByLabel('Entrega ahora Paca de agua').fill('1')
    await expect(card.getByRole('button',{name:/^BONO$/i})).toHaveCount(0)
    await card.getByRole('button',{name:/Efectivo/i}).click()
    await card.getByLabel('Monto cobrado').fill(String(x.total));await card.getByLabel('Monto cobrado').press('Enter')
    await avanzar(page,x.total)
    let enviados=0
    // Inducir el payload de un cliente anterior; el servidor auténtico decide el 409.
    await page.route(`**${url}`,async route=>{if(route.request().method()!=='POST'||enviados++)return route.continue();const body=route.request().postDataJSON();body.pedidos[0].pagos=[{metodo:'BONO',monto:x.total}];await route.continue({postData:JSON.stringify(body)})})
    const rechazo=page.waitForResponse(r=>r.url().endsWith(url)&&r.request().method()==='POST')
    await confirmar(page);expect((await rechazo).status()).toBe(409)
    await expect(page.getByTestId('cierre-por-revisar')).toBeVisible({timeout:20000})
    expect(await x.estado()).toBe('EN_RUTA');expect(Number((await x.leer()).totalPagado)).toBe(0)
    await page.unroute(`**${url}`)
    // El borrador exacto del usuario fue efectivo (la red se manipuló arriba).
    // Reproducir además un borrador legado que sí anotaba BONO localmente.
    await page.evaluate(async()=>{const r=indexedDB.open('BambuOfflineDB');await new Promise<void>((resolve,reject)=>{r.onerror=()=>reject(r.error);r.onsuccess=()=>{const db=r.result,tx=db.transaction('failedItems','readwrite'),store=tx.objectStore('failedItems'),all=store.getAll();all.onsuccess=()=>{for(const item of all.result){if(item.errorCode==='BONO_NO_ADMITIDO_CIERRE'&&item.localDraft){for(const c of Object.values(item.localDraft.cuadres) as Array<{pagos:Array<{metodo:string,monto:number}>}>)c.pagos.forEach(pg=>{pg.metodo='BONO'});store.put(item)}}};tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>reject(tx.error)}})})
    await page.reload({waitUntil:'domcontentloaded'})
    await page.getByRole('button',{name:'Recuperar lo anotado y revisar'}).click()
    await expect(card.getByText(/Quita este BONO/)).toBeVisible()
    await card.getByRole('button',{name:'Quitar pago BONO'}).click()
    await card.getByRole('button',{name:/Efectivo/i}).click()
    await card.getByLabel('Monto cobrado').fill(String(x.total));await card.getByLabel('Monto cobrado').press('Enter')
    await avanzar(page,x.total);await confirmar(page)
    await page.waitForURL(/\/embarques(\?|$)/,{timeout:20000})
    expect(await x.estado()).toBe('CERRADO')
    const p=await x.leer();expect(Number(p.totalPagado)).toBe(x.total);expect(p.cPacaAguaEnt).toBe(1)
    expect(p.pagos.map((pg:{metodo:string,monto:number})=>[pg.metodo,Number(pg.monto)])).toEqual([['EFECTIVO',x.total]])
  })
})
