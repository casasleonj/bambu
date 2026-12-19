// #561: el crédito reflejado en cada pedido debe ser el débito real, incluso si
// otra transacción de cartera cambia el saldo después de la lectura inicial.
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { POST as devolver } from '@/app/api/clientes/[id]/saldo-favor/devolver/route'
import { resolverCoordsDeLink } from '@/lib/geo/resolver-coords-de-link'
import { CrearPedidoUseCase } from '@/modules/pedidos/application/use-cases/CrearPedidoUseCase'
import { GetFiadoStatusUseCase } from '@/modules/pedidos/application/use-cases/GetFiadoStatusUseCase'
import { PrismaClienteRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaClienteRepository'
import { PrismaFacturaRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaFacturaRepository'
import { PrismaPagoRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaPagoRepository'
import { PrismaPedidoRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaPedidoRepository'
import { PrismaPricingAdapter } from '@/modules/pedidos/infrastructure/repositories/PrismaPricingAdapter'
import { PrismaTransactionManager } from '@/shared/infrastructure/transactions/PrismaTransactionManager'

import { createTestCliente, disconnect, getAdminUser, resetAndSeed, testPrisma } from './setup'

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: vi.fn(),
}))
const auth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => auth() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))

function señal() {
  let abrir: () => void = () => {}
  const espera = new Promise<void>((resolve) => { abrir = resolve })
  return { abrir, espera }
}

function casoDeUso(clienteRepo: PrismaClienteRepository) {
  return new CrearPedidoUseCase(
    new PrismaPedidoRepository(),
    new PrismaFacturaRepository(),
    new PrismaPagoRepository(),
    clienteRepo,
    new PrismaPricingAdapter(),
    new PrismaTransactionManager(),
    resolverCoordsDeLink,
    new GetFiadoStatusUseCase(new PrismaPedidoRepository(), clienteRepo),
  )
}

