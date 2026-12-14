// @tests #740 — stock inicial vigente tras un cierre atrasado. Handlers y PostgreSQL reales; datos sintéticos.
//
// Escenario del encargo:
//   D1 cierra con 100. D2 produce sin cerrar. D3 produce y se quiere cerrar/editar.
//   D2 se cierra TARDE (con 130). Una pantalla que conservó 100 intenta editar/cerrar D3.
//
// Antes del arreglo:
//   - POST /api/cierre persiste el inicial que manda el navegador (100), que el servidor
//     sabe desactualizado (el último cierre confirmado anterior a D3 es D2 con 130).
//   - PUT /api/produccion/[id] conserva el inicial del snapshot y lee ventas fuera de tx.
// En ambos casos el esperado de D3 sale 10 unidades corto y el cierre lo confirma en silencio.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'

vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { POST as crearProduccion } from '@/app/api/produccion/route'
import { PUT as editarProduccion } from '@/app/api/produccion/[id]/route'
import { POST as crearCierre } from '@/app/api/cierre/route'
import { resolverStockInicial } from '@/lib/stock-inicial'
import { dayInBogota, startOfDayInBogota } from '@/lib/date-helpers'
import { conConteosReporte } from './conteos-reporte-fixture'

const dia = (atras: number) => dayInBogota(new Date(Date.now() - atras * 86_400_000))
let adminId: string

