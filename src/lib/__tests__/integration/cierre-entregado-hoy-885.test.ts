// #885 / #1029 HU-01 · «Entregado hoy» contra PostgreSQL real, con el cierre de verdad
// (`construirResumenCierre`) y el Dashboard como referencia (#883). Solo lectura del sistema.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { todayStringBogota } from '@/lib/dates'
import { calcularEstadoPago } from '@/modules/pedidos/domain/services/pagos-calculator.service'
import { leerVentasEntregadasDia } from '@/modules/dashboard/infrastructure/ventas-entregadas.repository'
import { construirResumenCierre } from '@/lib/cierre-resumen'
import { cuadrePorOrigen } from '@/lib/cierre-totales'

const dia = todayStringBogota()
const fecha = (d: string, hh: string) => new Date(`${d}T${hh}:00-05:00`)
const ayer = new Date(+fecha(dia, '12:00') - 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
const rango = { start: fecha(dia, '00:00'), end: new Date(+fecha(dia, '00:00') + 86_400_000) }
const PRECIO = 1000
let adminId: string

interface Pedido {
  nombre: string; dia: string; demanda: number; entregado: number; pagado: number; pagoDia?: string; pagoHora?: string
  estado?: 'ENTREGADO' | 'PENDIENTE' | 'ANULADO'; entregadoAt?: Date
}
async function crear(o: Pedido) {
  const cliente = await testPrisma.cliente.create({ data: { nombre: `885 ${o.nombre} ${randomUUID()}`, telefono: randomUUID() } })
  const total = PRECIO * o.demanda
  const estadoEntrega = o.estado ?? (o.entregado >= o.demanda ? 'ENTREGADO' : 'PENDIENTE')
  const anulado = estadoEntrega === 'ANULADO'
  const p = await testPrisma.pedido.create({
    data: {
      clienteId: cliente.id, createdById: adminId, canal: 'DOMICILIO', origen: 'PEDIDO',
      fecha: fecha(o.dia, '07:00'), createdAt: fecha(o.dia, '07:00'),
      estado: estadoEntrega === 'ENTREGADO' ? 'ENTREGADO' : 'PENDIENTE', estadoEntrega,
      estadoPago: anulado ? 'ANULADO' : calcularEstadoPago(total, o.pagado, estadoEntrega === 'ENTREGADO' ? 'ENTREGADO' : 'PENDIENTE'),
      ...(o.entregadoAt ? { entregadoAt: o.entregadoAt } : {}),
      total: anulado ? 0 : total, totalPagado: anulado ? 0 : o.pagado, saldo: anulado ? 0 : total - o.pagado,
      items: { create: { producto: 'PACA_AGUA', cantPedido: o.demanda, cantEntrega: o.entregado, precio: PRECIO, subtotal: total } },
    },
  })
  if (o.pagado > 0 && !anulado) {
    const at = fecha(o.pagoDia ?? dia, o.pagoHora ?? '10:30')
    await testPrisma.pago.create({ data: { pedidoId: p.id, metodo: 'EFECTIVO', monto: o.pagado, createdAt: at, ocurridoAt: at } })
  }
  return p
}
async function evento(id: string, d: string, hh: string, cantidad: number) {
  await testPrisma.historial.create({
    data: {
      entidad: 'Pedido', registroId: id, accion: 'UPDATE', fecha: fecha(d, hh),
      datos: JSON.stringify({ accion: 'ENTREGA_OFICINA', consultaEntrega: { version: 1, fecha: fecha(d, hh).toISOString(), repartidorId: null, eventoEntregaId: null, cantidades: [{ producto: 'PACA_AGUA', cantidad }] } }),
    },
  })
}
async function nota(pedidoId: string, monto: number) {
  return testPrisma.notaCredito.create({ data: { numero: `NC-885-${randomUUID()}`, pedidoId, monto, motivo: 'prueba 885', fecha: fecha(dia, '13:00') } })
}

async function sembrar() {
  // A: creado hoy, 10 salen hoy, pagado hoy → 10.000 entregado de pedidos de hoy.
  const A = await crear({ nombre: 'A', dia, demanda: 10, entregado: 10, pagado: 10_000, entregadoAt: fecha(dia, '09:00') })
  await evento(A.id, dia, '09:00', 10)
  // B: creado AYER, 8 salen HOY → 8.000 entregado de pedidos de otros días (antes no contaba en ningún cierre).
  const B = await crear({ nombre: 'B', dia: ayer, demanda: 8, entregado: 8, pagado: 0, entregadoAt: fecha(dia, '09:30') })
  await evento(B.id, dia, '09:30', 8)
  // C: creado hoy, pagado completo hoy (20.000), salen 5 de 20 → 5.000 entregado; 15.000 por adelantado.
  const C = await crear({ nombre: 'C', dia, demanda: 20, entregado: 5, pagado: 20_000 })
  await evento(C.id, dia, '10:00', 5)
  // D: creado hoy, aún no sale, pagado hoy 4.000 → 0 entregado; 4.000 por adelantado; 4.000 pendiente de salir.
  await crear({ nombre: 'D', dia, demanda: 4, entregado: 0, pagado: 4_000 })
  // X: salió AYER y se anula HOY con nota de 6.000 → la nota se resta hoy.
  const X = await crear({ nombre: 'X', dia: ayer, demanda: 6, entregado: 6, pagado: 0, estado: 'ANULADO', entregadoAt: fecha(ayer, '15:00') })
  await evento(X.id, ayer, '15:00', 6)
  await nota(X.id, 6_000)
  // Y: creado, entregado y anulado HOY con nota de 3.000 → no suma su entrega y NO se resta su nota.
  const Y = await crear({ nombre: 'Y', dia, demanda: 3, entregado: 3, pagado: 0, estado: 'ANULADO', entregadoAt: fecha(dia, '11:00') })
  await evento(Y.id, dia, '11:00', 3)
  await nota(Y.id, 3_000)
  // Z: creado AYER sin salir, anulado hoy con nota de 2.000 → nunca sumó: no se resta.
  const Z = await crear({ nombre: 'Z', dia: ayer, demanda: 2, entregado: 0, pagado: 0, estado: 'ANULADO' })
  await nota(Z.id, 2_000)
  // R: salió ayer y hoy tuvo una reducción comercial (de lo que no ha salido) con nota de 1.000 → no se resta.
  const R = await crear({ nombre: 'R', dia: ayer, demanda: 10, entregado: 5, pagado: 0, entregadoAt: fecha(ayer, '16:00') })
  await evento(R.id, ayer, '16:00', 5)
  const nr = await nota(R.id, 1_000)
  await testPrisma.pedidoReduccionComercial.create({ data: {
    pedidoId: R.id, producto: 'PACA_AGUA', cantidadReducida: 1, cantPedidoAntes: 10, cantPedidoDespues: 9, precio: PRECIO, monto: 1_000,
    motivo: 'prueba 885', aceptadoPor: 'cliente', medio: 'TELEFONO', estado: 'APLICADA', solicitadoPorId: adminId, notaCreditoId: nr.id,
  } })
  // M: borde de medianoche: creado ayer, sale a las 23:59 de AYER (no cuenta hoy) y otro a las 00:01 de HOY.
  const M = await crear({ nombre: 'M', dia: ayer, demanda: 2, entregado: 2, pagado: 0, entregadoAt: fecha(dia, '00:01') })
  await evento(M.id, ayer, '23:59', 1)
  await evento(M.id, dia, '00:01', 1)
}

describe('#885 · Entregado hoy en el cierre (PostgreSQL)', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    await sembrar()
  }, 120_000)
  afterAll(async () => { await disconnect() })

  it('cuenta lo que salió hoy, sea cual sea el día del pedido, y lo separa por origen', async () => {
    const { cierre } = await construirResumenCierre(testPrisma, dia)
    expect(cierre.reglaVentas).toBe('ENTREGA')
    // De pedidos de hoy: A 10.000 + C 5.000 = 15.000 (D no salió; Y anulado no suma).
    expect(cierre.entregadoPedidosDelDia).toBe(15_000)
    // De pedidos de otros días: B 8.000 + M 1.000 (solo la de 00:01) = 9.000.
    expect(cierre.entregadoPedidosAnteriores).toBe(9_000)
    // Notas: solo X (6.000) corrige una entrega anterior; Y, Z y R no se restan.
    expect(cierre.notasCreditoEntregasAnteriores).toBe(6_000)
    expect(cierre.totalNotasCredito).toBe(12_000)
    expect(cierre.notasCreditoSinAjusteVentas).toBe(6_000)
    expect(cierre.totalVentas).toBe(15_000 + 9_000 - 6_000)
    // Pedidos de hoy que aún no salen: C 15.000 + D 4.000 = 19.000 (no suman).
    expect(cierre.pendientePedidosDelDia).toBe(19_000)
    expect(cierre.entregadoSinPrecio).toEqual([])
  }, 120_000)

  it('#1029 HU-04: por tipo de venta cuenta lo que salió hoy (incluye pedidos de ayer) y cuadra con «Entregado hoy»', async () => {
    const { cierre } = await construirResumenCierre(testPrisma, dia)
    expect(cierre.reglaVentasPorOrigen).toBe('ENTREGA')
    // A 10.000 + B 8.000 (creado ayer) + C 5.000 + M 1.000 = 24.000 en 4 pedidos. D no salió; Y anulado no suma.
    // Antes contaba los pedidos creados hoy (A, C, D): 15.000 en 3 y no cuadraba.
    expect(cierre.ventasPorOrigen).toEqual([{ origen: 'PEDIDO', total: 24_000, count: 4 }])
    expect(cuadrePorOrigen(cierre.ventasPorOrigen, cierre.notasCreditoEntregasAnteriores, cierre.totalVentas)).toEqual({ suma: 18_000, diferencia: 0 })
  }, 120_000)

  it('sin notas de entregas anteriores, «Entregado hoy» es exactamente la cifra del Dashboard', async () => {
    const { cierre } = await construirResumenCierre(testPrisma, dia)
    const ventas = await leerVentasEntregadasDia(testPrisma, rango)
    expect(Math.round((cierre.totalVentas + cierre.notasCreditoEntregasAnteriores) * 100)).toBe(Math.round(ventas.total * 100))
    expect(cierre.entregadoPorPrecio.desglose).toEqual(ventas.desglose)
  }, 120_000)

  it('los pagos por adelantado salen aparte y el desglose sigue cuadrando con «Cobrado hoy»', async () => {
    const { cierre } = await construirResumenCierre(testPrisma, dia)
    const d = cierre.desgloseCobros
    // C pagó 20.000 y salieron 5.000 → 15.000 adelanto; D pagó 4.000 sin salir → 4.000 adelanto.
    expect(d.anticipos?.total).toBe(19_000)
    // Cobro de lo entregado hoy: A 10.000 + C 5.000.
    expect(d.ventasHoy.total).toBe(15_000)
    expect(d.cuadra).toBe(true)
    expect(d.total).toBe(cierre.cobroVentasHoy + cierre.cobroCartera)
  }, 120_000)

  it('es idempotente: leer dos veces da lo mismo', async () => {
    const a = (await construirResumenCierre(testPrisma, dia)).cierre
    const b = (await construirResumenCierre(testPrisma, dia)).cierre
    expect(b.totalVentas).toBe(a.totalVentas)
    expect(b.desgloseCobros).toEqual(a.desgloseCobros)
  }, 120_000)
})