describe('#561 · coherencia entre saldo debitado y crédito del pedido', () => {
  let adminId: string
  const precio = 2800 // precio Punto para una paca en fixtures
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    auth.mockResolvedValue({ user: { id: adminId, role: 'ADMIN' }, expires: '2099-01-01T00:00:00.000Z' })
  }, 120_000)
  afterAll(disconnect)

  const input = (clienteId: string, offlineId = randomUUID()) => ({
    clienteId,
    canal: 'PUNTO' as const,
    items: [{ producto: 'PACA_AGUA' as const, cantidad: 1 }],
    pagos: [],
    offlineId,
    createdById: adminId,
    createdByRole: 'ADMIN',
  })
  const saldo = async (clienteId: string) => Number(
    (await testPrisma.cliente.findUniqueOrThrow({ where: { id: clienteId }, select: { saldoFavor: true } })).saldoFavor,
  )

  it.each([
    { caso: 'control sin devolución', saldoInicial: 3000, montoDevuelto: 0, creditoPrimero: null },
    { caso: 'devolución parcial', saldoInicial: 10000, montoDevuelto: 8000, creditoPrimero: 2000 },
    { caso: 'devolución total', saldoInicial: 10000, montoDevuelto: 10000, creditoPrimero: 0 },
  ])('$caso concurrente con dos creaciones', async ({ caso, saldoInicial, montoDevuelto, creditoPrimero }) => {
    const cliente = await createTestCliente(caso)
    await testPrisma.cliente.update({ where: { id: cliente.id }, data: { saldoFavor: saldoInicial } })
    const repo = new PrismaClienteRepository()
    const leerOriginal = repo.getSaldoFavor.bind(repo)
    const débitoOriginal = repo.aplicarSaldoFavor.bind(repo)
    const lectura = señal()
    const continuar = señal()
    let primeraLectura = true
    const débitos: number[] = []
    vi.spyOn(repo, 'getSaldoFavor').mockImplementation(async (...args) => {
      const monto = await leerOriginal(...args)
      if (montoDevuelto && primeraLectura) {
        primeraLectura = false
        lectura.abrir()
        await continuar.espera
      }
      return monto
    })
    vi.spyOn(repo, 'aplicarSaldoFavor').mockImplementation(async (...args) => {
      const monto = await débitoOriginal(...args)
      débitos.push(monto)
      return monto
    })

    const crear = casoDeUso(repo)
    const unoInput = input(cliente.id)
    const dosInput = input(cliente.id)
    const primero = crear.execute(unoInput)
    let segundo: ReturnType<CrearPedidoUseCase['execute']> | undefined
    let resultados: PromiseSettledResult<Awaited<typeof primero>>[] = []
    try {
      if (montoDevuelto) {
        // Si la creación se resuelve o falla prematuramente, el test falla en
        // lugar de esperar indefinidamente por la barrera.
        await Promise.race([lectura.espera, primero.then(() => {
          throw new Error('El pedido se guardó antes de llegar a la lectura de saldo')
        })])
      }
      segundo = crear.execute(dosInput)
      void segundo.catch(() => {}) // Se inspecciona con allSettled tras liberar la barrera.
      if (montoDevuelto) {
        const res = await devolver(new NextRequest('http://localhost/api/clientes/' + cliente.id + '/saldo-favor/devolver', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ monto: montoDevuelto, metodo: 'EFECTIVO', motivo: 'Prueba sintética #561', offlineId: randomUUID() }),
        }), { params: Promise.resolve({ id: cliente.id }) })
        expect(res.status).toBe(201)
      }
    } finally {
      continuar.abrir()
      resultados = await Promise.allSettled(segundo ? [primero, segundo] : [primero])
    }
    for (const resultado of resultados) if (resultado.status === 'rejected') throw resultado.reason

    const pedidos = await testPrisma.pedido.findMany({
      where: { offlineId: { in: [unoInput.offlineId, dosInput.offlineId] } },
      select: { offlineId: true, total: true, totalPagado: true, saldo: true, estadoPago: true, pagos: { select: { id: true } } },
    })
    const devoluciones = await testPrisma.devolucionSaldoFavor.findMany({ where: { clienteId: cliente.id }, select: { monto: true } })
    const débito = débitos.reduce((sum, monto) => sum + monto, 0)
    const créditoEnPedidos = pedidos.reduce((sum, pedido) => sum + Number(pedido.totalPagado), 0)
    expect(pedidos).toHaveLength(2)
    expect(devoluciones.map((fila) => Number(fila.monto))).toEqual(montoDevuelto ? [montoDevuelto] : [])
    expect(débito).toBe(saldoInicial - montoDevuelto)
    expect(await saldo(cliente.id)).toBe(0)
    expect(créditoEnPedidos).toBe(débito)
    for (const pedido of pedidos) {
      expect(Number(pedido.total)).toBe(precio)
      expect(Number(pedido.saldo)).toBe(precio - Number(pedido.totalPagado))
      expect(pedido.pagos).toHaveLength(0)
    }
    if (creditoPrimero !== null) {
      const uno = pedidos.find((pedido) => pedido.offlineId === unoInput.offlineId)
      const dos = pedidos.find((pedido) => pedido.offlineId === dosInput.offlineId)
      expect(Number(uno?.totalPagado)).toBe(creditoPrimero)
      expect(uno?.estadoPago).toBe(creditoPrimero ? 'PARCIAL' : 'PENDIENTE')
      expect(Number(dos?.totalPagado)).toBe(0)
      expect(dos?.estadoPago).toBe('PENDIENTE')
    }
  }, 30_000)

  it('un reenvío concurrente del mismo offlineId no debita otra vez', async () => {
    const cliente = await createTestCliente('561-reintento')
    await testPrisma.cliente.update({ where: { id: cliente.id }, data: { saldoFavor: 6000 } })
    const crear = casoDeUso(new PrismaClienteRepository())
    const comando = input(cliente.id)
    const resultados = await Promise.all([crear.execute(comando), crear.execute(comando)])
    expect(resultados.filter((resultado) => resultado.deduped)).toHaveLength(1)
    expect(await testPrisma.pedido.count({ where: { offlineId: comando.offlineId } })).toBe(1)
    expect(await saldo(cliente.id)).toBe(6000 - precio)
  })

  it('si la autoridad de crédito rechaza después de aplicar un saldo parcial, el débito revierte', async () => {
    const cliente = await createTestCliente('561-rollback')
    await testPrisma.cliente.update({ where: { id: cliente.id }, data: { saldoFavor: 1000, bloqueado: true } })
    const repo = new PrismaClienteRepository()
    const débito = vi.spyOn(repo, 'aplicarSaldoFavor')
    const comando = input(cliente.id)
    await expect(casoDeUso(repo).execute(comando)).rejects.toThrow(/CLIENTE_DEBE/)
    expect(débito).toHaveBeenCalledOnce()
    expect(await débito.mock.results[0]?.value).toBe(1000)
    expect(await saldo(cliente.id)).toBe(1000)
    expect(await testPrisma.pedido.count({ where: { offlineId: comando.offlineId } })).toBe(0)
  })
})
