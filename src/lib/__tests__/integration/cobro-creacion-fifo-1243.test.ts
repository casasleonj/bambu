// @tests #1243 — el dinero recibido al CREAR un pedido para un cliente que ya debía otros pedidos paga primero el fiado
// más antiguo (mismo reparto que #1203 y #1224, decisión del PO del 14-dic-2026), incluido el pedido a domicilio pagado
// por adelantado. La deuda total del cliente no crece, el cierre suma exactamente el dinero recibido y la integridad
// queda limpia. Postgres real, handlers REALES (POST /api/pedidos, POST /api/pedidos/preview).

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'crypto'

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: vi.fn(),
}))
const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { POST as crearRoute } from '@/app/api/pedidos/route'
import { POST as previewRoute } from '@/app/api/pedidos/preview/route'
import { POST as entregaOficina } from '@/app/api/pedidos/[id]/gestion-admin/entrega/route'
import { GET as cierreGet } from '@/app/api/cierre/route'
import { GET as historialGet } from '@/app/api/clientes/[id]/historial/route'
import { crearPedidoUseCase } from '@/modules/pedidos'
import { verificarIntegridad } from '@/lib/integridad/verificar'
import { leerCobrosPeriodo } from '@/lib/cobros-periodo'
import { startOfDayInBogota } from '@/lib/date-helpers'
import { CLAVE_GESTION_ADMIN_SIN_EMBARQUE } from '@/lib/gestion-admin'

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

let adminId: string
let repartidorId: string
let contador = 0
const unico = () => `c1243-${randomUUID()}`
const manana = () => new Date(Date.now() + 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })

async function nuevoCliente(extra: Record<string, unknown> = {}) {
  contador += 1
  return (await testPrisma.cliente.create({
    data: { nombre: `Cliente 1243 ${contador}`, telefono: `31312${String(contador).padStart(5, '0')}`, direccion: 'Calle 9', barrio: 'Centro',
      limitePedidosFiados: 20, activo: true, ...extra },
  })).id
}

/** Pedido a domicilio sin pago (camino de siempre: el cliente no debe nada exigible todavía). */
async function pedidoSinPago(clienteId: string, cant = 10, negocioId?: string) {
  const { pedido } = await crearPedidoUseCase.execute({
    clienteId, ...(negocioId ? { negocioId } : {}), canal: 'DOMICILIO', origen: 'PEDIDO', items: [{ producto: 'PACA_AGUA', cantidad: cant }],
    pagos: [], createdById: adminId, createdByRole: 'ADMIN', offlineId: unico(),
  })
  return pedido.id
}

/** Un pedido entregado desde la oficina sin dinero: queda fiado con promesa (deuda exigible). */
async function fiado(clienteId: string, cant = 10, negocioId?: string) {
  const id = await pedidoSinPago(clienteId, cant, negocioId)
  const req = new NextRequest(`http://localhost/api/pedidos/${id}/gestion-admin/entrega`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ offlineId: unico(), repartidorId, itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: cant }], promesaPagoFecha: manana() }),
  })
  const res = await entregaOficina(req, { params: Promise.resolve({ id }) })
  expect(res.status).toBe(200)
  return id
}

async function crear(cuerpo: Record<string, unknown>) {
  const req = new NextRequest('http://localhost/api/pedidos', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ offlineId: unico(), ...cuerpo }),
  })
  const res = await crearRoute(req)
  return { status: res.status, body: (await res.json()) as Json }
}

async function preview(cuerpo: Record<string, unknown>) {
  const req = new NextRequest('http://localhost/api/pedidos/preview', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo),
  })
  const res = await previewRoute(req)
  return { status: res.status, body: (await res.json()) as Json }
}

/** Venta rápida de mostrador, entregada al crearla. */
const ventaRapida = (clienteId: string, monto: number, extra: Record<string, unknown> = {}) => ({
  origen: 'VENTA_RAPIDA', canal: 'PUNTO', clienteId, items: [{ producto: 'PACA_AGUA', cantidad: 10 }],
  pagos: monto > 0 ? [{ metodo: 'EFECTIVO', monto }] : [], ...extra,
})

