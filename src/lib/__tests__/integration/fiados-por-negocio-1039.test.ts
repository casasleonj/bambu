// @tests #1039 — decisión del PO (26-nov-2026): cada negocio, y los pedidos sin negocio de una persona, responden por
// su propia deuda aunque el titular sea el mismo. El cobro al fiado más antiguo (Fiados, entrega en oficina #1203,
// hoja del repartidor y cierre de embarque #1224) solo reparte dentro del grupo del pedido o del grupo elegido.
// Postgres real, handler REAL de `pagar-fiado`. Datos 100% sintéticos.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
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

import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { GET as consultarCobro, POST as pagarFiado } from '@/app/api/pedidos/pagar-fiado/route'
import { crearPedidoUseCase } from '@/modules/pedidos'
import { prepararCobroEntrega, prepararCobroFiado } from '@/lib/fiados-cobro-server'
import { leerDeudasRuta } from '@/lib/cobro-ruta-deudas'

let adminId: string
let contador = 0
const unico = () => `fn-${randomUUID()}`
const FLAG = 'COBRO_FIADO_POR_NEGOCIO'

/** Juan Pérez: dueño de una tienda y además cliente directo (pedidos sin negocio). */
async function titularConTienda() {
  contador += 1
  const cliente = await testPrisma.cliente.create({
    data: { nombre: `Titular Grupos ${contador}`, telefono: `34000${String(contador).padStart(5, '0')}`, direccion: 'Calle 2',
      barrio: 'Centro', limitePedidosFiados: 20, activo: true },
  })
  const tienda = await testPrisma.negocio.create({ data: { clienteId: cliente.id, nombre: `Tienda Grupos ${contador}` } })
  return { clienteId: cliente.id, tiendaId: tienda.id }
}

/** Pedido de 10 pacas, debido por completo, con estado, antigüedad y grupo (negocio o null). */
async function pedidoDebido(clienteId: string, negocioId: string | null, diasAtras: number,
  estado: 'ENTREGADO' | 'PENDIENTE' = 'ENTREGADO', extra: { entregadoHoy?: boolean } = {}) {
  const { pedido } = await crearPedidoUseCase.execute({
    clienteId, canal: 'DOMICILIO', origen: 'PEDIDO',
    items: [{ producto: 'PACA_AGUA', cantidad: 10 }], pagos: [], createdById: adminId, createdByRole: 'ADMIN', offlineId: unico(),
  })
  const actualizado = await testPrisma.pedido.update({
    where: { id: pedido.id },
    data: { estadoEntrega: estado, estado, negocioId, fecha: new Date(Date.now() - diasAtras * 86_400_000),
      ...(extra.entregadoHoy ? { entregadoAt: new Date() } : {}) },
    select: { id: true, numero: true, fecha: true, total: true, clienteId: true, negocioId: true },
  })
  return { ...actualizado, total: Number(actualizado.total) }
}

function postCobro(body: Record<string, unknown>) {
  return pagarFiado(new NextRequest('http://localhost/api/pedidos/pagar-fiado', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ metodo: 'EFECTIVO', offlineId: unico(), ...body }),
  }))
}

const saldoDe = async (id: string) => Number((await testPrisma.pedido.findUniqueOrThrow({ where: { id } })).saldo)

