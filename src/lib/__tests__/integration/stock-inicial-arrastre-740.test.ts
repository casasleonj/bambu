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

const dia = (atras: number) => dayInBogota(new Date(Date.now() - atras * 86_400_000))
let adminId: string

const post = (body: unknown) => new NextRequest('http://localhost/api/produccion', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const put = (id: string, body: unknown) => new NextRequest(`http://localhost/api/produccion/${id}`, {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const postCierre = (body: unknown) => new NextRequest('http://localhost/api/cierre', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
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
    expect(tras?.stockIni).toBe(100)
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

  it('A1 · dos turnos: editar el primero conserva su inicial (no absorbe lo del segundo)', async () => {
    // Criterio A del plan. Día con dos registros: el primero produce 20, el segundo 30, sin salidas.
    // El inicial del PRIMERO es el ancla (100); el del SEGUNDO es 100 + 20 = 120.
    // Con `id: { not: id }` el primero se llevaba también el neto del segundo y daba 150.
    const d = dia(1)
    await testPrisma.config.upsert({
      where: { clave: 'STOCK_INI_AGUA' }, create: { clave: 'STOCK_INI_AGUA', valor: '100' }, update: { valor: '100' },
    })

    const s1 = await sellador()
    const s2 = await sellador()
    const r1 = await crearProduccion(post(cuerpo(s1.id, 'MANANA', 20)))
    expect(r1.status).toBe(201)
    const p1 = (await r1.json()).produccion
    const r2 = await crearProduccion(post(cuerpo(s2.id, 'TARDE', 30)))
    expect(r2.status).toBe(201)
    const p2 = (await r2.json()).produccion

    // El alta ya calcula cada inicial con su propia posición.
    const i1 = await testPrisma.produccionItem.findFirst({ where: { produccionId: p1.id, producto: 'PACA_AGUA' } })
    const i2 = await testPrisma.produccionItem.findFirst({ where: { produccionId: p2.id, producto: 'PACA_AGUA' } })
    expect(i1?.stockIni).toBe(100)
    expect(i2?.stockIni).toBe(120)

    // Y el PUT respeta esa posición: editar el primero no lo empuja a 150.
    const edit1 = await editarProduccion(put(p1.id, {
      obs: 'Edito el primer turno', items: [item('PACA_AGUA', 20), item('PACA_HIELO', 0)],
      stockInicialEsperado: { stockIniAgua: 100, stockIniHielo: 0 },
    }), { params: Promise.resolve({ id: p1.id }) })
    expect(edit1.status).toBe(200)
    const trasEdit1 = await testPrisma.produccionItem.findFirst({ where: { produccionId: p1.id, producto: 'PACA_AGUA' } })
    expect(trasEdit1?.stockIni).toBe(100)

    // Editar el segundo sí ve lo del primero: 100 + 20 = 120.
    const edit2 = await editarProduccion(put(p2.id, {
      obs: 'Edito el segundo turno', items: [item('PACA_AGUA', 30), item('PACA_HIELO', 0)],
      stockInicialEsperado: { stockIniAgua: 120, stockIniHielo: 0 },
    }), { params: Promise.resolve({ id: p2.id }) })
    expect(edit2.status).toBe(200)
    const trasEdit2 = await testPrisma.produccionItem.findFirst({ where: { produccionId: p2.id, producto: 'PACA_AGUA' } })
    expect(trasEdit2?.stockIni).toBe(120)

    // El inicial de la JORNADA (lo que verá el cierre) sigue siendo el ancla: 100, no la suma.
    const ancla = await resolverStockInicial(testPrisma, startOfDayInBogota(d))
    expect(ancla.stockIniAgua).toBe(100)
  })

  it('A2 · el orden real es el de captura, no el nombre del turno', async () => {
    // MAÑANA/TARDE/NOCHE ordenados alfabéticamente darían NOCHE < MANANA < TARDE: al revés de como
    // se trabaja. Y si alguien corrige el turno después, el orden de captura no cambia.
    // Aquí el que se registró primero es TARDE y el segundo es MANANA: si se dedujera por turno,
    // el segundo (MANANA) se consideraría anterior y su inicial no incluiría las 20 del primero.
    await testPrisma.config.upsert({
      where: { clave: 'STOCK_INI_AGUA' }, create: { clave: 'STOCK_INI_AGUA', valor: '100' }, update: { valor: '100' },
    })
    const s1 = await sellador()
    const s2 = await sellador()
    const primero = (await (await crearProduccion(post(cuerpo(s1.id, 'TARDE', 20)))).json()).produccion
    const segundo = (await (await crearProduccion(post(cuerpo(s2.id, 'MANANA', 30)))).json()).produccion

    // El segundo en capturarse debe ver las 20 del primero aunque su turno se llame MANANA.
    const edit = await editarProduccion(put(segundo.id, {
      obs: 'Edito el capturado segundo', items: [item('PACA_AGUA', 30), item('PACA_HIELO', 0)],
      stockInicialEsperado: { stockIniAgua: 120, stockIniHielo: 0 },
    }), { params: Promise.resolve({ id: segundo.id }) })
    expect(edit.status).toBe(200)

    // Y al revés: el TARDE (capturado primero) sigue anclado en 100.
    const editPrimero = await editarProduccion(put(primero.id, {
      obs: 'Edito el capturado primero', items: [item('PACA_AGUA', 20), item('PACA_HIELO', 0)],
      stockInicialEsperado: { stockIniAgua: 100, stockIniHielo: 0 },
    }), { params: Promise.resolve({ id: primero.id }) })
    expect(editPrimero.status).toBe(200)
    const item1 = await testPrisma.produccionItem.findFirst({ where: { produccionId: primero.id, producto: 'PACA_AGUA' } })
    expect(item1?.stockIni).toBe(100)
  })

  it('A3 · corregir el arrastre no revaloriza la comisión ni toca pagos', async () => {
    // Criterio E: la tarifa del sellador puede cambiar después del registro; una corrección de
    // inicial no debe recalcular la comisión con la tarifa nueva ni mover ningún pago.
    const d3 = dia(1)
    const d2 = dia(2)
    await testPrisma.config.upsert({
      where: { clave: 'STOCK_INI_AGUA' }, create: { clave: 'STOCK_INI_AGUA', valor: '100' }, update: { valor: '100' },
    })
    const s = await sellador()
    const prod = (await (await crearProduccion(post(cuerpo(s.id, 'MANANA', 20)))).json()).produccion
    const comOriginal = Number((await testPrisma.produccion.findUnique({ where: { id: prod.id } }))!.comSellTotal)

    // Sube la tarifa del sellador DESPUÉS del registro.
    await testPrisma.trabajador.update({ where: { id: s.id }, data: { comPacaAgua: 999 } })

    // Llega tarde el cierre de D2: mueve el ancla de D3.
    await testPrisma.cierreDia.create({
      data: { fecha: startOfDayInBogota(d2), cerradoPor: adminId, stockFinAgua: 130, stockFinHielo: 0 },
    })

    // El PUT con el inicial viejo se rechaza y no escribe: la comisión no se movió.
    const rechazo = await editarProduccion(put(prod.id, {
      obs: 'Reintento con el inicial viejo', items: [item('PACA_AGUA', 20), item('PACA_HIELO', 0)],
      stockInicialEsperado: { stockIniAgua: 100, stockIniHielo: 0 },
    }), { params: Promise.resolve({ id: prod.id }) })
    expect(rechazo.status).toBe(409)
    const trasRechazo = (await testPrisma.produccion.findUnique({ where: { id: prod.id } }))!
    expect(Number(trasRechazo.comSellTotal)).toBe(comOriginal)

    // Tras confirmar el inicial nuevo sin tocar cantidades, la comisión se conserva: revisar un
    // arrastre no revaloriza dinero con la tarifa de hoy.
    const aceptado = await editarProduccion(put(prod.id, {
      obs: 'Confirmo el inicial vigente',
      stockInicialEsperado: { stockIniAgua: 130, stockIniHielo: 0 },
    }), { params: Promise.resolve({ id: prod.id }) })
    expect(aceptado.status).toBe(200)
    const trasAceptar = (await testPrisma.produccion.findUnique({ where: { id: prod.id } }))!
    expect(Number(trasAceptar.comSellTotal)).toBe(comOriginal)

    // Y corregir cantidades de verdad sí recalcula, como siempre (#645): el flujo no se rompió.
    const conCantidades = await editarProduccion(put(prod.id, {
      obs: 'Corrijo el conteo real',
      items: [item('PACA_AGUA', 25), item('PACA_HIELO', 0)],
      stockInicialEsperado: { stockIniAgua: 130, stockIniHielo: 0 },
    }), { params: Promise.resolve({ id: prod.id }) })
    expect(conCantidades.status).toBe(200)
    const trasCorregir = (await testPrisma.produccion.findUnique({ where: { id: prod.id } }))!
    expect(Number(trasCorregir.comSellTotal)).toBe(25 * 999)
    void d3
  })

  it('A4 · un cierre posterior al día no mueve su inicial', async () => {
    // Criterio E: solo cuenta el último cierre ESTRICTAMENTE anterior. Un cierre más nuevo no ancla.
    const d3 = dia(1)
    const d4 = dia(0)
    await testPrisma.cierreDia.create({
      data: { fecha: startOfDayInBogota(d4), cerradoPor: adminId, stockFinAgua: 999, stockFinHielo: 0 },
    })
    const ancla = await resolverStockInicial(testPrisma, startOfDayInBogota(d3))
    expect(ancla.stockIniAgua).not.toBe(999)
    void d3
  })

  it('D · D2 cerrando y D3 editándose no se solapan sobre la frontera del día', async () => {
    // Criterio D. La prueba de «dos cierres de la MISMA fecha» no cubre esto: aquí son fechas
    // distintas, así que no comparten el lock del día. Lo que comparten es la FRONTERA: el cierre
    // de D2 mueve el ancla con la que D3 calcula su inicial.
    //
    // Para que no dependa del azar del planificador, se retiene ese lock desde fuera: mientras está
    // tomado, ni el cierre de D2 ni la edición de D3 pueden avanzar. Sin la coordinación (sabotaje),
    // ambos terminarían de inmediato; con ella, ambos esperan.
    const d2 = dia(2)
    const d3 = dia(1)
    await testPrisma.config.upsert({
      where: { clave: 'STOCK_INI_AGUA' }, create: { clave: 'STOCK_INI_AGUA', valor: '100' }, update: { valor: '100' },
    })
    await baseDeCaja(d2, 10_000)
    const s = await sellador()
    const prod3 = (await (await crearProduccion(post(cuerpo(s.id, 'MANANA', 20, { fecha: d3 })))).json()).produccion

    const { PrismaClient } = await import('@prisma/client')
    const otra = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } })
    let soltar!: () => void
    const retenido = new Promise<void>((r) => { soltar = r })

    try {
      // Conexión externa que toma la misma clave de frontera que usan las dos rutas.
      const fronteraD3 = startOfDayInBogota(d3).toISOString()
      const claveFrontera = `CIERRE:ANCLA:${fronteraD3}`
      const mantieneLock = otra.$transaction(async (tx) => {
        // Misma primitiva y misma clave que `acquireAdvisoryLockTx` (locks.ts): solo así la
        // retención externa bloquea de verdad a los dos handlers.
        await tx.$queryRawUnsafe(
          `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))::text`, claveFrontera,
        )
        await retenido
      }, { timeout: 40_000 })

      await new Promise(r => setTimeout(r, 200))

      // Ambas rutas reales, sin esperar: deben quedarse bloqueadas.
      const putD3 = editarProduccion(put(prod3.id, {
        obs: 'Edito D3', stockInicialEsperado: { stockIniAgua: 100, stockIniHielo: 0 },
      }), { params: Promise.resolve({ id: prod3.id }) })
      const cierreD2 = crearCierre(postCierre({
        fecha: d2, baseDia: 10_000,
        stockIniAgua: 100, prodAgua: 0, stockFinAgua: 130,
        stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0,
        stockInicialEsperado: { stockIniAgua: 100, stockIniHielo: 0 },
      }))

      /** true si la promesa sigue sin resolver al vencer el plazo. */
      const siguePendiente = (pr: Promise<unknown>) =>
        Promise.race([pr.then(() => false), new Promise<boolean>(r => setTimeout(() => r(true), 600))])

      const [putEspera, cierreEspera] = await Promise.all([siguePendiente(putD3), siguePendiente(cierreD2)])
      expect(putEspera).toBe(true)
      expect(cierreEspera).toBe(true)

      // Se libera la frontera y ambas terminan: no quedaron trabadas.
      soltar()
      const [resPut, resCierre] = await Promise.all([putD3, cierreD2])
      await mantieneLock
      expect([200, 409]).toContain(resPut.status)
      expect([201, 409]).toContain(resCierre.status)

      // Sin efectos duplicados y sin dato incoherente.
      expect(await testPrisma.cierreDia.count({ where: { fecha: startOfDayInBogota(d2) } })).toBe(1)
      const item = await testPrisma.produccionItem.findFirst({
        where: { produccionId: prod3.id, producto: 'PACA_AGUA' }, select: { stockIni: true },
      })
      const ancla = await resolverStockInicial(testPrisma, startOfDayInBogota(d3))
      // Si el cierre de D2 ya confirmó, el inicial persistido no puede seguir siendo el viejo 100:
      // o el PUT se negó (409, sin escribir) o vio el ancla nueva.
      if (ancla.stockIniAgua === 130) {
        expect([100, 130]).toContain(item?.stockIni)
        if (resPut.status === 409) expect(item?.stockIni).toBe(100)
      }
    } finally {
      await otra.$disconnect()
    }
  })

  it('J · jornada ya cerrada: ni el PUT ni el POST reescriben el inicial', async () => {
    // Criterio E (jornada cerrada). El día tiene cierre confirmado: la guarda debe ganar SIEMPRE,
    // incluso cuando el inicial declarado coincide con el vigente. Si el orden se invirtiera (validar
    // stock antes que el cierre) el 409 de stock enmascararía el bloqueo y el usuario reintentaría en
    // bucle contra un día que ya no se puede tocar.
    const d3 = dia(1)
    await testPrisma.config.upsert({
      where: { clave: 'STOCK_INI_AGUA' }, create: { clave: 'STOCK_INI_AGUA', valor: '100' }, update: { valor: '100' },
    })
    const s = await sellador()
    const prod = (await (await crearProduccion(post(cuerpo(s.id, 'MANANA', 20, { fecha: d3 })))).json()).produccion

    // Se cierra D3.
    await baseDeCaja(d3, 10_000)
    const cierre = await crearCierre(postCierre({
      fecha: d3, baseDia: 10_000,
      stockIniAgua: 100, prodAgua: 20, stockFinAgua: 120,
      stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0,
      stockInicialEsperado: { stockIniAgua: 100, stockIniHielo: 0 },
    }))
    expect(cierre.status).toBe(201)
    const cierreGuardado = await testPrisma.cierreDia.findUnique({ where: { fecha: startOfDayInBogota(d3) } })

    // PUT con el inicial correcto: la guarda de cierre cerrado debe dar 409 igualmente.
    const edit = await editarProduccion(put(prod.id, {
      obs: 'Intento editar un día cerrado',
      stockInicialEsperado: { stockIniAgua: 100, stockIniHielo: 0 },
    }), { params: Promise.resolve({ id: prod.id }) })
    expect(edit.status).toBe(409)
    expect((await edit.json()).error?.message).toMatch(/cerrad/i)

    // Nada se movió: el item conserva su inicial y el cierre su propio valor.
    const it1 = await testPrisma.produccionItem.findFirst({
      where: { produccionId: prod.id, producto: 'PACA_AGUA' }, select: { stockIni: true },
    })
    expect(it1?.stockIni).toBe(100)
    const cierreDespues = await testPrisma.cierreDia.findUnique({ where: { fecha: startOfDayInBogota(d3) } })
    expect(cierreDespues?.stockIniAgua).toBe(cierreGuardado?.stockIniAgua)

    // Y un segundo POST de cierre para el mismo día tampoco duplica ni reescribe.
    const reintento = await crearCierre(postCierre({
      fecha: d3, baseDia: 10_000,
      stockIniAgua: 130, prodAgua: 20, stockFinAgua: 150,
      stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0,
      stockInicialEsperado: { stockIniAgua: 130, stockIniHielo: 0 },
    }))
    expect(reintento.status).toBe(409)
    expect(await testPrisma.cierreDia.count({ where: { fecha: startOfDayInBogota(d3) } })).toBe(1)
    const final = await testPrisma.cierreDia.findUnique({ where: { fecha: startOfDayInBogota(d3) } })
    expect(final?.stockIniAgua).toBe(100) // el 130 del reintento no se persistió
  })

  it('K · sin rol ADMIN no se edita ni se cierra, aunque el inicial sea el vigente', async () => {
    // Criterio E (permisos). El 409 de stock no debe poder alcanzarse sin autorización: si la
    // comprobación de rol quedara después, un usuario sin permiso podría al menos sondear el inicial.
    const d3 = dia(1)
    await testPrisma.config.upsert({
      where: { clave: 'STOCK_INI_AGUA' }, create: { clave: 'STOCK_INI_AGUA', valor: '100' }, update: { valor: '100' },
    })
    const s = await sellador()
    const prod = (await (await crearProduccion(post(cuerpo(s.id, 'MANANA', 20, { fecha: d3 })))).json()).produccion
    const inicialAntes = (await testPrisma.produccionItem.findFirst({
      where: { produccionId: prod.id, producto: 'PACA_AGUA' }, select: { stockIni: true },
    }))?.stockIni

    // Sesión de un rol sin permiso de edición/cierre.
    mockAuth.mockResolvedValue({
      user: { id: adminId, role: 'SELLADOR', rol: 'SELLADOR', email: 'sellador@bambu.com' },
      expires: '2099-01-01T00:00:00.000Z',
    })

    const edit = await editarProduccion(put(prod.id, {
      obs: 'Intento sin permiso', stockInicialEsperado: { stockIniAgua: 100, stockIniHielo: 0 },
    }), { params: Promise.resolve({ id: prod.id }) })
    expect(edit.status).toBe(403)

    await baseDeCaja(d3, 10_000)
    const cierre = await crearCierre(postCierre({
      fecha: d3, baseDia: 10_000,
      stockIniAgua: 100, prodAgua: 20, stockFinAgua: 120,
      stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0,
      stockInicialEsperado: { stockIniAgua: 100, stockIniHielo: 0 },
    }))
    expect(cierre.status).toBe(403)

    // Sin efectos: el inicial no cambió y no se creó cierre.
    const inicialDespues = (await testPrisma.produccionItem.findFirst({
      where: { produccionId: prod.id, producto: 'PACA_AGUA' }, select: { stockIni: true },
    }))?.stockIni
    expect(inicialDespues).toBe(inicialAntes)
    expect(await testPrisma.cierreDia.count({ where: { fecha: startOfDayInBogota(d3) } })).toBe(0)

    // Se restaura la sesión de admin: `beforeEach` la repone, pero el resto del archivo no debe
    // heredar este mock si algún caso comparte proceso.
    mockAuth.mockResolvedValue({
      user: { id: adminId, role: 'ADMIN', rol: 'ADMIN', email: 'admin@bambu.com' },
      expires: '2099-01-01T00:00:00.000Z',
    })
  })
})
