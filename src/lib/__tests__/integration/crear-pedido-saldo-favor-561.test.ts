// #561: el crédito reflejado en cada pedido debe ser el débito real, incluso si
// otra transacción de cartera cambia el saldo después de la lectura inicial.
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { POST as devolver } from '@/app/api/clientes/[id]/saldo-favor/devolver/route'
import { GET as cierreGet } from '@/app/api/cierre/route'
import { leerSaldoFavorCliente } from '@/lib/saldo-favor-cliente'
import { tituloMovimientoSaldoFavor } from '@/lib/saldo-favor-textos'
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
  // Cualquier bandera fijada con `vi.stubEnv` en un caso no debe filtrarse a los demás.
  afterEach(() => { vi.unstubAllEnvs() })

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

  // ---- #561 excedente con origen propio + Caja -------------------------------------------
  // Ayuda: la devolución (otra operación, bajo CARTERA) y la creación se cruzan a propósito.
  const cierreDeHoy = async () => {
    const req = { nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest
    const res = await cierreGet(req)
    expect(res.status).toBe(200)
    const body = await res.json()
    return (body.cierre ?? body) as {
      cobroVentasHoy: number; cobroCartera: number; cobroCarteraEfectivo: number; cobroEfectivoHoy: number
      desgloseCobros: { cuadra: boolean; efectivo: number; digital: number; total: number; abonos: { independientes: number; ajustes: number; efectivo: number } }
    }
  }

  it('excedente con EFECTIVO: débito real $2.000, Pago $800, una fila $700 con origen propio y Caja -$6.500', async () => {
    const cliente = await createTestCliente('561-excedente-efectivo')
    await testPrisma.cliente.update({ where: { id: cliente.id }, data: { saldoFavor: 10000 } })
    const antes = await cierreDeHoy()
    const repo = new PrismaClienteRepository()
    const leerOriginal = repo.getSaldoFavor.bind(repo)
    const debitoOriginal = repo.aplicarSaldoFavor.bind(repo)
    const lectura = señal()
    const continuar = señal()
    let primeraLectura = true
    vi.spyOn(repo, 'getSaldoFavor').mockImplementation(async (...args) => {
      const monto = await leerOriginal(...args)
      if (primeraLectura) {
        primeraLectura = false
        lectura.abrir()
        await continuar.espera
      }
      return monto
    })
    vi.spyOn(repo, 'aplicarSaldoFavor').mockImplementation(async (...args) => debitoOriginal(...args))

    const crear = casoDeUso(repo)
    const command = {
      ...input(cliente.id),
      // Venta de mostrador pagada al crear: nace ENTREGADO → estadoPago PAGADO.
      entregado: true,
      pagos: [{ metodo: 'EFECTIVO' as const, monto: 1500 }],
    }
    const primero = crear.execute(command)
    let resultados: PromiseSettledResult<Awaited<typeof primero>>[] = []
    try {
      await lectura.espera
      expect(await saldo(cliente.id)).toBe(10000)
      const res = await devolver(new NextRequest('http://localhost/api/clientes/' + cliente.id + '/saldo-favor/devolver', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ monto: 8000, metodo: 'EFECTIVO', motivo: 'Prueba sintética #561 excedente', offlineId: randomUUID() }),
      }), { params: Promise.resolve({ id: cliente.id }) })
      expect(res.status).toBe(201)
    } finally {
      continuar.abrir()
      resultados = await Promise.allSettled([primero])
    }
    for (const resultado of resultados) if (resultado.status === 'rejected') throw resultado.reason

    const pedido = await testPrisma.pedido.findFirstOrThrow({
      where: { offlineId: command.offlineId },
      select: { id: true, total: true, totalPagado: true, saldo: true, estadoPago: true, pagos: { select: { metodo: true, monto: true } } },
    })
    expect(Number(pedido.total)).toBe(precio)
    expect(Number(pedido.totalPagado)).toBe(precio)
    expect(Number(pedido.saldo)).toBe(0)
    expect(pedido.estadoPago).toBe('PAGADO')
    expect(pedido.pagos).toHaveLength(1)
    expect(pedido.pagos[0]).toMatchObject({ metodo: 'EFECTIVO' })
    expect(Number(pedido.pagos[0].monto)).toBe(800)

    // Factura y cartera (proyecciones), mismo totalPagado efectivo.
    const factura = await testPrisma.factura.findFirstOrThrow({ where: { pedidoId: pedido.id } })
    expect([Number(factura.total), Number(factura.montoPagado), Number(factura.saldo), factura.estado])
      .toEqual([precio, precio, 0, 'PAGADA'])
    const receivable = await testPrisma.receivableEntry.findMany({ where: { pedidoId: pedido.id } })
    expect(receivable).toHaveLength(1)
    expect(receivable[0]).toMatchObject({ tipo: 'PAGO', clienteId: cliente.id })
    expect([Number(receivable[0].monto), Number(receivable[0].totalPagadoResultante), Number(receivable[0].saldoResultante)])
      .toEqual([precio, precio, 0])

    const ingresos = await testPrisma.ingresoSaldoFavor.findMany({ where: { clienteId: cliente.id } })
    expect(ingresos).toHaveLength(1)
    expect(ingresos[0]).toMatchObject({ metodo: 'EFECTIVO', origen: 'Excedente de pago de pedido', offlineId: command.offlineId })
    expect(Number(ingresos[0].monto)).toBe(700)
    expect(await saldo(cliente.id)).toBe(700)

    // Historial #696: el movimiento dice su origen verdadero (no «Entregó de más al pagar fiados»).
    const lecturaCliente = await leerSaldoFavorCliente(testPrisma, cliente.id)
    expect(lecturaCliente?.movimientos).toHaveLength(1)
    expect(lecturaCliente?.movimientos[0]).toMatchObject({ tipo: 'ENTRADA_COBRO', origenTipo: 'Excedente de pago de pedido', metodo: 'EFECTIVO' })
    expect(tituloMovimientoSaldoFavor(lecturaCliente!.movimientos[0])).toBe('Excedente de pago de pedido')

    // Uso posterior del crédito: se consume y NO crea otro ingreso.
    const segundo = await crear.execute({ ...input(cliente.id), pagos: [] })
    expect(segundo.deduped).toBeFalsy()
    expect(await saldo(cliente.id)).toBe(0)
    expect(await testPrisma.ingresoSaldoFavor.count({ where: { clienteId: cliente.id } })).toBe(1)

    // Reintento con la misma clave: nada se duplica.
    const reintento = await crear.execute(command)
    expect(reintento.deduped).toBe(true)
    expect(await testPrisma.pedido.count({ where: { offlineId: command.offlineId } })).toBe(1)
    expect(await testPrisma.ingresoSaldoFavor.count({ where: { clienteId: cliente.id } })).toBe(1)

    // Caja: +800 Pago, +700 ingreso EFECTIVO (una vez), -8000 devolución => -6500 de efectivo.
    const despues = await cierreDeHoy()
    expect(despues.cobroVentasHoy - antes.cobroVentasHoy).toBe(800)
    expect(despues.cobroCartera - antes.cobroCartera).toBe(700 - 8000)
    expect(despues.cobroCarteraEfectivo - antes.cobroCarteraEfectivo).toBe(700 - 8000)
    expect(despues.cobroEfectivoHoy - antes.cobroEfectivoHoy).toBe(800 + 700 - 8000)
    expect(despues.desgloseCobros.cuadra).toBe(true)
    expect(despues.desgloseCobros.abonos.independientes - antes.desgloseCobros.abonos.independientes).toBe(700)
    expect(despues.desgloseCobros.abonos.ajustes - antes.desgloseCobros.abonos.ajustes).toBe(8000)
  }, 30_000)

  it('excedente con dos medios con remanente real (EFECTIVO $3.000 + NEQUI $1.000 sobre $2.800): una fila por medio', async () => {
    const cliente = await createTestCliente('561-excedente-dos-medios')
    const antes = await cierreDeHoy()
    const crear = casoDeUso(new PrismaClienteRepository())
    const command = {
      ...input(cliente.id),
      entregado: true,
      pagos: [
        { metodo: 'EFECTIVO' as const, monto: 3000 },
        { metodo: 'NEQUI' as const, monto: 1000 },
      ],
    }
    await crear.execute(command)
    const pedido = await testPrisma.pedido.findFirstOrThrow({
      where: { offlineId: command.offlineId },
      select: { totalPagado: true, estadoPago: true, pagos: { select: { metodo: true, monto: true }, orderBy: { id: 'asc' } } },
    })
    expect(Number(pedido.totalPagado)).toBe(precio)
    expect(pedido.estadoPago).toBe('PAGADO')
    // El pedido aplica todo EFECTIVO ($2.800) y nada de NEQUI; el resto es excedente por medio.
    expect(pedido.pagos.map((p) => [p.metodo, Number(p.monto)])).toEqual([['EFECTIVO', 2800]])
    const ingresos = await testPrisma.ingresoSaldoFavor.findMany({ where: { clienteId: cliente.id }, orderBy: { metodo: 'asc' } })
    expect(ingresos.map((i) => [i.metodo, Number(i.monto), i.origen]))
      .toEqual([['EFECTIVO', 200, 'Excedente de pago de pedido'], ['NEQUI', 1000, 'Excedente de pago de pedido']])
    expect(await saldo(cliente.id)).toBe(1200)
    const despues = await cierreDeHoy()
    // +$2.800 Pago (EFECTIVO) + $200 ingreso EFECTIVO + $1.000 ingreso NEQUI.
    expect(despues.cobroVentasHoy - antes.cobroVentasHoy).toBe(2800)
    expect(despues.cobroCartera - antes.cobroCartera).toBe(1200)
    expect(despues.cobroCarteraEfectivo - antes.cobroCarteraEfectivo).toBe(200)
    expect(despues.cobroEfectivoHoy - antes.cobroEfectivoHoy).toBe(3000)
    expect(despues.desgloseCobros.cuadra).toBe(true)
  }, 30_000)

  it('devolución total con pago en efectivo: débito $0, Pago $1.500, 0 ingresos y Caja −$8.500 de efectivo', async () => {
    const cliente = await createTestCliente('561-dev-total-pago')
    await testPrisma.cliente.update({ where: { id: cliente.id }, data: { saldoFavor: 10000 } })
    const antes = await cierreDeHoy()
    const repo = new PrismaClienteRepository()
    const leerOriginal = repo.getSaldoFavor.bind(repo)
    const debitoOriginal = repo.aplicarSaldoFavor.bind(repo)
    const lectura = señal()
    const continuar = señal()
    let primeraLectura = true
    const débitos: number[] = []
    vi.spyOn(repo, 'getSaldoFavor').mockImplementation(async (...args) => {
      const monto = await leerOriginal(...args)
      if (primeraLectura) {
        primeraLectura = false
        lectura.abrir()
        await continuar.espera
      }
      return monto
    })
    vi.spyOn(repo, 'aplicarSaldoFavor').mockImplementation(async (...args) => {
      const monto = await debitoOriginal(...args)
      débitos.push(monto)
      return monto
    })

    const crear = casoDeUso(repo)
    const command = {
      ...input(cliente.id),
      entregado: true,
      pagos: [{ metodo: 'EFECTIVO' as const, monto: 1500 }],
    }
    const primero = crear.execute(command)
    let resultados: PromiseSettledResult<Awaited<typeof primero>>[] = []
    try {
      await lectura.espera
      expect(await saldo(cliente.id)).toBe(10000)
      const res = await devolver(new NextRequest('http://localhost/api/clientes/' + cliente.id + '/saldo-favor/devolver', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ monto: 10000, metodo: 'EFECTIVO', motivo: 'Prueba sintética #561 devolución total', offlineId: randomUUID() }),
      }), { params: Promise.resolve({ id: cliente.id }) })
      expect(res.status).toBe(201)
    } finally {
      continuar.abrir()
      resultados = await Promise.allSettled([primero])
    }
    for (const resultado of resultados) if (resultado.status === 'rejected') throw resultado.reason

    expect(débitos).toEqual([0])
    expect(await saldo(cliente.id)).toBe(0)
    const pedido = await testPrisma.pedido.findFirstOrThrow({
      where: { offlineId: command.offlineId },
      select: { id: true, total: true, totalPagado: true, saldo: true, estadoPago: true, pagos: { select: { metodo: true, monto: true } } },
    })
    expect(Number(pedido.total)).toBe(precio)
    expect(Number(pedido.totalPagado)).toBe(1500)
    expect(Number(pedido.saldo)).toBe(precio - 1500)
    expect(pedido.estadoPago).toBe('PARCIAL')
    expect(pedido.pagos).toHaveLength(1)
    expect(pedido.pagos[0]).toMatchObject({ metodo: 'EFECTIVO' })
    expect(Number(pedido.pagos[0].monto)).toBe(1500)
    expect(await testPrisma.ingresoSaldoFavor.count({ where: { clienteId: cliente.id } })).toBe(0)
    const factura = await testPrisma.factura.findFirstOrThrow({ where: { pedidoId: pedido.id } })
    expect([Number(factura.total), Number(factura.montoPagado), Number(factura.saldo), factura.estado])
      .toEqual([precio, 1500, precio - 1500, 'PARCIAL'])
    const receivable = await testPrisma.receivableEntry.findMany({ where: { pedidoId: pedido.id } })
    expect(receivable).toHaveLength(1)
    expect([Number(receivable[0].monto), Number(receivable[0].totalPagadoResultante), Number(receivable[0].saldoResultante)])
      .toEqual([1500, 1500, precio - 1500])
    const despues = await cierreDeHoy()
    expect(despues.cobroVentasHoy - antes.cobroVentasHoy).toBe(1500)
    expect(despues.cobroCartera - antes.cobroCartera).toBe(-10000)
    expect(despues.cobroEfectivoHoy - antes.cobroEfectivoHoy).toBe(1500 - 10000)
    expect(despues.desgloseCobros.cuadra).toBe(true)
  }, 30_000)

  it('consumidor final: el excedente es cambio; 0 ingresos y 0 incremento de saldo a favor', async () => {
    const antesSaldo = await testPrisma.cliente.findUniqueOrThrow({ where: { id: 'CONSUMIDOR_FINAL' }, select: { saldoFavor: true } })
    const antesIngresos = await testPrisma.ingresoSaldoFavor.count({ where: { clienteId: 'CONSUMIDOR_FINAL' } })
    const crear = casoDeUso(new PrismaClienteRepository())
    const offlineId = randomUUID()
    await crear.execute({
      clienteId: 'CONSUMIDOR_FINAL',
      canal: 'PUNTO',
      items: [{ producto: 'PACA_AGUA', cantidad: 1 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 3500 }],
      entregado: true,
      offlineId,
      createdById: adminId,
      createdByRole: 'ADMIN',
    })
    const pedido = await testPrisma.pedido.findFirstOrThrow({
      where: { offlineId },
      select: { total: true, totalPagado: true, saldo: true, estadoPago: true, pagos: { select: { metodo: true, monto: true } } },
    })
    expect(Number(pedido.totalPagado)).toBe(precio)
    expect(Number(pedido.saldo)).toBe(0)
    expect(pedido.estadoPago).toBe('PAGADO')
    expect(pedido.pagos.map((p) => [p.metodo, Number(p.monto)])).toEqual([['EFECTIVO', 2800]])
    expect(await testPrisma.ingresoSaldoFavor.count({ where: { clienteId: 'CONSUMIDOR_FINAL' } })).toBe(antesIngresos)
    const despuesSaldo = await testPrisma.cliente.findUniqueOrThrow({ where: { id: 'CONSUMIDOR_FINAL' }, select: { saldoFavor: true } })
    expect(Number(despuesSaldo.saldoFavor)).toBe(Number(antesSaldo.saldoFavor))
  }, 30_000)

  it('FIFO on con fiado previo: el remanente $200 sale por fondos[].restante con origen próprio; pagos al fiado son Pago', async () => {
    // Camino FIFO de creación explícitamente activo (default del producto), aislado del entorno del runner.
    vi.stubEnv('COBRO_CREACION_FIFO', 'true')
    expect(process.env.COBRO_CREACION_FIFO).toBe('true')
    const cliente = await createTestCliente('561-fifo-on')
    await testPrisma.cliente.update({ where: { id: cliente.id }, data: { saldoFavor: 10000 } })
    // Fiado previo de $1.000, entregado y exigible.
    const previo = await testPrisma.pedido.create({
      data: {
        clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', estadoEntrega: 'ENTREGADO', estado: 'ENTREGADO',
        estadoPago: 'PENDIENTE', total: 1000, totalPagado: 0, saldo: 1000,
        cPacaAguaPed: 1, cPacaAguaEnt: 1, precioPacaAgua: 1000,
        items: { create: [{ producto: 'PACA_AGUA', cantPedido: 1, cantEntrega: 1, precio: 1000, subtotal: 1000 }] },
      },
    })
    const repo = new PrismaClienteRepository()
    const leerOriginal = repo.getSaldoFavor.bind(repo)
    const debitoOriginal = repo.aplicarSaldoFavor.bind(repo)
    const lectura = señal()
    const continuar = señal()
    let primeraLectura = true
    const débitos: number[] = []
    vi.spyOn(repo, 'getSaldoFavor').mockImplementation(async (...args) => {
      const monto = await leerOriginal(...args)
      if (primeraLectura) {
        primeraLectura = false
        lectura.abrir()
        await continuar.espera
      }
      return monto
    })
    vi.spyOn(repo, 'aplicarSaldoFavor').mockImplementation(async (...args) => {
      const monto = await debitoOriginal(...args)
      débitos.push(monto)
      return monto
    })
    const crear = casoDeUso(repo)
    const command = {
      ...input(cliente.id),
      entregado: true,
      pagos: [{ metodo: 'EFECTIVO' as const, monto: 2000 }],
    }
    const primero = crear.execute(command)
    let resultados: PromiseSettledResult<Awaited<typeof primero>>[] = []
    try {
      await lectura.espera
      expect(await saldo(cliente.id)).toBe(10000)
      const res = await devolver(new NextRequest('http://localhost/api/clientes/' + cliente.id + '/saldo-favor/devolver', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ monto: 8000, metodo: 'EFECTIVO', motivo: 'Prueba sintética #561 FIFO', offlineId: randomUUID() }),
      }), { params: Promise.resolve({ id: cliente.id }) })
      expect(res.status).toBe(201)
    } finally {
      continuar.abrir()
      resultados = await Promise.allSettled([primero])
    }
    for (const resultado of resultados) if (resultado.status === 'rejected') throw resultado.reason

    expect(débitos).toEqual([2000])
    const previoDb = await testPrisma.pedido.findUniqueOrThrow({ where: { id: previo.id }, select: { totalPagado: true, saldo: true, estadoPago: true } })
    expect([Number(previoDb.totalPagado), Number(previoDb.saldo), previoDb.estadoPago]).toEqual([1000, 0, 'PAGADO'])
    const pagosPrevio = await testPrisma.pago.findMany({ where: { pedidoId: previo.id } })
    expect(pagosPrevio.map((p) => [p.metodo, Number(p.monto)])).toEqual([['EFECTIVO', 1000]])

    const pedido = await testPrisma.pedido.findFirstOrThrow({
      where: { offlineId: command.offlineId },
      select: { id: true, total: true, totalPagado: true, saldo: true, estadoPago: true, pagos: { select: { metodo: true, monto: true } } },
    })
    expect(Number(pedido.totalPagado)).toBe(precio)
    expect(Number(pedido.saldo)).toBe(0)
    expect(pedido.estadoPago).toBe('PAGADO')
    expect(pedido.pagos.map((p) => [p.metodo, Number(p.monto)])).toEqual([['EFECTIVO', 800]])

    const ingresos = await testPrisma.ingresoSaldoFavor.findMany({ where: { clienteId: cliente.id } })
    expect(ingresos).toHaveLength(1)
    expect(ingresos[0]).toMatchObject({ metodo: 'EFECTIVO', origen: 'Excedente de pago de pedido', offlineId: command.offlineId })
    expect(Number(ingresos[0].monto)).toBe(200)
    expect(await saldo(cliente.id)).toBe(200)
  }, 30_000)
})