describe('#1039 — el cobro al fiado más antiguo reparte dentro del grupo de deuda (Postgres real)', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
  })
  afterAll(async () => { await disconnect() })
  beforeEach(() => {
    mockAuth.mockResolvedValue({ user: { id: adminId, role: 'ADMIN' }, expires: '2099-01-01T00:00:00.000Z' })
  })
  afterEach(() => { vi.unstubAllEnvs() })

  it('Fiados: el pago de la tienda solo paga fiados de la tienda, aunque la casa deba algo más viejo', async () => {
    const { clienteId, tiendaId } = await titularConTienda()
    const casa = await pedidoDebido(clienteId, null, 10)
    const tiendaVieja = await pedidoDebido(clienteId, tiendaId, 8)
    const tiendaNueva = await pedidoDebido(clienteId, tiendaId, 3)

    const res = await postCobro({ clienteId, negocioId: tiendaId, monto: tiendaVieja.total + 1000 })
    expect(res.status).toBe(200)

    expect(await saldoDe(casa.id)).toBe(casa.total) // otro grupo: intacto
    expect(await saldoDe(tiendaVieja.id)).toBe(0)
    expect(await saldoDe(tiendaNueva.id)).toBe(tiendaNueva.total - 1000)
  })

  it('Fiados: el pago sin negocio solo paga pedidos sin negocio y el sobrante queda a favor del titular', async () => {
    const { clienteId, tiendaId } = await titularConTienda()
    const tienda = await pedidoDebido(clienteId, tiendaId, 9)
    const casa = await pedidoDebido(clienteId, null, 4)

    const res = await postCobro({ clienteId, negocioId: null, monto: casa.total + 2500 })
    expect(res.status).toBe(200)
    const body = await res.json() as { saldoFavorAcreditado: number }

    expect(await saldoDe(casa.id)).toBe(0)
    expect(await saldoDe(tienda.id)).toBe(tienda.total)
    expect(body.saldoFavorAcreditado).toBe(2500)
    expect(Number((await testPrisma.cliente.findUniqueOrThrow({ where: { id: clienteId } })).saldoFavor)).toBe(2500)
  })

  it('un cobro guardado sin grupo (cola sin conexión anterior al cambio) sigue repartiendo por titular', async () => {
    const { clienteId, tiendaId } = await titularConTienda()
    const casa = await pedidoDebido(clienteId, null, 10)
    const tienda = await pedidoDebido(clienteId, tiendaId, 5)

    const res = await postCobro({ clienteId, monto: casa.total + 1000 })
    expect(res.status).toBe(200)

    expect(await saldoDe(casa.id)).toBe(0)
    expect(await saldoDe(tienda.id)).toBe(tienda.total - 1000)
  })

  it('rechaza un negocio que no es del cliente', async () => {
    const a = await titularConTienda()
    const b = await titularConTienda()
    await pedidoDebido(a.clienteId, a.tiendaId, 5)
    const res = await postCobro({ clienteId: a.clienteId, negocioId: b.tiendaId, monto: 1000 })
    expect(res.status).toBe(400)
    expect(await testPrisma.pago.count({ where: { pedido: { clienteId: a.clienteId } } })).toBe(0)
  })

  it('la revisión del grupo informa la deuda de los otros grupos y su versión no cambia si otro grupo paga', async () => {
    const { clienteId, tiendaId } = await titularConTienda()
    const casa = await pedidoDebido(clienteId, null, 10)
    const tienda = await pedidoDebido(clienteId, tiendaId, 5)

    const consultar = async () => {
      const res = await consultarCobro(new NextRequest(`http://localhost/api/pedidos/pagar-fiado?clienteId=${clienteId}&negocioId=${tiendaId}`))
      expect(res.status).toBe(200)
      return (await res.json()).preparacion as { version: string; pedidos: Array<{ id: string }>; deudaOtrosGrupos?: number; deudaTotal: number }
    }
    const antes = await consultar()
    expect(antes.pedidos.map(p => p.id)).toEqual([tienda.id])
    expect(antes.deudaTotal).toBe(tienda.total)
    expect(antes.deudaOtrosGrupos).toBe(casa.total)

    expect((await postCobro({ clienteId, negocioId: null, monto: 1000 })).status).toBe(200)
    const despues = await consultar()
    expect(despues.version).toBe(antes.version)
    expect(despues.deudaOtrosGrupos).toBe(casa.total - 1000)

    // Con la versión revisada, el cobro de la tienda entra aunque la casa haya pagado en medio.
    const res = await pagarFiado(new NextRequest('http://localhost/api/pedidos/pagar-fiado', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clienteId, negocioId: tiendaId, pagos: [{ metodo: 'EFECTIVO', monto: 1000 }], offlineId: unico(), versionDeuda: antes.version }),
    }))
    expect(res.status).toBe(200)
  })

  it('la consulta acepta el grupo sin negocio por parámetro', async () => {
    const { clienteId, tiendaId } = await titularConTienda()
    await pedidoDebido(clienteId, tiendaId, 7)
    const casa = await pedidoDebido(clienteId, null, 2)
    const res = await consultarCobro(new NextRequest(`http://localhost/api/pedidos/pagar-fiado?clienteId=${clienteId}&negocioId=sin-negocio`))
    expect(res.status).toBe(200)
    const { preparacion } = await res.json() as { preparacion: { pedidos: Array<{ id: string }> } }
    expect(preparacion.pedidos.map(p => p.id)).toEqual([casa.id])
  })

  it('entrega en oficina (#1203): solo las deudas del negocio del pedido van antes', async () => {
    const { clienteId, tiendaId } = await titularConTienda()
    const casa = await pedidoDebido(clienteId, null, 10)
    const tiendaVieja = await pedidoDebido(clienteId, tiendaId, 8)
    const tiendaHoy = await pedidoDebido(clienteId, tiendaId, 0, 'PENDIENTE')

    const prep = await prepararCobroEntrega(clienteId, tiendaHoy.id, testPrisma)
    expect(prep?.activo).toBe(true)
    expect(prep?.anteriores.map(p => p.id)).toEqual([tiendaVieja.id])
    expect(prep?.posteriores.map(p => p.id) ?? []).not.toContain(casa.id)
  })

  it('hoja del repartidor y cierre (#1224): un pedido sin negocio solo ve deudas sin negocio', async () => {
    const { clienteId, tiendaId } = await titularConTienda()
    await pedidoDebido(clienteId, tiendaId, 12)
    const casaVieja = await pedidoDebido(clienteId, null, 6)
    const casaHoy = await pedidoDebido(clienteId, null, 0, 'PENDIENTE')
    const tiendaHoy = await pedidoDebido(clienteId, tiendaId, 0, 'PENDIENTE')

    const deudas = await leerDeudasRuta([casaHoy, tiendaHoy], testPrisma)
    expect(deudas[casaHoy.id]?.anteriores.map(p => p.id)).toEqual([casaVieja.id])
    expect(deudas[tiendaHoy.id]?.anteriores.map(p => p.numero)).not.toContain(casaVieja.numero)
    expect(deudas[tiendaHoy.id]?.anteriores).toHaveLength(1)
  })

  it('cobro de un pedido del día (#597): la deuda de otro grupo no lo manda a Fiados', async () => {
    const { clienteId, tiendaId } = await titularConTienda()
    await pedidoDebido(clienteId, null, 10)
    const tiendaHoy = await pedidoDebido(clienteId, tiendaId, 0, 'ENTREGADO', { entregadoHoy: true })

    const prep = await prepararCobroFiado(clienteId, testPrisma, tiendaHoy.id)
    expect(prep?.deudaAnterior?.cantidad).toBe(0)
  })

  it(`con ${FLAG}=false todo vuelve a repartir por titular`, async () => {
    vi.stubEnv(FLAG, 'false')
    const { clienteId, tiendaId } = await titularConTienda()
    const casa = await pedidoDebido(clienteId, null, 10)
    const tiendaHoy = await pedidoDebido(clienteId, tiendaId, 0, 'PENDIENTE')

    const prep = await prepararCobroEntrega(clienteId, tiendaHoy.id, testPrisma)
    expect(prep?.anteriores.map(p => p.id)).toEqual([casa.id])

    const res = await postCobro({ clienteId, negocioId: tiendaId, monto: 1000 })
    expect(res.status).toBe(200)
    expect(await saldoDe(casa.id)).toBe(casa.total - 1000)
  })
})
