// @tests #437 (épica #447) — el registro físico (EmbarqueMovimiento) que escribe el
// cierre sin entrega viva.
//
// Hallazgo (QA dirigida 2026-12-21, dev 2feed78): sin `EMBARQUE_ENTREGA_VIVA_DESDE`
// el `ENTREGA` del cierre salía del acumulado de los pedidos leído ANTES de procesarlos
// (no incluía lo entregado en el propio cierre) y además sumaba las ventas libres,
// que también se escriben como `VENTA_RUTA`. Carga 10, 3 entregadas en el cierre,
// 2 de venta libre y 5 devueltas dejaba ENTREGA 2 + VENTA_RUTA 2 + RETORNO 5.
// Los lectores de entregas (`entregas-consulta`) solo leen eventos atribuidos de
// `/entrega`, no estos movimientos: el cambio no mueve comisiones ni ventas.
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
  new PrismaEmbarqueRepository(), new PrismaGastoEmbarqueRepository(), new PrismaEmbarqueProductoRepository(),
  new PrismaTransactionManager(), adminId, 'ADMIN',
)

async function crearEmbarque(cargadas: number) {
  const trabajador = await testPrisma.trabajador.create({ data: { nombre: `Ledger 437 ${uniqueId('t')}`, rol: 'REPARTIDOR', usaMoto: true } })
  return testPrisma.embarque.create({
    data: { trabajadorId: trabajador.id, fecha: new Date(), estado: 'EN_RUTA', baseDinero: 0, productos: { create: [{ producto: 'PACA_AGUA', cargadas }] } },
  })
}

async function crearPedido(embarqueId: string, pedidas: number, yaEntregadas = 0) {
  return testPrisma.pedido.create({
    data: {
      clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', estadoEntrega: 'EN_RUTA', estado: 'EN_RUTA', estadoPago: 'PENDIENTE',
      total: pedidas * 2300, totalPagado: 0, saldo: pedidas * 2300, cPacaAguaPed: pedidas, cPacaAguaEnt: yaEntregadas, precioPacaAgua: 2300, embarqueId,
      items: { create: [{ producto: 'PACA_AGUA', cantPedido: pedidas, cantEntrega: yaEntregadas, precio: 2300, subtotal: pedidas * 2300 }] },
    },
  })
}

const linea = (pedidoId: string, ahora: number) => ({
  pedidoId, entregado: 'COMPLETO' as const,
  productosEntregados: { cPacaAguaEnt: ahora, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 },
  pagos: [],
})

async function movimientos(embarqueId: string) {
  const rows = await testPrisma.embarqueMovimiento.groupBy({ by: ['tipo'], where: { embarqueId, producto: 'PACA_AGUA' }, _sum: { cantidad: true } })
  return Object.fromEntries(rows.map((r) => [r.tipo, r._sum.cantidad]))
}

describe('#437 — el registro físico del cierre sin entrega viva', () => {
  beforeAll(async () => {
    delete process.env.EMBARQUE_ENTREGA_VIVA_DESDE
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    clienteId = (await getSeededCliente()).id
  })
  afterAll(async () => { await disconnect() })

  it('3 entregadas en el cierre + 2 de venta libre + 5 devueltas → ENTREGA 3, VENTA_RUTA 2, RETORNO 5', async () => {
    const e = await crearEmbarque(10)
    const p = await crearPedido(e.id, 3)
    const comprador = (await createTestCliente(uniqueId('vl437'))).id
    await cerrarUC().execute({
      id: e.id, pedidos: [linea(p.id, 3)], dineroEntregado: 0, justificacionDiscrepancia: 'QA',
      productosRetorno: [{ producto: 'PACA_AGUA', devueltas: 5, cambios: 0, rotas: 0 }],
      ventasLibres: [{ clienteId: comprador, cPacaAgua: 2, cPacaHielo: 0, cBotellonFab: 0, cBotellonDom: 0, cBolsaAgua: 0, cBolsaHielo: 0, pagos: [] }],
    })
    expect(await movimientos(e.id)).toEqual({ ENTREGA: 3, VENTA_RUTA: 2, RETORNO: 5 })
  })

  it('4 entregadas antes en la calle + 6 en el cierre → ENTREGA 10, sin contar dos veces', async () => {
    const e = await crearEmbarque(10)
    const p = await crearPedido(e.id, 10, 4)
    await cerrarUC().execute({ id: e.id, pedidos: [linea(p.id, 6)], dineroEntregado: 0, productosRetorno: [{ producto: 'PACA_AGUA', devueltas: 0, cambios: 0, rotas: 0 }] })
    expect(await movimientos(e.id)).toEqual({ ENTREGA: 10 })
  })
})
