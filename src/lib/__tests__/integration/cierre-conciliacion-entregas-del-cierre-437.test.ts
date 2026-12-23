// @tests #437 (épica #447) — la conciliación de mercancía del cierre cuenta lo
// que se entrega EN el propio cierre (camino sin entrega viva).
//
// Hallazgo (QA dirigida 2026-12-21, dev 2feed78): sin `EMBARQUE_ENTREGA_VIVA_DESDE`
// las entregadas de la conciliación salían de `pedidosRaw`, leído ANTES de
// procesar los pedidos. Lo que la asistente registra como «Entrega ahora» no
// contaba: carga 10, entrega 3 en el cierre y devuelve 7 → discrepancia 3 y un
// caso DISCREPANCIA_INVENTARIO de $8.400 sin faltante real. El modo vivo ya suma
// el delta del cierre (`SalidasMisionService.calcular`).
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { testPrisma, resetAndSeed, disconnect, getAdminUser, getSeededCliente, uniqueId, createTestCliente } from './setup'
import { CerrarEmbarqueUseCase } from '@/modules/embarques/application/use-cases/CerrarEmbarqueUseCase'
import { PrismaEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository'
import { PrismaGastoEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaGastoEmbarqueRepository'
import { PrismaEmbarqueProductoRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueProductoRepository'
import { PrismaTransactionManager } from '@/modules/embarques/infrastructure/transactions/PrismaTransactionManager'

let adminId: string
let clienteId: string

const cerrarUC = () => new CerrarEmbarqueUseCase(
  new PrismaEmbarqueRepository(),
  new PrismaGastoEmbarqueRepository(),
  new PrismaEmbarqueProductoRepository(),
  new PrismaTransactionManager(),
  adminId,
  'ADMIN',
)

async function crearEmbarque(cargadas: number) {
  const trabajador = await testPrisma.trabajador.create({ data: { nombre: `Conc 437 ${uniqueId('t')}`, rol: 'REPARTIDOR', usaMoto: true } })
  return testPrisma.embarque.create({
    data: {
      trabajadorId: trabajador.id, fecha: new Date(), estado: 'EN_RUTA', baseDinero: 0,
      productos: { create: [{ producto: 'PACA_AGUA', cargadas }] },
    },
  })
}

async function crearPedido(embarqueId: string, pedidas = 10, yaEntregadas = 0) {
  return testPrisma.pedido.create({
    data: {
      clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', estadoEntrega: 'EN_RUTA', estado: 'EN_RUTA', estadoPago: 'PENDIENTE',
      total: pedidas * 2300, totalPagado: 0, saldo: pedidas * 2300, cPacaAguaPed: pedidas, cPacaAguaEnt: yaEntregadas, precioPacaAgua: 2300, embarqueId,
      items: { create: [{ producto: 'PACA_AGUA', cantPedido: pedidas, cantEntrega: yaEntregadas, precio: 2300, subtotal: pedidas * 2300 }] },
    },
  })
}

const linea = (pedidoId: string, ahora: number, entregado: 'COMPLETO' | 'PARCIAL') => ({
  pedidoId, entregado,
  productosEntregados: { cPacaAguaEnt: ahora, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 },
  pagos: [],
})
const retorno = (devueltas: number) => [{ producto: 'PACA_AGUA', devueltas, cambios: 0, rotas: 0 }]

async function casosInventario(embarqueId: string) {
  return testPrisma.responsibilityCase.count({ where: { embarqueId, tipo: 'DISCREPANCIA_INVENTARIO' } })
}

describe('#437 — la conciliación cuenta lo entregado en el propio cierre (sin entrega viva)', () => {
  beforeAll(async () => {
    delete process.env.EMBARQUE_ENTREGA_VIVA_DESDE
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    clienteId = (await getSeededCliente()).id
  })
  afterAll(async () => { await disconnect() })

  it('carga 20, entrega 10 en el cierre, devuelve 10 → sin discrepancia ni caso', async () => {
    const e = await crearEmbarque(20)
    const p = await crearPedido(e.id)
    const r = await cerrarUC().execute({ id: e.id, pedidos: [linea(p.id, 10, 'COMPLETO')], productosRetorno: retorno(10), dineroEntregado: 0 })
    expect(r.discrepanciaTotal).toBe(0)
    expect(await casosInventario(e.id)).toBe(0)
  })

  it('entrega parcial 5 de 10 en el cierre, devuelve 15 de 20 → sin discrepancia', async () => {
    const e = await crearEmbarque(20)
    const p = await crearPedido(e.id)
    const r = await cerrarUC().execute({ id: e.id, pedidos: [linea(p.id, 5, 'PARCIAL')], productosRetorno: retorno(15), dineroEntregado: 0 })
    expect(r.discrepanciaTotal).toBe(0)
  })

  it('lo entregado antes en la calle y lo del cierre no se cuentan dos veces (4 antes + 6 ahora, devuelve 10)', async () => {
    const e = await crearEmbarque(20)
    const p = await crearPedido(e.id, 10, 4)
    const r = await cerrarUC().execute({ id: e.id, pedidos: [linea(p.id, 6, 'COMPLETO')], productosRetorno: retorno(10), dineroEntregado: 0 })
    expect(r.discrepanciaTotal).toBe(0)
  })

  it('venta libre del cierre + entrega del cierre cuadran con lo devuelto (10 + 2 + 8 = 20)', async () => {
    const e = await crearEmbarque(20)
    const p = await crearPedido(e.id)
    const comprador = (await createTestCliente(uniqueId('vl437'))).id
    const r = await cerrarUC().execute({
      id: e.id, pedidos: [linea(p.id, 10, 'COMPLETO')], productosRetorno: retorno(8), dineroEntregado: 0,
      ventasLibres: [{ clienteId: comprador, cPacaAgua: 2, cPacaHielo: 0, cBotellonFab: 0, cBotellonDom: 0, cBolsaAgua: 0, cBolsaHielo: 0, pagos: [] }],
    })
    expect(r.discrepanciaTotal).toBe(0)
  })

  it('un faltante real se sigue detectando: entrega 10, devuelve 7 de 20 → 3 y caso de inventario', async () => {
    const e = await crearEmbarque(20)
    const p = await crearPedido(e.id)
    const r = await cerrarUC().execute({ id: e.id, pedidos: [linea(p.id, 10, 'COMPLETO')], productosRetorno: retorno(7), dineroEntregado: 0 })
    expect(r.discrepanciaTotal).toBe(3)
    expect(await casosInventario(e.id)).toBe(1)
  })
})
