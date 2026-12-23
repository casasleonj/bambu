// @tests #1029 HU-05 — anular un pedido con comisión de repartidor o de un día ya cerrado (Postgres real).
// Decisión PO (25-11): el ADMIN decide si la comisión se conserva; se protegen cierres previos.
// Decisión PO (22-12, «Queda para revisar»): lo ya pagado que deja de corresponder queda en Nómina por revisar,
// nunca se descuenta solo.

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
import { POST as anularRoute } from '@/app/api/pedidos/[id]/anular/route'
import { GET as impactoRoute } from '@/app/api/pedidos/[id]/anular/impacto/route'
import { crearPedidoUseCase, anularPedidoUseCase } from '@/modules/pedidos'
import { comisionRepartidoresDelDia } from '@/lib/comision-repartidor'
import { evaluarAnulacion } from '@/lib/anulacion-comision'
import { startOfDayBogota } from '@/lib/dates'
import { GET as listarRoute } from '@/app/api/nomina/comisiones-por-revisar/route'
import { POST as resolverRoute } from '@/app/api/nomina/comisiones-por-revisar/[id]/route'

const TARIFA_AGUA = 400
const unico = () => `hu05-${randomUUID()}`
const bogota = (dia: string, hora = '10:00:00') => new Date(`${dia}T${hora}-05:00`)

let adminId: string
let clienteId: string

async function repartidor(nombre: string) {
  return (await testPrisma.trabajador.create({
    data: { nombre, rol: 'REPARTIDOR', usaMoto: true, tipoPago: 'COMISION', activo: true, comRepartAgua: TARIFA_AGUA, comRepartHielo: 250 },
  })).id
}

async function pedidoEntregado(o: { repartidorId: string | null; agua: number; dia: string; canal?: 'DOMICILIO' | 'PUNTO'; embarqueId?: string }) {
  const { pedido } = await crearPedidoUseCase.execute({
    clienteId, canal: o.canal ?? 'DOMICILIO', origen: 'PEDIDO',
    items: [{ producto: 'PACA_AGUA', cantidad: o.agua }], pagos: [],
    createdById: adminId, createdByRole: 'ADMIN', offlineId: unico(),
  })
  await testPrisma.pedido.update({
    where: { id: pedido.id },
    data: { estadoEntrega: 'ENTREGADO', estado: 'ENTREGADO', cPacaAguaEnt: o.agua, entregadoAt: bogota(o.dia), entregadoPorId: o.repartidorId, ...(o.embarqueId ? { embarqueId: o.embarqueId } : {}) },
  })
  // Las líneas también quedan entregadas: el repositorio recalcula los acumulados desde ellas al guardar.
  await testPrisma.pedidoItem.updateMany({ where: { pedidoId: pedido.id }, data: { cantEntrega: o.agua } })
  return pedido.id
}

const pagar = (trabajadorId: string, dia: string, monto: number) =>
  testPrisma.pagoComisionRepartidor.create({ data: { trabajadorId, fecha: startOfDayBogota(dia), fechaPagoReal: startOfDayBogota(dia), monto, concepto: 'REPARTO', metodo: 'EFECTIVO' } })

const comisionDe = async (trabajadorId: string, dia: string) =>
  (await comisionRepartidoresDelDia(testPrisma, dia)).find(r => r.trabajadorId === trabajadorId)?.total ?? 0

const sesion = (role: 'ADMIN' | 'ASISTENTE') => mockAuth.mockResolvedValue({ user: { id: adminId, role }, expires: '2099-01-01T00:00:00.000Z' })

async function anularPorApi(id: string, body: Record<string, unknown>) {
  const res = await anularRoute(new NextRequest(`http://localhost/api/pedidos/${id}/anular`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ motivo: 'Cliente devolvió', ...body }),
  }), { params: Promise.resolve({ id }) })
  return { status: res.status, json: await res.json() }
}

