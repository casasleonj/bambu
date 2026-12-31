// @tests #433 — "Nuevo Embarque": crear el embarque y asignar los pedidos elegidos
// (Postgres real, handlers reales de POST /api/embarques y PUT /api/embarques/[id]).
//
// El wizard crea con POST (guarda `Embarque.offlineId`) y asigna con PUT. Si el PUT
// reenvía ese mismo `offlineId`, el servidor lo toma por un reintento y responde
// `deduped: true` SIN asignar: el embarque queda vacío y la pantalla dice "éxito".
// La asignación no lleva `offlineId`; y debe ser idempotente.

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: vi.fn(),
}))
const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { POST } from '@/app/api/embarques/route'
import { GET as listarPedidos } from '@/app/api/pedidos/route'
import { PUT } from '@/app/api/embarques/[id]/route'
import { POST as enviar } from '@/app/api/embarques/[id]/enviar/route'
import { crearPedidoUseCase } from '@/modules/pedidos'
import { calcularDisponibilidadFisicaPrisma } from '@/modules/embarques/domain/services/disponibilidad-fisica.service'
import { DELETE as quitarPedido } from '@/app/api/embarques/[id]/pedidos/[pedidoId]/route'

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

describe('#433 — crear embarque y asignar pedidos (wizard "Nuevo Embarque")', () => {
  let adminId: string
  let seq = 0

  /** Por defecto aísla cada fixture en un trabajador; también admite varias preparaciones. */
  async function crearEmbarque(offlineId: string, unidades = 5, trabajadorExistente?: string, hielo = 0) {
    seq += 1
    const trabajadorId = trabajadorExistente ?? (await testPrisma.trabajador.create({
      data: { nombre: `Rep Asignar ${seq}`, rol: 'REPARTIDOR', usaMoto: true, capacidadKg: 500 },
    })).id
    const req = new NextRequest('http://localhost/api/embarques', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: unidades }, ...(hielo ? [{ producto: 'PACA_HIELO', cargadas: hielo }] : [])], offlineId, versionAlta: 2 }),
    })
    const res = await POST(req)
    const body = (await res.json()) as Json
    return { status: res.status, id: body.embarque?.id as string }
  }

  async function asignar(embarqueId: string, body: Record<string, unknown>) {
    const req = new NextRequest(`http://localhost/api/embarques/${embarqueId}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const res = await PUT(req, { params: Promise.resolve({ id: embarqueId }) })
    return { status: res.status, body: (await res.json()) as Json }
  }

  async function pedidoNuevo(cantidad = 5, producto = "PACA_AGUA", cantidadRegalo = 0, hielo = 0) {
    seq += 1
    const clienteId = (await testPrisma.cliente.create({
      data: { nombre: `Cliente Asignar ${seq}`, telefono: `31${String(Date.now()).slice(-6)}${String(seq).padStart(2, '0')}`, direccion: 'Calle 1 # 2-3', barrio: 'Centro', activo: true },
    })).id
    const { pedido } = await crearPedidoUseCase.execute({
      clienteId, canal: 'DOMICILIO', origen: 'PEDIDO',
      items: [{ producto, cantidad, cantidadRegalo }, ...(hielo ? [{ producto: 'PACA_HIELO', cantidad: hielo, cantidadRegalo: 0 }] : [])] as never,
      pagos: [], createdById: adminId, createdByRole: 'ADMIN',
      offlineId: `asig-${Date.now()}-${seq}`,
    })
    return pedido.id
  }

  const embarqueDe = async (pedidoId: string) =>
    (await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedidoId }, select: { embarqueId: true } })).embarqueId

  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
  })
  afterAll(async () => { await disconnect() })
  beforeEach(() => { mockAuth.mockResolvedValue({ user: { id: adminId, role: 'ADMIN' }, expires: '2099-01-01T00:00:00.000Z' }) })

  it('#1392 el selector de oficina recibe identidad real de cada línea, sin cambiar el DTO de otras consultas', async () => {
    const id = await pedidoNuevo(18, 'PACA_AGUA', 0, 2)
    const reales = await testPrisma.pedidoItem.findMany({ where: { pedidoId: id } })
    const consulta = async (extra: string) => {
      const res = await listarPedidos(new NextRequest(`http://localhost/api/pedidos?all=true&pageSize=1000${extra}`))
      expect(res.status).toBe(200)
      const body = await res.json() as Json
      return body.pedidos.find((p: Json) => p.id === id)
    }
    const normal = await consulta('')
    expect(normal.items.every((i: Json) => !i.id)).toBe(true)
    const selector = await consulta('&incluirItemsEmbarque=true')
    expect(selector.items.map((i: Json) => [i.producto, i.id]).sort()).toEqual(reales.map(i => [i.producto, i.id]).sort())
    mockAuth.mockResolvedValue({ user: { id: adminId, role: 'REPARTIDOR' }, expires: '2099-01-01T00:00:00.000Z' })
    const prohibido = await listarPedidos(new NextRequest('http://localhost/api/pedidos?all=true&incluirItemsEmbarque=true'))
    expect(prohibido.status).toBe(403)
  })

  it('replay del POST tras un 401 durante PUT conserva el embarque y permite asignar sin duplicar carga', async () => {
    const trabajadorId = (await testPrisma.trabajador.create({data:{nombre:'QA replay 401',rol:'REPARTIDOR',usaMoto:true,capacidadKg:500}})).id
    const offlineId = `replay-401-${Date.now()}`
    const body = { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 5 }], offlineId }
    const post = () => POST(new NextRequest('http://localhost/api/embarques',{ method:'POST', headers:{'Content-Type':'application/json'},body:JSON.stringify(body) }))
    const primero = await post()
    expect(primero.ok).toBe(true)
    const embarqueId = (await primero.json()).embarque.id
    const segundo = await post()
    expect(segundo.ok).toBe(true)
    expect((await segundo.json()).embarque.id).toBe(embarqueId)
    expect(await testPrisma.embarque.count({where:{offlineId}})).toBe(1)
    const pedidoId = await pedidoNuevo(5)
    expect((await asignar(embarqueId, {pedidoIds:[pedidoId]})).status).toBe(200)
    expect(await embarqueDe(pedidoId)).toBe(embarqueId)
    expect((await testPrisma.embarqueProducto.findFirstOrThrow({where:{embarqueId,producto:'PACA_AGUA'}})).cargadas).toBe(5)
  })

  it('POST legacy sin clave no reserva dos veces; con clave sí prepara otro embarque y conserva el replay tras despachar', async () => {
    const trabajadorId = (await testPrisma.trabajador.create({data:{nombre:'QA legado alta',rol:'REPARTIDOR',usaMoto:true,capacidadKg:500}})).id
    const body = { trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 5 }] }
    const post = (offlineId?: string) => POST(new NextRequest('http://localhost/api/embarques', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, offlineId, ...(offlineId ? { versionAlta: 2 } : {}) }),
    }))
    const r = await Promise.all([post(), post()])
    expect(r.map(x => x.status).sort()).toEqual([201, 409])
    expect((await r.find(x => x.status === 409)!.json()).error.code).toBe('EMBARQUE_CLAVE_ALTA_REQUERIDA')
    const clave = randomUUID()
    const nueva = await post(clave)
    expect(nueva.status).toBe(201)
    const id = (await nueva.json()).embarque.id
    const pedidoId = await pedidoNuevo(2)
    expect((await asignar(id, { pedidoIds: [pedidoId] })).status).toBe(200)
    expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id } })).offlineId).toBe(clave)
    expect((await testPrisma.embarqueCarga.findUniqueOrThrow({ where: { offlineId: 'alta-embarque:' + clave } })).embarqueId).toBe(id)
    const claveDespacho = randomUUID()
    const despacho = await enviar(new NextRequest('http://localhost/api/embarques/' + id + '/enviar', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ offlineId: claveDespacho }),
    }), { params: Promise.resolve({ id }) })
    expect(despacho.status, await despacho.clone().text()).toBe(200)
    expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id } })).offlineId).toBe(claveDespacho)
    const reservaLegada = await POST(new NextRequest('http://localhost/api/embarques', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, offlineId: randomUUID() }),
    }))
    expect(reservaLegada.status).toBe(409)
    expect((await reservaLegada.json()).error.code).toBe('EMBARQUE_CLAVE_ALTA_REQUERIDA')
    const distinta = await POST(new NextRequest('http://localhost/api/embarques', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, offlineId: clave, versionAlta: 2, carga: [{ producto: 'PACA_AGUA', cargadas: 6 }] }),
    }))
    expect(distinta.status).toBe(409)
    expect((await distinta.json()).error.code).toBe('EMBARQUE_REFERENCIA_DISTINTA')
    const reservada = await post('alta-embarque:' + clave)
    expect(reservada.status).toBe(400)
    const repetida = await post(clave)
    expect(repetida.status).toBe(201)
    expect((await repetida.json()).embarque.id).toBe(id)
    const filas = await testPrisma.embarque.findMany({ where: { trabajadorId } })
    expect(filas).toHaveLength(2)
    expect(await testPrisma.embarqueCarga.count({ where: { embarqueId: { in: filas.map(x => x.id) } } })).toBe(2)
    const movimientos = await testPrisma.embarqueMovimiento.findMany({ where: { embarqueId: { in: filas.map(x => x.id) }, tipo: 'CARGA' } })
    expect(movimientos.map(x => x.cantidad)).toEqual([5, 5])
  })

  it('reintento de alta histórica de plan sin clave durable conserva la reserva legada', async () => {
    const trabajadorId = (await testPrisma.trabajador.create({data:{nombre:'QA plan histórico',rol:'REPARTIDOR',usaMoto:true,capacidadKg:500}})).id
    const offlineId = randomUUID()
    const body = {trabajadorId,horaSalida:'08:00',carga:[{producto:'PACA_AGUA',cargadas:5}],offlineId}
    const post = () => POST(new NextRequest('http://localhost/api/embarques',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}))
    const alta = await post();expect(alta.status).toBe(201)
    const id = (await alta.json()).embarque.id
    // Solo fixture sintético: forma de un alta anterior al protocolo durable.
    await testPrisma.embarqueCarga.update({where:{offlineId:'alta-embarque:'+offlineId},data:{offlineId:null}})
    const replay = await post();expect(replay.status).toBe(201);expect((await replay.json()).embarque.id).toBe(id)
    const salida = await enviar(new NextRequest('http://localhost/api/embarques/'+id+'/enviar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({offlineId:randomUUID()})}),{params:Promise.resolve({id})})
    expect(salida.status,await salida.clone().text()).toBe(200)
    const anterior = await post();expect(anterior.status).toBe(409)
    expect((await anterior.json()).error.code).toBe('EMBARQUE_CLAVE_ALTA_REQUERIDA')
    expect(await testPrisma.embarque.count({where:{trabajadorId}})).toBe(1)
    expect(await testPrisma.embarqueMovimiento.count({where:{embarqueId:id,tipo:'CARGA'}})).toBe(1)
  })

  it('POST v2 concurrente con la misma clave conserva una sola carga y rechaza reapropiación', async () => {
    const trabajadorId = (await testPrisma.trabajador.create({ data: { nombre: 'QA alta concurrente', rol: 'REPARTIDOR', usaMoto: true, capacidadKg: 500 } })).id
    const otro = (await testPrisma.trabajador.create({ data: { nombre: 'QA otro trabajador', rol: 'REPARTIDOR', usaMoto: true, capacidadKg: 500 } })).id
    const clave = randomUUID()
    const [a,b] = await Promise.all([crearEmbarque(clave, 5, trabajadorId), crearEmbarque(clave, 5, trabajadorId)])
    expect([a.status,b.status]).toEqual([201,201])
    expect(a.id).toBe(b.id)
    expect((await crearEmbarque(clave, 5, otro)).status).toBe(409)
    expect(await testPrisma.embarqueCarga.count({where:{embarqueId:a.id}})).toBe(1)
    expect(await testPrisma.embarqueMovimiento.count({where:{embarqueId:a.id,tipo:'CARGA'}})).toBe(1)
    const claveVacia = randomUUID()
    const vacia = await crearEmbarque(claveVacia, 0, trabajadorId)
    expect(vacia.status).toBe(201)
    expect(await crearEmbarque(claveVacia, 0, trabajadorId)).toEqual(vacia)
    expect(await testPrisma.embarqueMovimiento.count({where:{embarqueId:vacia.id,tipo:'CARGA'}})).toBe(0)
  })
  it('replay v2 tras despacho, cierre y devolución real no duplica movimientos', async () => {
    const trabajadorId = (await testPrisma.trabajador.create({ data: { nombre: 'QA replay cerrado', rol: 'REPARTIDOR', usaMoto: true, capacidadKg: 500 } })).id
    const clave = randomUUID()
    const alta = await crearEmbarque(clave, 5, trabajadorId)
    expect(alta.status).toBe(201)
    const salida = await enviar(new NextRequest('http://localhost/api/embarques/' + alta.id + '/enviar', {
      method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ offlineId: randomUUID() }),
    }), { params: Promise.resolve({ id: alta.id }) })
    expect(salida.status, await salida.clone().text()).toBe(200)
    await cerrarMisionVacia(alta.id)
    expect((await testPrisma.embarque.findUniqueOrThrow({where:{id:alta.id}})).estado).toBe('CERRADO')
    const movimientos = await testPrisma.embarqueMovimiento.findMany({where:{embarqueId:alta.id},orderBy:{id:'asc'}})
    expect(movimientos.some(m => m.tipo === 'RETORNO')).toBe(true)
    expect(await crearEmbarque(clave, 5, trabajadorId)).toEqual(alta)
    expect(await testPrisma.embarqueMovimiento.findMany({where:{embarqueId:alta.id},orderBy:{id:'asc'}})).toEqual(movimientos)
  })

  it('conserva la creación original después de editar, entregar, cobrar y devolver', async () => {
    const trabajadorId = (await testPrisma.trabajador.create({ data: { nombre: 'QA replay conciliado', rol: 'REPARTIDOR', usaMoto: true, capacidadKg: 500 } })).id
    const clave = randomUUID()
    const a = await crearEmbarque(clave, 5, trabajadorId)
    expect(a.status).toBe(201)
    const editarClave = randomUUID()
    expect((await asignar(a.id, { carga: [{ producto: 'PACA_AGUA', cargadas: 6 }], offlineId: editarClave })).status).toBe(200)
    expect(await crearEmbarque(clave, 5, trabajadorId)).toEqual(a)
    expect((await crearEmbarque(clave, 6, trabajadorId)).status).toBe(409)
    const pedidoId = await pedidoNuevo(2)
    expect((await asignar(a.id, { pedidoIds: [pedidoId] })).status).toBe(200)
    const salida = await enviar(new NextRequest('http://localhost/api/embarques/' + a.id + '/enviar', {
      method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ offlineId: randomUUID() }),
    }), { params: Promise.resolve({ id: a.id }) })
    expect(salida.status, await salida.clone().text()).toBe(200)
    const monto = Number((await testPrisma.pedido.findUniqueOrThrow({where:{id:pedidoId}})).total)
    const cierreClave = randomUUID()
    await ejecutarCierre({
      id:a.id, pedidos:[{pedidoId,entregado:'COMPLETO',productosEntregados:{cPacaAguaEnt:2,cPacaHieloEnt:0,cBotellonFabEnt:0,cBotellonDomEnt:0,cBolsaAguaEnt:0,cBolsaHieloEnt:0},pagos:[{metodo:'EFECTIVO',monto}]}],
      productosRetorno:[{producto:'PACA_AGUA',devueltas:4,cambios:0,rotas:0}],dineroEntregado:monto,offlineId:cierreClave,
    })
    const snapshot = async () => ({
      embarque:await testPrisma.embarque.findUniqueOrThrow({where:{id:a.id}}),
      pedido:await testPrisma.pedido.findUniqueOrThrow({where:{id:pedidoId}}),
      movimientos:await testPrisma.embarqueMovimiento.findMany({where:{embarqueId:a.id},orderBy:{id:'asc'}}),
      pagos:await testPrisma.pago.findMany({where:{pedidoId},orderBy:{id:'asc'}})
    })
    const antes = await snapshot()
    expect(antes.embarque.estado).toBe('CERRADO')
    expect(antes.pedido.cPacaAguaEnt).toBe(2)
    expect(antes.movimientos.some(m=>m.tipo==='ENTREGA'&&m.cantidad===2)).toBe(true)
    expect(antes.movimientos.some(m=>m.tipo==='RETORNO'&&m.cantidad===4)).toBe(true)
    expect(antes.pagos).toHaveLength(1)
    expect(await crearEmbarque(clave,5,trabajadorId)).toEqual(a)
    expect((await asignar(a.id,{offlineId:clave,obs:'QA intento tardío'})).status).toBeGreaterThanOrEqual(400)
    expect(await snapshot()).toEqual(antes)
  })

  it.each([false, true])('POST permite dos preparaciones y un único despacho concurrente (orden inverso: %s)', async (inverso) => {
    const trabajador = await testPrisma.trabajador.create({ data: { nombre: 'Rep Preparaciones', rol: 'REPARTIDOR', usaMoto: true, capacidadKg: 500 } })
    const a = await crearEmbarque(randomUUID(), 5, trabajador.id)
    const b = await crearEmbarque(randomUUID(), 5, trabajador.id)
    expect([a.status, b.status]).toEqual([201, 201])
    expect(a.id).not.toBe(b.id)
    const p = await pedidoNuevo(2), q = await pedidoNuevo(2)
    expect((await asignar(a.id, { pedidoIds: [p] })).status).toBe(200)
    expect((await asignar(b.id, { pedidoIds: [q] })).status).toBe(200)
    expect((await asignar(b.id, { pedidoIds: [p] })).status).toBe(409)
    expect(await embarqueDe(p)).toBe(a.id)
    expect(await embarqueDe(q)).toBe(b.id)
    expect(await testPrisma.embarque.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ estado: 'ABIERTO', numeroViajeDia: null })
    expect(await testPrisma.embarque.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ estado: 'ABIERTO', numeroViajeDia: null })
    const despacharA = () => enviar(new NextRequest('http://localhost/api/embarques/' + a.id + '/enviar', { method:'POST', headers:{'Content-Type':'application/json'}, body:'{}' }), { params: Promise.resolve({ id:a.id }) })
    const despacharB = () => asignar(b.id, { estado: 'EN_RUTA' })
    const resultados = await Promise.all(inverso ? [despacharB(), despacharA()] : [despacharA(), despacharB()])
    expect(resultados.map(r=>r.status).sort()).toEqual([200, 400])
    const fallo = resultados.find(r => r.status === 400)!
    const json = fallo instanceof Response ? await fallo.json() : fallo.body
    expect(json.error?.message).toMatch(/ya tiene el embarque ID #.* en ruta/i)
    const filas = await testPrisma.embarque.findMany({ where: { trabajadorId: trabajador.id } })
    expect(filas.filter(e=>e.estado==='EN_RUTA').map(e=>e.numeroViajeDia)).toEqual([1])
    expect(filas.filter(e=>e.estado==='ABIERTO').map(e=>e.numeroViajeDia)).toEqual([null])
    expect(await embarqueDe(p)).toBe(a.id)
    expect(await embarqueDe(q)).toBe(b.id)
  })

  it('PUT con el MISMO offlineId del POST es un reintento: no asigna (por eso el wizard no debe enviarlo)', async () => {
    const offlineId = `wiz-${Date.now()}-a`
    const e = await crearEmbarque(offlineId)
    expect(e.status).toBe(201)
    const pedidoId = await pedidoNuevo()

    const r = await asignar(e.id, { pedidoIds: [pedidoId], offlineId })
    expect(r.status).toBe(200)
    expect(r.body.deduped).toBe(true)
    expect(await embarqueDe(pedidoId)).toBeNull()
  })

  it('PUT de asignación SIN offlineId asigna el pedido al embarque creado con offlineId', async () => {
    const e = await crearEmbarque(`wiz-${Date.now()}-b`)
    const pedidoId = await pedidoNuevo()

    const r = await asignar(e.id, { pedidoIds: [pedidoId] })
    expect(r.status).toBe(200)
    expect(await embarqueDe(pedidoId)).toBe(e.id)
    const pedido = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedidoId } })
    expect(pedido.estadoEntrega).toBe('EN_RUTA')
  })

  it('repetir la misma asignación es idempotente (200), no un 409 con lista vacía', async () => {
    const e = await crearEmbarque(`wiz-${Date.now()}-c`)
    const pedidoId = await pedidoNuevo()

    expect((await asignar(e.id, { pedidoIds: [pedidoId] })).status).toBe(200)
    const otraVez = await asignar(e.id, { pedidoIds: [pedidoId] })
    expect(otraVez.status).toBe(200)
    expect(await embarqueDe(pedidoId)).toBe(e.id)
  })

  it('un pedido que ya está en OTRO embarque sigue dando 409 y no se pisa', async () => {
    const dueno = await crearEmbarque(`wiz-${Date.now()}-d1`)
    const otro = await crearEmbarque(`wiz-${Date.now()}-d2`)
    const pedidoId = await pedidoNuevo()
    expect((await asignar(dueno.id, { pedidoIds: [pedidoId] })).status).toBe(200)

    const r = await asignar(otro.id, { pedidoIds: [pedidoId] })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain(pedidoId)
    expect(await embarqueDe(pedidoId)).toBe(dueno.id)
  })

  it('mezcla: los libres se asignan y los de otro embarque se reportan (409), sin pisar', async () => {
    const dueno = await crearEmbarque(`wiz-${Date.now()}-e1`)
    const nuevo = await crearEmbarque(`wiz-${Date.now()}-e2`)
    const ajeno = await pedidoNuevo()
    const libre = await pedidoNuevo()
    await asignar(dueno.id, { pedidoIds: [ajeno] })

    const r = await asignar(nuevo.id, { pedidoIds: [ajeno, libre] })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain(ajeno)
    expect(await embarqueDe(ajeno)).toBe(dueno.id)
  })
  it.each([3, 7])('#630: la carga editada conserva autoridad física y bodega (%i)', async unidades => {
    const desde = new Date()
    const e = await crearEmbarque(`qa630-editar-${unidades}-${Date.now()}`)
    expect(e.status).toBe(201)
    const r = await asignar(e.id, { carga: [{ producto: 'PACA_AGUA', cargadas: unidades }] })
    expect(r.status).toBe(200)
    const { calcularDisponibilidadFisicaPrisma } = await import('@/modules/embarques/domain/services/disponibilidad-fisica.service')
    const { movimientoFabrica } = await import('@/lib/salidas-fabrica')
    expect((await calcularDisponibilidadFisicaPrisma(testPrisma, e.id)).custodia.PACA_AGUA).toBe(unidades)
    const m = await movimientoFabrica(testPrisma, { desde, hasta: new Date(Date.now()+1) })
    expect(m.salidas.PACA_AGUA-m.entradas.PACA_AGUA).toBe(unidades)
  })

  it('#630: quitar agua de una carga sin eliminar hielo no crea incertidumbre falsa', async () => {
    const desde = new Date()
    const e = await crearEmbarque(`qa630-cero-${Date.now()}`)
    expect(e.status).toBe(201)
    expect((await asignar(e.id, { carga: [{ producto: 'PACA_AGUA', cargadas: 5 }, { producto: 'PACA_HIELO', cargadas: 3 }] })).status).toBe(200)
    expect((await asignar(e.id, { carga: [{ producto: 'PACA_HIELO', cargadas: 3 }] })).status).toBe(200)
    const { movimientoFabrica } = await import('@/lib/salidas-fabrica')
    const { leerCustodiaBodega } = await import('@/lib/produccion-bodega')
    const m = await movimientoFabrica(testPrisma, { desde, hasta: new Date(Date.now()+1) })
    expect(m.salidas.PACA_AGUA - m.entradas.PACA_AGUA).toBe(0)
    expect(m.salidas.PACA_HIELO - m.entradas.PACA_HIELO).toBe(3)
    expect(m.inciertos ?? []).not.toContain('PACA_AGUA')
    expect((await leerCustodiaBodega(testPrisma)).agua.cargadasSinSalir).not.toBeNull()
  })

  // #452: la capacidad del vehículo no es la disponibilidad física. RED contra dev d954daaa.
  it.each(['ABIERTO', 'EN_RUTA'] as const)('no permite comprometer más agua que la carga registrada (%s)', async estado => {
    const e = await crearEmbarque(`qa452-${estado}-${Date.now()}`)
    expect(e.status).toBe(201)
    const primero = await pedidoNuevo(5)
    const adicional = await pedidoNuevo(2)
    expect((await asignar(e.id, { pedidoIds: [primero] })).status).toBe(200)
    if (estado === 'EN_RUTA') await testPrisma.embarque.update({ where: { id: e.id }, data: { estado } })
    const carga = await testPrisma.embarqueProducto.findMany({ where: { embarqueId: e.id }, orderBy: { producto: 'asc' } })
    const antes = await testPrisma.pedido.findUniqueOrThrow({ where: { id: adicional } })
    const resultado = await asignar(e.id, { pedidoIds: [adicional] })
    expect(resultado.status).toBe(409)
    expect(await testPrisma.pedido.findUniqueOrThrow({ where: { id: adicional } })).toEqual(antes)
    expect(await testPrisma.embarqueProducto.findMany({ where: { embarqueId: e.id }, orderBy: { producto: 'asc' } })).toEqual(carga)
    expect(await embarqueDe(primero)).toBe(e.id)
  })

  it('#452: asignación individual no consume mercancía ya comprometida', async () => {
    const e = await crearEmbarque(`qa452-individual-${Date.now()}`)
    const primero = await pedidoNuevo(5)
    const adicional = await pedidoNuevo(2)
    expect((await asignar(e.id, { pedidoIds: [primero] })).status).toBe(200)
    await testPrisma.embarque.update({ where: { id: e.id }, data: { estado: 'EN_RUTA' } })
    const { POST: enviar } = await import('@/app/api/pedidos/[id]/enviar/route')
    const res = await enviar(new NextRequest(`http://localhost/api/pedidos/${adicional}/enviar`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ embarqueId: e.id }),
    }), { params: Promise.resolve({ id: adicional }) })
    expect(res.status).toBe(409)
    expect(await embarqueDe(adicional)).toBeNull()
    expect(await embarqueDe(primero)).toBe(e.id)
  })


  it('planificar en ruta: estimado de bodega no reemplaza carga, regularizar la omitida y asignar sin duplicar inventario', async () => {
    const claves = ['stock_estimado_hoy', 'MAX_UNIDADES_EMBARQUE']
    const anteriores = await testPrisma.config.findMany({ where: { clave: { in: claves } } })
    try {
      const { setStockEstimadoHoy } = await import('@/lib/stock')
      await setStockEstimadoHoy(1000, 100, 0)
      await testPrisma.config.upsert({ where: { clave: 'MAX_UNIDADES_EMBARQUE' }, create: { clave: 'MAX_UNIDADES_EMBARQUE', valor: '86' }, update: { valor: '86' } })
      const e = await crearEmbarque(`qa-planificar-omitida-${Date.now()}`, 20)
      expect(e.status).toBe(201)
      const previo = await pedidoNuevo(20), nuevo = await pedidoNuevo(10)
      expect((await asignar(e.id, { pedidoIds: [previo] })).status).toBe(200)
      await testPrisma.embarque.update({ where: { id: e.id }, data: { estado: 'EN_RUTA' } })
      const { entregarPedidoUseCase } = await import('@/modules/pedidos')
      await entregarPedidoUseCase.execute({ pedidoId: previo, itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 20 }], pagos: [], actorId: adminId })
      const { GET: leer, POST: enviar } = await import('@/app/api/pedidos/[id]/enviar/route')
      const args = { params: Promise.resolve({ id: nuevo }) }
      const consultar = async () => {
        const r = await leer(new NextRequest(`http://localhost/api/pedidos/${nuevo}/enviar`), args)
        expect(r.status).toBe(200)
        return (await r.json()) as Json
      }
      const antes = await consultar()
      expect(antes.maxUnidades).toBe(86)
      expect(antes.tieneStockEstimado).toBe(true)
      expect(antes.stockDisponible.PACA_AGUA).toBeGreaterThanOrEqual(10)
      expect(antes.embarques.find((f: Json) => f.id === e.id).proyeccion.faltantesParaCargar.PACA_AGUA).toBe(10)
      const enviarReq = () => new NextRequest(`http://localhost/api/pedidos/${nuevo}/enviar`, { method: 'POST', body: JSON.stringify({ embarqueId: e.id, offlineId: `asignar-${nuevo}` }) })
      expect((await enviar(enviarReq(), args)).status).toBe(409)
      expect(await embarqueDe(nuevo)).toBeNull()
      const { POST: recargar } = await import('@/app/api/embarques/[id]/recarga/route')
      const recarga = { mercanciaCargada: true, tipoRegistro: 'CARGA_OMITIDA', motivoRegistro: 'La mercancía iba en el vehículo pero faltó registrarla', offlineId: `regularizar-${e.id}`, carga: [{ producto: 'PACA_AGUA', cantidad: 10 }] }
      const recargarCon = (data: unknown) => recargar(new NextRequest(`http://localhost/api/embarques/${e.id}/recarga`, { method: 'POST', body: JSON.stringify(data) }), { params: Promise.resolve({ id: e.id }) })
      expect((await recargarCon({ ...recarga, motivoRegistro: undefined })).status).toBe(400)
      expect((await recargarCon(recarga)).status).toBe(201)
      expect((await recargarCon(recarga)).status).toBe(200)
      expect((await recargarCon({ ...recarga, motivoRegistro: 'Otro motivo' })).status).toBe(409)
      const despues = await consultar()
      expect(despues.embarques.find((f: Json) => f.id === e.id).proyeccion.faltantesParaCargar.PACA_AGUA).toBe(0)
      expect(despues.stockDisponible.PACA_AGUA).toBe(antes.stockDisponible.PACA_AGUA - 10)
      expect((await enviar(enviarReq(), args)).status).toBe(201)
      expect((await enviar(enviarReq(), args)).status).toBe(200)
      expect(await embarqueDe(nuevo)).toBe(e.id)
      const movimientos = await testPrisma.embarqueMovimiento.findMany({ where: { embarqueId: e.id, tipo: 'RECARGA' } })
      expect(movimientos).toHaveLength(1)
      expect(movimientos[0]).toMatchObject({ cantidad: 10, metadata: { tipoRegistro: 'CARGA_OMITIDA', motivoRegistro: recarga.motivoRegistro } })
    } finally {
      await testPrisma.config.deleteMany({ where: { clave: { in: claves } } })
      if (anteriores.length) await testPrisma.config.createMany({ data: anteriores })
    }
  })

  it.each([3, 7])('#452: carga editada conserva una autoridad coherente (%i)', async unidades => {
    const e = await crearEmbarque(`qa452-editar-${unidades}-${Date.now()}`)
    expect(e.status).toBe(201)
    const r = await asignar(e.id, { carga: [{ producto: 'PACA_AGUA', cargadas: unidades }] })
    expect(r.status).toBe(200)
    const compat = await testPrisma.embarqueProducto.findUniqueOrThrow({ where: { embarqueId_producto: { embarqueId: e.id, producto: 'PACA_AGUA' } } })
    const { calcularDisponibilidadFisicaPrisma } = await import('@/modules/embarques/domain/services/disponibilidad-fisica.service')
    const fisica = await calcularDisponibilidadFisicaPrisma(testPrisma, e.id)
    expect(compat.cargadas).toBe(unidades)
    expect(fisica.custodia.PACA_AGUA).toBe(unidades)
  })

  it('#452: los regalos prometidos también ocupan mercancía física', async () => {
    const e = await crearEmbarque(`qa452-regalo-${Date.now()}`)
    const p = await pedidoNuevo(4, 'PACA_AGUA', 1)
    expect((await asignar(e.id, { pedidoIds: [p] })).status).toBe(200)
    const { calcularDisponibilidadFisicaPrisma } = await import('@/modules/embarques/domain/services/disponibilidad-fisica.service')
    const fisica = await calcularDisponibilidadFisicaPrisma(testPrisma, e.id)
    expect(fisica.comprometido.PACA_AGUA).toBe(5)
    expect(fisica.disponible.PACA_AGUA).toBe(0)
  })

  it('#452: parcial soltado en misión anterior y reprogramado no crea mercancía libre ficticia', async () => {
    const e = await crearEmbarque(`qa452-parcial-${Date.now()}`)
    const p = await pedidoNuevo(5)
    expect((await asignar(e.id, {pedidoIds:[p]})).status).toBe(200)
    await testPrisma.embarque.update({where:{id:e.id},data:{estado:'EN_RUTA'}})
    const {entregarPedidoUseCase}=await import('@/modules/pedidos')
    await entregarPedidoUseCase.execute({pedidoId:p,itemsEntregados:[{producto:'PACA_AGUA',cantidad:3}],pagos:[],actorId:adminId})
    const pedido=await testPrisma.pedido.findUniqueOrThrow({where:{id:p}})
    expect(pedido).toMatchObject({embarqueId:null,estadoEntrega:'PENDIENTE',cPacaAguaEnt:3})
    const {calcularDisponibilidadFisicaPrisma}=await import('@/modules/embarques/domain/services/disponibilidad-fisica.service')
    const anterior=await calcularDisponibilidadFisicaPrisma(testPrisma,e.id)
    expect(anterior).toMatchObject({modo:'ANTERIOR',custodia:{PACA_AGUA:2},comprometido:{PACA_AGUA:0},disponible:{PACA_AGUA:2}})
    const b=await crearEmbarque(`qa452-reprogramado-${Date.now()}`)
    expect((await asignar(b.id,{pedidoIds:[p]})).status).toBe(200)
    const nuevo=await calcularDisponibilidadFisicaPrisma(testPrisma,b.id)
    expect(nuevo).toMatchObject({modo:'ANTERIOR',custodia:{PACA_AGUA:5},comprometido:{PACA_AGUA:2},disponible:{PACA_AGUA:3}})
  })

  it('#630/#452: una entrega parcial soltada no vuelve a descontar de bodega lo ya cargado', async () => {
    const desde = new Date()
    const e = await crearEmbarque(`qa452-bodega-parcial-${Date.now()}`)
    const p = await pedidoNuevo(5)
    expect((await asignar(e.id, { pedidoIds: [p] })).status).toBe(200)
    await testPrisma.embarque.update({ where: { id: e.id }, data: { estado: 'EN_RUTA' } })
    const { entregarPedidoUseCase } = await import('@/modules/pedidos')
    await entregarPedidoUseCase.execute({ pedidoId: p, itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 3 }], pagos: [], actorId: adminId })
    const pedido = await testPrisma.pedido.findUniqueOrThrow({ where: { id: p } })
    expect(pedido).toMatchObject({ embarqueId: null, estadoEntrega: 'PENDIENTE', cPacaAguaEnt: 3 })
    const { movimientoFabrica } = await import('@/lib/salidas-fabrica')
    const movimientos = await movimientoFabrica(testPrisma, { desde, hasta: new Date(Date.now() + 1) })
    expect(movimientos.salidas.PACA_AGUA).toBe(5)
    // Después el cliente recoge en fábrica el saldo pendiente. El primer
    // delta ya salió con el vehículo; las 2 siguientes sí salen de bodega.
    const b = await crearEmbarque(`qa452-bodega-pickup-${Date.now()}`)
    expect((await asignar(b.id, { pedidoIds: [p] })).status).toBe(200)
    await entregarPedidoUseCase.execute({ pedidoId: p, clienteRetiro: true, itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 2 }], pagos: [], actorId: adminId })
    const despues = await movimientoFabrica(testPrisma, { desde, hasta: new Date(Date.now() + 1) })
    expect(despues.salidas.PACA_AGUA).toBe(12) // 5 + 5 cargadas + 2 retiro directo
  })

  it('#452: disponibilidad por producto, no por total de pacas', async () => {
    const e = await crearEmbarque(`qa452-producto-${Date.now()}`)
    const hielo = await pedidoNuevo(1, 'PACA_HIELO')
    expect((await asignar(e.id, { pedidoIds: [hielo] })).status).toBe(409)
    expect(await embarqueDe(hielo)).toBeNull()
  })

  it('#452: una reducción de carga que rompe compromisos revierte toda la operación', async () => {
    const e = await crearEmbarque(`qa452-reducir-${Date.now()}`)
    const p = await pedidoNuevo(4)
    expect((await asignar(e.id, { pedidoIds: [p] })).status).toBe(200)
    const antes = await testPrisma.embarqueMovimiento.findMany({ where: { embarqueId: e.id } })
    expect((await asignar(e.id, { carga: [{ producto: 'PACA_AGUA', cargadas: 3 }] })).status).toBe(409)
    expect(await testPrisma.embarqueMovimiento.findMany({ where: { embarqueId: e.id } })).toEqual(antes)
    expect((await testPrisma.embarqueProducto.findUniqueOrThrow({ where: { embarqueId_producto: { embarqueId: e.id, producto: 'PACA_AGUA' } } })).cargadas).toBe(5)
    expect(await embarqueDe(p)).toBe(e.id)
  })

  it('#452: editar la carga dos veces conserva el original y un solo delta', async () => {
    const e = await crearEmbarque(`qa452-reintento-carga-${Date.now()}`)
    const carga = [{ producto: 'PACA_AGUA', cargadas: 7 }]
    expect((await asignar(e.id, { carga })).status).toBe(200)
    expect((await asignar(e.id, { carga })).status).toBe(200)
    const original = await testPrisma.embarqueCargaProducto.findMany({ where: { carga: { embarqueId: e.id } } })
    expect(original).toHaveLength(1)
    expect(original[0].cantidad).toBe(5)
    const movs = await testPrisma.embarqueMovimiento.findMany({ where: { embarqueId: e.id }, orderBy: { createdAt: 'asc' } })
    expect(movs).toHaveLength(2)
    expect(movs[1]).toMatchObject({ tipo: 'AJUSTE_AUTORIZADO', cantidad: 2, userId: adminId, metadata: { effect: 'INCREASE', motivo: 'EDICION_CARGA_ABIERTO', antes: 5, despues: 7 } })
  })

  it('#452: la planificación sin carga no autoriza despachar pedidos', async () => {
    const trabajador = await testPrisma.trabajador.create({ data: { nombre: 'Rep sin carga', rol: 'REPARTIDOR', usaMoto: true, capacidadKg: 500 } })
    const e = await testPrisma.embarque.create({ data: { trabajadorId: trabajador.id, fecha: new Date(), estado: 'ABIERTO' } })
    const p = await pedidoNuevo(1)
    expect((await asignar(e.id, { pedidoIds: [p] })).status).toBe(200)
    const { POST: despachar } = await import('@/app/api/embarques/[id]/enviar/route')
    const res = await despachar(new NextRequest(`http://localhost/api/embarques/${e.id}/enviar`, { method: 'POST' }), { params: Promise.resolve({ id: e.id }) })
    expect(res.status).toBe(409)
    expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id: e.id } })).estado).toBe('ABIERTO')
    expect(await embarqueDe(p)).toBe(e.id)
  })

  it('#452: un movimiento genérico no puede fingir una edición de carga', async () => {
    const e = await crearEmbarque(`qa452-motivo-reservado-${Date.now()}`)
    const { POST: mover } = await import('@/app/api/embarques/[id]/movimientos/route')
    const res = await mover(new NextRequest(`http://localhost/api/embarques/${e.id}/movimientos`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tipo: 'AJUSTE_AUTORIZADO', producto: 'PACA_AGUA', cantidad: 1, destino: 'VEHICULO', metadata: { effect: 'INCREASE', motivo: 'EDICION_CARGA_ABIERTO' }, authorization: 'EDICION_CARGA_ABIERTO' }),
    }), { params: Promise.resolve({ id: e.id }) })
    expect(res.status).toBe(400)
    expect(await testPrisma.embarqueMovimiento.count({ where: { embarqueId: e.id } })).toBe(1)
  })

  it.each(['edicion', 'correccion'] as const)('#452: aumentar una obligación asignada no compromete mercancía inexistente (%s)', async modo => {
    const e = await crearEmbarque(`qa452-aumentar-${modo}-${Date.now()}`)
    const p = await pedidoNuevo(5)
    expect((await asignar(e.id, { pedidoIds: [p] })).status).toBe(200)
    const antes = await testPrisma.pedido.findUniqueOrThrow({ where: { id: p }, include: { items: true, factura: true } })
    const { actualizarPedidoUseCase } = await import('@/modules/pedidos')
    const { AjustarPedidoCantidadUseCase } = await import('@/modules/pedidos/application/use-cases/AjustarPedidoCantidadUseCase')
    const actuar = modo === 'edicion'
      ? actualizarPedidoUseCase.execute({ pedidoId: p, usuarioId: adminId, usuarioRol: 'ADMIN', items: [{ producto: 'PACA_AGUA', cantidad: 6 }] })
      : new AjustarPedidoCantidadUseCase().execute({ pedidoId: p, producto: 'PACA_AGUA', cantidadNueva: 6, motivo: 'Corrección de captura', autorizadoPorId: adminId })
    await expect(actuar).rejects.toMatchObject({ code: 'DISPONIBILIDAD_INSUFICIENTE' })
    expect(await testPrisma.pedido.findUniqueOrThrow({ where: { id: p }, include: { items: true, factura: true } })).toEqual(antes)
  })

  it.each(['edicion', 'correccion'] as const)('#452: aumento y nueva asignación compiten por la misma unidad (%s)', async modo => {
    const e = await crearEmbarque(`qa452-carrera-${modo}-${Date.now()}`)
    const p = await pedidoNuevo(4)
    const q = await pedidoNuevo(1)
    expect((await asignar(e.id, { pedidoIds: [p] })).status).toBe(200)
    const { actualizarPedidoUseCase } = await import('@/modules/pedidos')
    const { AjustarPedidoCantidadUseCase } = await import('@/modules/pedidos/application/use-cases/AjustarPedidoCantidadUseCase')
    const aumentar = modo === 'edicion'
      ? actualizarPedidoUseCase.execute({ pedidoId: p, usuarioId: adminId, usuarioRol: 'ADMIN', items: [{ producto: 'PACA_AGUA', cantidad: 5 }] })
      : new AjustarPedidoCantidadUseCase().execute({ pedidoId: p, producto: 'PACA_AGUA', cantidadNueva: 5, motivo: 'Corrección de captura', autorizadoPorId: adminId })
    const [ed, as] = await Promise.allSettled([aumentar, asignar(e.id, { pedidoIds: [q] })])
    expect(as.status).toBe('fulfilled')
    if (as.status !== 'fulfilled') throw as.reason
    if (ed.status === 'fulfilled') expect(as.value.status).toBe(409)
    else { expect(ed.reason).toMatchObject({ code: 'DISPONIBILIDAD_INSUFICIENTE' }); expect(as.value.status).toBe(200) }
    const { calcularDisponibilidadFisicaPrisma } = await import('@/modules/embarques/domain/services/disponibilidad-fisica.service')
    expect((await calcularDisponibilidadFisicaPrisma(testPrisma, e.id)).disponible.PACA_AGUA).toBe(0)
  })

  it('#452: asignar y editar el mismo pedido libre no dejan una promesa inválida', async () => {
    const e = await crearEmbarque(`qa452-carrera-mismo-${Date.now()}`)
    const p = await pedidoNuevo(5)
    const { actualizarPedidoUseCase } = await import('@/modules/pedidos')
    const [ed, as] = await Promise.allSettled([
      actualizarPedidoUseCase.execute({ pedidoId: p, usuarioId: adminId, usuarioRol: 'ADMIN', items: [{ producto: 'PACA_AGUA', cantidad: 6 }] }),
      asignar(e.id, { pedidoIds: [p] }),
    ])
    expect(as.status).toBe('fulfilled')
    if (as.status !== 'fulfilled') throw as.reason
    if (ed.status === 'fulfilled') expect(as.value.status).toBe(409)
    else { expect(ed.reason).toMatchObject({ code: 'DISPONIBILIDAD_INSUFICIENTE' }); expect(as.value.status).toBe(200) }
    const { calcularDisponibilidadFisicaPrisma } = await import('@/modules/embarques/domain/services/disponibilidad-fisica.service')
    expect((await calcularDisponibilidadFisicaPrisma(testPrisma, e.id)).disponible.PACA_AGUA).toBeGreaterThanOrEqual(0)
  })

  it('#452: reducir un compromiso real libera stock y permite la siguiente asignación', async () => {
    const e = await crearEmbarque(`qa452-reduce-${Date.now()}`)
    const p = await pedidoNuevo(5)
    const q = await pedidoNuevo(1)
    expect((await asignar(e.id, { pedidoIds: [p] })).status).toBe(200)
    const { AjustarPedidoCantidadUseCase } = await import('@/modules/pedidos/application/use-cases/AjustarPedidoCantidadUseCase')
    await new AjustarPedidoCantidadUseCase().execute({ pedidoId: p, producto: 'PACA_AGUA', cantidadNueva: 4, motivo: 'Corrección de captura', autorizadoPorId: adminId })
    expect((await asignar(e.id, { pedidoIds: [q] })).status).toBe(200)
    const { calcularDisponibilidadFisicaPrisma } = await import('@/modules/embarques/domain/services/disponibilidad-fisica.service')
    expect((await calcularDisponibilidadFisicaPrisma(testPrisma, e.id)).disponible.PACA_AGUA).toBe(0)
  })

  it('#452: recarga dentro de la misma misión tras parcial, capacidad neta e idempotencia', async () => {
    const config = await testPrisma.config.findUnique({ where: { clave: 'MAX_UNIDADES_EMBARQUE' } })
    await testPrisma.config.upsert({ where: { clave: 'MAX_UNIDADES_EMBARQUE' }, update: { valor: '5' }, create: { clave: 'MAX_UNIDADES_EMBARQUE', valor: '5' } })
    try {
      const e = await crearEmbarque(`qa452-recarga-${Date.now()}`)
      expect(e.status).toBe(201)
      const p = await pedidoNuevo(5)
      expect((await asignar(e.id, { pedidoIds: [p] })).status).toBe(200)
      await testPrisma.embarque.update({ where: { id: e.id }, data: { estado: 'EN_RUTA' } })
      const { entregarPedidoUseCase } = await import('@/modules/pedidos')
      await entregarPedidoUseCase.execute({ pedidoId: p, itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 3 }], pagos: [], actorId: adminId })
      const { POST: recargar } = await import('@/app/api/embarques/[id]/recarga/route')
      const recarga = async (cantidad: number, offlineId: string, ownerId=adminId) => recargar(new NextRequest(`http://localhost/api/embarques/${e.id}/recarga`, {
        method: 'POST', headers: { 'Content-Type': 'application/json','X-Bambu-Owner-Id':ownerId }, body: JSON.stringify({ offlineId, mercanciaCargada: true, carga: [{ producto: 'PACA_AGUA', cantidad }] }),
      }), { params: Promise.resolve({ id: e.id }) })
      const referencia = `recarga-${Date.now()}`
      expect((await recarga(3,referencia,'sesion-distinta')).status).toBe(403)
      const primera = await recarga(3, referencia)
      expect(primera.status, JSON.stringify(await primera.clone().json())).toBe(201)
      const original = await primera.json()
      const repetida = await recarga(3, referencia)
      expect(repetida.status).toBe(200)
      expect(await repetida.json()).toMatchObject({ cargaId: original.cargaId, deduped: true })
      expect((await recarga(2, referencia)).status).toBe(409)
      expect((await recarga(1, `${referencia}-excede`)).status).toBe(409)
      expect(await testPrisma.embarqueCarga.count({ where: { embarqueId: e.id } })).toBe(2)
      expect((await testPrisma.embarqueProducto.findUniqueOrThrow({ where: { embarqueId_producto: { embarqueId: e.id, producto: 'PACA_AGUA' } } })).cargadas).toBe(8)
      const mov = await testPrisma.embarqueMovimiento.findMany({ where: { embarqueId: e.id, tipo: 'RECARGA' } })
      expect(mov).toHaveLength(1)
      expect(mov[0]).toMatchObject({ cantidad: 3, origen: 'ALMACEN', destino: 'VEHICULO', userId: adminId, cargaId: original.cargaId })
      const { calcularDisponibilidadFisicaPrisma } = await import('@/modules/embarques/domain/services/disponibilidad-fisica.service')
      expect((await calcularDisponibilidadFisicaPrisma(testPrisma, e.id)).custodia.PACA_AGUA).toBe(5)
      mockAuth.mockResolvedValue({ user: { id: adminId, role: 'ASISTENTE' }, expires: '2099-01-01T00:00:00.000Z' })
      expect((await recarga(1, `${referencia}-asistente`)).status).toBe(403)
      mockAuth.mockResolvedValue({ user: { id: adminId, role: 'ADMIN' }, expires: '2099-01-01T00:00:00.000Z' })
    } finally {
      if (config) await testPrisma.config.update({ where: { clave: config.clave }, data: { valor: config.valor } })
      else await testPrisma.config.delete({ where: { clave: 'MAX_UNIDADES_EMBARQUE' } })
    }
  })

  it('#452: no recarga una misión cuyo espejo de carga no coincide con la evidencia', async () => {
    const e = await crearEmbarque(`qa452-recarga-divergente-${Date.now()}`)
    expect(e.status).toBe(201)
    await testPrisma.embarqueProducto.update({ where: { embarqueId_producto: { embarqueId: e.id, producto: 'PACA_AGUA' } }, data: { cargadas: 4 } })
    const { POST: recargar } = await import('@/app/api/embarques/[id]/recarga/route')
    const res = await recargar(new NextRequest(`http://localhost/api/embarques/${e.id}/recarga`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ offlineId: `divergente-${Date.now()}`, mercanciaCargada: true, carga: [{ producto: 'PACA_AGUA', cantidad: 1 }] }),
    }), { params: Promise.resolve({ id: e.id }) })
    expect(res.status).toBe(409)
    expect(await testPrisma.embarqueCarga.count({ where: { embarqueId: e.id } })).toBe(1)
  })

  it('#452: dos recargas simultáneas no superan capacidad; referencia no se comparte entre misiones', async () => {
    const e = await crearEmbarque(`qa452-recarga-concurrente-${Date.now()}`)
    const otra = await crearEmbarque(`qa452-recarga-otra-${Date.now()}`)
    const { RegistrarRecargaEmbarqueUseCase } = await import('@/modules/embarques/application/use-cases/RegistrarRecargaEmbarqueUseCase')
    const { emptyStock } = await import('@/lib/embarque-capacidad')
    const ejecutar = (embarqueId: string, offlineId: string) => new RegistrarRecargaEmbarqueUseCase().execute({ embarqueId, offlineId, actorId: adminId, maxUnidades: 6, carga: { ...emptyStock(), PACA_AGUA: 1 } })
    const referencias = [`recarga-a-${Date.now()}`, `recarga-b-${Date.now()}`]
    const respuestas = await Promise.allSettled(referencias.map(ref => ejecutar(e.id, ref)))
    expect(respuestas.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(respuestas.find(r => r.status === 'rejected')).toMatchObject({ reason: { code: 'CAPACIDAD_INSUFICIENTE' } })
    expect(await testPrisma.embarqueCarga.count({ where: { embarqueId: e.id } })).toBe(2)
    const ref = referencias[respuestas.findIndex(r => r.status === 'fulfilled')]
    await expect(ejecutar(otra.id, ref)).rejects.toMatchObject({ code: 'REFERENCIA_DISTINTA' })
    await testPrisma.embarque.update({ where: { id: e.id }, data: { estado: 'CERRADO' } })
    await expect(ejecutar(e.id, ref + '-cerrado')).rejects.toMatchObject({ code: 'EMBARQUE_NO_ACTIVO' })
    await expect(ejecutar(e.id, ref)).resolves.toMatchObject({ deduped: true })
  })

  it('#452 R-CLAUDE: dos recargas de 3 en distintas misiones solo una valida las 4 disponibles', async () => {
    const a = await crearEmbarque(`qa452-stock-a-${Date.now()}`), b = await crearEmbarque(`qa452-stock-b-${Date.now()}`)
    const { RegistrarRecargaEmbarqueUseCase } = await import('@/modules/embarques/application/use-cases/RegistrarRecargaEmbarqueUseCase')
    const { StockValidator } = await import('@/modules/embarques/infrastructure/stock/StockValidator')
    const { emptyStock } = await import('@/lib/embarque-capacidad')
    const { getStockDisponible, setStockEstimadoHoy } = await import('@/lib/stock')
    const original = await testPrisma.config.findUnique({ where:{clave:'stock_estimado_hoy'} })
    const leer = StockValidator.prototype.getStockEstimado
    let lecturas=0, liberar!:()=>void
    const ambas = new Promise<void>(resolve=>{liberar=resolve})
    const pausa=vi.spyOn(StockValidator.prototype,'getStockEstimado').mockImplementation(async function(this:InstanceType<typeof StockValidator>,...args:Parameters<typeof leer>){
      const resultado=await leer.apply(this,args)
      if(++lecturas===2) liberar()
      await Promise.race([ambas,new Promise<void>(r=>setTimeout(r,800))])
      return resultado
    })
    try{
      await setStockEstimadoHoy(100000,10,0)
      const stockAlto=(await getStockDisponible()).stock.PACA_AGUA
      await setStockEstimadoHoy(100000-stockAlto+4,10,0)
      expect((await getStockDisponible()).stock.PACA_AGUA).toBe(4)
      const ejecutar=(id:string)=>new RegistrarRecargaEmbarqueUseCase().execute({embarqueId:id,offlineId:`qa452-bodega-${id}`,actorId:adminId,maxUnidades:20,carga:{...emptyStock(),PACA_AGUA:3}})
      const r=await Promise.allSettled([ejecutar(a.id),ejecutar(b.id)])
      expect(r.filter(x=>x.status==='fulfilled')).toHaveLength(1)
      expect(r.find(x=>x.status==='rejected')).toMatchObject({reason:{code:'STOCK_INSUFICIENTE'}})
      expect((await getStockDisponible()).stock.PACA_AGUA).toBe(1)
      expect(await testPrisma.embarqueMovimiento.count({where:{embarqueId:{in:[a.id,b.id]},tipo:'RECARGA'}})).toBe(1)
    }finally{
      liberar();pausa.mockRestore()
      if(original)await testPrisma.config.update({where:{clave:original.clave},data:{valor:original.valor}})
      else await testPrisma.config.deleteMany({where:{clave:'stock_estimado_hoy'}})
    }
  })

  it.each(['ALTA', 'EDICION'])('#452 R-CLAUDE: recarga y %s comparten la misma bodega, sin doble reserva', async operacion => {
    const a = await crearEmbarque(`qa452-compartida-a-${Date.now()}`)
    const b = await crearEmbarque(`qa452-compartida-b-${Date.now()}`)
    const { RegistrarRecargaEmbarqueUseCase } = await import('@/modules/embarques/application/use-cases/RegistrarRecargaEmbarqueUseCase')
    const { emptyStock } = await import('@/lib/embarque-capacidad')
    const { getStockDisponible, setStockEstimadoHoy } = await import('@/lib/stock')
    const original = await testPrisma.config.findUnique({ where:{clave:'stock_estimado_hoy'} })
    try {
      await setStockEstimadoHoy(100000,100000,0)
      const alto=(await getStockDisponible()).stock
      await setStockEstimadoHoy(100000-alto.PACA_AGUA+4,100000-alto.PACA_HIELO+4,0)
      expect((await getStockDisponible()).stock).toMatchObject({PACA_AGUA:4,PACA_HIELO:4})
      const ejecutar=()=>new RegistrarRecargaEmbarqueUseCase().execute({embarqueId:a.id,offlineId:`qa452-compartida-${a.id}`,actorId:adminId,maxUnidades:20,carga:{...emptyStock(),PACA_AGUA:3,PACA_HIELO:3}})
      const r = await Promise.allSettled([ejecutar(),operacion==='ALTA' ? crearEmbarque(`qa452-alta-${Date.now()}`,3) : asignar(b.id,{carga:[{producto:'PACA_AGUA',cargadas:8},{producto:'PACA_HIELO',cargadas:3}]})])
      const recargaOk=r[0].status==='fulfilled'
      const operacionOk=r[1].status==='fulfilled' && [200,201].includes(r[1].value.status)
      expect(Number(recargaOk)+Number(operacionOk)).toBe(1)
      expect((await getStockDisponible()).stock.PACA_AGUA).toBe(1)
      if(recargaOk) {
        await expect(ejecutar()).resolves.toMatchObject({deduped:true})
        expect((await getStockDisponible()).stock).toMatchObject({PACA_AGUA:1,PACA_HIELO:1})
      } else {
        expect(await testPrisma.embarqueCarga.count({where:{offlineId:`qa452-compartida-${a.id}`}})).toBe(0)
      }
    } finally {
      if(original)await testPrisma.config.update({where:{clave:original.clave},data:{valor:original.valor}})
      else await testPrisma.config.deleteMany({where:{clave:'stock_estimado_hoy'}})
    }
  })

  it('#452 stock canónico: venta directa y recarga hoy de misión de ayer se descuentan una sola vez', async () => {
    const e=await crearEmbarque(`qa452-canonic-${Date.now()}`)
    const ayer=new Date(Date.now()-86_400_000)
    await testPrisma.embarque.update({where:{id:e.id},data:{fecha:ayer,estado:'EN_RUTA',horaSalida:ayer}})
    await testPrisma.embarqueCarga.updateMany({where:{embarqueId:e.id},data:{createdAt:ayer}})
    await testPrisma.embarqueMovimiento.updateMany({where:{embarqueId:e.id},data:{createdAt:ayer}})
    const { getStockDisponible, setStockEstimadoHoy }=await import('@/lib/stock')
    const { movimientoFabrica }=await import('@/lib/salidas-fabrica')
    const { startOfDayBogota }=await import('@/lib/dates')
    const { RegistrarRecargaEmbarqueUseCase }=await import('@/modules/embarques/application/use-cases/RegistrarRecargaEmbarqueUseCase')
    const { emptyStock }=await import('@/lib/embarque-capacidad')
    const original=await testPrisma.config.findUnique({where:{clave:'stock_estimado_hoy'}})
    const rango={desde:startOfDayBogota(),hasta:new Date(Date.now()+60_000)}
    try{
      await setStockEstimadoHoy(100000,10,0)
      const alto=(await getStockDisponible()).stock.PACA_AGUA
      await setStockEstimadoHoy(100000-alto+8,10,0)
      expect((await getStockDisponible()).stock.PACA_AGUA).toBe(8)
      const previo=await movimientoFabrica(testPrisma,rango)
      const p=await pedidoNuevo(4)
      await testPrisma.pedido.update({where:{id:p},data:{estado:'ENTREGADO',estadoEntrega:'ENTREGADO',entregadoAt:new Date(),cPacaAguaEnt:4}})
      await testPrisma.pedidoItem.updateMany({where:{pedidoId:p},data:{cantEntrega:4}})
      expect((await movimientoFabrica(testPrisma,rango)).salidas.PACA_AGUA-previo.salidas.PACA_AGUA).toBe(4)
      const trasVenta=(await getStockDisponible()).stock.PACA_AGUA
      const ejecutar=(offlineId:string)=>new RegistrarRecargaEmbarqueUseCase().execute({embarqueId:e.id,offlineId,actorId:adminId,maxUnidades:20,carga:{...emptyStock(),PACA_AGUA:3}})
      await ejecutar(`qa452-ayer-1-${e.id}`)
      expect((await movimientoFabrica(testPrisma,rango)).salidas.PACA_AGUA-previo.salidas.PACA_AGUA).toBe(7)
      const trasRecarga=(await getStockDisponible()).stock.PACA_AGUA
      const segunda=await ejecutar(`qa452-ayer-2-${e.id}`).then(()=>true,()=>false)
      expect({trasVenta,trasRecarga,segunda}).toEqual({trasVenta:4,trasRecarga:1,segunda:false})
    }finally{
      if(original)await testPrisma.config.update({where:{clave:original.clave},data:{valor:original.valor}})
      else await testPrisma.config.deleteMany({where:{clave:'stock_estimado_hoy'}})
    }
  })

  it('#452: última recarga consume el estimado y un vector cero no reactiva el tope sin estimación', async () => {
    const e=await crearEmbarque(`qa452-cero-stock-${Date.now()}`)
    const { getStockDisponible,setStockEstimadoHoy }=await import('@/lib/stock')
    const { RegistrarRecargaEmbarqueUseCase }=await import('@/modules/embarques/application/use-cases/RegistrarRecargaEmbarqueUseCase')
    const { emptyStock }=await import('@/lib/embarque-capacidad')
    const original=await testPrisma.config.findUnique({where:{clave:'stock_estimado_hoy'}})
    try {
      await setStockEstimadoHoy(100000,100000,0)
      const alto=(await getStockDisponible()).stock
      await setStockEstimadoHoy(100000-alto.PACA_AGUA+4,100000-alto.PACA_HIELO,0)
      expect(await getStockDisponible()).toMatchObject({tieneEstimado:true,stock:{PACA_AGUA:4,PACA_HIELO:0}})
      const ejecutar=(offlineId:string,n:number)=>new RegistrarRecargaEmbarqueUseCase().execute({embarqueId:e.id,offlineId,actorId:adminId,maxUnidades:20,carga:{...emptyStock(),PACA_AGUA:n}})
      const key=`qa452-ultimo-${e.id}`
      await ejecutar(key,4)
      expect(await getStockDisponible()).toMatchObject({tieneEstimado:true,stock:{PACA_AGUA:0,PACA_HIELO:0}})
      await expect(ejecutar(key,4)).resolves.toMatchObject({deduped:true})
      await expect(ejecutar(key+'-nuevo',1)).rejects.toMatchObject({code:'STOCK_INSUFICIENTE'})
      expect((await getStockDisponible()).stock.PACA_AGUA).toBe(0)
    }finally{
      if(original)await testPrisma.config.update({where:{clave:original.clave},data:{valor:original.valor}})
      else await testPrisma.config.deleteMany({where:{clave:'stock_estimado_hoy'}})
    }
  })

  it('#452 R-CLAUDE: sin estimación, edición y recarga no reinician el tope histórico de 30', async () => {
    const { getStockDisponible,clearStockEstimadoHoy,setStockEstimadoHoy }=await import('@/lib/stock')
    const { RegistrarRecargaEmbarqueUseCase }=await import('@/modules/embarques/application/use-cases/RegistrarRecargaEmbarqueUseCase')
    const { emptyStock }=await import('@/lib/embarque-capacidad')
    const config=await testPrisma.config.findMany({where:{clave:{in:['stock_estimado_hoy','MAX_UNIDADES_EMBARQUE']}}})
    try {
      await clearStockEstimadoHoy()
      await testPrisma.config.upsert({where:{clave:'MAX_UNIDADES_EMBARQUE'},create:{clave:'MAX_UNIDADES_EMBARQUE',valor:'100'},update:{valor:'100'}})
      expect((await getStockDisponible()).tieneEstimado).toBe(false)
      const e=await crearEmbarque(`qa452-sin-estimado-${Date.now()}`,30)
      expect(e.status).toBe(201)
      await testPrisma.trabajador.updateMany({where:{embarques:{some:{id:e.id}}},data:{capacidadKg:1200}})
      const editar=(agua:number,hielo=0)=>asignar(e.id,{carga:[{producto:'PACA_AGUA',cargadas:agua},...(hielo?[{producto:'PACA_HIELO',cargadas:hielo}]:[])]})
      const a60=await editar(60)
      expect(a60.status,JSON.stringify(a60.body)).toBeGreaterThanOrEqual(400)
      expect((await editar(90)).status).toBeGreaterThanOrEqual(400)
      expect((await editar(20,11)).status).toBeGreaterThanOrEqual(400)
      expect((await editar(20,10)).status).toBe(200)
      expect((await editar(20)).status).toBe(200)
      const recarga=(key:string,n:number)=>new RegistrarRecargaEmbarqueUseCase().execute({embarqueId:e.id,offlineId:key,actorId:adminId,maxUnidades:100,carga:{...emptyStock(),PACA_AGUA:n}})
      const key=`qa452-sin-estimado-recarga-${e.id}`
      await recarga(key,10)
      await expect(recarga(key,10)).resolves.toMatchObject({deduped:true})
      await expect(recarga(key+'-nueva',1)).rejects.toMatchObject({code:'STOCK_INSUFICIENTE'})
      await setStockEstimadoHoy(100000,100000,0)
      const alto=(await getStockDisponible()).stock
      await setStockEstimadoHoy(100000-alto.PACA_AGUA+4,100000-alto.PACA_HIELO+4,0)
      expect((await getStockDisponible()).stock.PACA_AGUA).toBe(4)
      await recarga(key+'-estimada',3)
      expect((await getStockDisponible()).stock.PACA_AGUA).toBe(1)
      expect((await testPrisma.embarqueProducto.findUniqueOrThrow({where:{embarqueId_producto:{embarqueId:e.id,producto:'PACA_AGUA'}}})).cargadas).toBe(33)
    }finally{
      await testPrisma.config.deleteMany({where:{clave:{in:['stock_estimado_hoy','MAX_UNIDADES_EMBARQUE']}}})
      for(const c of config)await testPrisma.config.create({data:c})
    }
  })

  async function cerrarMisionVacia(id: string, pedidos: { pedidoId: string; entregado: "NO_ENTREGADO"; nuevoEmbarqueId: string; pagos: [] }[] = []) {
    return ejecutarCierre({ id, pedidos, productosRetorno: [{ producto: 'PACA_AGUA', devueltas: 5, cambios: 0, rotas: 0 }], dineroEntregado: 0 })
  }

  async function ejecutarCierre(input: import('@/modules/embarques/application/dto').CerrarEmbarqueInput) {
    const { CerrarEmbarqueUseCase } = await import('@/modules/embarques/application/use-cases/CerrarEmbarqueUseCase')
    const { PrismaEmbarqueRepository } = await import('@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository')
    const { PrismaGastoEmbarqueRepository } = await import('@/modules/embarques/infrastructure/repositories/PrismaGastoEmbarqueRepository')
    const { PrismaEmbarqueProductoRepository } = await import('@/modules/embarques/infrastructure/repositories/PrismaEmbarqueProductoRepository')
    const { PrismaTransactionManager } = await import('@/modules/embarques/infrastructure/transactions/PrismaTransactionManager')
    return new CerrarEmbarqueUseCase(new PrismaEmbarqueRepository(), new PrismaGastoEmbarqueRepository(),
      new PrismaEmbarqueProductoRepository(), new PrismaTransactionManager(), adminId, 'ADMIN')
      .execute(input)
  }

  it('#452: un cierre no puede dejar un pedido asignado EN_RUTA tras conciliar la misión', async () => {
    const e = await crearEmbarque(`qa452-cierre-asignacion-${Date.now()}`)
    expect(e.status).toBe(201)
    const p = await pedidoNuevo(1)
    await testPrisma.embarque.update({ where: { id: e.id }, data: { estado: 'EN_RUTA' } })
    const { SalidasMisionService } = await import('@/modules/embarques/domain/services/salidas-mision.service')
    const original = SalidasMisionService.prototype.entregadasLegadas
    let entrar!: () => void, continuar!: () => void
    const paso = new Promise<void>(resolve => { entrar = resolve })
    const seguir = new Promise<void>(resolve => { continuar = resolve })
    // Se pausa únicamente el primer cálculo del cierre DESPUÉS de haber
    // leído y validado su cobertura. Todas las lecturas y escrituras son reales.
    const pausa = vi.spyOn(SalidasMisionService.prototype, 'entregadasLegadas').mockImplementationOnce(async function (this: InstanceType<typeof SalidasMisionService>, ...args: Parameters<typeof original>) {
      entrar()
      await seguir
      return original.apply(this, args)
    })
    const cierre = cerrarMisionVacia(e.id)
    try {
      await Promise.race([paso, cierre.then(() => { throw new Error('El cierre no alcanzó el punto de concurrencia') })])
      const asignacion = asignar(e.id, { pedidoIds: [p] })
      // Permite que la asignación alcance el candado; con la corrección
      // permanece en espera hasta que termine la transacción real.
      await Promise.race([asignacion, new Promise<void>(resolve => setTimeout(resolve, 1000))])
      continuar()
      const [cerrado, respuesta] = await Promise.all([cierre, asignacion])
      expect(cerrado.estado).toBe('CERRADO')
      expect(respuesta.status).toBe(409)
      expect(await embarqueDe(p)).toBeNull()
    } finally {
      continuar()
      await cierre.catch(() => undefined)
      pausa.mockRestore()
    }
  })

  it('#452: una recarga en espera detrás de la conciliación no modifica inventario ni misión cerrada', async () => {
    const e = await crearEmbarque(`qa452-cierre-recarga-${Date.now()}`)
    expect(e.status).toBe(201)
    await testPrisma.embarque.update({ where: { id: e.id }, data: { estado: 'EN_RUTA' } })
    const { SalidasMisionService } = await import('@/modules/embarques/domain/services/salidas-mision.service')
    const { RegistrarRecargaEmbarqueUseCase } = await import('@/modules/embarques/application/use-cases/RegistrarRecargaEmbarqueUseCase')
    const { emptyStock } = await import('@/lib/embarque-capacidad')
    const original = SalidasMisionService.prototype.entregadasLegadas
    let entrar!: () => void, continuar!: () => void
    const paso = new Promise<void>(resolve => { entrar = resolve })
    const seguir = new Promise<void>(resolve => { continuar = resolve })
    const pausa = vi.spyOn(SalidasMisionService.prototype, 'entregadasLegadas').mockImplementationOnce(async function (this: InstanceType<typeof SalidasMisionService>, ...args: Parameters<typeof original>) {
      entrar()
      await seguir
      return original.apply(this, args)
    })
    const cierre = cerrarMisionVacia(e.id)
    try {
      await Promise.race([paso, cierre.then(() => { throw new Error('No alcanzó el punto de concurrencia') })])
      const recarga = new RegistrarRecargaEmbarqueUseCase().execute({ embarqueId: e.id, offlineId: `cierre-recarga-${Date.now()}`, actorId: adminId, maxUnidades: 6, carga: { ...emptyStock(), PACA_AGUA: 1 } })
      const resultado = recarga.then(() => ({ ok: true }), error => ({ ok: false, code: error.code }))
      await Promise.race([resultado, new Promise<void>(resolve => setTimeout(resolve, 1000))])
      continuar()
      expect((await cierre).estado).toBe('CERRADO')
      expect(await resultado).toEqual({ ok: false, code: 'EMBARQUE_NO_ACTIVO' })
      expect(await testPrisma.embarqueCarga.count({ where: { embarqueId: e.id } })).toBe(1)
      expect(await testPrisma.embarqueMovimiento.count({ where: { embarqueId: e.id, tipo: 'RECARGA' } })).toBe(0)
    } finally {
      continuar()
      await cierre.catch(() => undefined)
      pausa.mockRestore()
    }
  })

  it('#452: si entra un nuevo pedido antes del candado físico, el cierre exige actualizar su cobertura', async () => {
    const e = await crearEmbarque(`qa452-cierre-cobertura-${Date.now()}`)
    const p = await pedidoNuevo(1)
    await testPrisma.embarque.update({ where: { id: e.id }, data: { estado: 'EN_RUTA' } })
    const { SalidasMisionService } = await import('@/modules/embarques/domain/services/salidas-mision.service')
    const original = SalidasMisionService.prototype.bloquearPedidos
    let entrar!: () => void, continuar!: () => void
    const paso = new Promise<void>(resolve => { entrar = resolve })
    const seguir = new Promise<void>(resolve => { continuar = resolve })
    const pausa = vi.spyOn(SalidasMisionService.prototype, 'bloquearPedidos').mockImplementationOnce(async function (this: InstanceType<typeof SalidasMisionService>, ...args: Parameters<typeof original>) {
      const ids = await original.apply(this, args)
      entrar()
      await seguir
      return ids
    })
    const cierre = cerrarMisionVacia(e.id)
    try {
      await Promise.race([paso, cierre.then(() => { throw new Error('No alcanzó el punto de concurrencia') })])
      expect((await asignar(e.id, { pedidoIds: [p] })).status).toBe(200)
      continuar()
      await expect(cierre).rejects.toThrow(/^EMBARQUE_CAMBIO_DURANTE_CIERRE/)
      expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id: e.id } })).estado).toBe('EN_RUTA')
      expect(await embarqueDe(p)).toBe(e.id)
    } finally {
      continuar()
      await cierre.catch(() => undefined)
      pausa.mockRestore()
    }
  })

  it.each([4, 5])('#452: reasignar desde cierre no promete más mercancía de la misión destino (%s comprometidas)', async ocupadas => {
    const origen = await crearEmbarque(`qa452-traspaso-origen-${Date.now()}`)
    const destino = await crearEmbarque(`qa452-traspaso-destino-${Date.now()}`)
    const p = await pedidoNuevo(1), q = await pedidoNuevo(ocupadas)
    expect((await asignar(origen.id, { pedidoIds: [p] })).status).toBe(200)
    expect((await asignar(destino.id, { pedidoIds: [q] })).status).toBe(200)
    await testPrisma.embarque.updateMany({ where: { id: { in: [origen.id, destino.id] } }, data: { estado: 'EN_RUTA' } })
    const cerrar = cerrarMisionVacia(origen.id, [{ pedidoId: p, entregado: 'NO_ENTREGADO', nuevoEmbarqueId: destino.id, pagos: [] }])
    if (ocupadas === 5) {
      await expect(cerrar).rejects.toMatchObject({ code: 'DISPONIBILIDAD_INSUFICIENTE' })
      expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id: origen.id } })).estado).toBe('EN_RUTA')
      expect(await embarqueDe(p)).toBe(origen.id)
    } else {
      expect((await cerrar).estado).toBe('CERRADO')
      expect(await embarqueDe(p)).toBe(destino.id)
    }
  })

  it('#452: no reasigna al mismo embarque que se está cerrando', async () => {
    const origen = await crearEmbarque(`qa452-traspaso-mismo-${Date.now()}`)
    const p = await pedidoNuevo(1)
    expect((await asignar(origen.id, { pedidoIds: [p] })).status).toBe(200)
    await testPrisma.embarque.update({ where: { id: origen.id }, data: { estado: 'EN_RUTA' } })
    await expect(cerrarMisionVacia(origen.id, [{ pedidoId: p, entregado: 'NO_ENTREGADO', nuevoEmbarqueId: origen.id, pagos: [] }]))
      .rejects.toThrow(/^EMBARQUE_DESTINO_NO_DISPONIBLE/)
    expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id: origen.id } })).estado).toBe('EN_RUTA')
  })

  it('#452: dos asignaciones simultáneas de 1 no prometen dos pacas si queda solo una', async () => {
    const e = await crearEmbarque(`qa452-concurrencia-${Date.now()}`)
    const inicial = await pedidoNuevo(4)
    const a = await pedidoNuevo(1)
    const b = await pedidoNuevo(1)
    expect((await asignar(e.id, { pedidoIds: [inicial] })).status).toBe(200)
    const respuestas = await Promise.all([asignar(e.id, { pedidoIds: [a] }), asignar(e.id, { pedidoIds: [b] })])
    expect(respuestas.map(r => r.status).sort()).toEqual([200, 409])
    expect(await testPrisma.pedido.count({ where: { embarqueId: e.id } })).toBe(2)
  })

  it.each(['CANCELADO', 'ANULADO', 'ENTREGADO'] as const)('#452: la asignación vieja no reactiva un pedido %s', async estado => {
    const e = await crearEmbarque(`qa452-estado-${estado}-${Date.now()}`)
    const invalido = await pedidoNuevo(1)
    const valido = await pedidoNuevo(1)
    // Fixture terminal coherente con chk_pedido_estadopago_proyectado (no se deshabilita).
    await testPrisma.pedido.update({ where: { id: invalido }, data: { estado, estadoEntrega: estado, ...(estado === 'ENTREGADO' ? {} : { estadoPago: 'ANULADO' as const }) } })
    const antes = await testPrisma.pedido.findUniqueOrThrow({ where: { id: invalido } })
    const res = await asignar(e.id, { pedidoIds: [invalido, valido] })
    expect(res.status).toBe(409)
    expect(await testPrisma.pedido.findUniqueOrThrow({ where: { id: invalido } })).toEqual(antes)
    expect(await embarqueDe(valido)).toBeNull()
  })

  it('#452: NO_ENTREGADO libre vuelve a ruta pero reintentar uno ya asignado no cambia el pedido', async () => {
    const e = await crearEmbarque(`qa452-reprogramar-no-entregado-${Date.now()}`)
    const p = await pedidoNuevo(2)
    await testPrisma.pedido.update({where:{id:p},data:{estado:'NO_ENTREGADO',estadoEntrega:'NO_ENTREGADO'}})
    expect((await asignar(e.id,{pedidoIds:[p]})).status).toBe(200)
    const antes = await testPrisma.pedido.findUniqueOrThrow({where:{id:p}})
    expect(antes.estadoEntrega).toBe('EN_RUTA')
    expect((await asignar(e.id,{pedidoIds:[p]})).status).toBe(200)
    expect(await testPrisma.pedido.findUniqueOrThrow({where:{id:p}})).toEqual(antes)
  })

  it('#1392: 18 agua, cero hielo; 4+4+10 sin dividir pedidos, y replay no recupera la reserva liberada', async () => {
    const e = await crearEmbarque(randomUUID(), 18)
    expect(e.status).toBe(201)
    const a = await pedidoNuevo(6), b = await pedidoNuevo(4), c = await pedidoNuevo(18, 'PACA_AGUA', 0, 2)
    const ids = [a,b,c]
    const antes = await testPrisma.pedido.findMany({ where: { id: { in: ids } }, include: { items: true } })
    const lineas = (id: string, agua: number) => antes.find(p => p.id===id)!.items.map(i => ({
      itemId: i.id, cantidad: i.producto==='PACA_AGUA' ? agua : 0, regalo: 0,
    }))
    const body = { pedidoIds: ids, reservaOperacionId: randomUUID(), reservasParciales: [
      { pedidoId: a, items: lineas(a, 4) }, { pedidoId: c, items: lineas(c, 10) },
    ] }
    // RED: la asignación completa falla por producto/cantidad, no por pertenencia.
    expect((await asignar(e.id, { pedidoIds: ids })).status).toBe(409)
    expect((await asignar(e.id, body)).status).toBe(200)
    const fisico = await calcularDisponibilidadFisicaPrisma(testPrisma, e.id)
    expect(fisico.comprometido).toMatchObject({ PACA_AGUA:18, PACA_HIELO:0 })
    expect(fisico.disponible).toMatchObject({ PACA_AGUA:0, PACA_HIELO:0 })
    const asignados = await testPrisma.pedido.findMany({ where:{id:{in:ids}}, include:{ items:true } })
    for(const previo of antes) {
      const actual=asignados.find(p=>p.id===previo.id)!
      expect(actual.items).toEqual(previo.items)
      expect(actual.total).toEqual(previo.total)
      expect(actual.totalPagado).toEqual(previo.totalPagado)
      expect(actual.embarqueId).toBe(e.id)
    }
    expect((await asignar(e.id, body)).status).toBe(200)
    expect((await asignar(e.id, { ...body, reservasParciales: [{ pedidoId:a, items:lineas(a, 3) },body.reservasParciales[1]] })).status).toBe(409)
    const quitado = await quitarPedido(new NextRequest('http://localhost/api/embarques/'+e.id+'/pedidos/'+c,{method:'DELETE'}), {params:Promise.resolve({id:e.id,pedidoId:c})})
    expect(quitado.status).toBe(200)
    const liberado = await testPrisma.pedido.findUniqueOrThrow({where:{id:c}})
    expect(liberado.embarqueId).toBeNull()
    expect(liberado.reservaParcialEmbarque).toBeNull()
    expect((await asignar(e.id, body)).status).toBe(200)
    expect(await embarqueDe(c)).toBeNull()
    expect((await calcularDisponibilidadFisicaPrisma(testPrisma,e.id)).disponible.PACA_AGUA).toBe(10)
  })

  it('#1392: simultáneos compiten por la misma mercancía, no permiten reserva de hielo inexistente', async () => {
    const e=await crearEmbarque(randomUUID(), 10)
    expect(e.status).toBe(201)
    const a=await pedidoNuevo(18,'PACA_AGUA',0,2), b=await pedidoNuevo(18,'PACA_AGUA',0,2)
    const crear = async (id:string,hielo:number) => {
      const p=await testPrisma.pedido.findUniqueOrThrow({where:{id},include:{items:true}})
      return {pedidoIds:[id],reservaOperacionId:randomUUID(),reservasParciales:[{pedidoId:id,items:p.items.map(i=>({
        itemId:i.id,cantidad:i.producto==='PACA_AGUA'?10:hielo,regalo:0,
      }))}]}
    }
    expect((await asignar(e.id,await crear(a,1))).status).toBe(409)
    expect(await embarqueDe(a)).toBeNull()
    const [x,y]=await Promise.all([crear(a,0),crear(b,0)])
    const res=await Promise.all([asignar(e.id,x),asignar(e.id,y)])
    expect(res.map(r=>r.status).sort()).toEqual([200,409])
    expect(await testPrisma.pedido.count({where:{embarqueId:e.id}})).toBe(1)
  })

  it('#1392: conciliar 10/18 agua y 0/2 hielo conserva pedido, pago y remanente para un segundo viaje', async () => {
    const e=await crearEmbarque(randomUUID(),10)
    expect(e.status).toBe(201)
    const id=await pedidoNuevo(18,'PACA_AGUA',0,2)
    const p=await testPrisma.pedido.findUniqueOrThrow({where:{id},include:{items:true,factura:true}})
    const payload={pedidoIds:[id],reservaOperacionId:randomUUID(),reservasParciales:[{pedidoId:id,items:p.items.map(i=>({
      itemId:i.id,cantidad:i.producto==='PACA_AGUA'?10:0,regalo:0,
    }))}]}
    expect((await asignar(e.id,payload)).status).toBe(200)
    const despacho=await enviar(new NextRequest('http://localhost/api/embarques/'+e.id+'/enviar',{method:'POST',body:JSON.stringify({offlineId:randomUUID()})}),{params:Promise.resolve({id:e.id})})
    expect(despacho.status).toBe(200)
    const { entregarPedidoUseCase } = await import('@/modules/pedidos')
    await expect(entregarPedidoUseCase.execute({pedidoId:id,itemsEntregados:[{producto:'PACA_HIELO',cantidad:1}],pagos:[],actorId:adminId})).rejects.toThrow('RESERVA_EXCEDIDA')
    const entrega=(agua:number,hielo=0)=>({cPacaAguaEnt:agua,cPacaHieloEnt:hielo,cBotellonFabEnt:0,cBotellonDomEnt:0,cBolsaAguaEnt:0,cBolsaHieloEnt:0})
    const retorno=[{producto:'PACA_AGUA',devueltas:0,cambios:0,rotas:0}]
    const monto=Number(p.items.find(i=>i.producto==='PACA_AGUA')!.precio)*10
    const cierre=(agua:number,hielo=0)=>({id:e.id,pedidos:[{pedidoId:id,entregado:'PARCIAL' as const,productosEntregados:entrega(agua,hielo),pagos:[{metodo:'EFECTIVO',monto}]}],productosRetorno:retorno,dineroEntregado:monto})
    await expect(ejecutarCierre(cierre(11))).rejects.toThrow('RESERVA_EXCEDIDA')
    await expect(ejecutarCierre(cierre(10,1))).rejects.toThrow('RESERVA_EXCEDIDA')
    expect(await testPrisma.pago.count({where:{pedidoId:id}})).toBe(0)
    const r=await ejecutarCierre({...cierre(10),offlineId:randomUUID()})
    expect(r.comisionDetalle?.entregasAgua).toBe(10)
    const actual=await testPrisma.pedido.findUniqueOrThrow({where:{id},include:{items:true,factura:true}})
    expect(actual.embarqueId).toBeNull()
    expect(actual.reservaParcialEmbarque).toBeNull()
    expect(actual.estadoEntrega).toBe('PENDIENTE')
    expect(actual.items.map(i=>[i.producto,i.cantPedido,i.cantEntrega]).sort()).toEqual([['PACA_AGUA',18,10],['PACA_HIELO',2,0]])
    expect(actual.total).toEqual(p.total)
    expect(Number(actual.totalPagado)).toBe(monto)
    expect(actual.factura?.id).toBe(p.factura?.id)
    expect(await testPrisma.pago.count({where:{pedidoId:id}})).toBe(1)
    const e2=await crearEmbarque(randomUUID(),8)
    expect(e2.status).toBe(201)
    const segundo={pedidoIds:[id],reservaOperacionId:randomUUID(),reservasParciales:[{pedidoId:id,items:actual.items.map(i=>({
      itemId:i.id,cantidad:i.producto==='PACA_AGUA'?8:0,regalo:0,
    }))}]}
    expect((await asignar(e2.id,segundo)).status).toBe(200)
    const d=await calcularDisponibilidadFisicaPrisma(testPrisma,e2.id)
    expect(d.comprometido).toMatchObject({PACA_AGUA:8,PACA_HIELO:0})
    expect(d.disponible).toMatchObject({PACA_AGUA:0,PACA_HIELO:0})
  })

  it.each(['COMPLETO','PARCIAL','QUITADO'] as const)('#1392 acredita cada viaje sin reserva posterior: %s', async (modo) => {
    const a = await crearEmbarque(randomUUID(), 10)
    expect(a.status).toBe(201)
    const trabajador = (await testPrisma.embarque.findUniqueOrThrow({where:{id:a.id}})).trabajadorId
    const id = await pedidoNuevo(18, 'PACA_AGUA', 0, 2)
    const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id }, include: { items: true } })
    const reserva = { pedidoIds: [id], reservaOperacionId: randomUUID(), reservasParciales: [{ pedidoId: id, items: p.items.map(i => ({ itemId: i.id, cantidad: i.producto === 'PACA_AGUA' ? 10 : 0, regalo: 0 })) }] }
    expect((await asignar(a.id, reserva)).status).toBe(200)
    async function despachar(embarqueId: string) {
      expect((await enviar(new NextRequest('http://localhost/api/embarques/'+embarqueId+'/enviar', { method:'POST', body:JSON.stringify({offlineId:randomUUID()}) }), { params:Promise.resolve({id:embarqueId}) })).status).toBe(200)
    }
    const entrega = (agua: number, hielo: number) => ({ cPacaAguaEnt: agua, cPacaHieloEnt: hielo, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 })
    const precioAgua = Number(p.items.find(i => i.producto === 'PACA_AGUA')!.precio)
    const precioHielo = Number(p.items.find(i => i.producto === 'PACA_HIELO')!.precio)
    const retorno = (producto: string, devueltas=0) => ({ producto, devueltas, cambios: 0, rotas: 0 })
    if(modo==='QUITADO') {
      const quitar=await quitarPedido(new NextRequest('http://localhost/api/embarques/'+a.id+'/pedidos/'+id,{method:'DELETE'}),{params:Promise.resolve({id:a.id,pedidoId:id})})
      expect(quitar.status).toBe(200)
    } else {
      await despachar(a.id)
      const ca = await ejecutarCierre({ id: a.id, pedidos: [{ pedidoId: id, entregado:'PARCIAL', productosEntregados:entrega(10,0), pagos: [{metodo:'EFECTIVO',monto:10*precioAgua}] }], productosRetorno:[retorno('PACA_AGUA')],dineroEntregado:10*precioAgua,offlineId:randomUUID() })
      expect(ca.comisionDetalle?.entregasAgua).toBe(10)
      expect(ca.comisionDetalle?.entregasHielo).toBe(0)
    }
    const previo=modo==='QUITADO'?0:10
    const cargada=18-previo, entregada=modo==='PARCIAL'?5:cargada, hielo=modo==='PARCIAL'?0:2
    const b = await crearEmbarque(randomUUID(),cargada,trabajador,2)
    expect(b.status).toBe(201)
    expect((await asignar(b.id,{pedidoIds:[id]})).status).toBe(200)
    expect((await testPrisma.pedido.findUniqueOrThrow({where:{id}})).reservaParcialEmbarque).toBeNull()
    await despachar(b.id)
    const monto = entregada*precioAgua+hielo*precioHielo
    const cb = await ejecutarCierre({id:b.id,pedidos:[{pedidoId:id,entregado:modo==='PARCIAL'?'PARCIAL':'COMPLETO',productosEntregados:entrega(entregada,hielo),pagos:[{metodo:'EFECTIVO',monto}]}],productosRetorno:[retorno('PACA_AGUA',cargada-entregada),retorno('PACA_HIELO',2-hielo)],dineroEntregado:monto,offlineId:randomUUID()})
    expect(cb.comisionDetalle?.entregasAgua).toBe(entregada)
    expect(cb.comisionDetalle?.entregasHielo).toBe(hielo)
    const {comisionDeEmbarque,calcularComisionRepartidor}=await import('@/lib/comision-repartidor')
    expect(await comisionDeEmbarque(testPrisma,a.id)).toMatchObject({entregasAgua:previo,entregasHielo:0})
    expect(await comisionDeEmbarque(testPrisma,b.id)).toMatchObject({entregasAgua:entregada,entregasHielo:hielo,revisiones:[]})
    const t=await calcularComisionRepartidor(testPrisma,trabajador,new Date(Date.now()-86400000),new Date(Date.now()+86400000),{agua:200,hielo:200,botellon:200})
    expect(t).toMatchObject({entregasAgua:previo+entregada,entregasHielo:hielo,revisiones:[]})
    const final=await testPrisma.pedido.findUniqueOrThrow({where:{id},include:{items:true}})
    expect(final.items.map(i=>[i.producto,i.cantEntrega]).sort()).toEqual([['PACA_AGUA',previo+entregada],['PACA_HIELO',hielo]])
    expect(await testPrisma.pago.count({where:{pedidoId:id}})).toBe(previo?2:1)
  })

  it('#1392 revisión: edición de precio conserva identidad de línea y reserva; cambio de cantidad requiere reasignar',async()=>{
    const e=await crearEmbarque(randomUUID(),12)
    const id=await pedidoNuevo(18,'PACA_AGUA',0,2)
    const antes=await testPrisma.pedido.findUniqueOrThrow({where:{id},include:{items:true}})
    const items=antes.items.map(i=>({itemId:i.id,cantidad:i.producto==='PACA_AGUA'?10:0,regalo:0}))
    expect((await asignar(e.id,{pedidoIds:[id],reservaOperacionId:randomUUID(),reservasParciales:[{pedidoId:id,items}]})).status).toBe(200)
    const {actualizarPedidoUseCase}=await import('@/modules/pedidos')
    await actualizarPedidoUseCase.execute({pedidoId:id,usuarioId:adminId,usuarioRol:'ADMIN',obs:'Actualizar nota sin cambiar demanda'})
    await actualizarPedidoUseCase.execute({pedidoId:id,usuarioId:adminId,usuarioRol:'ADMIN',items:[{producto:'PACA_AGUA',cantidad:18},{producto:'PACA_HIELO',cantidad:2}]})
    const ahora=await testPrisma.pedido.findUniqueOrThrow({where:{id},include:{items:true}})
    expect(ahora.items.map(i=>i.id).sort()).toEqual(antes.items.map(i=>i.id).sort())
    await expect(actualizarPedidoUseCase.execute({pedidoId:id,usuarioId:adminId,usuarioRol:'ADMIN',items:[{producto:'PACA_AGUA',cantidad:19},{producto:'PACA_HIELO',cantidad:2}]})).rejects.toThrow('asignación parcial')
    // El camino real de corrección de precio mantiene el mismo itemId.
    expect((await enviar(new NextRequest('http://localhost/api/embarques/'+e.id+'/enviar',{method:'POST',body:JSON.stringify({offlineId:randomUUID()})}),{params:Promise.resolve({id:e.id})})).status).toBe(200)
    const {POST:corregir}=await import('@/app/api/pedidos/[id]/corregir-precio/route')
    await testPrisma.user.update({where:{id:adminId},data:{puedeModificarPrecios:true}})
    const agua=ahora.items.find(i=>i.producto==='PACA_AGUA')!
    const cmd={producto:'PACA_AGUA',precioNuevo:Number(agua.precio)+100,motivo:'QA ajuste de precio',offlineId:randomUUID(),esperado:{embarqueId:e.id,precio:Number(agua.precio),cantidad:18,total:Number(ahora.total),totalPagado:0}}
    const res=await corregir(new NextRequest('http://localhost/api/pedidos/'+id+'/corregir-precio',{method:'POST',headers:{'X-Bambu-Owner-Id':adminId},body:JSON.stringify(cmd)}),{params:Promise.resolve({id})})
    expect(res.status,JSON.stringify(await res.json())).toBe(201)
    const corregido=await testPrisma.pedido.findUniqueOrThrow({where:{id},include:{items:true}})
    expect(corregido.items.find(i=>i.producto==='PACA_AGUA')!.id).toBe(agua.id)
    expect((await calcularDisponibilidadFisicaPrisma(testPrisma,e.id)).disponible.PACA_AGUA).toBe(2)
    const nuevo=await pedidoNuevo(2)
    expect((await asignar(e.id,{pedidoIds:[nuevo]})).status).toBe(200)
  })

  it('#1392 revisión: regalar y entregar desde ruta antes del cierre acredita una sola entrega parcial',async()=>{
    const e=await crearEmbarque(randomUUID(),4)
    const id=await pedidoNuevo(6,'PACA_AGUA',2)
    const p=await testPrisma.pedido.findUniqueOrThrow({where:{id},include:{items:true}})
    expect((await asignar(e.id,{pedidoIds:[id],reservaOperacionId:randomUUID(),reservasParciales:[{pedidoId:id,items:[{itemId:p.items[0].id,cantidad:3,regalo:1}]}]})).status).toBe(200)
    expect((await enviar(new NextRequest('http://localhost/api/embarques/'+e.id+'/enviar',{method:'POST',body:JSON.stringify({offlineId:randomUUID()})}),{params:Promise.resolve({id:e.id})})).status).toBe(200)
    const {entregarPedidoUseCase}=await import('@/modules/pedidos')
    const clave=randomUUID()
    const input={pedidoId:id,itemsEntregados:[{producto:'PACA_AGUA' as const,cantidad:2,cantidadRegalo:1}],pagos:[],actorId:adminId,embarqueEntregaId:e.id,offlineId:clave}
    await entregarPedidoUseCase.execute(input)
    await entregarPedidoUseCase.execute(input)
    const actual=await testPrisma.pedido.findUniqueOrThrow({where:{id},include:{items:true}})
    expect(actual.items[0]).toMatchObject({cantEntrega:2,cantRegaloEntrega:1})
    expect(actual.embarqueId).toBeNull()
    const {leerEntregasConsulta}=await import('@/lib/entregas-consulta')
    const hechos=await leerEntregasConsulta(testPrisma,{ids:[id]})
    expect(hechos.filter(h=>h.embarqueSalidaId===e.id).flatMap(h=>h.cantidades??[]).reduce((n,l)=>n+l.cantidad,0)).toBe(3)
    const cierre={id:e.id,pedidos:[],productosRetorno:[{producto:'PACA_AGUA',devueltas:1,cambios:0,rotas:0}],dineroEntregado:0,offlineId:randomUUID()}
    const r=await ejecutarCierre(cierre)
    expect(r.comisionDetalle?.entregasAgua).toBe(3)
    expect(r.discrepanciaTotal).toBe(0)
    expect((await ejecutarCierre(cierre)).comisionDetalle?.entregasAgua).toBe(3)
  })

  it('#1392 revisión: reserva corrupta no convierte falta de evidencia en 0 ni tira la lectura de otros embarques',async()=>{
    const a=await crearEmbarque(randomUUID(),10),b=await crearEmbarque(randomUUID(),5)
    const id=await pedidoNuevo(18,'PACA_AGUA',0,2)
    const p=await testPrisma.pedido.findUniqueOrThrow({where:{id},include:{items:true}})
    expect((await asignar(a.id,{pedidoIds:[id],reservaOperacionId:randomUUID(),reservasParciales:[{pedidoId:id,items:p.items.map(i=>({itemId:i.id,cantidad:i.producto==='PACA_AGUA'?10:0,regalo:0}))}]})).status).toBe(200)
    // Fixture exclusivamente sintético: identidad inválida pero envoltorio válido.
    await testPrisma.pedido.update({where:{id},data:{reservaParcialEmbarque:{version:1,embarqueId:a.id,lineas:[{itemId:'inexistente',producto:'PACA_AGUA',limiteEntrega:10,limiteRegaloEntrega:0}]}}})
    const {leerResumenFisicoEmbarques}=await import('@/modules/embarques/domain/services/resumen-fisico.service')
    const resumen=await leerResumenFisicoEmbarques(testPrisma,[a.id,b.id])
    expect(resumen.get(a.id)).toMatchObject({verificacion:'NO_VERIFICADA',disponibles:null,motivosNoVerificacion:expect.arrayContaining(['RESERVA_PARCIAL_OBSOLETA'])})
    expect(resumen.get(b.id)).toMatchObject({verificacion:'VERIFICADA',disponibles:{PACA_AGUA:5,PACA_HIELO:0,BOTELLON:0,BOLSA_AGUA:0,BOLSA_HIELO:0}})
    const nuevo=await pedidoNuevo(1)
    expect((await asignar(a.id,{pedidoIds:[nuevo]})).status).toBe(409)
    expect(await embarqueDe(nuevo)).toBeNull()
    const quitado=await quitarPedido(new NextRequest('http://localhost/api/embarques/'+a.id+'/pedidos/'+id,{method:'DELETE'}),{params:Promise.resolve({id:a.id,pedidoId:id})})
    expect(quitado.status).toBe(200)
    expect(await embarqueDe(id)).toBeNull()
    expect((await testPrisma.pedido.findUniqueOrThrow({where:{id}})).reservaParcialEmbarque).toBeNull()
    expect((await asignar(a.id,{pedidoIds:[nuevo]})).status).toBe(200)
  })

})