const pedido = (id: string) => testPrisma.pedido.findUniqueOrThrow({ where: { id } })
const saldo = async (id: string) => Number((await pedido(id)).saldo)
const totalDe = async (id: string) => Number((await pedido(id)).total)
const pagosDe = (id: string) => testPrisma.pago.findMany({ where: { pedidoId: id }, orderBy: { createdAt: 'asc' } })
const saldoFavor = async (c: string) => Number((await testPrisma.cliente.findUniqueOrThrow({ where: { id: c } })).saldoFavor)
const deudaTotal = async (c: string) => (await testPrisma.pedido.findMany({ where: { clienteId: c }, select: { saldo: true } }))
  .reduce((s, p) => s + Math.round(Number(p.saldo) * 100), 0) / 100

/** Valor de 10 pacas en venta de mostrador (lo calcula el servidor: no se adivina el precio). */
async function totalVenta(clienteId: string, extra: Record<string, unknown> = {}) {
  const r = await preview({ ...ventaRapida(clienteId, 0, extra) })
  expect(r.status).toBe(200)
  return Number(r.body.calculation.total)
}

async function violaciones(ids: string[]): Promise<string[]> {
  const numeros = new Set((await testPrisma.pedido.findMany({ where: { id: { in: ids } }, select: { numero: true } })).map((p) => p.numero))
  const reporte = await verificarIntegridad(testPrisma, { maxMuestras: 5000 })
  return reporte.reglas.filter((r) => r.id !== 'V11').flatMap((r) => r.hallazgos.filter((h) => h.numero !== null && numeros.has(h.numero)).map((h) => `${r.id}#${h.numero}`))
}

