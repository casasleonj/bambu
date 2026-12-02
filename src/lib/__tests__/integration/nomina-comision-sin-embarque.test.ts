// @tests #472 — TEMPORAL-SIN-EMBARQUE: la nómina cuenta como comisión las entregas
// a domicilio que la oficina registró sin embarque (Postgres real, handlers REALES:
// la entrega de oficina y la nómina AUTO). Cada prueba mira la fila de Nomina en la
// base: cuánto se pagó, no solo que la ruta respondió 200.

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'crypto'
import { PrismaClient } from '@prisma/client'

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
import { POST as entregaOficina } from '@/app/api/pedidos/[id]/gestion-admin/entrega/route'
import { POST as crearNomina } from '@/app/api/nomina/route'
import { comisionRepartidoresDelDia } from '@/lib/comision-repartidor'
import { diagnosticarRepartoHistorico } from '@/lib/comision-reparto-historico'
import { diagnosticarVentanasReparto, diagnosticarVentanasRepartoEnTransaccion } from '@/lib/comision-reparto-ventanas-db'
import { startOfDayBogota } from '@/lib/dates'
import { comisionDiaConEstado, comisionesDelCierre } from '@/lib/comision-pagada'
import { POST as pagarComision } from '@/app/api/nomina/dia/pagar/route'
import { evidenciaComisionV1 } from '@/lib/comision-evidencia'
import { CAPTURA_CIERRE } from '@/lib/entrega-fisica-viva'
import { crearPedidoUseCase } from '@/modules/pedidos'
import { CLAVE_GESTION_ADMIN_SIN_EMBARQUE } from '@/lib/gestion-admin'

const TARIFA_AGUA = 400

let adminId: string
let clienteId: string

const unico = () => `nc-${randomUUID()}`
const hoyBogota = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
const diaBogota = (dias: number) => new Date(Date.now() - dias * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })

async function nuevoRepartidor(nombre: string, tipoPago: 'COMISION' | 'MIXTO' | 'FIJO' = 'COMISION') {
  return (await testPrisma.trabajador.create({
    data: { nombre, rol: 'REPARTIDOR', usaMoto: true, tipoPago, comRepartAgua: TARIFA_AGUA },
  })).id
}

async function crearPedido(o: { canal?: 'DOMICILIO' | 'PUNTO'; cant?: number; clienteId?: string } = {}) {
  const { pedido } = await crearPedidoUseCase.execute({
    clienteId: o.clienteId ?? clienteId,
    canal: o.canal ?? 'DOMICILIO',
    origen: 'PEDIDO',
    items: [{ producto: 'PACA_AGUA', cantidad: o.cant ?? 10 }],
    pagos: [],
    createdById: adminId,
    createdByRole: 'ADMIN',
    offlineId: unico(),
  })
  return pedido.id
}

/** Captura real de oficina, también parcial, fiada con promesa. */
async function entregarDesdeOficina(pedidoId: string, repartidorId: string, cant = 10, fechaEntrega?: Date) {
  const req = new NextRequest(`http://localhost/api/pedidos/${pedidoId}/gestion-admin/entrega`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      offlineId: unico(),
      itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: cant }],
      repartidorId,
      promesaPagoFecha: diaBogota(-3),
      ...(fechaEntrega ? { fechaEntrega: fechaEntrega.toISOString() } : {}),
    }),
  })
  const res = await entregaOficina(req, { params: Promise.resolve({ id: pedidoId }) })
  expect(res.status).toBe(200)
}

async function nominaAuto(trabajadorId: string) {
  const req = new NextRequest('http://localhost/api/nomina', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trabajadorId, fechaInicio: diaBogota(3), fechaFin: hoyBogota(), tipoCalculo: 'AUTO' }),
  })
  const res = await crearNomina(req)
  expect(res.status).toBe(200)
  return testPrisma.nomina.findFirstOrThrow({ where: { trabajadorId, estado: { not: 'ANULADA' } } })
}

