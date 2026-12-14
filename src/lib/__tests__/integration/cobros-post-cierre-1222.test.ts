// @tests #1222 (primera fase de #1182) — un cobro registrado HOY después del cierre sobre un pedido
// anterior al cierre no aparecía en ningún cierre: la caja de hoy ya estaba guardada y «Ventas
// Nocturnas» solo listaba pedidos CREADOS después del cierre. El cierre cerrado ahora lista cada
// cobro posterior una sola vez (por fecha de registro del pago, la misma regla de la caja), separa
// efectivo de digital y nunca toca las cifras guardadas. Handlers y PostgreSQL reales; datos sintéticos.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'
import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'

const actor = { id: 'placeholder', role: 'ADMIN' }
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async () => ({ user: actor })),
  requireRole: vi.fn(async () => ({ user: actor })),
}))
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn(async () => {}) }))

import { GET as leerCierre } from '@/app/api/cierre/route'

const DIA = '2026-03-24'
const hora = (hhmm: string) => new Date(`${DIA}T${hhmm}:00-05:00`)
const HORA_CIERRE = hora('18:00')

type Metodo = 'EFECTIVO' | 'NEQUI' | 'TRANSFERENCIA'
async function pedido(nombre: string, fecha: Date, total: number, extra: Record<string, unknown> = {}) {
  const cliente = await testPrisma.cliente.create({
    data: { nombre, telefono: randomUUID(), direccion: 'Prueba', activo: true },
  })
  return testPrisma.pedido.create({ data: {
    clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', fecha, entregadoAt: fecha,
    estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE',
    total, totalPagado: 0, saldo: total, ...extra,
  } })
}
const pagar = (pedidoId: string, metodo: Metodo, monto: number, cuando: Date) =>
  testPrisma.pago.create({ data: { pedidoId, monto, metodo, createdAt: cuando } })

type FilaCobro = {
  pagoId: string | null; abonoId: string | null; pedidoNumero: number | null; cliente: string
  metodo: string; monto: number; esEfectivo: boolean; tipo: string; registradoAt: string; recibidoPor: string | null
}

describe('#1222 — cobros registrados después del cierre de hoy', () => {
  const ids: Record<string, string> = {}

  beforeAll(async () => {
    await resetAndSeed()
    actor.id = (await getAdminUser()).id
    // Pedido de la mañana; a las 10:00 abona 5.000 (antes del cierre: ya está en la caja guardada).
    const manana = await pedido('Pedro Gómez', hora('08:00'), 25000)
    ids.antes = (await pagar(manana.id, 'EFECTIVO', 5000, hora('10:00'))).id
    // 6:30 p. m.: paga 20.000 en efectivo el MISMO pedido de la mañana (el caso del issue).
    ids.tardio = (await pagar(manana.id, 'EFECTIVO', 20000, hora('18:30'))).id
    // 6:45 p. m.: venta nueva después del cierre, pagada en efectivo.
    const nueva = await pedido('Consumidor final', hora('18:45'), 12000)
    ids.nueva = (await pagar(nueva.id, 'EFECTIVO', 12000, hora('18:45'))).id
    // 7:05 p. m.: fiado de la mañana cobrado por Nequi (digital: se lista, no es efectivo).
    const fiado = await pedido('Tienda La Esquina', hora('09:00'), 15000)
    ids.nequi = (await pagar(fiado.id, 'NEQUI', 15000, hora('19:05'))).id
    // Pedido anulado con un pago posterior al cierre: efecto neto $0, igual que en la caja.
    const anulado = await pedido('Anulado', hora('11:00'), 9000, { estado: 'ANULADO', estadoEntrega: 'ANULADO', estadoPago: 'ANULADO' })
    ids.anulado = (await pagar(anulado.id, 'EFECTIVO', 9000, hora('18:50'))).id
    // Pago de MAÑANA: no es de este día.
    ids.manana = (await pagar(manana.id, 'EFECTIVO', 1000, new Date('2026-03-25T08:00:00-05:00'))).id

    await testPrisma.cierreDia.create({ data: {
      fecha: new Date(`${DIA}T05:00:00.000Z`), cerradoPor: actor.id, horaCierre: HORA_CIERRE,
      efectivo: 500000, reporte: { _version: '1.0' },
    } })
  })
  afterAll(disconnect)

  const leer = async () => {
    const res = await leerCierre(new NextRequest(`http://localhost/api/cierre?fecha=${DIA}`))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.status).toBe('CERRADO')
    return body.cierre
  }

  it('lista el cobro tardío sobre un pedido anterior al cierre (antes no aparecía en ningún cierre)', async () => {
    const cobros = (await leer()).postCierre.cobros.filas as FilaCobro[]
    const tardio = cobros.find(c => c.pagoId === ids.tardio)
    expect(tardio).toMatchObject({ monto: 20000, metodo: 'EFECTIVO', esEfectivo: true, tipo: 'COBRO_ANTERIOR', cliente: 'Pedro Gómez', recibidoPor: null })
  })

  it('cada cobro aparece una sola vez; nada de antes del cierre, de otro día ni de pedidos anulados', async () => {
    const cobros = (await leer()).postCierre.cobros.filas as FilaCobro[]
    const pagoIds = cobros.map(c => c.pagoId).filter(Boolean)
    expect(new Set(pagoIds).size).toBe(pagoIds.length)
    expect(pagoIds.sort()).toEqual([ids.tardio, ids.nueva, ids.nequi].sort())
    expect(cobros.find(c => c.pagoId === ids.nueva)).toMatchObject({ tipo: 'VENTA_NUEVA', esEfectivo: true })
    // Orden por hora de registro.
    expect(cobros.map(c => c.pagoId)).toEqual([ids.tardio, ids.nueva, ids.nequi])
  })

  it('el efectivo suma solo efectivo; lo digital se informa aparte', async () => {
    const { totales } = (await leer()).postCierre.cobros
    expect(totales).toMatchObject({ efectivo: 32000, digital: 15000, credito: 0, cantidad: 3 })
    // #1222 fase 2: sin entregas, todo el efectivo está por entregar (estos pagos no tienen quién registró: «Oficina»).
    expect(totales).toMatchObject({ entregado: 0, porEntregar: 32000 })
  })

  it('no toca el cierre guardado ni la lista de pedidos nuevos de siempre', async () => {
    const cierre = await leer()
    expect(cierre.efectivo).toBe(500000)
    const fila = await testPrisma.cierreDia.findUniqueOrThrow({ where: { fecha: new Date(`${DIA}T05:00:00.000Z`) } })
    expect(Number(fila.efectivo)).toBe(500000)
    expect(fila.reporte).toEqual({ _version: '1.0' })
    // «Ventas Nocturnas» de siempre (pedidos creados después del cierre) sigue igual.
    expect((cierre.postCierre.pedidos as Array<{ cliente: string }>).map(p => p.cliente)).toEqual(['Consumidor final'])
  })
})