/** Dinero que el cierre del día cuenta como recibido: ventas de hoy + cartera (incluye saldo a favor). */
async function cajaDelCierre() {
  await testPrisma.cierreDia.deleteMany({})
  const req = { nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest
  const res = await cierreGet(req)
  expect(res.status).toBe(200)
  const body = await res.json()
  const c = body.cierre ?? body
  return Math.round((Number(c.cobroVentasHoy) + Number(c.cobroCartera)) * 100) / 100
}

async function cobrosDelDia() {
  const desde = startOfDayInBogota(hoy())
  return leerCobrosPeriodo(testPrisma, desde, new Date(desde.getTime() + 86_400_000))
}

async function auditoriaCreacion(pedidoNuevoId: string) {
  const filas = await testPrisma.historial.findMany({ where: { entidad: 'Pedido', datos: { contains: pedidoNuevoId } } })
  return filas.map((f) => JSON.parse(f.datos) as Json).filter((d) => d.operacion === 'COBRO_FIADO_V2')
}

describe('#1243 — pago al crear un pedido: primero el fiado más antiguo (Postgres real)', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    repartidorId = (await testPrisma.trabajador.create({ data: { nombre: 'Carlos 1243', rol: 'REPARTIDOR', usaMoto: true } })).id
    await testPrisma.cliente.upsert({
      where: { id: 'CONSUMIDOR_FINAL' }, update: {},
      create: { id: 'CONSUMIDOR_FINAL', nombre: 'Consumidor Final', telefono: '', direccion: '', activo: false },
    })
  })
  afterAll(async () => { await disconnect() })
  beforeEach(async () => {
    vi.unstubAllEnvs()
    mockAuth.mockResolvedValue({ user: { id: adminId, role: 'ADMIN' }, expires: '2099-01-01T00:00:00.000Z' })
    await testPrisma.config.upsert({ where: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE },
      create: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE, valor: 'true' }, update: { valor: 'true' } })
  })

  it('caso real (#1832 → #1893): el pago completo de la venta de hoy cierra el fiado viejo; la venta queda por cobrar', async () => {
    const c = await nuevoCliente()
    const viejo = await fiado(c)
    const tv = await totalDe(viejo)
    const monto = await totalVenta(c)
    expect(monto).toBe(tv) // mismo producto y cantidad: el ejemplo de la maqueta
    const deudaAntes = await deudaTotal(c)
    const cajaAntes = await cajaDelCierre()

    const r = await crear(ventaRapida(c, monto))
    expect(r.status).toBe(201)
    const nuevo = r.body.data?.pedido?.id ?? r.body.pedido?.id
    expect(await saldo(viejo)).toBe(0)
    expect((await pedido(viejo)).estadoPago).toBe('PAGADO')
    expect((await pagosDe(viejo)).map((p) => Number(p.monto))).toEqual([tv])
    expect(await saldo(nuevo)).toBe(monto)
    expect(await pagosDe(nuevo)).toEqual([])
    expect((await pedido(nuevo)).estadoPago).toBe('PENDIENTE')
    const factura = await testPrisma.factura.findFirstOrThrow({ where: { pedidoId: nuevo } })
    expect([Number(factura.saldo), Number(factura.montoPagado), factura.estado]).toEqual([monto, 0, 'EMITIDA'])
    // La deuda total no crece: solo cambia de pedido.
    expect(await deudaTotal(c)).toBe(deudaAntes)
    // Los pagos se registran como cualquier pago de creación (sin quién recibió ni embarque).
    expect((await pagosDe(viejo))[0].recibidoPorId).toBeNull()
    expect((await pagosDe(viejo))[0].embarqueId).toBeNull()

    const data = r.body.data ?? r.body
    expect(data.cobroFiadosAnteriores).toMatchObject({
      pagados: [{ pedidoId: viejo, montoAplicado: tv, saldoRestante: 0 }],
      montoRecibido: monto, alPedidoNuevo: 0, saldoPedidoNuevo: monto, saldoFavorAcreditado: 0,
    })
    const [aud] = await auditoriaCreacion(nuevo)
    expect(aud).toMatchObject({ origen: 'CREACION_PEDIDO', pedidoCreadoId: nuevo, monto })
    expect(aud.resultado.recepcion).toBeUndefined() // en la oficina no se inventa quién recibió

    expect(await violaciones([viejo, nuevo])).toEqual([])
    expect((await cobrosDelDia()).porConciliar).toEqual([])
    expect(Math.round(((await cajaDelCierre()) - cajaAntes) * 100) / 100).toBe(monto)
  })

  it('pago mayor que el fiado: el resto va al pedido nuevo; con dos fiados, del más antiguo al más nuevo', async () => {
    const c = await nuevoCliente()
    const viejo1 = await fiado(c, 4)
    const viejo2 = await fiado(c, 4)
    const [t1, t2] = [await totalDe(viejo1), await totalDe(viejo2)]
    const tn = await totalVenta(c)
    const monto = t1 + t2 + 3000
    const cajaAntes = await cajaDelCierre()

    const r = await crear(ventaRapida(c, monto))
    expect(r.status).toBe(201)
    const nuevo = (r.body.data ?? r.body).pedido.id
    expect(await saldo(viejo1)).toBe(0)
    expect(await saldo(viejo2)).toBe(0)
    expect(await saldo(nuevo)).toBe(tn - 3000)
    expect((await pagosDe(nuevo)).map((p) => Number(p.monto))).toEqual([3000])
    expect((await pedido(nuevo)).estadoPago).toBe('PARCIAL')
    // #1222 fase 2: los pagos del reparto también llevan «quién registró» (quien creó el pedido), no vacío.
    const todos = [...await pagosDe(viejo1), ...await pagosDe(viejo2), ...await pagosDe(nuevo)]
    expect(todos.length).toBe(3)
    expect(todos.map((p) => p.registradoPorId)).toEqual([adminId, adminId, adminId])
    expect(await violaciones([viejo1, viejo2, nuevo])).toEqual([])
    expect(Math.round(((await cajaDelCierre()) - cajaAntes) * 100) / 100).toBe(monto)
  })

  it('pago parcial menor que el fiado: abona al viejo y la venta queda entera por cobrar', async () => {
    const c = await nuevoCliente()
    const viejo = await fiado(c)
    const tv = await totalDe(viejo)
    const tn = await totalVenta(c)
    const r = await crear(ventaRapida(c, 10000))
    expect(r.status).toBe(201)
    const nuevo = (r.body.data ?? r.body).pedido.id
    expect(await saldo(viejo)).toBe(tv - 10000)
    expect(await saldo(nuevo)).toBe(tn)
    expect(await violaciones([viejo, nuevo])).toEqual([])
  })

  it('pedido a domicilio pagado por adelantado (aprobado «incluido»): el pago va al fiado viejo y el pedido sale por cobrar', async () => {
    const c = await nuevoCliente()
    const viejo = await fiado(c)
    const tv = await totalDe(viejo)
    const r = await crear({ origen: 'PEDIDO', canal: 'DOMICILIO', clienteId: c, items: [{ producto: 'PACA_AGUA', cantidad: 10 }],
      pagos: [{ metodo: 'NEQUI', monto: tv }] })
    expect(r.status).toBe(201)
    const nuevo = (r.body.data ?? r.body).pedido.id
    expect(await saldo(viejo)).toBe(0)
    expect((await pedido(nuevo)).estadoEntrega).toBe('PENDIENTE')
    expect((await pedido(nuevo)).estadoPago).toBe('PENDIENTE') // ya no «ANTICIPADO»
    expect(await saldo(nuevo)).toBe(await totalDe(nuevo))
    expect(await violaciones([viejo, nuevo])).toEqual([])
  })

  it('un pedido viejo aún no entregado (anticipo pendiente) no es fiado: el pago no lo toca', async () => {
    const c = await nuevoCliente()
    const sinEntregar = await pedidoSinPago(c) // pendiente de entrega, nada exigible
    const tn = await totalVenta(c)
    const r = await crear(ventaRapida(c, tn))
    expect(r.status).toBe(201)
    const nuevo = (r.body.data ?? r.body).pedido.id
    expect(await pagosDe(sinEntregar)).toEqual([])
    expect(await saldo(nuevo)).toBe(0)
    expect((await pedido(nuevo)).estadoPago).toBe('PAGADO')
    expect((r.body.data ?? r.body).cobroFiadosAnteriores).toBeUndefined()
  })

  it('regresión: cliente sin fiados — el pago va entero al pedido nuevo, igual que antes, sin auditoría de reparto', async () => {
    const c = await nuevoCliente()
    const tn = await totalVenta(c)
    const r = await crear(ventaRapida(c, tn))
    expect(r.status).toBe(201)
    const nuevo = (r.body.data ?? r.body).pedido.id
    expect(await saldo(nuevo)).toBe(0)
    expect((await pagosDe(nuevo)).map((p) => Number(p.monto))).toEqual([tn])
    expect((r.body.data ?? r.body).cobroFiadosAnteriores).toBeUndefined()
    expect(await auditoriaCreacion(nuevo)).toEqual([])
  })

  it('regresión: venta sin cliente (consumidor final) no cambia', async () => {
    const r = await crear(ventaRapida('CONSUMIDOR_FINAL', 1_000_000))
    expect(r.status).toBe(201)
    const nuevo = (r.body.data ?? r.body).pedido.id
    expect(await saldo(nuevo)).toBe(0)
    expect((r.body.data ?? r.body).cobroFiadosAnteriores).toBeUndefined()
  })

  it('el saldo a favor que el cliente ya tenía se sigue aplicando al pedido nuevo; el dinero va al fiado viejo', async () => {
    const c = await nuevoCliente()
    const viejo = await fiado(c)
    const tv = await totalDe(viejo)
    await testPrisma.cliente.update({ where: { id: c }, data: { saldoFavor: 5000 } })
    const tn = await totalVenta(c)
    const r = await crear(ventaRapida(c, tn - 5000))
    expect(r.status).toBe(201)
    const nuevo = (r.body.data ?? r.body).pedido.id
    expect(await saldoFavor(c)).toBe(0)
    expect(await saldo(viejo)).toBe(Math.max(0, tv - (tn - 5000)))
    expect(Number((await pedido(nuevo)).totalPagado)).toBe(5000 + Math.max(0, (tn - 5000) - tv))
  })

  it('venta en ruta: si el repartidor recibió el valor de la venta no se pide promesa; con menos, sí (como hoy)', async () => {
    const c = await nuevoCliente()
    const viejo = await fiado(c)
    const tv = await totalDe(viejo)
    const base = { origen: 'VENTA_RAPIDA', canal: 'DOMICILIO', clienteId: c, items: [{ producto: 'PACA_AGUA', cantidad: 10 }], vendidoPorId: repartidorId }
    const tn = Number((await preview({ ...base, pagos: [] })).body.calculation.total)

    const corto = await crear({ ...base, pagos: [{ metodo: 'EFECTIVO', monto: 1000 }] })
    expect(corto.status).toBe(422)
    expect(await saldo(viejo)).toBe(tv) // nada se escribió

    const r = await crear({ ...base, pagos: [{ metodo: 'EFECTIVO', monto: tn }] })
    expect(r.status).toBe(201)
    const nuevo = (r.body.data ?? r.body).pedido.id
    expect(await saldo(viejo)).toBe(Math.max(0, tv - tn))
    expect((await pedido(nuevo)).entregadoPorId).toBe(repartidorId)
    expect((await pagosDe(viejo))[0].recibidoPorId).toBeNull() // como cualquier pago de creación hoy
    const [aud] = await auditoriaCreacion(nuevo)
    expect(aud).toMatchObject({ origen: 'CREACION_PEDIDO', vendidoPorId: repartidorId,
      resultado: { recepcion: { quien: 'REPARTIDOR', nombre: 'Carlos 1243' } } })
    expect(await violaciones([viejo, nuevo])).toEqual([])
  })

  it('historial del cliente (QA del PR): cada pago dice que se cobró al crear el pedido #N y, en ruta, qué repartidor lo recibió', async () => {
    const leerHistorial = async (clienteId: string) => {
      const res = await historialGet(new NextRequest(`http://localhost/api/clientes/${clienteId}/historial?pageSize=50`), { params: Promise.resolve({ id: clienteId }) })
      expect(res.status).toBe(200)
      return ((await res.json()) as Json).events as Json[]
    }
    // venta en ruta: el repartidor recibió el dinero
    const c = await nuevoCliente()
    const viejo = await fiado(c)
    const base = { origen: 'VENTA_RAPIDA', canal: 'DOMICILIO', clienteId: c, items: [{ producto: 'PACA_AGUA', cantidad: 10 }], vendidoPorId: repartidorId }
    const tn = Number((await preview({ ...base, pagos: [] })).body.calculation.total)
    const r = await crear({ ...base, pagos: [{ metodo: 'EFECTIVO', monto: tn }] })
    expect(r.status).toBe(201)
    const nuevoNumero = (r.body.data ?? r.body).pedido.numero
    const viejoNumero = (await pedido(viejo)).numero
    const pagoViejo = (await leerHistorial(c)).filter((e) => e.tipo === 'PAGO' && e.numero === viejoNumero)
    expect(pagoViejo.length).toBeGreaterThan(0)
    for (const e of pagoViejo) {
      expect(e.descripcion).toBe(`Cobrado al crear el pedido #${nuevoNumero} · Recibió: Carlos 1243 (repartidor)`)
    }

    // en la oficina: se dice de qué pedido vino, sin inventar quién recibió
    const c2 = await nuevoCliente()
    const viejo2 = await fiado(c2)
    const r2 = await crear(ventaRapida(c2, await totalVenta(c2)))
    expect(r2.status).toBe(201)
    const n2 = (r2.body.data ?? r2.body).pedido.numero
    const v2 = (await pedido(viejo2)).numero
    const ev2 = (await leerHistorial(c2)).filter((e) => e.tipo === 'PAGO' && e.numero === v2)
    expect(ev2.length).toBeGreaterThan(0)
    for (const e of ev2) expect(e.descripcion).toBe(`Cobrado al crear el pedido #${n2}`)

    // regresión: un cliente sin fiados no lleva esa nota en sus pagos
    const c3 = await nuevoCliente()
    const r3 = await crear(ventaRapida(c3, await totalVenta(c3)))
    expect(r3.status).toBe(201)
    const ev3 = (await leerHistorial(c3)).filter((e) => e.tipo === 'PAGO')
    expect(ev3.length).toBeGreaterThan(0)
    for (const e of ev3) expect(e.descripcion).toBeUndefined()
  })

  it('#1039: con negocio, el pago al crear va al fiado más antiguo de ESE negocio; lo de la casa no se toca', async () => {
    const c = await nuevoCliente()
    const tienda = (await testPrisma.negocio.create({ data: { clienteId: c, nombre: `Tienda 1243 ${contador}` } })).id
    const casaVieja = await fiado(c) // el más antiguo del titular, sin negocio
    const tiendaVieja = await fiado(c, 10, tienda)
    const [tCasa, tTienda] = [await totalDe(casaVieja), await totalDe(tiendaVieja)]
    const monto = await totalVenta(c, { negocioId: tienda })

    const p = await preview({ ...ventaRapida(c, monto, { negocioId: tienda }) })
    expect(p.status).toBe(200)
    expect(p.body.repartoFiados.anteriores.map((a: Json) => a.pedidoId)).toEqual([tiendaVieja])
    expect(p.body.repartoFiados.deudaAntes).toBe(tTienda) // solo la deuda de la tienda
    expect(p.body.repartoFiados.grupoNombre).toBe(`Tienda 1243 ${contador}`)

    const r = await crear(ventaRapida(c, monto, { negocioId: tienda }))
    expect(r.status).toBe(201)
    const nuevo = (r.body.data ?? r.body).pedido.id
    expect(await saldo(casaVieja)).toBe(tCasa)
    expect(await pagosDe(casaVieja)).toEqual([])
    expect(await saldo(tiendaVieja)).toBe(Math.max(0, tTienda - monto))
    expect((await pagosDe(tiendaVieja)).length).toBe(1)
    const [aud] = await auditoriaCreacion(nuevo)
    expect(aud.resultado.grupo).toMatchObject({ negocioId: tienda })
    expect(await violaciones([casaVieja, tiendaVieja, nuevo])).toEqual([])

    // Y sin negocio, el pago va a lo de la casa, no a la tienda.
    const montoCasa = await totalVenta(c)
    const r2 = await crear(ventaRapida(c, montoCasa))
    expect(r2.status).toBe(201)
    expect(await saldo(casaVieja)).toBe(Math.max(0, tCasa - montoCasa))
    expect((await pagosDe(tiendaVieja)).length).toBe(1)
  })

  it('#1039 apagado (COBRO_FIADO_POR_NEGOCIO=false): vuelve a repartir entre todos los fiados del titular', async () => {
    vi.stubEnv('COBRO_FIADO_POR_NEGOCIO', 'false')
    const c = await nuevoCliente()
    const tienda = (await testPrisma.negocio.create({ data: { clienteId: c, nombre: `Tienda 1243 ${contador}` } })).id
    const casaVieja = await fiado(c)
    const tiendaVieja = await fiado(c, 10, tienda)
    const [tCasa, tTienda] = [await totalDe(casaVieja), await totalDe(tiendaVieja)]
    const r = await crear(ventaRapida(c, 10000, { negocioId: tienda }))
    expect(r.status).toBe(201)
    expect(await saldo(casaVieja)).toBe(tCasa - 10000)
    expect(await saldo(tiendaVieja)).toBe(tTienda)
  })

  it('reintento con la misma clave: no duplica pagos ni reparto', async () => {
    const c = await nuevoCliente()
    const viejo = await fiado(c)
    const tn = await totalVenta(c)
    const offlineId = unico()
    expect((await crear({ ...ventaRapida(c, tn), offlineId })).status).toBe(201)
    const segundo = await crear({ ...ventaRapida(c, tn), offlineId })
    expect(segundo.status).toBe(200)
    expect((segundo.body.data ?? segundo.body).deduped).toBe(true)
    expect(await testPrisma.pago.count({ where: { pedido: { clienteId: c } } })).toBe(1)
    expect(await saldo(viejo)).toBe(0)
  })

  it('interruptor COBRO_CREACION_FIFO=false: vuelve el camino anterior (todo al pedido nuevo)', async () => {
    vi.stubEnv('COBRO_CREACION_FIFO', 'false')
    const c = await nuevoCliente()
    const viejo = await fiado(c)
    const tv = await totalDe(viejo)
    const tn = await totalVenta(c)
    const r = await crear(ventaRapida(c, tn))
    expect(r.status).toBe(201)
    const nuevo = (r.body.data ?? r.body).pedido.id
    expect(await saldo(viejo)).toBe(tv)
    expect(await saldo(nuevo)).toBe(0)
    expect((await preview(ventaRapida(c, tn))).body.repartoFiados).toBeUndefined()
  })

  it('la vista previa muestra el mismo reparto que hace el servidor, y nada si el cliente no debe', async () => {
    const c = await nuevoCliente()
    const viejo = await fiado(c, 4)
    const tv = await totalDe(viejo)
    const tn = await totalVenta(c)
    const monto = tv + 2000

    const p = await preview(ventaRapida(c, monto))
    expect(p.status).toBe(200)
    expect(p.body.repartoFiados).toMatchObject({
      anteriores: [{ pedidoId: viejo, montoAplicado: tv, saldoRestante: 0 }],
      alPedido: 2000, saldoPedido: tn - 2000, sobrante: 0,
      deudaAntes: tv, deudaDespues: tn - 2000,
    })
    expect(typeof p.body.repartoFiados.version).toBe('string')
    // Sin pago no hay reparto que mostrar.
    expect((await preview(ventaRapida(c, 0))).body.repartoFiados).toBeUndefined()

    const r = await crear(ventaRapida(c, monto))
    const data = r.body.data ?? r.body
    expect(data.cobroFiadosAnteriores.pagados.map((x: Json) => [x.pedidoId, x.montoAplicado])).toEqual([[viejo, tv]])
    expect(data.cobroFiadosAnteriores.alPedidoNuevo).toBe(p.body.repartoFiados.alPedido)

    // Cliente sin fiados: la pantalla queda igual que hoy (sin recuadro ni «deuda antes/después»).
    const limpio = await nuevoCliente()
    expect((await preview(ventaRapida(limpio, tn))).body.repartoFiados).toBeUndefined()
  })
})