const post = (body: unknown) => new NextRequest('http://localhost/api/produccion', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const put = (id: string, body: unknown) => new NextRequest(`http://localhost/api/produccion/${id}`, {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const postCierre = (body: unknown) => new NextRequest('http://localhost/api/cierre', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(conConteosReporte(body)),
})

const sellador = () => testPrisma.trabajador.create({
  data: { nombre: `Sellador ${randomUUID()}`, rol: 'SELLADOR', tipoPago: 'COMISION', comPacaAgua: 330, comPacaHielo: 330, comBotellon: 330 },
})
const item = (producto: 'PACA_AGUA' | 'PACA_HIELO', n: number, extra: Record<string, number> = {}) =>
  ({ producto, conteoA: n, conteoB: n, stockFinFisico: 0, ...extra })
const cuerpo = (trabajadorId: string, turno: string, agua: number, extra: Record<string, unknown> = {}) => ({
  turno, trabajadorId, items: [item('PACA_AGUA', agua), item('PACA_HIELO', 0)], obs: 'Prueba sintética #740', ...extra,
})

/** La base queda sin cierres, producciones ni configuración de stock: cada caso arma su propio historial. */
async function limpiar() {
  await testPrisma.embarqueMovimiento.deleteMany({})
  await testPrisma.embarqueProducto.deleteMany({})
  await testPrisma.embarque.deleteMany({})
  await testPrisma.produccionItem.deleteMany({})
  await testPrisma.produccion.deleteMany({})
  await testPrisma.cierreDia.deleteMany({})
  // Las entregas del caso anterior no deben sumarse al «vendido» de este: cada caso arma su propio día.
  await testPrisma.historial.deleteMany({ where: { entidad: 'Pedido' } })
  await testPrisma.pedidoItem.deleteMany({})
  await testPrisma.pedido.deleteMany({})
  await testPrisma.config.deleteMany({ where: { clave: {
    in: ['STOCK_INI_AGUA', 'STOCK_INI_HIELO', 'STOCK_INI_BOTELLON', 'STOCK_ESTIMADO_HOY'],
  } } })
  await testPrisma.config.deleteMany({ where: { clave: { startsWith: 'BASE_DIA_' } } })
}

/**
 * Entrega real de pacas de agua en una fecha: pedido ENTREGADO + evento de historial.
 * Es la fuente que usa `getVentasDelDia` (#650), así que el «vendido» del día sale de aquí y no de un mock.
 */
async function entregarAgua(fecha: string, cantidad: number) {
  const cliente = await testPrisma.cliente.findFirst({ select: { id: true } })
  const p = await testPrisma.pedido.create({
    data: {
      clienteId: cliente!.id, canal: 'DOMICILIO', origen: 'PEDIDO', estado: 'ENTREGADO',
      estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE',
      total: 1000, saldo: 1000, totalPagado: 0, fecha: startOfDayInBogota(fecha),
      entregadoAt: new Date(startOfDayInBogota(fecha).getTime() + 10 * 3_600_000),
      cPacaAguaEnt: cantidad,
    },
  })
  await testPrisma.historial.create({
    data: {
      entidad: 'Pedido', registroId: p.id, accion: 'UPDATE', usuarioId: 'sistema',
      fecha: new Date(startOfDayInBogota(fecha).getTime() + 10 * 3_600_000),
      datos: JSON.stringify({
        accion: 'ENTREGA',
        consultaEntrega: {
          version: 1, fecha: new Date(startOfDayInBogota(fecha).getTime() + 10 * 3_600_000).toISOString(),
          eventoEntregaId: randomUUID(), repartidorId: null, precisionFecha: 'INSTANTE',
          cantidades: [{ producto: 'PACA_AGUA', cantidad }],
        },
      }),
    },
  })
}

/** Base de caja del día: el cierre la exige (guardas de #688). */
async function baseDeCaja(fecha: string, valor: number) {
  await testPrisma.config.upsert({
    where: { clave: `BASE_DIA_${fecha}` },
    create: { clave: `BASE_DIA_${fecha}`, valor: String(valor) },
    update: { valor: String(valor) },
  })
}

describe('#740 — el inicial de jornadas abiertas no se confirma con un dato viejo', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
  })
  afterAll(disconnect)
  beforeEach(async () => {
    await limpiar()
    mockAuth.mockResolvedValue({
      user: { id: adminId, role: 'ADMIN', rol: 'ADMIN', email: 'admin@bambu.com' },
      expires: '2099-01-01T00:00:00.000Z',
    })
  })

  /**
   * Escenario del encargo, hasta antes de la confirmación:
   * D1 cierra con 100; D2 produce sin cerrar; D3 produce con conteo físico 140.
   * Luego D2 se cierra TARDE con 130.
   */
  async function armarEscenario() {
    const s = await sellador()
    const d1 = dia(3), d2 = dia(2), d3 = dia(1)

    // D1 cerrado, deja 100 pacas de agua.
    await testPrisma.cierreDia.create({ data: { fecha: startOfDayInBogota(d1), cerradoPor: adminId, stockFinAgua: 100, stockFinHielo: 0 } })

    // D2 produce 10 (queda abierto).
    const r2 = await crearProduccion(post(cuerpo(s.id, 'MANANA', 10, { fecha: d2 })))
    if (![200, 201].includes(r2.status)) console.error('POST D2 falló:', r2.status, JSON.stringify(await r2.json()).slice(0, 400))
    expect([200, 201]).toContain(r2.status)

    // D3 tiene 10 pacas entregadas (el «vendido» del día) y produce 20, con conteo físico 140.
    await entregarAgua(d3, 10)
    const r3 = await crearProduccion(post(cuerpo(s.id, 'MANANA', 20, {
      fecha: d3,
      items: [item('PACA_AGUA', 20, { stockFinFisico: 140 }), item('PACA_HIELO', 0)],
    })))
    if (![200, 201].includes(r3.status)) console.error('POST D3 falló:', r3.status, JSON.stringify(await r3.json()).slice(0, 400))
    expect([200, 201]).toContain(r3.status)
    const r3j = await r3.json()
    const prod3 = r3j.produccion ?? r3j.data?.produccion
    expect(prod3?.id).toBeTruthy()

    // El servidor ya sabe que el ancla de D3 cambió: ahora es D2 con 130.
    return { s, d1, d2, d3, prod3Id: prod3.id as string }
  }

  it('A · el servidor ve el ancla nueva tras cerrar D2 tarde (comprobación de la premisa)', async () => {
    const { d2, d3, s } = await armarEscenario()
    // Cerrar D2 tarde, con 130.
    await testPrisma.cierreDia.create({ data: { fecha: startOfDayInBogota(d2), cerradoPor: adminId, stockFinAgua: 130, stockFinHielo: 0 } })

    const ancla = await resolverStockInicial(testPrisma, startOfDayInBogota(d3))
    expect(ancla.stockIniAgua).toBe(130)
    expect(s.id).toBeTruthy()
  })

  it('B · el PUT no acepta un inicial viejo sin avisar: pide revisión (409) con antes/ahora', async () => {
    const { d2, d3, prod3Id } = await armarEscenario()
    // La pantalla conservó el inicial viejo (100) y manda el conteo físico 140.
    await testPrisma.cierreDia.create({ data: { fecha: startOfDayInBogota(d2), cerradoPor: adminId, stockFinAgua: 130, stockFinHielo: 0 } })

    const res = await editarProduccion(put(prod3Id, {
      obs: 'Corrijo el conteo del día',
      items: [item('PACA_AGUA', 20, { stockFinFisico: 140 }), item('PACA_HIELO', 0)],
      stockInicialEsperado: { stockIniAgua: 100, stockIniHielo: 0, stockIniBotellon: 0 },
    }), { params: Promise.resolve({ id: prod3Id }) })

    expect(res.status).toBe(409)
    const cuerpoRes = await res.json()
    expect(cuerpoRes.error?.code).toBe('STOCK_INICIAL_CAMBIO')
    expect(cuerpoRes.error?.impacto?.ahora?.stockIniAgua).toBe(130)
    expect(cuerpoRes.error?.impacto?.antes?.stockIniAgua).toBe(100)

    // Un conflicto NO deja escritura: el conteo físico sigue como estaba (140 del alta) y no se tocó nada.
    const tras = await testPrisma.produccionItem.findFirst({
      where: { produccionId: prod3Id, producto: 'PACA_AGUA' },
      select: { stockIni: true, stockFinFisico: true, stockFinEsperado: true },
    })
    // #630 F2-C (opción B): D3 se creó con el teórico de D2 sin cierre (100 + 10 producidas − 0 entregas = 110),
    // no con el cierre viejo de D1. Lo que se prueba aquí no cambia: el conflicto no escribe nada.
    expect(tras?.stockIni).toBe(110)
    void d3
  })

  it('C · tras confirmar, el inicial es el vigente (130), el esperado 140 y el físico se conserva', async () => {
    const { d2, prod3Id } = await armarEscenario()
    await testPrisma.cierreDia.create({ data: { fecha: startOfDayInBogota(d2), cerradoPor: adminId, stockFinAgua: 130, stockFinHielo: 0 } })

    const res = await editarProduccion(put(prod3Id, {
      obs: 'Confirmo el inicial vigente',
      items: [item('PACA_AGUA', 20, { stockFinFisico: 140 }), item('PACA_HIELO', 0)],
      // El usuario revisó y aceptó el valor nuevo que le mostró el 409.
      stockInicialEsperado: { stockIniAgua: 130, stockIniHielo: 0, stockIniBotellon: 0 },
    }), { params: Promise.resolve({ id: prod3Id }) })

    expect(res.status).toBe(200)
    const tras = await testPrisma.produccionItem.findFirst({
      where: { produccionId: prod3Id, producto: 'PACA_AGUA' },
      select: { stockIni: true, stockFinFisico: true, stockFinEsperado: true, diferencia: true },
    })
    // inicial 130 + producido 20 − vendido 0 = 140 esperado; el físico digitado no se toca.
    expect(tras?.stockIni).toBe(130)
    expect(tras?.stockFinEsperado).toBe(140)
    expect(tras?.stockFinFisico).toBe(140)
    expect(Number(tras?.diferencia)).toBe(0)
  })

  it('D · una diferencia física real no desaparece al corregir el arrastre (físico 137 ⇒ dif 3)', async () => {
    const { d2, prod3Id } = await armarEscenario()
    await testPrisma.cierreDia.create({ data: { fecha: startOfDayInBogota(d2), cerradoPor: adminId, stockFinAgua: 130, stockFinHielo: 0 } })

    const res = await editarProduccion(put(prod3Id, {
      obs: 'El físico real es 137, faltan 3',
      items: [item('PACA_AGUA', 20, { stockFinFisico: 137 }), item('PACA_HIELO', 0)],
      stockInicialEsperado: { stockIniAgua: 130, stockIniHielo: 0, stockIniBotellon: 0 },
    }), { params: Promise.resolve({ id: prod3Id }) })

    expect(res.status).toBe(200)
    const tras = await testPrisma.produccionItem.findFirst({
      where: { produccionId: prod3Id, producto: 'PACA_AGUA' },
      select: { stockIni: true, stockFinEsperado: true, stockFinFisico: true, diferencia: true },
    })
    expect(tras?.stockIni).toBe(130)
    expect(tras?.stockFinEsperado).toBe(140)
    expect(tras?.stockFinFisico).toBe(137)
    expect(Number(tras?.diferencia)).toBe(3)
  })

  it('E · el POST de cierre no persiste un inicial que el servidor sabe viejo (409 con antes/ahora)', async () => {
    const { d2, d3 } = await armarEscenario()
    await testPrisma.cierreDia.create({ data: { fecha: startOfDayInBogota(d2), cerradoPor: adminId, stockFinAgua: 130, stockFinHielo: 0 } })
    await baseDeCaja(d3, 10_000)

    // La pantalla conservó 100 y manda ese inicial.
    const res = await crearCierre(postCierre({
      fecha: d3, baseDia: 10_000,
      stockIniAgua: 100, prodAgua: 20, stockFinAgua: 140,
      stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0,
      stockInicialEsperado: { stockIniAgua: 100, stockIniHielo: 0, stockIniBotellon: 0 },
    }))

    expect(res.status).toBe(409)
    const json = await res.json()
    expect(json.error?.code).toBe('STOCK_INICIAL_CAMBIO')
    expect(json.error?.impacto?.ahora?.stockIniAgua).toBe(130)
    expect(json.error?.impacto?.antes?.stockIniAgua).toBe(100)

    // Un conflicto no deja rastro de éxito: no se creó el cierre.
    expect(await testPrisma.cierreDia.findUnique({ where: { fecha: startOfDayInBogota(d3) } })).toBeNull()
  })

  it('F · confirmado el inicial nuevo, el cierre se guarda con 130 y conserva el conteo físico', async () => {
    const { d2, d3 } = await armarEscenario()
    await testPrisma.cierreDia.create({ data: { fecha: startOfDayInBogota(d2), cerradoPor: adminId, stockFinAgua: 130, stockFinHielo: 0 } })
    await baseDeCaja(d3, 10_000)

    const res = await crearCierre(postCierre({
      fecha: d3, baseDia: 10_000,
      stockIniAgua: 130, prodAgua: 20, stockFinAgua: 140,
      stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0,
      stockInicialEsperado: { stockIniAgua: 130, stockIniHielo: 0, stockIniBotellon: 0 },
    }))

    expect(res.status).toBe(201)
    const guardado = await testPrisma.cierreDia.findUnique({ where: { fecha: startOfDayInBogota(d3) } })
    expect(guardado?.stockIniAgua).toBe(130)
    expect(guardado?.stockFinAgua).toBe(140)
  })

  it('G · sin ancla previa (primer día) se usa la regla de Config, no un cero inventado', async () => {
    await testPrisma.config.create({ data: { clave: 'STOCK_INI_AGUA', valor: '55' } })
    const d3 = dia(1)
    await baseDeCaja(d3, 10_000)
    const s = await sellador()
    const r3 = await crearProduccion(post(cuerpo(s.id, 'MANANA', 20, {
      fecha: d3, items: [item('PACA_AGUA', 20, { stockFinFisico: 75 }), item('PACA_HIELO', 0)],
    })))
    expect([200, 201]).toContain(r3.status)

    const ancla = await resolverStockInicial(testPrisma, startOfDayInBogota(d3))
    expect(ancla.stockIniAgua).toBe(55)

    // El cierre con el valor de Config (55) sí procede.
    const res = await crearCierre(postCierre({
      fecha: d3, baseDia: 10_000,
      stockIniAgua: 55, prodAgua: 20, stockFinAgua: 75,
      stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0,
      stockInicialEsperado: { stockIniAgua: 55, stockIniHielo: 0, stockIniBotellon: 0 },
    }))
    expect(res.status).toBe(201)
  })

  it('H · un cliente antiguo que no envía el inicial esperado sigue cerrando (compatibilidad)', async () => {
    const { d2, d3 } = await armarEscenario()
    // D2 se cierra para no chocar con la guarda de hueco (#306): este caso mide la compatibilidad del campo,
    // no la del cierre atrasado, que ya cubren B–F.
    await testPrisma.cierreDia.create({ data: { fecha: startOfDayInBogota(d2), cerradoPor: adminId, stockFinAgua: 130, stockFinHielo: 0 } })
    await baseDeCaja(d3, 10_000)
    // Sin stockInicialEsperado: no hay con qué contrastar, así que el cierre procede igual que antes
    // de #740. Esto es lo que protege a cualquier cliente desplegado que aún no manda el campo
    // (y lo que un E2E con `stockIniAgua` hardcodeado estaba exigiendo).
    const res = await crearCierre(postCierre({
      fecha: d3, baseDia: 10_000,
      stockIniAgua: 100, prodAgua: 20, stockFinAgua: 140,
      stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0,
    }))
    expect(res.status).toBe(201)
    const guardado = await testPrisma.cierreDia.findUnique({ where: { fecha: startOfDayInBogota(d3) } })
    // Sin declaración no se le corrige el inicial al cliente: se respeta lo que envió.
    expect(guardado?.stockIniAgua).toBe(100)
  })

  it('I · dos cierres concurrentes sin declaración: ambos proceden o uno choca, nunca ambos bloqueados', async () => {
    // Regresión que destapó el E2E `race-conditions/cierre-concurrente.spec.ts`: con el inicial
    // comparado contra `stockIniAgua` (el número del cálculo, no una declaración), cualquier cliente
    // que enviara un inicial distinto del ancla recibía 409, y los DOS cierres caían.
    const { d2, d3 } = await armarEscenario()
    await testPrisma.cierreDia.create({ data: { fecha: startOfDayInBogota(d2), cerradoPor: adminId, stockFinAgua: 130, stockFinHielo: 0 } })
    await baseDeCaja(d3, 10_000)

    // Payload como el del E2E: sin `stockInicialEsperado` y con un inicial que no es el ancla.
    const payload = {
      fecha: d3, baseDia: 10_000,
      stockIniAgua: 100, prodAgua: 20, stockFinAgua: 140,
      stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0,
    }
    const [r1, r2] = await Promise.all([
      crearCierre(postCierre(payload)),
      crearCierre(postCierre(payload)),
    ])
    const status = [r1.status, r2.status]

    // Exactamente uno cierra el día; el otro choca con CIERRE_YA_EXISTE (409).
    expect(status.filter(s => s === 201)).toHaveLength(1)
    expect(status.filter(s => s === 409)).toHaveLength(1)
    // Ninguno se bloqueó por el inicial: no aparece STOCK_INICIAL_CAMBIO.
    const cuerpos = await Promise.all([r1.json(), r2.json()])
    expect(cuerpos.some(c => c.error?.code === 'STOCK_INICIAL_CAMBIO')).toBe(false)
  })

  /** Dos turnos del mismo sellador el mismo día, con D1 cerrado en 100: Mañana produce 20 y Tarde produce 10. */
  async function armarDosTurnos() {
    const s = await sellador()
    const d1 = dia(3), d2 = dia(2), d3 = dia(1)
    await testPrisma.cierreDia.create({ data: { fecha: startOfDayInBogota(d1), cerradoPor: adminId, stockFinAgua: 100, stockFinHielo: 0 } })
    const r1 = await crearProduccion(post(cuerpo(s.id, 'MANANA', 20, { fecha: d3, items: [item('PACA_AGUA', 20, { stockFinFisico: 120 }), item('PACA_HIELO', 0)] })))
    const r2 = await crearProduccion(post(cuerpo(s.id, 'TARDE', 10, { fecha: d3, items: [item('PACA_AGUA', 10, { stockFinFisico: 130 }), item('PACA_HIELO', 0)] })))
    expect([r1.status, r2.status]).toEqual([201, 201])
    const manana = (await r1.json()).produccion.id as string
    const tarde = (await r2.json()).produccion.id as string
    return { d2, d3, manana, tarde }
  }
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

  it('J · editar el primer turno del día no pide revisión si ningún cierre cambió (los turnos posteriores no cuentan)', async () => {
    const { manana } = await armarDosTurnos()
    const res = await editarProduccion(put(manana, {
      obs: 'Solo agrego una nota',
      items: [item('PACA_AGUA', 20, { stockFinFisico: 120 }), item('PACA_HIELO', 0)],
      // Es el inicial con el que se creó el registro: 100 (ancla de D1). La Tarde, creada después, no suma.
      stockInicialEsperado: { stockIniAgua: 100, stockIniHielo: 0, stockIniBotellon: 0 },
    }), ctx(manana))
    expect(res.status).toBe(200)
    const tras = await testPrisma.produccionItem.findFirst({ where: { produccionId: manana, producto: 'PACA_AGUA' }, select: { stockIni: true } })
    expect(tras?.stockIni).toBe(100)
  })

  it('K · tras mover el ancla, el segundo turno pide revisión una vez y la confirmación sí se guarda', async () => {
    const { d2, tarde } = await armarDosTurnos()
    await testPrisma.cierreDia.create({ data: { fecha: startOfDayInBogota(d2), cerradoPor: adminId, stockFinAgua: 130, stockFinHielo: 0 } })
    const cuerpoPut = (inicial: number) => ({
      obs: 'Reviso el inicial',
      items: [item('PACA_AGUA', 10, { stockFinFisico: 130 }), item('PACA_HIELO', 0)],
      stockInicialEsperado: { stockIniAgua: inicial, stockIniHielo: 0, stockIniBotellon: 0 },
    })

    // La pantalla declara lo que tenía guardado el registro: 100 (ancla vieja) + 20 de la mañana = 120.
    const primero = await editarProduccion(put(tarde, cuerpoPut(120)), ctx(tarde))
    expect(primero.status).toBe(409)
    const c = await primero.json()
    expect(c.error?.code).toBe('STOCK_INICIAL_CAMBIO')
    // Vigente: ancla 130 + 20 de la mañana = 150. Sin escritura.
    expect(c.error?.impacto?.antes?.stockIniAgua).toBe(120)
    expect(c.error?.impacto?.ahora?.stockIniAgua).toBe(150)
    const sinCambio = await testPrisma.produccionItem.findFirst({ where: { produccionId: tarde, producto: 'PACA_AGUA' }, select: { stockIni: true } })
    expect(sinCambio?.stockIni).toBe(120)

    // La persona acepta el valor nuevo (el que mostró el 409): se guarda y el inicial queda en 150.
    const segundo = await editarProduccion(put(tarde, cuerpoPut(150)), ctx(tarde))
    expect(segundo.status).toBe(200)
    const tras = await testPrisma.produccionItem.findFirst({ where: { produccionId: tarde, producto: 'PACA_AGUA' }, select: { stockIni: true, stockFinFisico: true } })
    expect(tras?.stockIni).toBe(150)
    expect(tras?.stockFinFisico).toBe(130) // el conteo físico digitado se conserva
  })
})
