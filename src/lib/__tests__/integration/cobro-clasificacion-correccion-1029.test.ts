// @tests #1029 (hallazgo B) — con PostgreSQL real: un cobro revertido (CorreccionAbono sobre el abono espejo o sobre
// el pago sin abono) libera la entrega que cubría, y el cobro que lo reemplaza queda como cartera, no como venta del día.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { testPrisma, resetAndSeed, disconnect, numeroUnico } from './setup'
import { clasificarCobrosDePedidos } from '@/lib/cobro-clasificacion-db'

// Bogotá = UTC-5
const at = (iso: string) => new Date(iso)

describe('#1029 clasificación de un cobro corregido y su reemplazo', () => {
  let clienteId = ''
  let adminId = ''

  async function pedidoEntregadoAyer(espejo: boolean) {
    const pedido = await testPrisma.pedido.create({
      data: {
        clienteId, canal: 'DOMICILIO', fecha: at('2026-12-05T14:00:00Z'), total: 23000, totalPagado: 23000, saldo: 0,
        estadoEntrega: 'ENTREGADO', estadoPago: 'PAGADO',
      },
    })
    await testPrisma.entregaExigible.create({ data: { pedidoId: pedido.id, entregadoAt: at('2026-12-05T15:00:00Z'), valorEntregado: 23000 } })
    const factura = await testPrisma.factura.create({
      data: { numero: numeroUnico('FAC'), clienteId, pedidoId: pedido.id, subtotal: 23000, total: 23000, saldo: 0, montoPagado: 23000, estado: 'PAGADA' },
    })
    // Hoy 10:00: efectivo que luego se revierte (no se recibió).
    const efectivo = await testPrisma.pago.create({
      data: { pedidoId: pedido.id, metodo: 'EFECTIVO', monto: 23000, createdAt: at('2026-12-06T15:00:00Z'), confirmacion: 'CONFIRMADO' },
    })
    let abonoId: string | undefined
    if (espejo) {
      const a = await testPrisma.abono.create({
        data: {
          numero: numeroUnico('ABO'), facturaId: factura.id, clienteId, pedidoId: pedido.id, monto: 23000,
          metodoPago: 'EFECTIVO', fecha: at('2026-12-06T15:00:00Z'), origenCobro: 'ESPEJO_PAGO', pagoOrigenId: efectivo.id,
        },
      })
      abonoId = a.id
    }
    // Hoy 11:00: corrección NO_RECIBIDO total, anclada al abono espejo o al pago sin abono (ADR-CORRECCION-MONETARIA-002).
    await testPrisma.correccionAbono.create({
      data: {
        numero: numeroUnico('COR'), ...(abonoId ? { abonoId } : { pagoId: efectivo.id }), tipo: 'NO_RECIBIDO',
        montoRevertido: 23000, motivo: 'prueba #1029', autorizadoPorId: adminId, createdAt: at('2026-12-06T16:00:00Z'),
      },
    })
    // Hoy 12:00: el cliente paga de nuevo por Nequi.
    const nequi = await testPrisma.pago.create({
      data: { pedidoId: pedido.id, metodo: 'NEQUI', monto: 23000, createdAt: at('2026-12-06T17:00:00Z'), confirmacion: 'CONFIRMADO' },
    })
    return { pedido: pedido.id, efectivo: efectivo.id, nequi: nequi.id }
  }

  beforeAll(async () => {
    await resetAndSeed()
    const admin = await testPrisma.user.findUnique({ where: { username: 'admin' } })
    if (!admin) throw new Error('admin')
    adminId = admin.id
    const c = await testPrisma.cliente.create({
      data: { nombre: 'Cli 1029', telefono: `3${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}`, direccion: 'x', activo: true },
    })
    clienteId = c.id
  })
  afterAll(async () => { await disconnect() })

  it.each([
    ['corrección sobre el abono espejo', true],
    ['corrección sobre el pago sin abono', false],
  ])('%s: el reemplazo recupera la entrega de ayer (cartera) y el original conserva su clasificación', async (_n, espejo) => {
    const ids = await pedidoEntregadoAyer(espejo)
    const r = await clasificarCobrosDePedidos(testPrisma, [ids.pedido])
    expect(r.porCobro.get(ids.efectivo)).toMatchObject({ ventaDiaCentavos: 0, carteraCentavos: 2300000 })
    expect(r.porCobro.get(ids.nequi)).toMatchObject({ ventaDiaCentavos: 0, carteraCentavos: 2300000 })
  })
})
