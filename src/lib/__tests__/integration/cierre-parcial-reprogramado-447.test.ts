// @tests #443/#444 (épica #447) — un pedido parcial que pasa a otra misión no se cuenta completo en la siguiente.
//
// Hallazgo (QA ronda 3 en Epic, #1281 en 429b898, sin entrega viva): pedido de 10 paca agua, 5 entregadas en el
// embarque A («Otra visita»), 5 más en el embarque B (cargadas 6, devuelve 1). La conciliación de B contaba 10
// entregadas (el acumulado del pedido, que incluye las 5 de A) y marcaba «Sobrante sin explicar: 5 Paca Agua»; el
// ledger de B escribía ENTREGA 10 aunque A ya había escrito sus 5.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { testPrisma, resetAndSeed, disconnect, getAdminUser, getSeededCliente, uniqueId } from './setup'
import { CerrarEmbarqueUseCase } from '@/modules/embarques/application/use-cases/CerrarEmbarqueUseCase'
import { PrismaEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository'
import { PrismaGastoEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaGastoEmbarqueRepository'
import { PrismaEmbarqueProductoRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueProductoRepository'
import { PrismaTransactionManager } from '@/modules/embarques/infrastructure/transactions/PrismaTransactionManager'
import { EntregarPedidoUseCase } from '@/modules/pedidos/application/use-cases/EntregarPedidoUseCase'
import { PrismaPedidoRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaPedidoRepository'
import { PrismaFacturaRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaFacturaRepository'
import { PrismaPagoRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaPagoRepository'
import { PrismaTransactionManager as PedidosTx } from '@/modules/pedidos/infrastructure/transactions/PrismaTransactionManager'

let adminId: string
let clienteId: string
let trabajadorId: string

const cerrarUC = () => new CerrarEmbarqueUseCase(
  new PrismaEmbarqueRepository(),
  new PrismaGastoEmbarqueRepository(),
  new PrismaEmbarqueProductoRepository(),
  new PrismaTransactionManager(),
  adminId,
  'ADMIN',
)

async function crearEmbarque(cargadas: number) {
  return testPrisma.embarque.create({
    data: {
      trabajadorId, fecha: new Date(), numeroDia: Math.floor(Math.random() * 1e6), estado: 'EN_RUTA', baseDinero: 0,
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

const entregarEnLaCalle = (pedidoId: string, cantidad: number) => new EntregarPedidoUseCase(
  new PrismaPedidoRepository(), new PrismaFacturaRepository(), new PrismaPagoRepository(), new PedidosTx(),
).execute({ pedidoId, itemsEntregados: [{ producto: 'PACA_AGUA', cantidad }], pagos: [] })

async function pasarA(pedidoId: string, embarqueId: string, entregadoEnLaCalle = 0) {
  await testPrisma.pedido.update({
    where: { id: pedidoId },
    data: { embarqueId, estado: 'EN_RUTA', estadoEntrega: 'EN_RUTA', ...(entregadoEnLaCalle ? { cPacaAguaEnt: { increment: entregadoEnLaCalle } } : {}) },
  })
}

async function entregaLedger(embarqueId: string) {
  const movs = await testPrisma.embarqueMovimiento.findMany({ where: { embarqueId, tipo: 'ENTREGA', producto: 'PACA_AGUA' } })
  return movs.reduce((s, m) => s + m.cantidad, 0)
}

async function casos(embarqueId: string) {
  return testPrisma.responsibilityCase.count({ where: { embarqueId, tipo: 'DISCREPANCIA_INVENTARIO' } })
}

describe('#447 — pedido parcial reprogramado a otra misión (sin entrega viva)', () => {
  beforeAll(async () => {
    delete process.env.EMBARQUE_ENTREGA_VIVA_DESDE
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    clienteId = (await getSeededCliente()).id
    trabajadorId = (await testPrisma.trabajador.create({ data: { nombre: `Reprog 447 ${uniqueId('t')}`, rol: 'REPARTIDOR', usaMoto: true } })).id
  })
  afterAll(async () => { await disconnect() })

  it('5 en A y 5 en B (cargadas 6, devuelve 1): B concilia 5, sin sobrante ni caso, y su ledger escribe 5', async () => {
    const a = await crearEmbarque(10)
    const p = await crearPedido(a.id)
    const inputA = { id: a.id, pedidos: [linea(p.id, 5, 'PARCIAL')], productosRetorno: retorno(5), dineroEntregado: 0 }
    const previewA = await cerrarUC().execute({...inputA,dryRun:true})
    const ra = await cerrarUC().execute({...inputA,revisionConciliacion:previewA.revisionConciliacion})
    expect(ra.revisionConciliacion).toBe(previewA.revisionConciliacion)
    expect(ra.discrepanciaTotal).toBe(0)
    expect(await entregaLedger(a.id)).toBe(5)

    const b = await crearEmbarque(6)
    await pasarA(p.id, b.id)
    const inputB = { id: b.id, pedidos: [linea(p.id, 5, 'COMPLETO')], productosRetorno: retorno(1), dineroEntregado: 0 }
    const previewB = await cerrarUC().execute({...inputB,dryRun:true})
    const rb = await cerrarUC().execute({...inputB,revisionConciliacion:previewB.revisionConciliacion})
    expect(rb.revisionConciliacion).toBe(previewB.revisionConciliacion)
    expect(rb.discrepanciaTotal).toBe(0)
    expect(await casos(b.id)).toBe(0)
    expect(await entregaLedger(b.id)).toBe(5)
    expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id: p.id } })).cPacaAguaEnt).toBe(10)
  })

  it('lo entregado en la calle durante B sí cuenta: 4 en A, 2 en la calle en B y 4 en el cierre (cargadas 7, devuelve 1)', async () => {
    const a = await crearEmbarque(10)
    const p = await crearPedido(a.id)
    await cerrarUC().execute({ id: a.id, pedidos: [linea(p.id, 4, 'PARCIAL')], productosRetorno: retorno(6), dineroEntregado: 0 })

    const b = await crearEmbarque(7)
    await pasarA(p.id, b.id, 2)
    const rb = await cerrarUC().execute({ id: b.id, pedidos: [linea(p.id, 4, 'COMPLETO')], productosRetorno: retorno(1), dineroEntregado: 0 })
    expect(rb.discrepanciaTotal).toBe(0)
    expect(await entregaLedger(b.id)).toBe(6)
  })

  it('un faltante real en B se sigue detectando (5 en A, 5 en B, cargadas 6, devuelve 0 → 1)', async () => {
    const a = await crearEmbarque(10)
    const p = await crearPedido(a.id)
    await cerrarUC().execute({ id: a.id, pedidos: [linea(p.id, 5, 'PARCIAL')], productosRetorno: retorno(5), dineroEntregado: 0 })

    const b = await crearEmbarque(6)
    await pasarA(p.id, b.id)
    const rb = await cerrarUC().execute({ id: b.id, pedidos: [linea(p.id, 5, 'COMPLETO')], productosRetorno: retorno(0), dineroEntregado: 0, justificacionDiscrepancia: 'falta una' })
    expect(rb.discrepanciaTotal).toBe(1)
  })

  it('un no entregado en B con lo de A no suma nada a B (5 en A, NO_ENTREGADO en B, cargadas 5, devuelve 5)', async () => {
    const a = await crearEmbarque(10)
    const p = await crearPedido(a.id)
    await cerrarUC().execute({ id: a.id, pedidos: [linea(p.id, 5, 'PARCIAL')], productosRetorno: retorno(5), dineroEntregado: 0 })

    const b = await crearEmbarque(5)
    await pasarA(p.id, b.id)
    const rb = await cerrarUC().execute({ id: b.id, pedidos: [{ ...linea(p.id, 0, 'PARCIAL'), entregado: 'NO_ENTREGADO' as const }], productosRetorno: retorno(5), dineroEntregado: 0 })
    expect(rb.discrepanciaTotal).toBe(0)
    expect(await entregaLedger(b.id)).toBe(0)
  })

  it('pedido parcial de antes del arreglo (registro viejo sin embarque, un solo producto): B tampoco cuenta lo anterior', async () => {
    const b = await crearEmbarque(6)
    const p = await crearPedido(b.id, 10, 5)
    await testPrisma.historial.create({
      data: { entidad: 'Pedido', registroId: p.id, accion: 'ENTREGA_PARCIAL_CIERRE', datos: JSON.stringify({ pedidoNumero: p.numero, entregadoAcumulado: 5, totalPedido: 10, completo: false }) },
    })
    const rb = await cerrarUC().execute({ id: b.id, pedidos: [linea(p.id, 5, 'COMPLETO')], productosRetorno: retorno(1), dineroEntregado: 0 })
    expect(rb.discrepanciaTotal).toBe(0)
    expect(await entregaLedger(b.id)).toBe(5)
  })

  // QA ronda 4 (R4.2): una entrega parcial en la calle suelta el pedido del embarque al momento (PR-1, re-planificable).
  // El cierre de ese embarque ya no lo ve, pero las unidades sí salieron del vehículo.
  it('entrega parcial en la calle (2 de 10) que suelta el pedido: el cierre de A la cuenta, devuelve 4 de 6 sin discrepancia', async () => {
    const a = await crearEmbarque(6)
    const p = await crearPedido(a.id)
    await entregarEnLaCalle(p.id, 2)
    expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id: p.id } })).embarqueId).toBeNull()
    const ra = await cerrarUC().execute({ id: a.id, pedidos: [], productosRetorno: retorno(4), dineroEntregado: 0 })
    expect(ra.discrepanciaTotal).toBe(0)
    expect(await casos(a.id)).toBe(0)
    expect(await entregaLedger(a.id)).toBe(2)

    // La misión siguiente solo cuenta lo suyo: 8 más, carga 8, devuelve 0.
    const b = await crearEmbarque(8)
    await pasarA(p.id, b.id)
    const rb = await cerrarUC().execute({ id: b.id, pedidos: [linea(p.id, 8, 'COMPLETO')], productosRetorno: retorno(0), dineroEntregado: 0 })
    expect(rb.discrepanciaTotal).toBe(0)
    expect(await entregaLedger(b.id)).toBe(8)
  })

  it('la entrega completa en la calle deja el pedido en el embarque y se cuenta una sola vez', async () => {
    const a = await crearEmbarque(10)
    const p = await crearPedido(a.id)
    await entregarEnLaCalle(p.id, 10)
    expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id: p.id } })).embarqueId).toBe(a.id)
    const ra = await cerrarUC().execute({ id: a.id, pedidos: [linea(p.id, 0, 'COMPLETO')], productosRetorno: retorno(0), dineroEntregado: 0 })
    expect(ra.discrepanciaTotal).toBe(0)
    expect(await entregaLedger(a.id)).toBe(10)
  })
})
