// @tests #1298 — cerrar un embarque NO borra lo cargado.
//
// Hallazgo (QA del PR #1297): el cierre hacía upsert de cada EmbarqueProducto
// con `cargadas: 0`. Después `getStockDisponible` restaba 0 y sumaba las
// devueltas: con 100 en almacén, carga 5 y 3 devueltas quedaban 103 (no 98).
//
// Contra Postgres real, por el use case real del cierre:
//   1. Tras el cierre, `cargadas` sigue en 5 y `devueltas` en 3.
//   2. El stock disponible de hoy queda en (antes del cierre) + devueltas:
//      la carga salió al despachar y solo vuelve lo devuelto.
//   3. El cierre con 2 entregadas + 3 devueltas de 5 cargadas no da discrepancia
//      (ni en la vista previa ni en el cierre real), no crea caso de responsabilidad
//      y el ledger físico registra 2 ENTREGA (antes el camino sin «entrega viva»
//      leía los pedidos antes de procesar el cierre y contaba 0 entregadas).
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: () => {},
  revalidatePath: () => {},
}))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn(async () => ({})) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn(async () => {}) }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser, getSeededCliente, uniqueId } from './setup'
import { getStockDisponible } from '@/lib/stock'
import { CerrarEmbarqueUseCase } from '@/modules/embarques/application/use-cases/CerrarEmbarqueUseCase'
import { PrismaEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository'
import { PrismaGastoEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaGastoEmbarqueRepository'
import { PrismaEmbarqueProductoRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueProductoRepository'
import { PrismaTransactionManager } from '@/modules/embarques/infrastructure/transactions/PrismaTransactionManager'

// Camino anterior a la «entrega viva» (el de la QA local): sin la bandera.
const FLAG = 'EMBARQUE_ENTREGA_VIVA_DESDE'

let adminId: string
let clienteId: string

const uc = () => new CerrarEmbarqueUseCase(
  new PrismaEmbarqueRepository(), new PrismaGastoEmbarqueRepository(), new PrismaEmbarqueProductoRepository(),
  new PrismaTransactionManager(), adminId, 'ADMIN',
)

const SIN_ENTREGA = { cPacaAguaEnt: 0, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 }
const retorno = (devueltas: number) => [{ producto: 'PACA_AGUA', devueltas, cambios: 0, rotas: 0 }]

async function embarqueEnRuta(cargadas: number) {
  const t = await testPrisma.trabajador.create({ data: { nombre: `1298 ${uniqueId('t')}`, rol: 'REPARTIDOR', usaMoto: true } })
  return testPrisma.embarque.create({
    data: {
      trabajadorId: t.id, fecha: new Date(), estado: 'EN_RUTA', baseDinero: 0, pacasAgua: cargadas,
      productos: { create: [{ producto: 'PACA_AGUA', cargadas }] },
    },
  })
}

/** Pedido de `n` pacas ya pagado, asignado al embarque, sin entregar aún. */
async function pedidoPagado(embarqueId: string, n: number) {
  const precio = 2_800
  const total = precio * n
  const p = await testPrisma.pedido.create({
    data: {
      clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', embarqueId,
      estadoEntrega: 'EN_RUTA', estado: 'EN_RUTA', estadoPago: 'ANTICIPADO',
      total, totalPagado: total, saldo: 0, cPacaAguaPed: n, precioPacaAgua: precio,
      items: { create: [{ producto: 'PACA_AGUA', cantPedido: n, cantEntrega: 0, precio, subtotal: total }] },
    },
  })
  await testPrisma.pago.create({ data: { pedidoId: p.id, metodo: 'EFECTIVO', monto: total, confirmacion: 'CONFIRMADO' } })
  return p
}

describe('#1298 — el cierre de embarque conserva lo cargado', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    clienteId = (await getSeededCliente()).id
  })
  beforeEach(() => { delete process.env[FLAG] })
  afterAll(async () => { await disconnect() })

  it('carga 5, cierra con 3 devueltas: cargadas sigue en 5 y el stock solo recupera las 3', async () => {
    const e = await embarqueEnRuta(5)
    const antes = (await getStockDisponible()).stock.PACA_AGUA

    await uc().execute({ id: e.id, pedidos: [], productosRetorno: retorno(3), justificacionDiscrepancia: 'prueba #1298', dineroEntregado: 0 })

    const fila = await testPrisma.embarqueProducto.findFirstOrThrow({ where: { embarqueId: e.id, producto: 'PACA_AGUA' } })
    expect(fila.cargadas).toBe(5)
    expect(fila.devueltas).toBe(3)
    // Antes del cierre el embarque en ruta ya restaba las 5; al cerrar vuelven solo las 3 devueltas.
    expect((await getStockDisponible()).stock.PACA_AGUA).toBe(antes + 3)
  })

  it('carga 5, entrega 2 y devuelve 3: sin discrepancia en la vista previa ni en el cierre, y sin caso de responsabilidad', async () => {
    const e = await embarqueEnRuta(5)
    const p = await pedidoPagado(e.id, 2)
    const input = {
      id: e.id,
      pedidos: [{ pedidoId: p.id, entregado: 'COMPLETO' as const, productosEntregados: { ...SIN_ENTREGA, cPacaAguaEnt: 2 }, pagos: [] }],
      productosRetorno: retorno(3),
      gastos: [],
      dineroEntregado: 0,
    }

    const preview = await uc().execute({ ...input, dryRun: true })
    expect(preview.discrepanciaTotal).toBe(0)

    const real = await uc().execute(input)
    expect(real.discrepanciaTotal).toBe(0)
    expect(real.responsibilityCases ?? []).toHaveLength(0)
    expect(await testPrisma.responsibilityCase.count({ where: { embarqueId: e.id } })).toBe(0)

    const fila = await testPrisma.embarqueProducto.findFirstOrThrow({ where: { embarqueId: e.id, producto: 'PACA_AGUA' } })
    expect(fila.cargadas).toBe(5)

    // El ledger físico (dual-write) también registra las 2 que salieron en este cierre.
    const entregas = await testPrisma.embarqueMovimiento.aggregate({
      where: { embarqueId: e.id, tipo: 'ENTREGA', producto: 'PACA_AGUA' }, _sum: { cantidad: true },
    })
    expect(entregas._sum.cantidad).toBe(2)
  })
})