describe('#472 — comisión de nómina por entregas sin embarque (Postgres real)', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    clienteId = (await testPrisma.cliente.create({
      data: { nombre: 'Cliente Nómina', telefono: '3001230002', direccion: 'Calle 1 # 2-3', barrio: 'Centro', limitePedidosFiados: 20, activo: true },
    })).id
  })
  afterAll(async () => { await disconnect() })
  beforeEach(async () => {
    mockAuth.mockResolvedValue({ user: { id: adminId, role: 'ADMIN' }, expires: '2099-01-01T00:00:00.000Z' })
    await testPrisma.config.upsert({
      where: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE },
      create: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE, valor: 'true' },
      update: { valor: 'true' },
    })
  })

  it('una entrega a domicilio registrada por la oficina paga comisión a su repartidor', async () => {
    const repartidorId = await nuevoRepartidor('Andrés Nómina')
    const id = await crearPedido({ cant: 10 })
    await entregarDesdeOficina(id, repartidorId, 10)

    const n = await nominaAuto(repartidorId)
    expect(n.entregasAgua).toBe(10)
    expect(Number(n.comEntregasAgua)).toBe(10 * TARIFA_AGUA)
    expect(Number(n.totalComisiones)).toBe(10 * TARIFA_AGUA)
  })

  it('no suma dos veces: un pedido de un embarque cerrado cuenta por el embarque, y el de la oficina aparte', async () => {
    const repartidorId = await nuevoRepartidor('Camilo Nómina')

    // Pedido entregado dentro de un embarque CERRADO del mismo repartidor.
    const dentro = await crearPedido({ cant: 5 })
    const emb = await testPrisma.embarque.create({ data: { trabajadorId: repartidorId, fecha: new Date(), estado: 'CERRADO' } })
    await testPrisma.pedido.update({
      where: { id: dentro },
      data: { embarqueId: emb.id, estadoEntrega: 'ENTREGADO', estado: 'ENTREGADO', cPacaAguaEnt: 5, entregadoAt: new Date(), entregadoPorId: repartidorId },
    })
    // Pedido entregado desde la oficina (sin embarque).
    const fuera = await crearPedido({ cant: 3 })
    await entregarDesdeOficina(fuera, repartidorId, 3)

    const n = await nominaAuto(repartidorId)
    expect(n.entregasAgua).toBe(5 + 3) // 5 por el embarque (una sola vez), 3 por la oficina
    expect(Number(n.totalComisiones)).toBe(8 * TARIFA_AGUA)
  })

  it('cuenta lo entregado de un parcial; excluye punto, otro repartidor, fuera del período y anulados', async () => {
    const repartidorId = await nuevoRepartidor('Diego Nómina')
    const otroId = await nuevoRepartidor('Esteban Nómina')

    const punto = await crearPedido({ canal: 'PUNTO', cant: 2 })
    await testPrisma.pedido.update({
      where: { id: punto },
      data: { estadoEntrega: 'ENTREGADO', estado: 'ENTREGADO', cPacaAguaEnt: 2, entregadoAt: new Date(), entregadoPorId: repartidorId },
    })

    const parcial = await crearPedido({ cant: 10 })
    await entregarDesdeOficina(parcial, repartidorId, 4) // queda PENDIENTE: aún no es una entrega completa
    expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id: parcial } })).estadoEntrega).not.toBe('ENTREGADO')

    const deOtro = await crearPedido({ cant: 6 })
    await entregarDesdeOficina(deOtro, otroId, 6)

    const viejo = await crearPedido({ cant: 7 })
    // Preparar la fecha del hecho real, no cambiar solo el último campo del pedido.
    await entregarDesdeOficina(viejo, repartidorId, 7, new Date(Date.now() - 5 * 86_400_000))

    const anulado = await crearPedido({ cant: 8 })
    await entregarDesdeOficina(anulado, repartidorId, 8)
    await testPrisma.pedido.update({ where: { id: anulado }, data: { estadoEntrega: 'ANULADO', estado: 'ANULADO', estadoPago: 'ANULADO' } })

    const n = await nominaAuto(repartidorId)
    expect(n.entregasAgua).toBe(4)
    expect(Number(n.totalComisiones)).toBe(4 * TARIFA_AGUA)
  })

  it('un trabajador sin comisión (pago fijo) no cobra por entregas, también sin embarque', async () => {
    const repartidorId = await nuevoRepartidor('Fabián Nómina', 'FIJO')
    const id = await crearPedido({ cant: 10 })
    await entregarDesdeOficina(id, repartidorId, 10)

    const n = await nominaAuto(repartidorId)
    expect(n.entregasAgua).toBe(0)
    expect(Number(n.totalComisiones)).toBe(0)
  })
  it('la oficina ya fija al responsable: rechaza cambiarlo durante un parcial y no atribuye comisión al segundo', async () => {
    const a = await nuevoRepartidor('Oficina parcial A')
    const b = await nuevoRepartidor('Oficina parcial B')
    const id = await crearPedido({ cant: 5 })
    await entregarDesdeOficina(id, a, 3)
    const rechazada = await entregaOficina(new NextRequest(`http://localhost/api/pedidos/${id}/gestion-admin/entrega`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ offlineId: unico(), itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 2 }], repartidorId: b, promesaPagoFecha: diaBogota(-3) }),
    }), { params: Promise.resolve({ id }) })
    expect(rechazada.status).toBe(409)
    const parcial = await testPrisma.pedido.findUniqueOrThrow({ where: { id } })
    expect(parcial.cPacaAguaEnt).toBe(3)
    expect(parcial.entregadoPorId).toBe(a)
    const trasParcial = await comisionRepartidoresDelDia(testPrisma, hoyBogota())
    expect(trasParcial.find(r => r.trabajadorId === a)?.entregasAgua).toBe(3)
    expect(trasParcial.find(r => r.trabajadorId === b)?.entregasAgua).toBe(0)
    await entregarDesdeOficina(id, a, 2)
    const filas = await comisionRepartidoresDelDia(testPrisma, hoyBogota())
    expect(filas.find(r => r.trabajadorId === a)?.total).toBe(5 * TARIFA_AGUA)
    expect(filas.find(r => r.trabajadorId === b)?.total).toBe(0)
    const eventos = await testPrisma.historial.findMany({ where: { entidad: 'Pedido', registroId: id, accion: 'UPDATE' } })
    expect(eventos.map(e => JSON.parse(e.datos)).filter(e => e.accion === 'ENTREGA_OFICINA').map(e => e.repartidorId)).toEqual([a, a])
  })
  it('#1010: diagnóstico de dos jornadas de un parcial real conserva las tarifas y no crea pagos', async () => {
    const trabajadorId = await nuevoRepartidor('Diagnóstico histórico sintético')
    const desde = diaBogota(2), hasta = diaBogota(1)
    // Fixtures sintéticos: simulan un trabajador conocido antes de ambos hechos.
    // No hay backfill en producción ni se altera la versión de alta de hoy.
    for (const [dia, tarifa] of [[desde, '300'], [hasta, '330']]) {
      await testPrisma.comisionTarifaVersion.create({ data: {
        ambito: 'TRABAJADOR', trabajadorId, fechaVigencia: new Date(dia+'T00:00:00Z'),
        registradoAt: new Date(dia+'T00:00:00-05:00'), origen: 'CAMBIO', rolDb: 'fixture',
        datos: {version:1,rol:'REPARTIDOR',tipoPago:'COMISION',usaMoto:true,
          comPacaAgua:'300',comPacaHielo:'300',comBotellon:'300',comRepartAgua:tarifa,comRepartHielo:'300',comRepartBotellon:'500'},
      } })
    }
    const pedidoId = await crearPedido({ cant: 15 })
    await entregarDesdeOficina(pedidoId, trabajadorId, 10, new Date(desde+'T10:00:00-05:00'))
    await entregarDesdeOficina(pedidoId, trabajadorId, 5, new Date(hasta+'T10:00:00-05:00'))
    const resultado = await testPrisma.$transaction(tx=>diagnosticarRepartoHistorico(tx,trabajadorId,desde,hasta),{isolationLevel:'RepeatableRead',timeout:15000})
    expect(resultado).toMatchObject({totalCandidato:4650,fuentesCuadran:true,liquidable:false})
    expect(resultado.jornadas.map(j=>j.calculo?.entregasAgua)).toEqual([10,5])
    expect(resultado.jornadas.map(j=>j.calculo?.tarifas.agua)).toEqual([300,330])
    expect(await testPrisma.pagoComisionRepartidor.count({where:{trabajadorId}})).toBe(0)
    expect(await testPrisma.nomina.count({where:{trabajadorId}})).toBe(0)
  })

  it('#1010: dos ventanas de un snapshot real concilian parciales sin cambiar pagos ni nómina', async () => {
    const trabajadorId = await nuevoRepartidor('Ventanas de diagnóstico sintético')
    const desde = diaBogota(32), primera = diaBogota(2), segunda = diaBogota(1)
    for (const [dia, tarifa] of [[desde, '300'], [segunda, '330']]) {
      await testPrisma.comisionTarifaVersion.create({ data: {
        ambito: 'TRABAJADOR', trabajadorId, fechaVigencia: new Date(dia + 'T00:00:00Z'),
        registradoAt: new Date(dia + 'T00:00:00-05:00'), origen: 'CAMBIO', rolDb: 'fixture',
        datos: { version: 1, rol: 'REPARTIDOR', tipoPago: 'COMISION', usaMoto: true,
          comPacaAgua: '300', comPacaHielo: '300', comBotellon: '300',
          comRepartAgua: tarifa, comRepartHielo: '300', comRepartBotellon: '500' },
      } })
    }
    const pedidoId = await crearPedido({ cant: 15 })
    await entregarDesdeOficina(pedidoId, trabajadorId, 10, new Date(primera + 'T10:00:00-05:00'))
    await entregarDesdeOficina(pedidoId, trabajadorId, 5, new Date(segunda + 'T10:00:00-05:00'))
    const antes = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedidoId } })
    const resultado = await diagnosticarVentanasReparto(testPrisma, trabajadorId, desde, segunda, desde)
    expect(resultado).toMatchObject({ totalPeriodoCandidato: 4650, fuentesCuadran: true, liquidable: false })
    expect(resultado.ventanas.map(v => v.totalCandidato)).toEqual([3000, 1650])
    const mixto = await diagnosticarVentanasReparto(testPrisma, trabajadorId, primera, segunda, segunda)
    expect(mixto).toMatchObject({ totalPosteriorCandidato: 1650, totalPeriodoCandidato: null, fuentesCuadran: true })
    expect(mixto.previo?.fuentes.map(f => f.unidades.agua)).toEqual([10])
    expect(await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedidoId } })).toEqual(antes)
    expect(await testPrisma.pagoComisionRepartidor.count({ where: { trabajadorId } })).toBe(0)
    expect(await testPrisma.nomina.count({ where: { trabajadorId } })).toBe(0)
  }, 60000)

  it('#1010: limita el ensayo antes de abrir una transacción', async () => {
    const transaction = vi.fn()
    await expect(diagnosticarVentanasReparto({ $transaction: transaction }, 'sintetico',
      '2026-01-01', '2026-04-01', '2026-03-01')).rejects.toThrow('62 jornadas')
    expect(transaction).not.toHaveBeenCalled()
  })

  it('#1010: carga sintética de tres trabajadores, 24 pedidos, 48 hechos y períodos de 32/62 jornadas', async () => {
    const inicio = diaBogota(62), desde = diaBogota(32), primera = diaBogota(2), segunda = diaBogota(1)
    const trabajadores: { id: string; tarifa: number; pedidos: string[] }[] = []
    for (let i = 0; i < 3; i++) {
      const id = await nuevoRepartidor('Carga sintética reparto ' + i)
      const tarifa = 300 + i * 20
      const cliente = await testPrisma.cliente.create({ data: {
        nombre: 'Cliente sintético carga ' + i, telefono: '300123001' + i,
        direccion: 'Calle de prueba', barrio: 'Centro', limitePedidosFiados: 20, activo: true,
      } })
      for (const [dia, valor] of [[inicio, String(tarifa)], [segunda, String(tarifa + 30)]]) {
        await testPrisma.comisionTarifaVersion.create({ data: {
          ambito: 'TRABAJADOR', trabajadorId: id, fechaVigencia: new Date(dia + 'T00:00:00Z'),
          registradoAt: new Date(dia + 'T00:00:00-05:00'), origen: 'CAMBIO', rolDb: 'fixture',
          datos: { version: 1, rol: 'REPARTIDOR', tipoPago: 'COMISION', usaMoto: true,
            comPacaAgua: '300', comPacaHielo: '300', comBotellon: '300',
            comRepartAgua: valor, comRepartHielo: '300', comRepartBotellon: '500' },
        } })
      }
      const pedidos: string[] = []
      for (let j = 0; j < 8; j++) {
        const pedidoId = await crearPedido({ cant: 15, clienteId: cliente.id })
        pedidos.push(pedidoId)
        await entregarDesdeOficina(pedidoId, id, 10, new Date(primera + 'T10:00:00-05:00'))
        await entregarDesdeOficina(pedidoId, id, 5, new Date(segunda + 'T10:00:00-05:00'))
      }
      trabajadores.push({ id, tarifa, pedidos })
    }
    const ids = trabajadores.flatMap(t => t.pedidos)
    const antes = await testPrisma.pedido.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' } })
    for (const t of trabajadores) {
      for (const [inicioRango, dias] of [[desde, 32], [inicio, 62]] as const) {
        const t0 = performance.now()
        const resultado = await diagnosticarVentanasReparto(testPrisma, t.id, inicioRango, segunda, inicioRango)
        const ms = Math.round(performance.now() - t0)
        console.info('[#1010 carga sintética]', { dias, pedidosPorTrabajador: 8, ms })
        expect(resultado).toMatchObject({
          fuentesCuadran: true, liquidable: false,
          totalPeriodoCandidato: 8 * (10 * t.tarifa + 5 * (t.tarifa + 30)),
        })
        const fuentes = resultado.ventanas.flatMap(v => v.jornadas.flatMap(j => j.fuentes))
        expect([...new Set(fuentes.map(f => f.id))].sort()).toEqual([...t.pedidos].sort())
        expect(fuentes.reduce((s, f) => s + f.unidades.agua, 0)).toBe(120)
      }
      expect(await testPrisma.pagoComisionRepartidor.count({ where: { trabajadorId: t.id } })).toBe(0)
      expect(await testPrisma.nomina.count({ where: { trabajadorId: t.id } })).toBe(0)
    }
    expect(await testPrisma.pedido.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' } })).toEqual(antes)
  }, 240000)

  it('#1010: mide consultas en seis jornadas activas con 72 entregas sintéticas', async () => {
    const id = await nuevoRepartidor('Carga densa sintética')
    const inicio = diaBogota(62), primera = diaBogota(6), ultima = diaBogota(1)
    for (const [dia, tarifa] of [[inicio, '300'], [diaBogota(3), '330']]) {
      await testPrisma.comisionTarifaVersion.create({ data: {
        ambito: 'TRABAJADOR', trabajadorId: id, fechaVigencia: new Date(dia + 'T00:00:00Z'),
        registradoAt: new Date(dia + 'T00:00:00-05:00'), origen: 'CAMBIO', rolDb: 'fixture',
        datos: { version: 1, rol: 'REPARTIDOR', tipoPago: 'COMISION', usaMoto: true,
          comPacaAgua: '300', comPacaHielo: '300', comBotellon: '300',
          comRepartAgua: tarifa, comRepartHielo: '300', comRepartBotellon: '500' },
      } })
    }
    const ids: string[] = []
    // Respetar la ventana de captura de oficina (7 días). No falsear el reloj,
    // escribir hechos antiguos a mano ni relajar la regla para este test.
    for (let d = 6; d >= 1; d--) {
      const cliente = await testPrisma.cliente.create({ data: {
        nombre: 'Cliente carga densa ' + d, telefono: '300123002' + d,
        direccion: 'Calle sintética', barrio: 'Centro', limitePedidosFiados: 20, activo: true,
      } })
      for (let j = 0; j < 12; j++) {
        const pedidoId = await crearPedido({ cant: 10, clienteId: cliente.id })
        ids.push(pedidoId)
        await entregarDesdeOficina(pedidoId, id, 10, new Date(diaBogota(d) + 'T10:00:00-05:00'))
      }
    }
    const antes = await testPrisma.pedido.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' } })
    // Cliente de medición separado, misma DB local de integración.
    // Contar eventos de Prisma sin registrar SQL, parámetros ni datos.
    const medidor = new PrismaClient({ log: [{ emit: 'event', level: 'query' }] })
    let consultas = 0
    let duracionSqlMs = 0
    medidor.$on('query', e => { consultas++; duracionSqlMs += e.duration })
    try {
      await medidor.$connect()
      for (const [desde, dias] of [[primera, 6], [inicio, 62]] as const) {
        consultas = 0
        duracionSqlMs = 0
        const t0 = performance.now()
        const resultado = await diagnosticarVentanasReparto(medidor, id, desde, ultima, desde)
        const ms = Math.round(performance.now() - t0)
        console.info('[#1010 carga densa]', { dias, pedidos: ids.length, consultasPrisma: consultas, duracionSqlMs, ms })
        expect(consultas).toBeGreaterThan(0)
        expect(resultado).toMatchObject({ fuentesCuadran: true, liquidable: false,
          totalPeriodoCandidato: 360 * 300 + 360 * 330 })
        const jornadas = resultado.ventanas.flatMap(v => v.jornadas)
        const activas = jornadas.filter(j => j.estado === 'CANDIDATA')
        expect(activas).toHaveLength(6)
        expect(activas.map(j => j.calculo?.entregasAgua)).toEqual(Array(6).fill(120))
        expect(activas.map(j => j.calculo?.tarifas.agua)).toEqual([300, 300, 300, 330, 330, 330])
        expect(jornadas.flatMap(j => j.fuentes.map(f => f.id)).sort()).toEqual([...ids].sort())
      }
    } finally {
      await medidor.$disconnect()
    }
    expect(await testPrisma.pagoComisionRepartidor.count({ where: { trabajadorId: id } })).toBe(0)
    expect(await testPrisma.nomina.count({ where: { trabajadorId: id } })).toBe(0)
    expect(await testPrisma.pedido.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' } })).toEqual(antes)
  }, 240000)

  async function versionSintetica(id: string, dia: string, tarifa: string) {
    return testPrisma.comisionTarifaVersion.create({ data: {
      ambito: 'TRABAJADOR', trabajadorId: id, fechaVigencia: new Date(dia + 'T00:00:00Z'),
      registradoAt: new Date(dia + 'T00:00:00-05:00'), origen: 'CAMBIO', rolDb: 'fixture',
      datos: { version: 1, rol: 'REPARTIDOR', tipoPago: 'COMISION', usaMoto: true,
        comPacaAgua: '300', comPacaHielo: '300', comBotellon: '300',
        comRepartAgua: tarifa, comRepartHielo: '250', comRepartBotellon: '500' },
    } })
  }

  it('#1010: combina fuentes de misión y oficina con dos tarifas sin trasladar el día de trabajo', async () => {
    const id = await nuevoRepartidor('Fuentes mixtas sintéticas')
    const a = diaBogota(2), b = diaBogota(1)
    await versionSintetica(id, a, '300')
    await versionSintetica(id, b, '330')
    const c = await testPrisma.cliente.create({ data: {
      nombre: 'Cliente mixto sintético', telefono: '3001230031', direccion: 'Calle de prueba',
      barrio: 'Centro', limitePedidosFiados: 20, activo: true,
    } })
    const p = await crearPedido({ cant: 15, clienteId: c.id })
    await entregarDesdeOficina(p, id, 10, new Date(a + 'T10:00:00-05:00'))
    await entregarDesdeOficina(p, id, 5, new Date(b + 'T10:00:00-05:00'))
    // Fixture de misión cerrada con procedencia explícita. No pretende
    // probar el escritor de cierre: ese contrato pertenece a #630.
    const e = await testPrisma.embarque.create({ data: { trabajadorId: id, fecha: startOfDayBogota(a), estado: 'CERRADO', numeroDia: 1 } })
    await testPrisma.embarqueMovimiento.createMany({ data: [
      { embarqueId: e.id, tipo: 'VENTA_RUTA', producto: 'PACA_AGUA', cantidad: 4, metadata: { captura: CAPTURA_CIERRE } },
      { embarqueId: e.id, tipo: 'VENTA_RUTA', producto: 'PACA_HIELO', cantidad: 2, metadata: { captura: CAPTURA_CIERRE } },
    ] })
    const f = await testPrisma.embarque.create({ data: { trabajadorId: id, fecha: startOfDayBogota(b), estado: 'CERRADO', numeroDia: 1 } })
    await testPrisma.embarqueMovimiento.create({ data: { embarqueId: f.id, tipo: 'VENTA_RUTA', producto: 'BOTELLON', cantidad: 3, metadata: { captura: CAPTURA_CIERRE } } })
    const antes = await testPrisma.pedido.findUniqueOrThrow({ where: { id: p } })
    const resultado = await diagnosticarVentanasReparto(testPrisma, id, a, b, a)
    expect(resultado).toMatchObject({ fuentesCuadran: true, liquidable: false, totalPeriodoCandidato: 7850 })
    const jornadas = resultado.ventanas.flatMap(v => v.jornadas)
    expect(jornadas.map(j => j.calculo?.total)).toEqual([4700, 3150])
    expect(jornadas.map(j => j.calculo?.porOrigen)).toEqual([
      { embarque: 1700, sinEmbarque: 3000 }, { embarque: 1500, sinEmbarque: 1650 },
    ])
    expect(jornadas.map(j => j.fuentes.map(x => [x.origen, x.id]).sort())).toEqual([
      [['EMBARQUE_VIVO', e.id], ['SIN_EMBARQUE', p]].sort(),
      [['EMBARQUE_VIVO', f.id], ['SIN_EMBARQUE', p]].sort(),
    ])
    expect(await testPrisma.pedido.findUniqueOrThrow({ where: { id: p } })).toEqual(antes)
    expect(await testPrisma.pagoComisionRepartidor.count({ where: { trabajadorId: id } })).toBe(0)
    expect(await testPrisma.nomina.count({ where: { trabajadorId: id } })).toBe(0)
  }, 60000)

  it('#1010: snapshot del consumidor no mezcla una entrega confirmada concurrentemente', async () => {
    const id = await nuevoRepartidor('Snapshot concurrente sintético')
    const a = diaBogota(2), b = diaBogota(1)
    await versionSintetica(id, a, '300')
    await versionSintetica(id, b, '330')
    const c = await testPrisma.cliente.create({ data: {
      nombre: 'Cliente snapshot sintético', telefono: '3001230032', direccion: 'Calle de prueba',
      barrio: 'Centro', limitePedidosFiados: 20, activo: true,
    } })
    const p = await crearPedido({ cant: 15, clienteId: c.id })
    await entregarDesdeOficina(p, id, 10, new Date(a + 'T10:00:00-05:00'))
    const lector = new PrismaClient()
    try {
      await lector.$transaction(async tx => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`
        const antes = await diagnosticarVentanasRepartoEnTransaccion(tx, id, a, b, a)
        expect(antes).toMatchObject({ totalPeriodoCandidato: 3000, liquidable: false, fuentesCuadran: true })
        // La transacción lectora sigue abierta. El handler de oficina usa
        // otra conexión y confirma el segundo parcial antes de releer.
        await entregarDesdeOficina(p, id, 5, new Date(b + 'T10:00:00-05:00'))
        expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id: p } })).cPacaAguaEnt).toBe(15)
        const durante = await diagnosticarVentanasRepartoEnTransaccion(tx, id, a, b, a)
        expect(durante).toEqual(antes)
      }, { isolationLevel: 'RepeatableRead', timeout: 30000 })
      const despues = await diagnosticarVentanasReparto(lector, id, a, b, a)
      expect(despues).toMatchObject({ totalPeriodoCandidato: 4650, liquidable: false, fuentesCuadran: true })
      expect(await testPrisma.pagoComisionRepartidor.count({ where: { trabajadorId: id } })).toBe(0)
      expect(await testPrisma.nomina.count({ where: { trabajadorId: id } })).toBe(0)
      await expect(lector.$transaction(tx => diagnosticarVentanasRepartoEnTransaccion(tx, id, a, b, a),
        { isolationLevel: 'ReadCommitted' })).rejects.toThrow('requiere RepeatableRead o Serializable')
    } finally {
      await lector.$disconnect()
    }
  }, 60000)

  it('#1010 XMOD: el candidato histórico no cambia pagos concurrentes, caja ni nómina AUTO vigente', async () => {
    const id = await nuevoRepartidor('XMOD pago concurrente sintético')
    const a = diaBogota(2), b = diaBogota(1), diaPago = hoyBogota()
    await versionSintetica(id, a, '300')
    await versionSintetica(id, b, '330')
    const c = await testPrisma.cliente.create({ data: {
      nombre: 'Cliente XMOD sintético', telefono: '3001230033', direccion: 'Calle de prueba',
      barrio: 'Centro', limitePedidosFiados: 20, activo: true,
    } })
    const p = await crearPedido({ cant: 15, clienteId: c.id })
    await entregarDesdeOficina(p, id, 10, new Date(a + 'T10:00:00-05:00'))
    await entregarDesdeOficina(p, id, 5, new Date(b + 'T10:00:00-05:00'))
    const pedidoAntes = await testPrisma.pedido.findUniqueOrThrow({ where: { id: p } })
    const diagnostico = await diagnosticarVentanasReparto(testPrisma, id, a, b, a)
    expect(diagnostico).toMatchObject({ totalPeriodoCandidato: 4650, fuentesCuadran: true, liquidable: false })

    const fila = (await comisionDiaConEstado(testPrisma, b)).find(f => f.trabajadorId === id)
    // Contrastar con el contrato actual: 400 por paca al registrar, no una
    // supuesta tarifa histórica. No conmutar a 330 ni modificar el saldo.
    expect(fila).toMatchObject({ entregasAgua: 5, total: 2000, pagado: 0, pendiente: 2000, revisiones: [] })
    const ini = startOfDayBogota(diaPago), fin = new Date(+ini + 86400000)
    const cajaAntes = await comisionesDelCierre(testPrisma, diaPago, ini, fin)
    const cuerpo = { trabajadorId: id, fecha: b, fechaPagoReal: diaPago, montoEsperado: 2000,
      metodo: 'EFECTIVO', concepto: 'REPARTO' }
    const req = (offlineId: string) => new NextRequest('http://localhost/api/nomina/dia/pagar', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...cuerpo, offlineId }),
    })
    const ids = [unico(), unico()]
    const respuestas = await Promise.all(ids.map(k => pagarComision(req(k))))
    expect(respuestas.map(x => x.status).sort()).toEqual([201, 409])
    const ganador = ids[respuestas.findIndex(x => x.status === 201)]
    const replay = await pagarComision(req(ganador))
    expect(replay.status).toBe(200)
    const pagos = await testPrisma.pagoComisionRepartidor.findMany({ where: { trabajadorId: id } })
    expect(pagos).toHaveLength(1)
    expect(Number(pagos[0].monto)).toBe(2000)
    expect(pagos[0].fecha).toEqual(startOfDayBogota(b))
    expect(pagos[0].fechaPagoReal).toEqual(ini)
    const guardada = await testPrisma.pagoComisionEvidencia.findUniqueOrThrow({ where: { pagoId: pagos[0].id } })
    const evidencia = evidenciaComisionV1.parse(guardada.datos)
    expect(evidencia).toMatchObject({ fechaTrabajo: b, fechaPagoRealDeclarada: diaPago,
      totalCentavos: 200000, pagadoAntesCentavos: 0, desembolsoCentavos: 200000, desgloseCuadra: true,
      detalle: { tipo: 'REPARTO', tarifasCentavos: { agua: 40000 }, unidades: { agua: 5 } } })
    expect((await comisionDiaConEstado(testPrisma, b)).find(f => f.trabajadorId === id)).toMatchObject({
      total: 2000, pagado: 2000, pendiente: 0,
    })
    const cajaDespues = await comisionesDelCierre(testPrisma, diaPago, ini, fin)
    expect(cajaDespues.total - cajaAntes.total).toBe(2000)
    expect(cajaDespues.pagosCaja.filter(x => x.trabajadorId === id)).toHaveLength(1)
    const n = await nominaAuto(id)
    expect(n.entregasAgua).toBe(15)
    expect(Number(n.totalComisiones)).toBe(6000)
    expect(Number(n.comisionPagadaCaja)).toBe(2000)
    expect(Number(n.total)).toBe(4000)
    expect(await diagnosticarVentanasReparto(testPrisma, id, a, b, a)).toEqual(diagnostico)
    expect(await testPrisma.pagoComisionEvidencia.findUniqueOrThrow({ where: { pagoId: pagos[0].id } })).toEqual(guardada)
    expect(await testPrisma.pedido.findUniqueOrThrow({ where: { id: p } })).toEqual(pedidoAntes)
  }, 60000)

})