async function verImpacto(id: string) {
  const res = await impactoRoute(new NextRequest(`http://localhost/api/pedidos/${id}/anular/impacto`), { params: Promise.resolve({ id }) })
  return { status: res.status, json: await res.json() }
}

describe('#1029 HU-05 — anulación con comisión o día cerrado (Postgres real)', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    clienteId = (await testPrisma.cliente.create({
      data: { nombre: 'Cliente HU-05', telefono: '3001239905', direccion: 'Calle 5 # 5-5', barrio: 'Centro', limitePedidosFiados: 20, activo: true },
    })).id
  })
  afterAll(async () => { await disconnect() })
  beforeEach(() => { sesion('ADMIN') })

  it('vista previa: muestra la comisión que baja, lo pagado y el sobrepago, sin escribir nada', async () => {
    const dia = '2026-04-01'
    const rep = await repartidor('Previa HU05')
    const id = await pedidoEntregado({ repartidorId: rep, agua: 5, dia })
    await pagar(rep, dia, 5 * TARIFA_AGUA)

    const { status, json } = await verImpacto(id)
    expect(status).toBe(200)
    const fila = json.comision.find((f: { trabajadorId: string }) => f.trabajadorId === rep)
    expect(fila).toMatchObject({ dia, antes: 2000, despues: 0, comision: 2000, pagadoCaja: 2000, enNomina: false, sobrepago: 2000 })
    expect(json.requiereRevision).toBe(true)
    expect(json.puedeAnular).toBe(true)
    expect(typeof json.token).toBe('string')
    // Solo lectura: el pedido sigue entregado y la comisión intacta.
    expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id } })).estadoEntrega).toBe('ENTREGADO')
    expect(await comisionDe(rep, dia)).toBe(2000)
  })

  it('sin decisión del ADMIN no anula: la comisión y el pedido quedan como estaban', async () => {
    const dia = '2026-04-02'
    const rep = await repartidor('SinDecision HU05')
    const id = await pedidoEntregado({ repartidorId: rep, agua: 2, dia })
    const { json: previa } = await verImpacto(id)

    const r = await anularPorApi(id, { impactoToken: previa.token })
    expect(r.status).toBe(409)
    expect(r.json.error.code).toBe('REQUIERE_DECISION_COMISION')
    expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id } })).estadoEntrega).toBe('ENTREGADO')
    expect(await testPrisma.anulacionComision.count({ where: { pedidoId: id } })).toBe(0)
    expect(await comisionDe(rep, dia)).toBe(800)
  })

  it('«No le corresponde» con comisión ya pagada: el pago no cambia y el sobrepago queda por revisar', async () => {
    const dia = '2026-04-03'
    const rep = await repartidor('Pagada HU05')
    const id = await pedidoEntregado({ repartidorId: rep, agua: 3, dia })
    const pago = await pagar(rep, dia, 3 * TARIFA_AGUA)
    const { json: previa } = await verImpacto(id)

    const r = await anularPorApi(id, { impactoToken: previa.token, decisionComision: 'NO_CORRESPONDE' })
    expect(r.status).toBe(200)
    expect(r.json.comisionPorRevisar).toBe(1200)

    expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id } })).estadoEntrega).toBe('ANULADO')
    expect(await comisionDe(rep, dia)).toBe(0)
    const pagoDespues = await testPrisma.pagoComisionRepartidor.findUniqueOrThrow({ where: { id: pago.id } })
    expect(Number(pagoDespues.monto)).toBe(1200)
    const fila = await testPrisma.comisionPorRevisar.findFirstOrThrow({ where: { pedidoId: id } })
    expect(fila).toMatchObject({ trabajadorId: rep, origen: 'CAJA', estado: 'PENDIENTE', motivo: 'Cliente devolvió', anuladoPorId: adminId })
    expect(Number(fila.monto)).toBe(1200)
    const decision = await testPrisma.anulacionComision.findUniqueOrThrow({ where: { pedidoId: id } })
    expect(decision.decision).toBe('NO_CORRESPONDE')
    expect(decision.decididoPorId).toBe(adminId)
  })

  it('«Le corresponde»: el pedido queda anulado pero su comisión sigue contando y no hay nada por revisar', async () => {
    const dia = '2026-04-04'
    const rep = await repartidor('Conserva HU05')
    const id = await pedidoEntregado({ repartidorId: rep, agua: 4, dia })
    await pagar(rep, dia, 4 * TARIFA_AGUA)
    const { json: previa } = await verImpacto(id)

    const r = await anularPorApi(id, { impactoToken: previa.token, decisionComision: 'CONSERVA' })
    expect(r.status).toBe(200)
    expect(r.json.comisionPorRevisar).toBeUndefined()
    expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id } })).estadoEntrega).toBe('ANULADO')
    expect(await comisionDe(rep, dia)).toBe(1600)
    expect(await testPrisma.comisionPorRevisar.count({ where: { pedidoId: id } })).toBe(0)
    expect((await testPrisma.anulacionComision.findUniqueOrThrow({ where: { pedidoId: id } })).decision).toBe('CONSERVA')
  })

  it('«No le corresponde» sin pagar: solo baja lo pendiente; nada queda por revisar', async () => {
    const dia = '2026-04-05'
    const rep = await repartidor('Impaga HU05')
    const otro = await pedidoEntregado({ repartidorId: rep, agua: 1, dia })
    const id = await pedidoEntregado({ repartidorId: rep, agua: 2, dia })
    const { json: previa } = await verImpacto(id)
    const fila = previa.comision.find((f: { trabajadorId: string }) => f.trabajadorId === rep)
    expect(fila).toMatchObject({ antes: 1200, despues: 400, pendienteAntes: 1200, pendienteDespues: 400, sobrepago: 0 })

    const r = await anularPorApi(id, { impactoToken: previa.token, decisionComision: 'NO_CORRESPONDE' })
    expect(r.status).toBe(200)
    expect(await comisionDe(rep, dia)).toBe(400)
    expect(await testPrisma.comisionPorRevisar.count({ where: { pedidoId: id } })).toBe(0)
    expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id: otro } })).estadoEntrega).toBe('ENTREGADO')
  })

  it('pago parcial: solo lo pagado por encima de lo que queda es sobrepago (ejemplo 100.000/20.000 en escala)', async () => {
    const dia = '2026-04-06'
    const rep = await repartidor('Parcial HU05')
    await pedidoEntregado({ repartidorId: rep, agua: 4, dia }) // 1.600 que siguen valiendo
    const id = await pedidoEntregado({ repartidorId: rep, agua: 1, dia }) // 400 que se invalidan
    await pagar(rep, dia, 2000)
    const { json: previa } = await verImpacto(id)
    expect(previa.comision.find((f: { trabajadorId: string }) => f.trabajadorId === rep)).toMatchObject({ antes: 2000, despues: 1600, sobrepago: 400 })

    await pagar(rep, dia, 0.01) // otro pago cambia el impacto: la huella vieja ya no sirve
    const viejo = await anularPorApi(id, { impactoToken: previa.token, decisionComision: 'NO_CORRESPONDE' })
    expect(viejo.status).toBe(409)
    expect(viejo.json.error.code).toBe('IMPACTO_CAMBIO')
    expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id } })).estadoEntrega).toBe('ENTREGADO')

    const { json: nueva } = await verImpacto(id)
    const r = await anularPorApi(id, { impactoToken: nueva.token, decisionComision: 'NO_CORRESPONDE' })
    expect(r.status).toBe(200)
    expect(r.json.comisionPorRevisar).toBe(400)
  })

  it('el asistente no puede anular un pedido con comisión: lo ve y se lo pide a un administrador', async () => {
    const dia = '2026-04-07'
    const rep = await repartidor('Asistente HU05')
    const id = await pedidoEntregado({ repartidorId: rep, agua: 1, dia })
    sesion('ASISTENTE')
    const { json: previa } = await verImpacto(id)
    expect(previa.puedeAnular).toBe(false)
    const r = await anularPorApi(id, { impactoToken: previa.token, decisionComision: 'NO_CORRESPONDE' })
    expect(r.status).toBe(403)
    expect(r.json.error.code).toBe('REQUIERE_ADMIN')
    expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id } })).estadoEntrega).toBe('ENTREGADO')
  })

  it('día cerrado sin comisión: solo ADMIN, con revisión; el cierre guardado no cambia', async () => {
    const dia = '2026-04-08'
    const id = await pedidoEntregado({ repartidorId: null, agua: 2, dia, canal: 'PUNTO' })
    const cierre = await testPrisma.cierreDia.create({ data: { fecha: startOfDayBogota(dia), totalVentas: 1234, reporte: { marca: 'guardado' } } })

    sesion('ASISTENTE')
    expect((await anularPorApi(id, {})).json.error.code).toBe('REQUIERE_ADMIN')

    sesion('ADMIN')
    expect((await anularPorApi(id, {})).json.error.code).toBe('IMPACTO_SIN_REVISAR')
    const { json: previa } = await verImpacto(id)
    expect(previa.diasCerrados).toEqual([dia])
    expect(previa.comision).toEqual([])
    const r = await anularPorApi(id, { impactoToken: previa.token })
    expect(r.status).toBe(200)

    const despues = await testPrisma.cierreDia.findUniqueOrThrow({ where: { id: cierre.id } })
    expect(Number(despues.totalVentas)).toBe(1234)
    expect(despues.reporte).toEqual({ marca: 'guardado' })
    expect((await testPrisma.anulacionComision.findUniqueOrThrow({ where: { pedidoId: id } })).diaCerrado).toBe(true)
  })

  it('sin comisión ni día cerrado, la anulación sigue como antes (asistente, sin huella)', async () => {
    const id = await pedidoEntregado({ repartidorId: null, agua: 1, dia: '2026-04-09', canal: 'PUNTO' })
    sesion('ASISTENTE')
    const r = await anularPorApi(id, {})
    expect(r.status).toBe(200)
    expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id } })).estadoEntrega).toBe('ANULADO')
    expect(await testPrisma.anulacionComision.count({ where: { pedidoId: id } })).toBe(0)
  })

  it('día cubierto por una nómina: lo de ese día se pagó por la nómina y todo lo invalidado queda por revisar', async () => {
    const dia = '2026-04-10'
    const rep = await repartidor('Nomina HU05')
    const id = await pedidoEntregado({ repartidorId: rep, agua: 2, dia })
    await testPrisma.nomina.create({ data: {
      trabajadorId: rep, fechaInicio: startOfDayBogota(dia), fechaFin: new Date(+startOfDayBogota(dia) + 86_399_999),
      totalComisiones: 800, total: 800, estado: 'PAGADA',
    } })
    const ev = await evaluarAnulacion(testPrisma, id)
    expect(ev.comision.find(f => f.trabajadorId === rep)).toMatchObject({ enNomina: true, pagadoCaja: 0, sobrepago: 800 })

    const r = await anularPedidoUseCase.execute({ pedidoId: id, motivo: 'Error', actorId: adminId, actorRol: 'ADMIN', impactoToken: ev.token, decisionComision: 'NO_CORRESPONDE' })
    expect(r.comisionPorRevisar).toBe(800)
    expect((await testPrisma.comisionPorRevisar.findFirstOrThrow({ where: { pedidoId: id } })).origen).toBe('NOMINA')
  })

  it('Nómina: lista lo pendiente; perdonar no crea deuda; pasar a deuda crea una sola deuda y no se repite', async () => {
    const dia = '2026-04-11'
    const rep = await repartidor('Revisar HU05')
    const a = await pedidoEntregado({ repartidorId: rep, agua: 1, dia })
    const b = await pedidoEntregado({ repartidorId: rep, agua: 2, dia })
    await pagar(rep, dia, 1200)
    for (const id of [a, b]) {
      const { json } = await verImpacto(id)
      expect((await anularPorApi(id, { impactoToken: json.token, decisionComision: 'NO_CORRESPONDE' })).status).toBe(200)
    }
    const lista = await (await listarRoute()).json()
    const mias = lista.filas.filter((f: { trabajadorId: string }) => f.trabajadorId === rep)
    expect(mias.map((f: { monto: number }) => f.monto).sort()).toEqual([400, 800])
    expect(mias[0]).toMatchObject({ trabajador: 'Revisar HU05', dia, origen: 'CAJA', motivo: 'Cliente devolvió' })

    const filaA = mias.find((f: { pedidoId: string }) => f.pedidoId === a)
    const filaB = mias.find((f: { pedidoId: string }) => f.pedidoId === b)
    const resolver = async (id: string, accion: string) => {
      const res = await resolverRoute(new NextRequest(`http://localhost/api/nomina/comisiones-por-revisar/${id}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accion }),
      }), { params: Promise.resolve({ id }) })
      return { status: res.status, json: await res.json() }
    }
    const deudasAntes = await testPrisma.deudaTrabajador.count({ where: { trabajadorId: rep } })
    expect((await resolver(filaA.id, 'PERDONAR')).status).toBe(200)
    expect(await testPrisma.deudaTrabajador.count({ where: { trabajadorId: rep } })).toBe(deudasAntes)

    const r = await resolver(filaB.id, 'DEUDA')
    expect(r.status).toBe(200)
    const deuda = await testPrisma.deudaTrabajador.findUniqueOrThrow({ where: { id: r.json.deudaId } })
    expect(Number(deuda.montoOriginal)).toBe(800)
    expect(Number(deuda.montoPendiente)).toBe(800)
    expect(deuda.pedidoId).toBe(b)

    const otra = await resolver(filaB.id, 'DEUDA')
    expect(otra.status).toBe(409)
    expect(otra.json.error.code).toBe('YA_RESUELTA')
    expect(await testPrisma.deudaTrabajador.count({ where: { trabajadorId: rep } })).toBe(deudasAntes + 1)
    // El pago de comisión original no se toca.
    expect(Number((await testPrisma.pagoComisionRepartidor.aggregate({ where: { trabajadorId: rep }, _sum: { monto: true } }))._sum.monto)).toBe(1200)

    sesion('ASISTENTE')
    expect((await listarRoute()).status).toBe(403)
  })

  it('pedido de un embarque cerrado: la comisión del embarque baja si no corresponde y se mantiene si corresponde', async () => {
    const dia = '2026-04-12'
    const rep = await repartidor('Embarque HU05')
    const emb = await testPrisma.embarque.create({ data: { trabajadorId: rep, fecha: bogota(dia, '08:00:00'), estado: 'CERRADO', numeroDia: 1 } })
    const conserva = await pedidoEntregado({ repartidorId: rep, agua: 3, dia, embarqueId: emb.id })
    const quita = await pedidoEntregado({ repartidorId: rep, agua: 2, dia, embarqueId: emb.id })
    expect(await comisionDe(rep, dia)).toBe(2000)

    const p1 = await verImpacto(conserva)
    expect(p1.json.comision.find((f: { trabajadorId: string }) => f.trabajadorId === rep)).toMatchObject({ antes: 2000, despues: 800 })
    expect((await anularPorApi(conserva, { impactoToken: p1.json.token, decisionComision: 'CONSERVA' })).status).toBe(200)
    expect(await comisionDe(rep, dia)).toBe(2000)

    const p2 = await verImpacto(quita)
    expect(p2.json.comision.find((f: { trabajadorId: string }) => f.trabajadorId === rep)).toMatchObject({ antes: 2000, despues: 1200 })
    expect((await anularPorApi(quita, { impactoToken: p2.json.token, decisionComision: 'NO_CORRESPONDE' })).status).toBe(200)
    expect(await comisionDe(rep, dia)).toBe(1200)
  })
})

