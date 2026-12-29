// #1362: handlers reales + PostgreSQL aislado; solo identidad de sesión mock.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { testPrisma, resetAndSeed, disconnect, getRepartidorUser, getAdminUser } from './setup'
const actor = vi.hoisted(() => ({ id: '', role: 'REPARTIDOR' }))
vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: actor }) }))
vi.mock('next/cache', () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {} }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn(async () => ({})) }))
const req = (path: string) => new NextRequest('http://localhost:3000/api/' + path)
const params = (id: string) => ({ params: Promise.resolve({ id }) })
type Escenario = { usuario:string; trabajador:string; embarque:string; pedido:string; cliente:string }

describe('#1362 propiedad y precios en handlers reales', () => {
  let a: Escenario, b: Escenario, admin: string
  beforeAll(async () => {
    await resetAndSeed()
    const semilla = await getRepartidorUser()
    admin = (await getAdminUser()).id
    const userB = await testPrisma.user.create({ data: { username: 'qa1362-b', password: semilla.password, nombre: 'QA B', rol:'REPARTIDOR' } })
    const workerA = await testPrisma.trabajador.findUniqueOrThrow({ where: { userId: semilla.id } })
    const workerB = await testPrisma.trabajador.create({ data: { nombre: 'QA1362 B', rol: 'REPARTIDOR', userId:userB.id, activo:true } })
    const crear = async (usuario: string, trabajador: string, etiqueta: string, telefono:string): Promise<Escenario> => {
      const c = await testPrisma.cliente.create({data:{ nombre: 'QA1362 '+etiqueta, telefono }})
      const e = await testPrisma.embarque.create({data:{ trabajadorId:trabajador, fecha:new Date(), estado:'EN_RUTA', pacasAgua:10 }})
      const p = await testPrisma.pedido.create({data:{ clienteId:c.id, embarqueId:e.id, canal:'DOMICILIO', origen:'PEDIDO', estado:'EN_RUTA', estadoEntrega:'EN_RUTA', estadoPago:'PENDIENTE', total:23000, totalPagado:0, saldo:23000, cPacaAguaPed:10, precioPacaAgua:2300, items:{create:[{producto:'PACA_AGUA',cantPedido:10,cantEntrega:0,precio:2300,subtotal:23000}]} }})
      return { usuario, trabajador, embarque:e.id, pedido:p.id, cliente:c.id }
    }
    a = await crear(semilla.id,workerA.id,'A','3001362001')
    b = await crear(userB.id,workerB.id,'B','3001362002')
  })
  afterAll(async () => { await disconnect() })
  it('A y B ven solo embarques/pedidos propios; consultas globales rechazadas', async () => {
    const lista = (await import('@/app/api/embarques/route')).GET
    const detalle = (await import('@/app/api/embarques/[id]/route')).GET
    const pedidos = (await import('@/app/api/pedidos/route')).GET
    const rutas = (await import('@/app/api/rutas/route')).GET
    const stats = (await import('@/app/api/embarques/stats/route')).GET
    const optimizar = (await import('@/app/api/embarques/[id]/optimizar-orden/route')).GET
    const deudas = (await import('@/app/api/pedidos/[id]/entrega/deudas/route')).GET
    for (const [propio, ajeno] of [[a,b],[b,a]]) {
      Object.assign(actor, { id:propio.usuario, role:'REPARTIDOR' })
      const listado = await lista(req('embarques?all=true'))
      expect(listado.status).toBe(200)
      const entries = (await listado.json()).embarques
      expect(entries.map((e: {id:string})=>e.id)).toEqual([propio.embarque])
      const r = await detalle(req('embarques/'+propio.embarque+'?full=true'),params(propio.embarque))
      expect(r.status).toBe(200)
      const json = await r.json()
      expect(json.embarque.pedidos[0].id).toBe(propio.pedido)
      expect(JSON.stringify(json)).not.toContain(ajeno.pedido)
      expect((await detalle(req('embarques/'+ajeno.embarque),params(ajeno.embarque))).status).toBe(403)
      expect((await optimizar(req('embarques/'+ajeno.embarque+'/optimizar-orden'),params(ajeno.embarque))).status).toBe(403)
      expect((await deudas(req('pedidos/'+ajeno.pedido+'/entrega/deudas'),params(ajeno.pedido))).status).toBe(403)
      expect((await lista(req('embarques?stock=true'))).status).toBe(403)
      expect((await pedidos(req('pedidos'))).status).toBe(403)
      expect((await rutas(req('rutas'))).status).toBe(403)
      expect((await stats(req('embarques/stats'))).status).toBe(403)
      expect((await stats(req('embarques/stats?trabajadorId='+ajeno.trabajador))).status).toBe(403)
    }
  })
  it('escrituras cruzadas o de trabajador inactivo devuelven 403 sin efectos financieros o físicos',async()=>{
    const entregar=(await import('@/app/api/pedidos/[id]/entrega/route')).POST
    const vender=(await import('@/app/api/pedidos/venta-libre/route')).POST
    const gps=(await import('@/app/api/gps-track/route')).POST
    const recoger=(await import('@/app/api/embarques/[id]/botellones/route')).POST
    const optimizar=(await import('@/app/api/embarques/[id]/optimizar-orden/route')).POST
    const extra=(await import('@/app/api/pedidos/[id]/extra-ruta/preview/route')).POST
    const post=(path:string,body:object)=>new NextRequest('http://localhost:3000/api/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
    const fotografiar=()=>Promise.all([testPrisma.pedido.count(),testPrisma.pago.count(),testPrisma.gpsTrack.count(),testPrisma.embarqueMovimiento.count(),testPrisma.entregaExigible.count(),testPrisma.pedido.findMany({where:{id:{in:[a.pedido,b.pedido]}},select:{id:true,estadoEntrega:true,totalPagado:true}})])
    const intentar=async(e:Escenario)=>{
      const entrega={itemsEntregados:[{producto:'PACA_AGUA',cantidad:10}],pagos:[{metodo:'EFECTIVO',monto:23000}],embarqueId:e.embarque,embarqueEntregaId:e.embarque,offlineId:randomUUID(),fotoEntrega:'qa-only',gpsLat:10.04,gpsLng:-73.23}
      expect((await entregar(post('pedidos/'+e.pedido+'/entrega',entrega),params(e.pedido))).status).toBe(403)
      expect((await vender(post('pedidos/venta-libre',{clienteId:'CONSUMIDOR_FINAL',embarqueId:e.embarque,items:[{producto:'PACA_AGUA',cantidad:1}],pagos:[{metodo:'EFECTIVO',monto:2800}],offlineId:randomUUID(),fotoEntrega:'qa-only',gpsLat:10.04,gpsLng:-73.23}))).status).toBe(403)
      expect((await gps(post('gps-track',{embarqueId:e.embarque,lat:10.04,lng:-73.23,offlineId:randomUUID()}))).status).toBe(403)
      expect((await recoger(post('embarques/'+e.embarque+'/botellones',{accion:'RECOGIDA',pedidoId:e.pedido,cantidad:1,offlineId:randomUUID()}),params(e.embarque))).status).toBe(403)
      expect((await optimizar(post('embarques/'+e.embarque+'/optimizar-orden',{}),params(e.embarque))).status).toBe(403)
      expect((await extra(post('pedidos/'+e.pedido+'/extra-ruta/preview',{embarqueId:e.embarque,items:[{producto:'PACA_AGUA',cantidad:1}]}),params(e.pedido))).status).toBe(403)
    }
    const antes=await fotografiar()
    Object.assign(actor,{id:b.usuario,role:'REPARTIDOR'})
    await intentar(a)
    expect(await fotografiar()).toEqual(antes)
    await testPrisma.trabajador.update({where:{id:b.trabajador},data:{activo:false}})
    try {await intentar(b);expect(await fotografiar()).toEqual(antes)}
    finally {await testPrisma.trabajador.update({where:{id:b.trabajador},data:{activo:true}})}
  })
  it('recogida de botellón: mismo comando se confirma sin duplicar; referencia alterada o autor cambiado no divulga datos', async () => {
    const recoger=(await import('@/app/api/embarques/[id]/botellones/route')).POST
    const p=await testPrisma.pedido.create({data:{clienteId:a.cliente,embarqueId:a.embarque,canal:'DOMICILIO',origen:'PEDIDO',estado:'EN_RUTA',estadoEntrega:'EN_RUTA',estadoPago:'PENDIENTE',recogerBotellon:true,total:15000,totalPagado:0,saldo:15000,cBotellonDomPed:2,precioBotellonDom:7500,items:{create:[{producto:'BOTELLON',cantPedido:2,cantEntrega:0,precio:7500,subtotal:15000}]}}})
    const referencia=randomUUID()
    const body={accion:'RECOGIDA',pedidoId:p.id,cantidad:1,offlineId:referencia}
    const enviar=(data:object)=>recoger(new NextRequest('http://localhost:3000/api/embarques/'+a.embarque+'/botellones',{method:'POST',headers:{'content-type':'application/json','X-Bambu-Owner-Id':actor.id},body:JSON.stringify(data)}),params(a.embarque))
    Object.assign(actor,{id:a.usuario,role:'REPARTIDOR'})
    expect((await enviar(body)).status).toBe(201)
    const repetido=await enviar(body)
    expect(repetido.status).toBe(200)
    expect((await repetido.json()).deduped).toBe(true)
    for (const alterado of [{...body,cantidad:2},{...body,pedidoId:b.pedido},{...body,accion:'ENTREGA'}]) {
      const r=await enviar(alterado); expect(r.status).toBe(409)
      expect((await r.json()).movimiento).toBeUndefined()
    }
    await testPrisma.embarque.update({where:{id:b.embarque},data:{estado:'CERRADO'}})
    await testPrisma.embarque.update({where:{id:a.embarque},data:{trabajadorId:b.trabajador}})
    try {
      Object.assign(actor,{id:b.usuario,role:'REPARTIDOR'})
      const r=await enviar(body)
      expect(r.status).toBe(409)
      expect((await r.json()).movimiento).toBeUndefined()
    } finally {
      await testPrisma.embarque.update({where:{id:a.embarque},data:{trabajadorId:a.trabajador}})
      await testPrisma.embarque.update({where:{id:b.embarque},data:{estado:'EN_RUTA'}})
    }
    expect(await testPrisma.embarqueMovimiento.count({where:{offlineId:referencia}})).toBe(1)
    // No añadir estados financieros ni eliminar un hecho físico para restaurar el fixture.
  })
  it('un cambio de política en la próxima lectura oculta montos, no cantidades', async () => {
    Object.assign(actor,{id:a.usuario,role:'REPARTIDOR'})
    const get = (await import('@/app/api/embarques/[id]/route')).GET
    for (const [valor, precio] of [['false',2300],['true',0]] as const) {
      await testPrisma.config.upsert({where:{clave:'BLOQUEAR_PRECIOS_REPARTIDOR'},create:{clave:'BLOQUEAR_PRECIOS_REPARTIDOR',valor},update:{valor}})
      const r = await get(req('embarques/'+a.embarque+'?full=true'),params(a.embarque))
      expect(r.status).toBe(200)
      const p = (await r.json()).embarque.pedidos[0]
      expect(p.items[0]).toMatchObject({ precio,cantPedido:10 })
      expect(p.total).toBe(precio*10)
    }
  })
  it('desactivación revoca lectura con sesión previa; oficina mantiene ambas', async () => {
    const get = (await import('@/app/api/embarques/[id]/route')).GET
    const lista = (await import('@/app/api/embarques/route')).GET
    const stats = (await import('@/app/api/embarques/stats/route')).GET
    Object.assign(actor,{id:a.usuario,role:'REPARTIDOR'})
    await testPrisma.trabajador.update({where:{id:a.trabajador},data:{activo:false}})
    expect((await get(req('embarques/'+a.embarque),params(a.embarque))).status).toBe(403)
    expect((await (await lista(req('embarques?all=true'))).json()).embarques).toEqual([])
    for (const role of ['ADMIN','ASISTENTE']) {
      Object.assign(actor,{id:admin,role})
      expect((await stats(req('embarques/stats?trabajadorId='+b.trabajador))).status).toBe(200)
      for(const propio of [a,b]) {
        const r=await get(req('embarques/'+propio.embarque+'?full=true'),params(propio.embarque))
        expect(r.status).toBe(200)
      }
    }
  })
  it('Mi Ruta: dos preparados posteriores no reemplazan el viaje EN_RUTA, y lo siguiente aparece tras cerrarlo', async () => {
    const lista = (await import('@/app/api/embarques/route')).GET
    Object.assign(actor, { id: b.usuario, role: 'REPARTIDOR' })
    const primerPreparado = await testPrisma.embarque.create({
      data: { trabajadorId: b.trabajador, fecha: new Date(), estado: 'ABIERTO', numeroDia: 11 },
    })
    const segundoPreparado = await testPrisma.embarque.create({
      data: { trabajadorId: b.trabajador, fecha: new Date(), estado: 'ABIERTO', numeroDia: 12 },
    })
    const leer = async () => {
      // Los parámetros manipulados no eligen un trabajador o embarque ajeno.
      const res = await lista(req('embarques?miRuta=true&trabajadorId='+a.trabajador+'&embarqueId='+a.embarque))
      expect(res.status).toBe(200)
      expect(res.headers.get('Cache-Control')).toBe('private, no-store')
      return (await res.json()).embarque
    }
    expect(primerPreparado.numero).toBeLessThan(segundoPreparado.numero)
    expect((await leer()).id).toBe(b.embarque)
    // Sólo fixture sintético: simular el cambio de estado que produce la oficina.
    await testPrisma.embarque.update({ where: { id: b.embarque }, data: { estado: 'CERRADO' } })
    expect((await leer()).id).toBe(segundoPreparado.id)
    await testPrisma.embarque.update({ where: { id: primerPreparado.id }, data: { estado: 'EN_RUTA' } })
    expect((await leer()).id).toBe(primerPreparado.id)
    await testPrisma.embarque.updateMany({ where: { id: { in: [primerPreparado.id, segundoPreparado.id] } }, data: { estado: 'CERRADO' } })
    expect(await leer()).toBeNull()
  })

})
