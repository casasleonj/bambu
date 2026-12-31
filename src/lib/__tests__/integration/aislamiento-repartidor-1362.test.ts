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
    const recogidas = (await import('@/app/api/embarques/[id]/botellones/route')).GET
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
      expect((await optimizar(req('embarques/'+propio.embarque+'/optimizar-orden'),params(propio.embarque))).headers.get('Cache-Control')).toBe('private, no-store')
      expect((await recogidas(req('embarques/'+ajeno.embarque+'/botellones'),params(ajeno.embarque))).status).toBe(403)
      expect((await recogidas(req('embarques/'+propio.embarque+'/botellones'),params(propio.embarque))).headers.get('Cache-Control')).toBe('private, no-store')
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
  it('optimizar: CONTADOR no modifica orden, ruta cancelada tampoco; dueño activo puede optimizar', async () => {
    const optimizar=(await import('@/app/api/embarques/[id]/optimizar-orden/route')).POST
    const ejecutar=()=>optimizar(req('embarques/'+a.embarque+'/optimizar-orden'),params(a.embarque))
    await testPrisma.pedido.update({where:{id:a.pedido},data:{entregaLat:10.04,entregaLng:-73.23}})
    Object.assign(actor,{id:admin,role:'CONTADOR'})
    const r=await ejecutar()
    expect(r.status).toBe(403)
    expect((await testPrisma.embarque.findUniqueOrThrow({where:{id:a.embarque}})).optimizadoEn).toBeNull()
    Object.assign(actor,{id:a.usuario,role:'REPARTIDOR'})
    await testPrisma.embarque.update({where:{id:a.embarque},data:{estado:'CANCELADO'}})
    try { expect((await ejecutar()).status).toBe(409) }
    finally { await testPrisma.embarque.update({where:{id:a.embarque},data:{estado:'EN_RUTA'}}) }
    expect((await ejecutar()).status).toBe(200)
    expect((await testPrisma.embarque.findUniqueOrThrow({where:{id:a.embarque}})).ordenVisita).toMatchObject({pedidoIds:[a.pedido]})
  })
  it('optimizar espera el lock de carga y vuelve a leer estado después del cierre concurrente', async () => {
    Object.assign(actor,{id:a.usuario,role:'REPARTIDOR'})
    const optimizar=(await import('@/app/api/embarques/[id]/optimizar-orden/route')).POST
    const {acquireAdvisoryLockTx}=await import('@/lib/locks')
    let acquired!:()=>void, release!:()=>void
    const listo=new Promise<void>(r=>{acquired=r})
    const continuar=new Promise<void>(r=>{release=r})
    const antes=await testPrisma.embarque.findUniqueOrThrow({where:{id:a.embarque},select:{ordenVisita:true,optimizadoEn:true}})
    const cierre=testPrisma.$transaction(async tx=>{
      await acquireAdvisoryLockTx(tx,'EMBARQUE_CARGA',a.embarque)
      acquired()
      await continuar
      await tx.embarque.update({where:{id:a.embarque},data:{estado:'CERRADO'}})
    },{timeout:10000})
    await listo
    let terminado=false
    const pendiente=optimizar(req('embarques/'+a.embarque+'/optimizar-orden'),params(a.embarque)).finally(()=>{terminado=true})
    try {
      await new Promise(r=>setTimeout(r,150))
      expect(terminado).toBe(false)
    }finally{release();await cierre}
    try {
      expect((await pendiente).status).toBe(409)
      expect(await testPrisma.embarque.findUniqueOrThrow({where:{id:a.embarque},select:{ordenVisita:true,optimizadoEn:true}})).toEqual(antes)
    }finally{await testPrisma.embarque.update({where:{id:a.embarque},data:{estado:'EN_RUTA'}})}
  })
  it('GPS: autor y payload idénticos permiten reintento sin crear otro hecho, otro cuerpo o autor nunca', async () => {
    const gps=(await import('@/app/api/gps-track/route')).POST
    const referencia=randomUUID()
    const body={embarqueId:a.embarque,lat:10.04,lng:-73.23,accuracy:5,timestamp:'2026-12-28T21:10:00.000Z',offlineId:referencia}
    const ejecutar=(data:object,owner?:string,offline=false)=>gps(new NextRequest('http://localhost:3000/api/gps-track',{method:'POST',headers:{'Content-Type':'application/json',...(owner?{'X-Bambu-Owner-Id':owner}:{}),...(offline?{'X-Bambu-Replay':'offline'}:{})},body:JSON.stringify(data)}))
    Object.assign(actor,{id:a.usuario,role:'REPARTIDOR'})
    expect((await ejecutar(body,undefined,true)).status).toBe(403)
    expect((await ejecutar(body,a.usuario,true)).status).toBe(201)
    expect((await ejecutar(body,a.usuario,true)).status).toBe(200)
    for(const mod of [{lat:10.05},{accuracy:6},{timestamp:'2026-12-28T21:11:00.000Z'}]) {
      const r=await ejecutar({...body,...mod},a.usuario,true)
      expect(r.status).toBe(409);expect((await r.json()).track).toBeUndefined()
    }
    Object.assign(actor,{id:admin,role:'ADMIN'})
    expect((await ejecutar(body,admin,true)).status).toBe(409)
    Object.assign(actor,{id:a.usuario,role:'REPARTIDOR'})
    await testPrisma.embarque.update({where:{id:a.embarque},data:{estado:'CERRADO'}})
    try {
      expect((await ejecutar(body,a.usuario,true)).status).toBe(200)
      expect((await ejecutar({...body,offlineId:randomUUID()},a.usuario,true)).status).toBe(409)
    }finally {await testPrisma.embarque.update({where:{id:a.embarque},data:{estado:'EN_RUTA'}})}
    expect(await testPrisma.gpsTrack.count({where:{offlineId:referencia}})).toBe(1)
    expect((await testPrisma.gpsTrack.findUniqueOrThrow({where:{offlineId:referencia}})).timestamp.toISOString()).toBe(body.timestamp)
    const semilla=await getRepartidorUser()
    const usuarioNuevo=await testPrisma.user.create({data:{username:'qa1362-c',password:semilla.password,nombre:'QA C',rol:'REPARTIDOR'}})
    await testPrisma.trabajador.update({where:{id:a.trabajador},data:{userId:usuarioNuevo.id}})
    try {
      expect((await ejecutar(body,a.usuario,true)).status).toBe(403)
      Object.assign(actor,{id:usuarioNuevo.id,role:'REPARTIDOR'})
      expect((await ejecutar(body,usuarioNuevo.id,true)).status).toBe(409)
    }finally{await testPrisma.trabajador.update({where:{id:a.trabajador},data:{userId:a.usuario}})}
    Object.assign(actor,{id:a.usuario,role:'REPARTIDOR'})
    const legado=randomUUID()
    await testPrisma.gpsTrack.create({data:{embarqueId:a.embarque,trabajadorId:a.trabajador,lat:10.04,lng:-73.23,accuracy:5,timestamp:new Date(body.timestamp),synced:true,offlineId:legado}})
    expect((await ejecutar({...body,offlineId:legado},a.usuario,true)).status).toBe(409)
    expect(await testPrisma.gpsTrack.count({where:{offlineId:legado}})).toBe(1)
  })
  it('entrega y venta libre offline sin autor no pueden adoptarse por quien tenga la sesión ahora', async () => {
    Object.assign(actor,{id:a.usuario,role:'REPARTIDOR'})
    const post=(path:string,body:object)=>new NextRequest('http://localhost:3000/api/'+path,{method:'POST',headers:{'content-type':'application/json','X-Bambu-Replay':'offline'},body:JSON.stringify(body)})
    const entregar=(await import('@/app/api/pedidos/[id]/entrega/route')).POST
    const vender=(await import('@/app/api/pedidos/venta-libre/route')).POST
    const foto=()=>Promise.all([testPrisma.pedido.findUnique({where:{id:a.pedido}}),testPrisma.pedido.count(),testPrisma.pago.count(),testPrisma.entregaExigible.count(),testPrisma.embarqueMovimiento.count()])
    const antes=await foto()
    expect((await entregar(post('pedidos/'+a.pedido+'/entrega',{}),params(a.pedido))).status).toBe(403)
    expect((await vender(post('pedidos/venta-libre',{clienteId:'CONSUMIDOR_FINAL',embarqueId:a.embarque,items:[{producto:'PACA_AGUA',cantidad:1}],pagos:[{metodo:'EFECTIVO',monto:3000}],offlineId:randomUUID(),fotoEntrega:'qa-only',gpsLat:10.04,gpsLng:-73.23}))).status).toBe(403)
    expect(await foto()).toEqual(antes)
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
  it('Mi Ruta: prioriza EN_RUTA, luego salida programada y finalmente preparados sin hora', async () => {
    const lista = (await import('@/app/api/embarques/route')).GET
    Object.assign(actor, { id: b.usuario, role: 'REPARTIDOR' })
    const fecha = new Date()
    const hora = (h: number, m: number) => {
      const salida = new Date(fecha)
      salida.setUTCHours(h, m, 0, 0) // 12:00 UTC = 07:00 Bogotá
      return salida
    }
    const sinHora = await testPrisma.embarque.create({
      data: { trabajadorId: b.trabajador, fecha, estado: 'ABIERTO', numeroDia: 10 },
    })
    const primerPreparado = await testPrisma.embarque.create({
      data: { trabajadorId: b.trabajador, fecha, estado: 'ABIERTO', numeroDia: 11, horaSalida: hora(13, 30) },
    })
    const segundoPreparado = await testPrisma.embarque.create({
      data: { trabajadorId: b.trabajador, fecha, estado: 'ABIERTO', numeroDia: 12, horaSalida: hora(12, 0) },
    })
    const leer = async () => {
      // Los parámetros manipulados no eligen un trabajador o embarque ajeno.
      const res = await lista(req('embarques?miRuta=true&trabajadorId='+a.trabajador+'&embarqueId='+a.embarque))
      expect(res.status).toBe(200)
      expect(res.headers.get('Cache-Control')).toBe('private, no-store')
      return (await res.json()).embarque
    }
    expect(sinHora.numero).toBeLessThan(primerPreparado.numero)
    expect(primerPreparado.numero).toBeLessThan(segundoPreparado.numero)
    expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id: b.embarque } })).estado).toBe('EN_RUTA')
    expect((await leer()).id).toBe(b.embarque)
    // Sólo fixture sintético: simular el cambio de estado que produce la oficina.
    await testPrisma.embarque.update({ where: { id: b.embarque }, data: { estado: 'CERRADO' } })
    // #1331: la hora programada prevalece incluso si los números van al revés.
    expect((await leer()).id).toBe(segundoPreparado.id)
    // Si oficina despacha el posterior, el viaje activo prevalece sobre la hora.
    await testPrisma.embarque.update({ where: { id: primerPreparado.id }, data: { estado: 'EN_RUTA' } })
    expect((await leer()).id).toBe(primerPreparado.id)
    await testPrisma.embarque.updateMany({ where: { id: { in: [primerPreparado.id, segundoPreparado.id] } }, data: { estado: 'CERRADO' } })
    expect((await leer()).id).toBe(sinHora.id)
    await testPrisma.embarque.update({ where: { id: sinHora.id }, data: { estado: 'CERRADO' } })
    expect(await leer()).toBeNull()
  })

  it('repartidor propio activo registra venta libre y entrega con pago una sola vez; preparado no permite vender', async()=>{
    const semilla=await getRepartidorUser()
    const usuario=await testPrisma.user.create({data:{username:'qa1362-positivo',password:semilla.password,nombre:'QA positivo',rol:'REPARTIDOR'}})
    const trabajador=await testPrisma.trabajador.create({data:{nombre:'QA positivo',rol:'REPARTIDOR',usaMoto:true,userId:usuario.id,activo:true}})
    const e=await testPrisma.embarque.create({data:{trabajadorId:trabajador.id,fecha:new Date(),estado:'ABIERTO',pacasAgua:20,
      productos:{create:[{producto:'PACA_AGUA',cargadas:20}]},cargas:{create:[{productos:{create:[{producto:'PACA_AGUA',cantidad:20}]}}]}}})
    const c=await testPrisma.cliente.create({data:{nombre:'QA titular positivo',telefono:'3001362999',verificado:true,activo:true}})
    const p=await testPrisma.pedido.create({data:{clienteId:c.id,embarqueId:e.id,canal:'DOMICILIO',origen:'PEDIDO',estado:'EN_RUTA',estadoEntrega:'EN_RUTA',estadoPago:'PENDIENTE',total:23000,totalPagado:0,saldo:23000,cPacaAguaPed:10,precioPacaAgua:2300,items:{create:[{producto:'PACA_AGUA',cantPedido:10,cantEntrega:0,precio:2300,subtotal:23000}]}}})
    await testPrisma.factura.create({data:{numero:'QA1362-'+randomUUID(),clienteId:c.id,pedidoId:p.id,subtotal:23000,total:23000,saldo:23000,montoPagado:0,estado:'EMITIDA'}})
    const clave='BLOQUEAR_PRECIOS_REPARTIDOR'
    const cfg=await testPrisma.config.findUnique({where:{clave}})
    await testPrisma.config.upsert({where:{clave},create:{clave,valor:'false'},update:{valor:'false'}})
    vi.stubEnv('EMBARQUE_ENTREGA_VIVA_DESDE','2020-01-01T00:00:00.000Z')
    try {
      Object.assign(actor,{id:usuario.id,role:'REPARTIDOR'})
      const post=(path:string,body:object,owner=actor.id)=>new NextRequest('http://localhost:3000/api/'+path,{method:'POST',headers:{'content-type':'application/json','X-Bambu-Owner-Id':owner},body:JSON.stringify(body)})
      const vender=(await import('@/app/api/pedidos/venta-libre/route')).POST
      const entregar=(await import('@/app/api/pedidos/[id]/entrega/route')).POST
      const venta={clienteId:'CONSUMIDOR_FINAL',embarqueId:e.id,items:[{producto:'PACA_AGUA',cantidad:1}],pagos:[{metodo:'EFECTIVO',monto:2800}],offlineId:randomUUID(),fotoEntrega:'qa-foto.jpg',gpsLat:10.04,gpsLng:-73.23}
      const noSale=await vender(post('pedidos/venta-libre',venta))
      expect(noSale.status).toBe(400)
      expect(await testPrisma.pedido.count({where:{offlineId:venta.offlineId}})).toBe(0)
      await testPrisma.embarque.update({where:{id:e.id},data:{estado:'EN_RUTA'}})
      const res=await vender(post('pedidos/venta-libre',venta))
      expect(res.status,JSON.stringify(await res.clone().json())).toBe(201)
      const ventaGuardada=await testPrisma.pedido.findUniqueOrThrow({where:{offlineId:venta.offlineId}})
      expect(await res.json()).toEqual({success:true,pedido:{id:ventaGuardada.id,numero:ventaGuardada.numero}})
      expect((await vender(post('pedidos/venta-libre',venta))).status).toBe(201)
      expect(await testPrisma.pago.count({where:{pedidoId:ventaGuardada.id}})).toBe(1)
      const cuerpo={itemsEntregados:[{producto:'PACA_AGUA',cantidad:10}],pagos:[{metodo:'EFECTIVO',monto:23000}],embarqueId:e.id,embarqueEntregaId:e.id,offlineId:randomUUID(),fotoEntrega:'qa-foto.jpg',gpsLat:10.04,gpsLng:-73.23}
      const entrega=await entregar(post('pedidos/'+p.id+'/entrega',cuerpo),params(p.id))
      expect(entrega.status,JSON.stringify(await entrega.clone().json())).toBe(200)
      expect((await entrega.json()).pedido).toEqual({id:p.id,numero:p.numero})
      expect((await entregar(post('pedidos/'+p.id+'/entrega',cuerpo),params(p.id))).status).toBe(200)
      expect(await testPrisma.pago.count({where:{pedidoId:p.id}})).toBe(1)
      const guardado=await testPrisma.pedido.findUniqueOrThrow({where:{id:p.id}})
      expect(guardado.estadoEntrega).toBe('ENTREGADO');expect(Number(guardado.saldo)).toBe(0)
      Object.assign(actor,{id:b.usuario,role:'REPARTIDOR'})
      const ajeno=await vender(post('pedidos/venta-libre',venta))
      expect(ajeno.status).toBe(403);expect((await ajeno.json()).error.code).toBe('EMBARQUE_NO_PERTENECE')
      const cookieDistinta=await entregar(post('pedidos/'+p.id+'/entrega',cuerpo,usuario.id),params(p.id))
      expect(cookieDistinta.status).toBe(403);expect((await cookieDistinta.json()).error.code).toBe('ACTOR_OFFLINE_DISTINTO')
      expect(await testPrisma.pedido.count({where:{offlineId:venta.offlineId}})).toBe(1)
      expect(await testPrisma.pago.count({where:{pedidoId:p.id}})).toBe(1)
    } finally {
      vi.unstubAllEnvs()
      if(cfg)await testPrisma.config.update({where:{clave},data:{valor:cfg.valor}})
      else await testPrisma.config.delete({where:{clave}})
    }
  })

})
