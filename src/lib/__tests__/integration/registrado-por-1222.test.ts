// @tests #1222 fase 2 — «quién registró» cada cobro es automático e inmutable. La base lo toma del usuario
// de la sesión (`app.user_id` en la transacción): un valor mandado por la app se ignora, no se puede cambiar
// después y, sin sesión, queda vacío (nunca bloquea el cobro). Postgres real y handlers reales; datos sintéticos.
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

import { testPrisma, resetAndSeed, disconnect, getAdminUser, numeroUnico } from './setup'
import { POST as entregaOficina } from '@/app/api/pedidos/[id]/gestion-admin/entrega/route'
import { POST as pagarFiado } from '@/app/api/pedidos/pagar-fiado/route'
import { POST as abonar } from '@/app/api/abonos/route'
import { crearPedidoUseCase } from '@/modules/pedidos'
import { CLAVE_GESTION_ADMIN_SIN_EMBARQUE } from '@/lib/gestion-admin'

let adminId: string
let otroId: string
let repartidorId: string
let contador = 0
const unico = () => `reg-${randomUUID()}`
const manana = () => new Date(Date.now() + 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })

async function nuevoCliente() {
  contador += 1
  return (await testPrisma.cliente.create({
    data: { nombre: `Cliente Reg ${contador}`, telefono: `31300${String(contador).padStart(5, '0')}`, direccion: 'Calle 1', barrio: 'Centro', limitePedidosFiados: 20, activo: true },
  })).id
}
async function crearPedido(clienteId: string) {
  const { pedido } = await crearPedidoUseCase.execute({
    clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', items: [{ producto: 'PACA_AGUA', cantidad: 10 }],
    pagos: [], createdById: adminId, createdByRole: 'ADMIN', offlineId: unico(),
  })
  return pedido.id
}
async function entregar(pedidoId: string, body: Record<string, unknown>) {
  const res = await entregaOficina(new NextRequest(`http://localhost/api/pedidos/${pedidoId}/gestion-admin/entrega`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ offlineId: unico(), repartidorId, itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 10 }], ...body }),
  }), { params: Promise.resolve({ id: pedidoId }) })
  return res.status
}
const total = async (id: string) => Number((await testPrisma.pedido.findUniqueOrThrow({ where: { id } })).total)
const sesionComo = (id: string, role = 'ADMIN') =>
  mockAuth.mockResolvedValue({ user: { id, role }, expires: '2099-01-01T00:00:00.000Z' })

