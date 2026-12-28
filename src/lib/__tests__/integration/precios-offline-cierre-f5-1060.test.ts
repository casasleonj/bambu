// @tests #1060 F5 (#1058, #1059) — venta libre sincronizada sin permiso de precios, y comisión por unidades
// (no por precio) en cierre completo, cierre parcial y nómina. PostgreSQL real, rutas y caso de uso reales.
// Datos 100% sintéticos.
import { randomUUID } from 'node:crypto'
import { beforeAll, afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma as db, resetAndSeed, disconnect } from './setup'
import { logger } from '@/lib/logger'

const auth = vi.hoisted(() => ({ user: { id: '', role: 'ADMIN' } }))
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => ({ ...auth, expires: '2099-01-01T00:00:00Z' })) }))
vi.mock('next/cache', () => ({ unstable_cache: <A extends unknown[], R>(fn: (...a: A) => R) => fn, revalidateTag: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

const uploadFoto = vi.hoisted(() => vi.fn(async (_foto: string, archivo: string) => `https://example.invalid/${archivo}`))
vi.mock('@/lib/storage', async () => ({
  ...await vi.importActual<typeof import('@/lib/storage')>('@/lib/storage'),
  uploadBase64Foto: uploadFoto,
}))

import { POST as ventaLibre } from '@/app/api/pedidos/venta-libre/route'
import { POST as previewExtra } from '@/app/api/pedidos/[id]/extra-ruta/preview/route'
import { GET as leerProteccion, PATCH as cambiarProteccion } from '@/app/api/clientes/[id]/proteccion-ruta/route'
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
  afterEach(() => vi.unstubAllEnvs())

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

    it('#452: adicional ligado consume solo mercancía libre, conserva negocio/precio vigente y pedido original', async () => {
      const rep = await db.user.findUniqueOrThrow({ where: { username: 'repartidor' } })
      const t = await db.trabajador.findFirstOrThrow({ where: { userId: rep.id } })
      const e = await db.embarque.create({ data: { trabajadorId: t.id, fecha: new Date(), estado: 'EN_RUTA', pacasAgua: 10,
        productos: { create: [{ producto: 'PACA_AGUA', cargadas: 10 }] },
        cargas: { create: [{ productos: { create: [{ producto: 'PACA_AGUA', cantidad: 10 }] } }] },
      } })
      const negocio = await db.negocio.create({ data: { clienteId, nombre: 'Tienda adicional', direccion: 'Calle 2', preciosEspeciales: JSON.stringify({ DOMICILIO: { PACA_AGUA: 2300 } }) } })
      const original = await db.pedido.create({ data: { clienteId, negocioId: negocio.id, embarqueId: e.id,
        canal: 'DOMICILIO', origen: 'PEDIDO', estadoEntrega: 'EN_RUTA', estado: 'EN_RUTA', estadoPago: 'PENDIENTE',
        cPacaAguaPed: 7, precioPacaAgua: 2500, total: 17500, totalPagado: 0, saldo: 17500,
        items: { create: [{ producto: 'PACA_AGUA', cantPedido: 7, precio: 2500, subtotal: 17500 }] },
      } })
      auth.user.id = rep.id; auth.user.role = 'REPARTIDOR'
      const items = [{ producto: 'PACA_AGUA', cantidad: 3 }]
      const preview = await previewExtra(post('pedidos/extra-ruta/preview', { embarqueId: e.id, items }), { params: Promise.resolve({ id: original.id }) })
      expect(preview.status, JSON.stringify(await preview.clone().json())).toBe(200)
      expect(await preview.json()).toMatchObject({ libre: true, total: 6900 })
      const body = { ...cuerpo(e.id), clienteId, pedidoOrigenId: original.id, items, totalEsperado: 6900,
        fotoEntrega: 'qa-extra-sintetica.jpg', pagos: [{ metodo: 'EFECTIVO', monto: 6900 }] }
      const noCabe = await ventaLibre(post('pedidos/venta-libre', { ...body, offlineId: randomUUID(), items: [{ producto: 'PACA_AGUA', cantidad: 4 }], totalEsperado: 9200, pagos: [{ metodo: 'EFECTIVO', monto: 9200 }] }))
      expect(noCabe.status, JSON.stringify(await noCabe.clone().json())).toBe(409)
      expect(await db.pedido.count({ where: { pedidoOrigenId: original.id } })).toBe(0)
      expect((await ventaLibre(post('pedidos/venta-libre',body,{'X-Bambu-Owner-Id':'sesion-distinta'}))).status).toBe(403)
      const resultado = await ventaLibre(post('pedidos/venta-libre', body,{'X-Bambu-Owner-Id':rep.id}))
      expect(resultado.status, JSON.stringify(await resultado.clone().json())).toBe(201)
      const venta = await db.pedido.findUniqueOrThrow({ where: { offlineId: body.offlineId } })
      expect(venta).toMatchObject({ pedidoOrigenId: original.id, negocioId: negocio.id, estadoEntrega: 'ENTREGADO' })
      expect(Number(venta.total)).toBe(6900)
      const sinCambios = await db.pedido.findUniqueOrThrow({ where: { id: original.id } })
      expect(Number(sinCambios.total)).toBe(17500)
      expect(sinCambios.cPacaAguaPed).toBe(7)
      expect((await db.factura.findUniqueOrThrow({ where: { pedidoId: venta.id } })).negocioId).toBe(negocio.id)
      expect((await ventaLibre(post('pedidos/venta-libre', body))).status).toBe(201)
      for (const distinto of [{ ...body, pagos: [{ metodo: 'NEQUI', monto: 6900 }] }, { ...body, entregado: false, fotoEntrega: undefined }, { ...body, items: [{ producto: 'PACA_AGUA', cantidad: 2 }] }]) {
        expect((await ventaLibre(post('pedidos/venta-libre', distinto))).status).toBe(409)
      }
      expect(await db.pedido.count({ where: { pedidoOrigenId: original.id } })).toBe(1)
      expect(await db.pago.count({ where: { pedidoId: venta.id } })).toBe(1)
      auth.user.id = admin.id; auth.user.role = 'ADMIN'
      expect((await ventaLibre(post('pedidos/venta-libre', body))).status).toBe(409)
      auth.user.id = rep.id; auth.user.role = 'REPARTIDOR'
      // Una fila histórica sin prueba del comando no permite reconstruirla a partir del estado actual.
      await db.pedido.update({ where: { id: venta.id }, data: { huellaVentaRuta: null } })
      expect((await ventaLibre(post('pedidos/venta-libre', body))).status).toBe(409)
      expect(await db.pago.count({ where: { pedidoId: venta.id } })).toBe(1)
      const posterior = { ...body, offlineId: randomUUID(), entregado: false, fotoEntrega: undefined, fechaExtra: PROMESA, horaExtra: '10:00' }
      const reprogramada = await ventaLibre(post('pedidos/venta-libre', posterior))
      expect(reprogramada.status, JSON.stringify(await reprogramada.clone().json())).toBe(201)
      const extra = await db.pedido.findUniqueOrThrow({ where: { offlineId: posterior.offlineId } })
      expect(extra).toMatchObject({ estadoEntrega: 'PENDIENTE', embarqueId: null, embarqueOrigenId: e.id, pedidoOrigenId: original.id, entregaNoAntesDe: '10:00' })
      expect(extra.fechaEntrega?.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })).toBe(PROMESA)
    })

    async function escenarioEscasez() {
      const rep = await db.user.findUniqueOrThrow({ where: { username: 'repartidor' } })
      const t = await db.trabajador.findFirstOrThrow({ where: { userId: rep.id } })
      const e = await db.embarque.create({ data: { trabajadorId: t.id, fecha: new Date(), estado: 'EN_RUTA', pacasAgua: 13,
        productos: { create: [{ producto: 'PACA_AGUA', cargadas: 13 }] },
        cargas: { create: [{ productos: { create: [{ producto: 'PACA_AGUA', cantidad: 13 }] } }] },
      } })
      const nuevoCliente = (nombre: string) => db.cliente.create({ data: { nombre, telefono: randomUUID(), direccion: 'Calle 2', barrio: 'Centro', activo: true, verificado: true, limitePedidosFiados: 50 } })
      const [origenCli, cliA, cliB] = await Promise.all([nuevoCliente('Solicita más'), nuevoCliente('Tienda A'), nuevoCliente('Tienda B')])
      const [negA, negB] = await Promise.all([
        db.negocio.create({ data: { clienteId: cliA.id, nombre: 'Negocio A' } }),
        db.negocio.create({ data: { clienteId: cliB.id, nombre: 'Negocio B' } }),
      ])
      const crear = (clienteId: string, cantidad: number, negocioId?: string) => db.pedido.create({ data: {
        clienteId, negocioId, embarqueId: e.id, canal: 'DOMICILIO', origen: 'PEDIDO', estadoEntrega: 'EN_RUTA', estado: 'EN_RUTA', estadoPago: 'PENDIENTE',
        cPacaAguaPed: cantidad, precioPacaAgua: 2500, total: cantidad * 2500, totalPagado: 0, saldo: cantidad * 2500,
        items: { create: [{ producto: 'PACA_AGUA', cantPedido: cantidad, precio: 2500, subtotal: cantidad * 2500 }] },
      } })
      const [original, a, b] = await Promise.all([crear(origenCli.id, 7), crear(cliA.id, 3, negA.id), crear(cliB.id, 3, negB.id)])
      await db.embarque.update({ where: { id: e.id }, data: { ordenVisita: { pedidoIds: [original.id, a.id, b.id] } } })
      auth.user.id = rep.id; auth.user.role = 'REPARTIDOR'
      const items = [{ producto: 'PACA_AGUA', cantidad: 3 }]
      const cotizar = () => previewExtra(post('pedidos/extra-ruta/preview', { embarqueId: e.id, items }), { params: Promise.resolve({ id: original.id }) })
      const vender = (candidatoId: string, total: number, key: string = randomUUID()) => ventaLibre(post('pedidos/venta-libre', {
        ...cuerpo(e.id), clienteId: origenCli.id, pedidoOrigenId: original.id, negocioOrigenEsperado: null,
        items, totalEsperado: total, offlineId: key, fotoEntrega: 'qa-escasez-sintetica.jpg', pagos: [{ metodo: 'EFECTIVO', monto: total }],
        reasignacionEscasez: { candidatoId, recargaNoViable: true, otraFechaNoAceptada: true },
      }))
      return { e, original, a, b, cliA, cliB, negA, negB, cotizar, vender, rep }
    }

    it('#452 R-CLAUDE B1: venta libre normal no consume mercancía comprometida EN_RUTA', async () => {
      const x = await escenarioEscasez()
      const body = { ...cuerpo(x.e.id), clienteId: 'CONSUMIDOR_FINAL', fotoEntrega: 'qa-foto-sintetica.jpg',
        items: [{ producto: 'PACA_AGUA', cantidad: 1 }], pagos: [{ metodo: 'EFECTIVO', monto: 2800 }] }
      const antes = await db.pedido.count({ where: { embarqueId: x.e.id } })
      const resultado = await ventaLibre(post('pedidos/venta-libre', body))
      expect(resultado.status, JSON.stringify(await resultado.clone().json())).toBe(409)
      expect(await db.pedido.findUnique({where:{offlineId:body.offlineId}})).toBeNull()
      expect(await db.pedido.count({where:{embarqueId:x.e.id}})).toBe(antes)
    })

    it.each(['', '   '])('#452 R-CLAUDE B3: extra sin referencia no se registra (%j)', async offlineId => {
      const x = await escenarioEscasez()
      const previa = await (await x.cotizar()).json()
      const resultado = await x.vender(x.b.id, previa.total, offlineId)
      expect(resultado.status, JSON.stringify(await resultado.clone().json())).toBe(400)
      expect(await db.pedido.count({where:{pedidoOrigenId:x.original.id}})).toBe(0)
      expect((await db.embarque.findUniqueOrThrow({where:{id:x.e.id}})).escasezClienteId).toBeNull()
    })

    it('#452: protección por titular y negocio, admin exclusivo, revalidación ante cambio concurrente', async () => {
      const x = await escenarioEscasez()
      const patch = (clienteId: string, data: Record<string, unknown>) => cambiarProteccion(post('proteccion-ruta', data), { params: Promise.resolve({ id: clienteId }) })
      expect((await patch(x.cliA.id, { proteger: true })).status).toBe(403)
      auth.user.id = admin.id; auth.user.role = 'ADMIN'
      expect((await patch(x.cliA.id, { proteger: true })).status).toBe(200)
      expect((await patch(x.cliB.id, { negocioId: x.negB.id, proteger: true })).status).toBe(200)
      expect((await patch(x.cliA.id, { negocioId: x.negB.id, proteger: false })).status).toBe(404)
      const lectura = await leerProteccion(post('proteccion-ruta', {}), { params: Promise.resolve({ id: x.cliB.id }) })
      expect(await lectura.json()).toMatchObject({ cliente: { protegerEntregaRuta: false, negocios: [{ id: x.negB.id, protegerEntregaRuta: true }] } })
      auth.user.id = x.rep.id; auth.user.role = 'REPARTIDOR'
      const protegidos = await x.cotizar()
      expect(await protegidos.json()).toMatchObject({ libre: false, opcionesReasignacion: [], sugerido: null })
      auth.user.id = admin.id; auth.user.role = 'ADMIN'
      expect((await patch(x.cliB.id, { negocioId: x.negB.id, proteger: false })).status).toBe(200)
      auth.user.id = x.rep.id; auth.user.role = 'REPARTIDOR'
      const uno = await (await x.cotizar()).json()
      expect(uno.opcionesReasignacion.map((c: { id: string }) => c.id)).toEqual([x.b.id])
      expect(uno.sugerido).toBe(x.b.id)
      // La oficina protege el destino después de mostrarse la sugerencia.
      auth.user.id = admin.id; auth.user.role = 'ADMIN'
      expect((await patch(x.cliB.id, { negocioId: x.negB.id, proteger: true })).status).toBe(200)
      auth.user.id = x.rep.id; auth.user.role = 'REPARTIDOR'
      expect((await x.vender(x.b.id, uno.total)).status).toBe(409)
      expect(await db.pedido.count({ where: { pedidoOrigenId: x.original.id } })).toBe(0)
      expect((await db.pedido.findUniqueOrThrow({ where: { id: x.b.id } })).embarqueId).toBe(x.e.id)
    })

    it('#452: dos extras simultáneos solo afectan un destino por embarque, incluso después de recuperar', async () => {
      const x = await escenarioEscasez()
      const previa = await (await x.cotizar()).json()
      expect(previa).toMatchObject({ libre: false, sugerido: x.b.id })
      expect(previa.opcionesReasignacion).toHaveLength(2)
      const base = { ...cuerpo(x.e.id), clienteId:x.original.clienteId, pedidoOrigenId:x.original.id,
        items:[{producto:'PACA_AGUA',cantidad:3}], totalEsperado:previa.total, fotoEntrega:'qa-foto-sintetica.jpg', pagos:[{metodo:'EFECTIVO',monto:previa.total}] }
      for(const declaraciones of [{candidatoId:x.a.id},{candidatoId:x.a.id,recargaNoViable:false,otraFechaNoAceptada:true},{candidatoId:x.a.id,recargaNoViable:true,otraFechaNoAceptada:false}]) {
        expect((await ventaLibre(post('pedidos/venta-libre',{...base,reasignacionEscasez:declaraciones}))).status).toBe(400)
      }
      const [rA, rB] = await Promise.all([x.vender(x.a.id, previa.total), x.vender(x.b.id, previa.total)])
      expect([rA.status, rB.status].sort()).toEqual([201, 409])
      const ganador = rA.status === 201 ? x.a : x.b
      const otro = rA.status === 201 ? x.b : x.a
      const mision = await db.embarque.findUniqueOrThrow({ where: { id: x.e.id } })
      expect(mision).toMatchObject({ escasezClienteId: ganador.clienteId, escasezNegocioId: ganador.negocioId })
      const evidencias=await db.historial.findMany({where:{entidad:'Pedido',registroId:ganador.id,usuarioId:x.rep.id}})
      const evidencia=evidencias.map(e=>JSON.parse(e.datos)).find(d=>d.accion==='REASIGNACION_ESCASEZ_RUTA_452')
      expect(evidencia).toMatchObject({recargaNoViableDeclarada:true,otraFechaNoAceptadaDeclarada:true,sinCambioEconomico:true})

      const afectado = await db.pedido.findUniqueOrThrow({ where: { id: ganador.id } })
      expect(afectado).toMatchObject({ estadoEntrega: 'PENDIENTE', embarqueId: null })
      expect(afectado.recuperacionEscasezAt).toBeInstanceOf(Date)
      expect(Number(afectado.total)).toBe(7500)
      expect(Number(afectado.saldo)).toBe(7500)
      expect(afectado.cPacaAguaPed).toBe(3)
      expect(await db.pedido.count({ where: { pedidoOrigenId: x.original.id } })).toBe(1)
      expect(await db.pago.count({ where: { pedidoId: ganador.id } })).toBe(0)
      const { calcularDisponibilidadFisicaPrisma } = await import('@/modules/embarques/domain/services/disponibilidad-fisica.service')
      expect((await calcularDisponibilidadFisicaPrisma(db, x.e.id)).disponible.PACA_AGUA).toBe(0)
      expect((await (await x.cotizar()).json()).opcionesReasignacion).toEqual([])
      // Simular el hecho posterior de recuperarlo en otra misión no libera el
      // cupo del embarque que lo afectó. El guard SQL tampoco permite borrarlo.
      await db.pedido.update({ where: { id: ganador.id }, data: { estadoEntrega: 'ENTREGADO', estado: 'ENTREGADO', cPacaAguaEnt: 3 } })
      expect((await x.vender(otro.id, previa.total)).status).toBe(409)
      await expect(db.embarque.update({ where: { id: x.e.id }, data: { escasezClienteId: null, escasezNegocioId: null } })).rejects.toThrow('ESCASEZ_AFECTADO_INMUTABLE_452')
      expect((await db.pedido.findUniqueOrThrow({ where: { id: otro.id } })).embarqueId).toBe(x.e.id)
    })

    it.each(['ANTERIOR', 'VIVO'])('#452: repartidor puede registrar venta libre anónima real en su misión EN_RUTA (%s)', async modo => {
      vi.stubEnv('EMBARQUE_ENTREGA_VIVA_DESDE', modo === 'VIVO' ? '2020-01-01T00:00:00.000Z' : '')
      const rep = await db.user.findUniqueOrThrow({ where: { username: 'repartidor' } })
      const t = await db.trabajador.findFirstOrThrow({ where: { userId: rep.id } })
      const e = await db.embarque.create({ data: { trabajadorId: t.id, fecha: new Date(), estado: 'EN_RUTA', pacasAgua: 5,
        productos: { create: [{ producto: 'PACA_AGUA', cargadas: 5 }] },
        cargas: { create: [{ productos: { create: [{ producto: 'PACA_AGUA', cantidad: 5 }] } }] },
      } })
      auth.user.id = rep.id; auth.user.role = 'REPARTIDOR'
      const body = { ...cuerpo(e.id), clienteId: 'CONSUMIDOR_FINAL', fotoEntrega: 'qa-foto-sintetica.jpg',
        items: [{ producto: 'PACA_AGUA', cantidad: 1 }], pagos: [{ metodo: 'EFECTIVO', monto: 2800 }] }
      const res = await ventaLibre(post('pedidos/venta-libre', body))
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
      const venta = await db.pedido.findUniqueOrThrow({ where: { offlineId: body.offlineId } })
      expect(venta).toMatchObject({ embarqueId: e.id, embarqueOrigenId: e.id, estadoEntrega: 'ENTREGADO' })
      expect(Number(venta.total)).toBe(2800)
      expect(Number(venta.saldo)).toBe(0)
      const { calcularDisponibilidadFisicaPrisma } = await import('@/modules/embarques/domain/services/disponibilidad-fisica.service')
      expect(await calcularDisponibilidadFisicaPrisma(db, e.id)).toMatchObject({ modo, custodia: { PACA_AGUA: 4 } })
      expect(await db.pago.count({ where: { pedidoId: venta.id, embarqueId: e.id } })).toBe(1)
      expect(Number((await db.factura.findUniqueOrThrow({ where: { pedidoId: venta.id } })).saldo)).toBe(0)
      const cierre = await new CerrarEmbarqueUseCase(new PrismaEmbarqueRepository(), new PrismaGastoEmbarqueRepository(),
        new PrismaEmbarqueProductoRepository(), new PrismaTransactionManager(), admin.id, 'ADMIN').execute({
          id: e.id, pedidos: [{ pedidoId: venta.id, entregado: 'COMPLETO', productosEntregados: { ...CEROS }, pagos: [] }],
          productosRetorno: [{ producto: 'PACA_AGUA', devueltas: 4, cambios: 0, rotas: 0 }], dineroEntregado: 2800,
        })
      expect(cierre).toMatchObject({ estado: 'CERRADO', discrepanciaTotal: 0, caja: { sobranteFaltante: 0 } })
      expect(await db.pago.count({ where: { pedidoId: venta.id, embarqueId: e.id } })).toBe(1)

      const replay = await ventaLibre(post('pedidos/venta-libre', body))
      expect(replay.status).toBe(201)
      expect(await db.pedido.count({ where: { offlineId: body.offlineId } })).toBe(1)
      expect(await db.historial.count({ where: { entidad: 'Pedido', registroId: venta.id, accion: 'CREATE' } })).toBe(1)
      expect((await ventaLibre(post('pedidos/venta-libre', { ...body, offlineId: randomUUID() }))).status).toBe(400)
    })

    it('#452: no devuelve venta de otra misión al reutilizar una clave offline', async () => {
      const body = { ...cuerpo(await embarqueAbierto()), fotoEntrega: 'qa-foto-sintetica.jpg',
        items: [{ producto: 'PACA_AGUA', cantidad: 1 }], pagos: [{ metodo: 'EFECTIVO', monto: 2800 }] }
      auth.user.id = admin.id; auth.user.role = 'ADMIN'
      expect((await ventaLibre(post('pedidos/venta-libre', body))).status).toBe(201)
      const rep = await db.user.findUniqueOrThrow({ where: { username: 'repartidor' } })
      const t = await db.trabajador.findFirstOrThrow({ where: { userId: rep.id } })
      const propia = await db.embarque.create({ data: { trabajadorId: t.id, fecha: new Date(), estado: 'ABIERTO' } })
      auth.user.id = rep.id; auth.user.role = 'REPARTIDOR'
      const res = await ventaLibre(post('pedidos/venta-libre', { ...body, embarqueId: propia.id }))
      expect(res.status).toBe(409)
      expect(await db.pedido.count({ where: { offlineId: body.offlineId } })).toBe(1)
    })

    it('#452: la foto de una venta no se sobreescribe en reenvíos ni referencias de otro cliente/misión', async () => {
      const body = { ...cuerpo(await embarqueAbierto()), items: [{ producto: 'PACA_AGUA', cantidad: 1 }], pagos: [{ metodo: 'EFECTIVO', monto: 2800 }] }
      auth.user.id = admin.id; auth.user.role = 'ADMIN'
      uploadFoto.mockClear()
      expect((await ventaLibre(post('pedidos/venta-libre', body))).status).toBe(201)
      expect(uploadFoto).toHaveBeenCalledTimes(1)
      const archivo = uploadFoto.mock.calls[0][1]
      expect(archivo).not.toContain(body.offlineId)
      const original = await db.pedido.findUniqueOrThrow({ where: { offlineId: body.offlineId } })
      expect(original.fotoEntrega).toBe(`https://example.invalid/${archivo}`)
      expect((await ventaLibre(post('pedidos/venta-libre', { ...body, fotoEntrega: 'data:image/jpeg;base64,/9j/BBBB' }))).status).toBe(201)
      const otro = await db.cliente.create({ data: { nombre: 'Cliente sintético distinto', telefono: randomUUID(), activo: true } })
      expect((await ventaLibre(post('pedidos/venta-libre', { ...body, clienteId: otro.id }))).status).toBe(409)
      const rep = await db.user.findUniqueOrThrow({ where: { username: 'repartidor' } })
      auth.user.id = rep.id; auth.user.role = 'REPARTIDOR'
      expect((await ventaLibre(post('pedidos/venta-libre', body))).status).toBe(403)
      expect(uploadFoto).toHaveBeenCalledTimes(1)
      expect((await db.pedido.findUniqueOrThrow({ where: { offlineId: body.offlineId } })).fotoEntrega).toBe(original.fotoEntrega)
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

    it('una venta capturada con hora y referencia exactas no admite cambios de pago, hora ni tarifa en el replay', async () => {
      auth.user.id = admin.id
      auth.user.role = 'ADMIN'
      const instante = new Date().toISOString()
      const body = { ...cuerpo(await embarqueAbierto()), occurredAt: instante, capturedAt: instante, totalEsperado: 3000 }
      expect((await ventaLibre(post('pedidos/venta-libre', body))).status).toBe(201)
      expect((await ventaLibre(post('pedidos/venta-libre', body, { 'x-bambu-replay': 'offline' }))).status).toBe(201)
      for (const cambiado of [
        { ...body, totalEsperado: 2900 },
        { ...body, pagos: [{ metodo: 'NEQUI', monto: 3000 }] },
        { ...body, capturedAt: new Date(Date.now() + 1000).toISOString() },
      ]) expect((await ventaLibre(post('pedidos/venta-libre', cambiado, { 'x-bambu-replay': 'offline' }))).status).toBe(409)
      const filas = await db.pedido.findMany({ where: { offlineId: body.offlineId } })
      expect(filas).toHaveLength(1)
      expect(filas[0].occurredAt?.toISOString()).toBe(instante)
      expect(filas[0].capturedAt?.toISOString()).toBe(instante)
      expect(await db.pago.count({ where: { pedidoId: filas[0].id } })).toBe(1)
      const sinGuardar = { ...body, offlineId: randomUUID(), totalEsperado: 2900 }
      expect((await ventaLibre(post('pedidos/venta-libre', sinGuardar))).status).toBe(409)
      expect(await db.pedido.count({ where: { offlineId: sinGuardar.offlineId } })).toBe(0)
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
