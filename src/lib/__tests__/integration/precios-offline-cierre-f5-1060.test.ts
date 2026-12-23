// @tests #1060 F5 (#1058, #1059) — venta libre sincronizada sin permiso de precios, y comisión por unidades
// (no por precio) en cierre completo, cierre parcial y nómina. PostgreSQL real, rutas y caso de uso reales.
// Datos 100% sintéticos.
import { randomUUID } from 'node:crypto'
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma as db, resetAndSeed, disconnect } from './setup'
import { logger } from '@/lib/logger'

const auth = vi.hoisted(() => ({ user: { id: '', role: 'ADMIN' } }))
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => ({ ...auth, expires: '2099-01-01T00:00:00Z' })) }))
vi.mock('next/cache', () => ({ unstable_cache: <A extends unknown[], R>(fn: (...a: A) => R) => fn, revalidateTag: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { POST as ventaLibre } from '@/app/api/pedidos/venta-libre/route'
import { POST as nomina } from '@/app/api/nomina/route'
import { POST as entregar } from '@/app/api/pedidos/[id]/gestion-admin/entrega/route'
import { POST as crearPedido } from '@/app/api/pedidos/route'
import { CLAVE_GESTION_ADMIN_SIN_EMBARQUE } from '@/lib/gestion-admin'
import { startOfDayBogota } from '@/lib/dates'
import { comisionDiaConEstado } from '@/lib/comision-pagada'
import { CerrarEmbarqueUseCase } from '@/modules/embarques/application/use-cases/CerrarEmbarqueUseCase'
import { PrismaEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository'
import { PrismaGastoEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaGastoEmbarqueRepository'
import { PrismaEmbarqueProductoRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueProductoRepository'
import { PrismaTransactionManager } from '@/modules/embarques/infrastructure/transactions/PrismaTransactionManager'
import { calcularEstadoPago } from '@/modules/pedidos/domain/services/pagos-calculator.service'

const HOY = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
const PROMESA = new Date(+startOfDayBogota(HOY) + 3 * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
const TARIFA = 400
const CANT = 10
const CEROS = { cPacaAguaEnt: 0, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 }
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })

describe('#1060 F5 · offline sin permiso y comisión por unidades', () => {
  let admin: { id: string }, asistente: { id: string }, clienteId: string

  beforeAll(async () => {
    await resetAndSeed()
    admin = await db.user.findUniqueOrThrow({ where: { username: 'admin' } })
    asistente = await db.user.findUniqueOrThrow({ where: { username: 'asistente' } })
    expect((await db.user.findUniqueOrThrow({ where: { id: asistente.id } })).puedeModificarPrecios).toBe(false)
    clienteId = (await db.cliente.create({ data: { nombre: 'Cliente F5b', telefono: randomUUID(), direccion: 'Calle 2', barrio: 'Centro', activo: true, limitePedidosFiados: 50 } })).id
  })
  afterAll(disconnect)

  describe('venta libre con precio a mano de quien no tiene el permiso', () => {
    async function embarqueAbierto() {
      const t = await db.trabajador.create({ data: { nombre: `Repartidor F5b ${randomUUID()}`, rol: 'REPARTIDOR', usaMoto: true } })
      const e = await db.embarque.create({ data: { trabajadorId: t.id, fecha: new Date(), estado: 'ABIERTO', baseDinero: 0 } })
      return e.id
    }
    const cuerpo = (embarqueId: string) => ({
      clienteId, embarqueId, offlineId: randomUUID(), gpsLat: 6.2, gpsLng: -75.5, fotoEntrega: 'data:image/jpeg;base64,/9j/AAAA',
      items: [{ producto: 'PACA_AGUA', cantidad: 2, precioManual: 1500 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 3000 }],
    })

    it('en línea se rechaza (403) y no se crea nada', async () => {
      auth.user.id = asistente.id
      auth.user.role = 'ASISTENTE'
      const antes = await db.pedido.count()
      const res = await ventaLibre(post('pedidos/venta-libre', cuerpo(await embarqueAbierto())))
      expect(res.status).toBe(403)
      expect(await db.pedido.count()).toBe(antes)
    })

    // #1246 (decisión del PO, 14 dic): ninguna pantalla manda precio a mano a venta libre; la marca de
    // «reenvío offline» y la fecha la pone el cliente, así que ya no abren la puerta. Sin permiso vigente: 403.
    it('#1246: aunque diga venir de la cola offline, sin permiso se rechaza (403) y no se crea nada', async () => {
      auth.user.id = asistente.id
      auth.user.role = 'ASISTENTE'
      const body = cuerpo(await embarqueAbierto())
      const res = await ventaLibre(post('pedidos/venta-libre', body, { 'x-bambu-replay': 'offline' }))
      expect(res.status).toBe(403)
      expect(JSON.stringify(await res.json())).toContain('PRECIO_SIN_PERMISO')
      expect(await db.pedido.count({ where: { offlineId: body.offlineId } })).toBe(0)
    })

    it('#1246: con fecha de venta vieja (venta «tardía»), sin permiso también se rechaza (403)', async () => {
      auth.user.id = asistente.id
      auth.user.role = 'ASISTENTE'
      const hace3Dias = new Date(Date.now() - 3 * 86_400_000).toISOString()
      const body = { ...cuerpo(await embarqueAbierto()), occurredAt: hace3Dias, capturedAt: hace3Dias }
      const res = await ventaLibre(post('pedidos/venta-libre', body))
      expect(res.status).toBe(403)
      expect(await db.pedido.count({ where: { offlineId: body.offlineId } })).toBe(0)
    })

    it('#1246: si la venta ya se guardó (con permiso) y llega otra vez de alguien sin permiso, se devuelve la guardada, no un 403', async () => {
      const body = cuerpo(await embarqueAbierto())
      auth.user.id = admin.id
      auth.user.role = 'ADMIN'
      const primera = await ventaLibre(post('pedidos/venta-libre', body))
      expect(primera.status).toBe(201)
      const id = (await primera.json()).data?.pedido?.id ?? (await db.pedido.findFirstOrThrow({ where: { offlineId: body.offlineId } })).id
      auth.user.id = asistente.id
      auth.user.role = 'ASISTENTE'
      const reenvio = await ventaLibre(post('pedidos/venta-libre', body, { 'x-bambu-replay': 'offline' }))
      expect(reenvio.status, JSON.stringify(await reenvio.clone().json())).toBe(201)
      expect(await db.pedido.count({ where: { offlineId: body.offlineId } })).toBe(1)
      expect((await db.pedido.findFirstOrThrow({ where: { offlineId: body.offlineId } })).id).toBe(id)
    })

    it('quien SÍ tiene el permiso: el precio a mano queda guardado como manual y AUTORIZADO por esa persona', async () => {
      auth.user.id = admin.id
      auth.user.role = 'ADMIN'
      const body = cuerpo(await embarqueAbierto())
      const res = await ventaLibre(post('pedidos/venta-libre', body))
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
      const item = (await db.pedido.findFirstOrThrow({ where: { offlineId: body.offlineId }, include: { items: true } })).items[0]
      expect({ precio: Number(item.precio), origen: item.precioOrigen, autorizado: item.autorizadoPorAdmin, por: item.autorizadoPorId }).toEqual({ precio: 1500, origen: 'manual', autorizado: true, por: admin.id })
    })

    it('un precio de tabla o de tramo en venta libre guarda su origen (no queda como «manual»)', async () => {
      auth.user.id = asistente.id
      auth.user.role = 'ASISTENTE'
      const body = { ...cuerpo(await embarqueAbierto()), items: [{ producto: 'PACA_AGUA', cantidad: 10 }], pagos: [{ metodo: 'EFECTIVO', monto: 100000 }] }
      const res = await ventaLibre(post('pedidos/venta-libre', body))
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
      const item = (await db.pedido.findFirstOrThrow({ where: { offlineId: body.offlineId }, include: { items: true } })).items[0]
      expect(item.precioOrigen).toBe('volumen')
      expect(item.autorizadoPorAdmin).toBe(false)
    })

    it('reenviar la misma venta offline no la duplica', async () => {
      auth.user.id = admin.id
      auth.user.role = 'ADMIN'
      const body = cuerpo(await embarqueAbierto())
      const headers = { 'x-bambu-replay': 'offline' }
      await ventaLibre(post('pedidos/venta-libre', body, headers))
      await ventaLibre(post('pedidos/venta-libre', body, headers))
      expect(await db.pedido.count({ where: { offlineId: body.offlineId } })).toBe(1)
    })

    it('#1246: un reenvío con otro precio devuelve la venta guardada sin cambiarla y deja la diferencia registrada', async () => {
      auth.user.id = admin.id
      auth.user.role = 'ADMIN'
      const body = cuerpo(await embarqueAbierto())
      expect((await ventaLibre(post('pedidos/venta-libre', body))).status).toBe(201)
      const aviso = vi.spyOn(logger, 'warn')
      const otro = { ...body, items: [{ producto: 'PACA_AGUA', cantidad: 3, precioManual: 900 }], pagos: [{ metodo: 'EFECTIVO', monto: 2700 }] }
      const res = await ventaLibre(post('pedidos/venta-libre', otro, { 'x-bambu-replay': 'offline' }))
      expect(res.status).toBe(201)
      const pedido = await db.pedido.findFirstOrThrow({ where: { offlineId: body.offlineId }, include: { items: true } })
      expect({ total: Number(pedido.total), precio: Number(pedido.items[0].precio), cant: pedido.items[0].cantPedido }).toEqual({ total: 3000, precio: 1500, cant: 2 })
      const llamada = aviso.mock.calls.find((c) => String(c[1] ?? '').includes('reenvío distinto'))
      expect(llamada, 'debe registrar la diferencia del reenvío').toBeDefined()
      expect(JSON.stringify(llamada![0])).toContain('PACA_AGUA: cantidad guardada 2, reenviada 3')
      aviso.mockRestore()
    })

    it('#1246: un reenvío de quien tiene permiso no marca como autorizada una venta guardada sin autorización', async () => {
      auth.user.id = admin.id
      auth.user.role = 'ADMIN'
      const body = cuerpo(await embarqueAbierto())
      expect((await ventaLibre(post('pedidos/venta-libre', body))).status).toBe(201)
      const pedido = await db.pedido.findFirstOrThrow({ where: { offlineId: body.offlineId } })
      // Venta guardada sin autorización (como las que dejaba pasar la regla anterior).
      await db.pedidoItem.updateMany({ where: { pedidoId: pedido.id }, data: { autorizadoPorAdmin: false, autorizadoPorId: null } })
      expect((await ventaLibre(post('pedidos/venta-libre', body, { 'x-bambu-replay': 'offline' }))).status).toBe(201)
      const item = (await db.pedidoItem.findFirstOrThrow({ where: { pedidoId: pedido.id } }))
      expect({ autorizado: item.autorizadoPorAdmin, por: item.autorizadoPorId }).toEqual({ autorizado: false, por: null })
    })
  })

  describe('la comisión sale de las unidades entregadas, no del precio', () => {
    function casoDeUso() {
      return new CerrarEmbarqueUseCase(new PrismaEmbarqueRepository(), new PrismaGastoEmbarqueRepository(), new PrismaEmbarqueProductoRepository(), new PrismaTransactionManager(), admin.id, 'ADMIN')
    }
    /** Repartidor con un embarque EN_RUTA y un pedido de 10 pacas al `precio` dado. */
    async function escenario(precio: number) {
      const trabajador = await db.trabajador.create({ data: { nombre: `Repartidor F5c ${randomUUID()}`, rol: 'REPARTIDOR', usaMoto: true, tipoPago: 'COMISION', comRepartAgua: TARIFA } })
      const embarque = await db.embarque.create({ data: { trabajadorId: trabajador.id, fecha: new Date(), estado: 'EN_RUTA', baseDinero: 0 } })
      await db.embarqueProducto.create({ data: { embarqueId: embarque.id, producto: 'PACA_AGUA', cargadas: CANT } })
      const total = CANT * precio
      const pedido = await db.pedido.create({
        data: {
          clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', total, totalPagado: 0, saldo: total, estadoEntrega: 'EN_RUTA', estado: 'EN_RUTA',
          estadoPago: calcularEstadoPago(total, 0, 'EN_RUTA'), embarqueId: embarque.id, cPacaAguaPed: CANT, precioPacaAgua: precio,
          items: { create: [{ producto: 'PACA_AGUA', cantPedido: CANT, cantEntrega: 0, precio, subtotal: total }] },
        },
      })
      return { trabajador, embarque, pedido }
    }
    async function cerrar(e: { embarque: { id: string }; pedido: { id: string } }, entregado: 'COMPLETO' | 'PARCIAL', entrega: number) {
      await casoDeUso().execute({
        id: e.embarque.id,
        pedidos: [{ pedidoId: e.pedido.id, entregado, productosEntregados: { ...CEROS, cPacaAguaEnt: entrega }, pagos: [] }],
        gastos: [],
        dineroEntregado: 0,
      })
    }
    async function comisionYNomina(trabajadorId: string) {
      const fila = (await comisionDiaConEstado(db, HOY)).find((r) => r.trabajadorId === trabajadorId)
      auth.user.id = admin.id
      auth.user.role = 'ADMIN'
      const res = await nomina(post('nomina', { trabajadorId, fechaInicio: HOY, fechaFin: HOY, tipoCalculo: 'AUTO' }))
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
      const n = await db.nomina.findFirstOrThrow({ where: { trabajadorId } })
      return { unidades: fila?.entregasAgua, comisionDia: fila?.total, nominaUnidades: n.entregasAgua, nominaComisiones: Number(n.totalComisiones) }
    }

    it('cierre COMPLETO: mismas unidades con precio $1.000 y $3.000 → misma comisión en el día y en la nómina', async () => {
      auth.user.id = admin.id
      auth.user.role = 'ADMIN'
      const barato = await escenario(1_000)
      const caro = await escenario(3_000)
      await cerrar(barato, 'COMPLETO', CANT)
      await cerrar(caro, 'COMPLETO', CANT)
      const a = await comisionYNomina(barato.trabajador.id)
      const b = await comisionYNomina(caro.trabajador.id)
      expect(a).toEqual({ unidades: CANT, comisionDia: CANT * TARIFA, nominaUnidades: CANT, nominaComisiones: CANT * TARIFA })
      expect(b).toEqual(a)
    })

    it('entrega PARCIAL (3 de 5): mismas unidades con precio de tabla y a mano → misma comisión en el día y en la nómina', async () => {
      auth.user.id = admin.id
      auth.user.role = 'ADMIN'
      await db.config.upsert({ where: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE }, create: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE, valor: 'true' }, update: { valor: 'true' } })
      const parcial = async (precioManual?: number) => {
        const trabajador = await db.trabajador.create({ data: { nombre: `Repartidor F5d ${randomUUID()}`, rol: 'REPARTIDOR', usaMoto: true, tipoPago: 'COMISION', comRepartAgua: TARIFA } })
        const res = await crearPedido(post('pedidos', { clienteId, canal: 'DOMICILIO', items: [{ producto: 'PACA_AGUA', cantidad: 5, ...(precioManual ? { precioManual } : {}) }], offlineId: randomUUID() }))
        expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
        const id = (await res.json() as { pedido: { id: string } }).pedido.id
        const entrega = await entregar(
          post(`pedidos/${id}/gestion-admin/entrega`, {
            repartidorId: trabajador.id, itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 3 }],
            fechaEntrega: startOfDayBogota(HOY).toISOString(), precisionFecha: 'DIA', promesaPagoFecha: PROMESA, offlineId: randomUUID(),
          }),
          { params: Promise.resolve({ id }) },
        )
        expect(entrega.status, JSON.stringify(await entrega.clone().json())).toBe(200)
        return trabajador.id
      }
      const a = await comisionYNomina(await parcial())
      const b = await comisionYNomina(await parcial(1_500))
      expect(a).toEqual({ unidades: 3, comisionDia: 3 * TARIFA, nominaUnidades: 3, nominaComisiones: 3 * TARIFA })
      expect(b).toEqual(a)
    })
  })
})