describe('#1222 fase 2 — quién registró el cobro (Postgres real)', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    otroId = (await testPrisma.user.create({ data: { username: `otro-${randomUUID().slice(0, 8)}`, password: 'x', nombre: 'Marta', rol: 'ADMIN', activo: true } })).id
    repartidorId = (await testPrisma.trabajador.create({ data: { nombre: 'Andrés Reg', rol: 'REPARTIDOR', usaMoto: true } })).id
    await testPrisma.config.upsert({ where: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE }, create: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE, valor: 'true' }, update: { valor: 'true' } })
  })
  afterAll(async () => { await disconnect() })
  beforeEach(() => { vi.unstubAllEnvs(); sesionComo(adminId) })

  describe('contrato de la base', () => {
    async function pedidoSuelto() {
      const c = await nuevoCliente()
      return (await testPrisma.pedido.create({ data: { clienteId: c, canal: 'PUNTO', total: 10000, totalPagado: 0, saldo: 10000, estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE' } })).id
    }

    it('lo pone la base con el usuario de la transacción e ignora el que mande la app', async () => {
      const pedidoId = await pedidoSuelto()
      const pago = await testPrisma.$transaction(async tx => {
        await tx.$executeRaw`SELECT set_config('app.user_id', ${adminId}, true)`
        return tx.pago.create({ data: { pedidoId, monto: 1000, metodo: 'EFECTIVO', registradoPorId: otroId } })
      })
      expect(pago.registradoPorId).toBe(adminId)
    })

    it('sin sesión queda vacío aunque la app mande un usuario (no se puede atribuir a otro)', async () => {
      const pedidoId = await pedidoSuelto()
      const pago = await testPrisma.pago.create({ data: { pedidoId, monto: 1000, metodo: 'EFECTIVO', registradoPorId: otroId } })
      expect(pago.registradoPorId).toBeNull()
    })

    it('un usuario de sesión que no existe deja el campo vacío y el cobro se guarda igual', async () => {
      const pedidoId = await pedidoSuelto()
      const pago = await testPrisma.$transaction(async tx => {
        await tx.$executeRaw`SELECT set_config('app.user_id', 'no-existe', true)`
        return tx.pago.create({ data: { pedidoId, monto: 1000, metodo: 'EFECTIVO' } })
      })
      expect(pago.registradoPorId).toBeNull()
    })

    it('no se puede cambiar después, ni a otro usuario ni a vacío; el resto del pago sí se actualiza', async () => {
      const pedidoId = await pedidoSuelto()
      const pago = await testPrisma.$transaction(async tx => {
        await tx.$executeRaw`SELECT set_config('app.user_id', ${adminId}, true)`
        return tx.pago.create({ data: { pedidoId, monto: 1000, metodo: 'EFECTIVO' } })
      })
      await expect(testPrisma.pago.update({ where: { id: pago.id }, data: { registradoPorId: otroId } })).rejects.toThrow(/no se puede cambiar/)
      await expect(testPrisma.pago.update({ where: { id: pago.id }, data: { registradoPorId: null } })).rejects.toThrow(/no se puede cambiar/)
      const actualizado = await testPrisma.pago.update({ where: { id: pago.id }, data: { offlineId: 'ok-1222' } })
      expect(actualizado.registradoPorId).toBe(adminId)
    })

    it('la entrega al encargado no se edita ni se borra', async () => {
      const pedidoId = await pedidoSuelto()
      const pago = await testPrisma.pago.create({ data: { pedidoId, monto: 1000, metodo: 'EFECTIVO' } })
      const entrega = await testPrisma.entregaEncargado.create({ data: {
        fecha: new Date('2026-03-24'), encargadoId: otroId, registradaPorId: adminId, total: 1000,
        items: { create: [{ pagoId: pago.id, monto: 1000 }] },
      }, include: { items: true } })
      await expect(testPrisma.entregaEncargado.update({ where: { id: entrega.id }, data: { total: 2000 } })).rejects.toThrow(/se conserva/)
      await expect(testPrisma.entregaEncargadoItem.delete({ where: { id: entrega.items[0].id } })).rejects.toThrow(/se conserva/)
      await expect(testPrisma.entregaEncargadoItem.create({ data: { entregaId: entrega.id, pagoId: pago.id, monto: 1000 } })).rejects.toThrow()
    })
  })

  describe('rutas de cobro de la oficina', () => {
    it('entrega de oficina que paga el fiado más antiguo: el pago y el sobrante a saldo a favor quedan con el usuario', async () => {
      const c = await nuevoCliente()
      const viejo = await crearPedido(c)
      expect(await entregar(viejo, { promesaPagoFecha: manana() })).toBe(200)
      const hoy = await crearPedido(c)
      const monto = (await total(viejo)) + (await total(hoy)) + 3000
      sesionComo(otroId)
      expect(await entregar(hoy, { recibioDinero: 'OFICINA', pagos: [{ metodo: 'EFECTIVO', monto }] })).toBe(200)
      const pagos = await testPrisma.pago.findMany({ where: { pedidoId: { in: [viejo, hoy] } } })
      expect(pagos.length).toBeGreaterThan(0)
      expect(pagos.map(p => p.registradoPorId)).toEqual(pagos.map(() => otroId))
      const ingresos = await testPrisma.ingresoSaldoFavor.findMany({ where: { clienteId: c } })
      expect(ingresos).toHaveLength(1)
      expect(ingresos[0].registradoPorId).toBe(otroId)
    })

    it('entrega de oficina con el reparto por antigüedad apagado (camino de siempre): también queda el usuario', async () => {
      vi.stubEnv('COBRO_ENTREGA_FIFO', 'false')
      const c = await nuevoCliente()
      const id = await crearPedido(c)
      sesionComo(otroId)
      expect(await entregar(id, { recibioDinero: 'OFICINA', pagos: [{ metodo: 'EFECTIVO', monto: await total(id) }] })).toBe(200)
      const pagos = await testPrisma.pago.findMany({ where: { pedidoId: id } })
      expect(pagos).toHaveLength(1)
      expect(pagos[0].registradoPorId).toBe(otroId)
    })

    it('«Cobrar fiado» (Fiados): pagos y sobrante quedan con el usuario', async () => {
      const c = await nuevoCliente()
      const a = await crearPedido(c)
      expect(await entregar(a, { promesaPagoFecha: manana() })).toBe(200)
      const res = await pagarFiado(new NextRequest('http://localhost/api/pedidos/pagar-fiado', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clienteId: c, monto: (await total(a)) + 2000, metodo: 'EFECTIVO', offlineId: unico() }),
      }))
      expect(res.status).toBe(200)
      const pagos = await testPrisma.pago.findMany({ where: { pedidoId: a } })
      expect(pagos.map(p => p.registradoPorId)).toEqual(pagos.map(() => adminId))
      const ingresos = await testPrisma.ingresoSaldoFavor.findMany({ where: { clienteId: c } })
      expect(ingresos.map(i => i.registradoPorId)).toEqual([adminId])
    })

    it('abono suelto a una factura queda con el usuario', async () => {
      const c = await nuevoCliente()
      const pedido = await testPrisma.pedido.create({ data: { clienteId: c, canal: 'PUNTO', total: 20000, totalPagado: 0, saldo: 20000, estadoEntrega: 'ENTREGADO', estado: 'ENTREGADO', estadoPago: 'PENDIENTE' } })
      const factura = await testPrisma.factura.create({ data: { numero: numeroUnico('FAC'), clienteId: c, pedidoId: pedido.id, subtotal: 20000, total: 20000, saldo: 20000, montoPagado: 0, estado: 'EMITIDA' } })
      sesionComo(otroId)
      const res = await abonar(new NextRequest('http://localhost/api/abonos', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ facturaId: factura.id, clienteId: c, pedidoId: pedido.id, monto: 5000, metodoPago: 'EFECTIVO' }),
      }))
      expect(res.status).toBe(201)
      const abonos = await testPrisma.abono.findMany({ where: { facturaId: factura.id } })
      expect(abonos.map(a => a.registradoPorId)).toEqual([otroId])
    })
  })
})
