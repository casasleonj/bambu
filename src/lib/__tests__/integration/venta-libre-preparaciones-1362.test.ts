// Varias preparaciones permiten el mismo trabajador, no inventario en ruta
// antes de despacho. Handler real y fixture sintético; ningún storage externo.
import { describe, expect, it, vi, beforeAll, afterAll } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'
import { testPrisma as db, resetAndSeed, disconnect, getRepartidorUser, createTestCliente, getAdminUser } from './setup'

const actor = vi.hoisted(() => ({ id: '', role: 'REPARTIDOR' }))
vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: actor }) }))
vi.mock('next/cache', () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {} }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn(async () => ({})) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))
const subirFoto = vi.hoisted(() => vi.fn(async () => 'https://example.invalid/qa-sintetica.jpg'))
vi.mock('@/lib/storage', async () => ({
  ...await vi.importActual<typeof import('@/lib/storage')>('@/lib/storage'),
  uploadBase64Foto: subirFoto,
}))
import { POST as vender } from '@/app/api/pedidos/venta-libre/route'
import { POST as recoger } from '@/app/api/embarques/[id]/botellones/route'
import { POST as entregar } from '@/app/api/pedidos/[id]/entrega/route'

describe('Una sola misión real en ruta: venta libre del conductor', () => {
  let enRuta: string, preparada: string
  beforeAll(async () => {
    await resetAndSeed()
    actor.id = (await getRepartidorUser()).id
    const t = await db.trabajador.findUniqueOrThrow({ where: { userId: actor.id } })
    const crear = (estado: 'ABIERTO' | 'EN_RUTA', numeroDia: number) => db.embarque.create({ data: {
      trabajadorId: t.id, fecha: new Date(), estado, numeroDia, pacasAgua: 10,
      productos: { create: [{ producto: 'PACA_AGUA', cargadas: 10 }] },
      cargas: { create: [{ productos: { create: [{ producto: 'PACA_AGUA', cantidad: 10 }] } }] },
    } })
    enRuta = (await crear('EN_RUTA', 1)).id
    preparada = (await crear('ABIERTO', 2)).id
  })
  afterAll(disconnect)

  const cuerpo = (embarqueId: string) => ({
    clienteId: 'CONSUMIDOR_FINAL', embarqueId, offlineId: randomUUID(),
    gpsLat: 10.04, gpsLng: -73.23,
    fotoEntrega: 'data:image/jpeg;base64,/9j/AAAA',
    items: [{ producto: 'PACA_AGUA', cantidad: 1 }],
    pagos: [{ metodo: 'EFECTIVO', monto: 2800 }],
  })
  const ejecutar = (body: ReturnType<typeof cuerpo> & { clienteId: string }) => vender(new NextRequest('http://localhost/api/pedidos/venta-libre', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bambu-Owner-Id': actor.id }, body: JSON.stringify(body),
  }))
  const fotoEconomica = () => Promise.all([db.pedido.count(), db.factura.count(), db.pago.count(), db.embarqueMovimiento.count()])

  it('rechaza registrar venta física en una ABIERTO propia aunque el conductor tenga otra EN_RUTA, sin dinero ni mercancía', async () => {
    subirFoto.mockClear()
    const antes = await fotoEconomica()
    const body = cuerpo(preparada)
    const res = await ejecutar(body)
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(400)
    expect((await res.json()).error?.code).toBe('EMBARQUE_AUN_NO_DESPACHADO')
    expect(await db.pedido.findUnique({ where: { offlineId: body.offlineId } })).toBeNull()
    expect(await fotoEconomica()).toEqual(antes)
    expect(subirFoto).not.toHaveBeenCalled()
    const sinUpload = { ...cuerpo(preparada), fotoEntrega: 'qa-sintetica.jpg' }
    const bajoLock = await ejecutar(sinUpload)
    expect(bajoLock.status, JSON.stringify(await bajoLock.clone().json())).toBe(400)
    expect((await bajoLock.json()).error?.code).toBe('EMBARQUE_AUN_NO_DESPACHADO')
    expect(await db.pedido.findUnique({ where: { offlineId: sinUpload.offlineId } })).toBeNull()
    expect(await fotoEconomica()).toEqual(antes)
  })

  const pedidoBotellon = async (embarqueId: string) => {
    const cliente = await createTestCliente(randomUUID().slice(0, 8))
    return db.pedido.create({ data: {
      clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', total: 7500, saldo: 7500,
      estado: 'PENDIENTE', estadoEntrega: 'PENDIENTE', estadoPago: 'PENDIENTE', embarqueId, recogerBotellon: true,
      cBotellonDomPed: 1, precioBotellonDom: 7500,
      items: { create: [{ producto: 'BOTELLON', cantPedido: 1, cantEntrega: 0, precio: 7500, subtotal: 7500 }] },
    } })
  }
  const ejecutarRecogida = (id: string, pedidoId: string, offlineId: string) => recoger(
    new NextRequest(`http://localhost/api/embarques/${id}/botellones`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accion: 'RECOGIDA', cantidad: 1, pedidoId, offlineId }),
    }), { params: Promise.resolve({ id }) },
  )
  it('una venta con BONO no consume crédito de cliente identificado en una preparación', async () => {
    const c = await db.cliente.create({ data: {
      nombre: 'QA bono preparado', telefono: randomUUID(), activo: true, direccion: 'Calle QA', verificado: true, saldoFavor: 5000,
    } })
    const antes = await fotoEconomica()
    subirFoto.mockClear()
    const body = { ...cuerpo(preparada), fotoEntrega: 'qa-sintetica.jpg', clienteId: c.id, pagos: [{ metodo: 'BONO', monto: 2800 }] }
    const res = await ejecutar(body)
    expect(res.status, await res.clone().text()).toBe(400)
    expect((await res.json()).error?.code).toBe('EMBARQUE_AUN_NO_DESPACHADO')
    expect(Number((await db.cliente.findUniqueOrThrow({ where: { id: c.id } })).saldoFavor)).toBe(5000)
    expect(subirFoto).not.toHaveBeenCalled()
    expect(await fotoEconomica()).toEqual(antes)
  })

  it('rechaza una recogida física del conductor en preparación propia, sin crear RETORNO; oficina conserva su operación', async () => {
    const p = await pedidoBotellon(preparada)
    const ref = randomUUID()
    const antes = await db.embarqueMovimiento.count()
    const respuesta = await ejecutarRecogida(preparada, p.id, ref)
    expect(respuesta.status, JSON.stringify(await respuesta.clone().json())).toBe(409)
    expect((await respuesta.json()).error?.code).toBe('EMBARQUE_AUN_NO_DESPACHADO')
    expect(await db.embarqueMovimiento.count()).toBe(antes)
    expect(await db.embarqueMovimiento.findUnique({ where: { offlineId: ref } })).toBeNull()
    const conductor = actor.id
    try {
      actor.id = (await getAdminUser()).id
      actor.role = 'ADMIN'
      expect((await ejecutarRecogida(preparada, p.id, ref)).status).toBe(201)
    } finally {
      actor.id = conductor
      actor.role = 'REPARTIDOR'
    }
    expect(await db.embarqueMovimiento.count()).toBe(antes + 1)
  })

  it('recoge en misión EN_RUTA y confirma nuevamente el mismo registro tras cierre sin duplicar', async () => {
    const p = await pedidoBotellon(enRuta)
    const ref = randomUUID()
    expect((await ejecutarRecogida(enRuta, p.id, ref)).status).toBe(201)
    const antes = await db.embarqueMovimiento.count()
    await db.embarque.update({ where: { id: enRuta }, data: { estado: 'CERRADO' } })
    try {
      const repetida = await ejecutarRecogida(enRuta, p.id, ref)
      expect(repetida.status).toBe(200)
      expect((await repetida.json()).deduped).toBe(true)
      const otroPedido = await pedidoBotellon(enRuta)
      const distinta = await ejecutarRecogida(enRuta, otroPedido.id, ref)
      expect(distinta.status).toBe(409)
      expect((await distinta.json()).error?.code).toBe('REFERENCIA_MOVIMIENTO_DISTINTA')
      expect((await ejecutarRecogida(enRuta, p.id, randomUUID())).status).toBe(409)
      expect(await db.embarqueMovimiento.count()).toBe(antes)
    } finally {
      await db.embarque.update({ where: { id: enRuta }, data: { estado: 'EN_RUTA' } })
    }
  })

  it('rechaza entrega y cobro de preparación propia incluso si se omite contexto físico legacy', async () => {
    const cliente = await createTestCliente(randomUUID().slice(0, 8))
    const p = await db.pedido.create({ data: {
      clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', total: 2300, saldo: 2300,
      estado: 'PENDIENTE', estadoEntrega: 'PENDIENTE', estadoPago: 'PENDIENTE', embarqueId: preparada,
      cPacaAguaPed: 1, precioPacaAgua: 2300,
      items: { create: [{ producto: 'PACA_AGUA', cantPedido: 1, cantEntrega: 0, precio: 2300, subtotal: 2300 }] },
    } })
    const ejecutarEntrega = (body: object) => entregar(new NextRequest(`http://localhost/api/pedidos/${p.id}/entrega`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }), { params: Promise.resolve({ id: p.id }) })
    const body = { offlineId: randomUUID(), itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 1 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 2300 }], embarqueId: preparada, fotoEntrega: 'qa-only', gpsLat: 10.04, gpsLng: -73.23 }
    const antes = [await fotoEconomica(), await db.entregaExigible.count()]
    const fisica = await ejecutarEntrega({ ...body, embarqueEntregaId: preparada })
    expect(fisica.status).toBe(400)
    expect((await fisica.json()).error?.code).toBe('EMBARQUE_AUN_NO_DESPACHADO')
    const legacy = await ejecutarEntrega(body)
    const respuestaLegacy = await legacy.json()
    expect(legacy.status, JSON.stringify(respuestaLegacy)).toBe(409)
    expect(respuestaLegacy.error?.code).toBe('EMBARQUE_AUN_NO_DESPACHADO')
    expect([await fotoEconomica(), await db.entregaExigible.count()]).toEqual(antes)
    expect(await db.pedido.findUnique({ where: { id: p.id }, select: { estadoEntrega: true, totalPagado: true } })).toMatchObject({ estadoEntrega: 'PENDIENTE' })
    // Asignación real legacy #1361 marca EN_RUTA aun con embarque ABIERTO.
    // La autorización física no puede depender del badge/estado del pedido.
    await db.pedido.update({ where: { id: p.id }, data: { estado: 'EN_RUTA', estadoEntrega: 'EN_RUTA' } })
    const legacyAsignada = await ejecutarEntrega({ ...body, offlineId: randomUUID() })
    expect(legacyAsignada.status, JSON.stringify(await legacyAsignada.clone().json())).toBe(409)
    expect((await legacyAsignada.json()).error?.code).toBe('EMBARQUE_AUN_NO_DESPACHADO')
    expect([await fotoEconomica(), await db.entregaExigible.count()]).toEqual(antes)
    expect(await db.pedido.findUnique({ where: { id: p.id }, select: { estadoEntrega: true } })).toMatchObject({ estadoEntrega: 'EN_RUTA' })
    subirFoto.mockClear()
    const foto = await ejecutarEntrega({ ...body, fotoEntrega: 'data:image/jpeg;base64,/9j/AAAA', offlineId: randomUUID() })
    expect(foto.status).toBe(409)
    expect(subirFoto).not.toHaveBeenCalled()
    const conductor = actor.id
    try {
      actor.id = (await getAdminUser()).id
      actor.role = 'ADMIN'
      const oficina = await ejecutarEntrega({ ...body, offlineId: randomUUID() })
      expect(oficina.status, JSON.stringify(await oficina.clone().json())).toBe(200)
      expect((await db.pedido.findUniqueOrThrow({ where: { id: p.id } })).estadoEntrega).toBe('ENTREGADO')
      expect(await db.pago.count({ where: { pedidoId: p.id, embarqueId: preparada } })).toBe(1)
    } finally {
      actor.id = conductor
      actor.role = 'REPARTIDOR'
    }
  })

  it('no atribuye dinero a una preparación desde entrega en ruta; entrega real permite confirmación tras cierre', async () => {
    const cliente = await createTestCliente(randomUUID().slice(0, 8))
    const p = await db.pedido.create({ data: {
      clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', total: 2300, saldo: 2300,
      estado: 'EN_RUTA', estadoEntrega: 'EN_RUTA', estadoPago: 'PENDIENTE', embarqueId: enRuta,
      cPacaAguaPed: 1, precioPacaAgua: 2300,
      items: { create: [{ producto: 'PACA_AGUA', cantPedido: 1, cantEntrega: 0, precio: 2300, subtotal: 2300 }] },
    } })
    const ejecutarEntrega = (body: object) => entregar(new NextRequest(`http://localhost/api/pedidos/${p.id}/entrega`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }), { params: Promise.resolve({ id: p.id }) })
    const body = { offlineId: randomUUID(), itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 1 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 2300 }], embarqueEntregaId: enRuta, fotoEntrega: 'qa-only', gpsLat: 10.04, gpsLng: -73.23 }
    const antes = [await fotoEconomica(), await db.entregaExigible.count()]
    const cobroPreparacion = await ejecutarEntrega({ ...body, embarqueId: preparada })
    expect(cobroPreparacion.status, JSON.stringify(await cobroPreparacion.clone().json())).toBe(409)
    expect((await cobroPreparacion.json()).error?.code).toBe('EMBARQUE_AUN_NO_DESPACHADO')
    expect([await fotoEconomica(), await db.entregaExigible.count()]).toEqual(antes)
    // Otra misión propia cerrada no es el contexto de esta nueva entrega.
    await db.embarque.update({ where: { id: preparada }, data: { estado: 'CERRADO' } })
    try {
      const cerradaDistinta = await ejecutarEntrega({ ...body, embarqueId: preparada })
      expect(cerradaDistinta.status, await cerradaDistinta.clone().text()).toBe(409)
      expect((await cerradaDistinta.json()).error?.code).toBe('ENTREGA_CAMBIO_CONCURRENTE')
      expect([await fotoEconomica(), await db.entregaExigible.count()]).toEqual(antes)
    } finally {
      await db.embarque.update({ where: { id: preparada }, data: { estado: 'ABIERTO' } })
    }
    const valido = { ...body, embarqueId: enRuta }
    const primero = await ejecutarEntrega(valido)
    expect(primero.status, JSON.stringify(await primero.clone().json())).toBe(200)
    expect((await db.pedido.findUniqueOrThrow({ where: { id: p.id } })).estadoEntrega).toBe('ENTREGADO')
    expect(await db.pago.count({ where: { pedidoId: p.id, embarqueId: enRuta } })).toBe(1)
    expect(await db.pago.count({ where: { pedidoId: p.id, embarqueId: preparada } })).toBe(0)
    const luego = [await fotoEconomica(), await db.entregaExigible.count()]
    await db.embarque.update({ where: { id: enRuta }, data: { estado: 'CERRADO' } })
    try {
      const repetida = await ejecutarEntrega(valido)
      expect(repetida.status, JSON.stringify(await repetida.clone().json())).toBe(200)
      expect((await repetida.json()).deduped).toBe(true)
      expect([await fotoEconomica(), await db.entregaExigible.count()]).toEqual(luego)
    } finally {
      await db.embarque.update({ where: { id: enRuta }, data: { estado: 'EN_RUTA' } })
    }
  })

  it('acepta venta EN_RUTA y reenvío de la misma operación guardada después del cierre, sin duplicar; una venta nueva cerrada se rechaza', async () => {
    const body = cuerpo(enRuta)
    const primero = await ejecutar(body)
    expect(primero.status, JSON.stringify(await primero.clone().json())).toBe(201)
    const p = await db.pedido.findUniqueOrThrow({ where: { offlineId: body.offlineId } })
    expect(p.embarqueId).toBe(enRuta)
    await db.embarque.update({ where: { id: enRuta }, data: { estado: 'CERRADO' } })
    const antes = await fotoEconomica()
    const repetido = await ejecutar(body)
    expect(repetido.status, JSON.stringify(await repetido.clone().json())).toBe(201)
    expect((await repetido.json()).pedido.id).toBe(p.id)
    expect((await ejecutar(cuerpo(enRuta))).status).toBe(400)
    expect(await fotoEconomica()).toEqual(antes)
  })
})
