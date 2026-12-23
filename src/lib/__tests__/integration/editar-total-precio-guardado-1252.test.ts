// @tests #1252 contra Postgres real: al EDITAR, la vista previa del servidor (la que usa la versión 2)
// proyecta, línea por línea, el mismo precio, subtotal, origen y total que después guarda el PUT,
// también cuando el precio del producto cambió después de crear el pedido.
// En main la vista previa repreciaba todas las líneas con el precio de hoy (fallaba en estos casos).

import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: vi.fn(),
}))

import { testPrisma, resetAndSeed, disconnect, getAdminUser, createTestCliente } from './setup'
import { PreviewPedidoUseCase } from '@/modules/pedidos/application/use-cases/PreviewPedidoUseCase'
import { GetFiadoStatusUseCase } from '@/modules/pedidos/application/use-cases/GetFiadoStatusUseCase'
import { CrearPedidoUseCase } from '@/modules/pedidos/application/use-cases/CrearPedidoUseCase'
import { ActualizarPedidoUseCase } from '@/modules/pedidos/application/use-cases/ActualizarPedidoUseCase'
import { PrismaPedidoRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaPedidoRepository'
import { PrismaFacturaRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaFacturaRepository'
import { PrismaPagoRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaPagoRepository'
import { PrismaClienteRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaClienteRepository'
import { PrismaPricingAdapter } from '@/modules/pedidos/infrastructure/repositories/PrismaPricingAdapter'
import { PrismaTransactionManager } from '@/modules/pedidos/infrastructure/transactions/PrismaTransactionManager'
import { getPrecioMinimos } from '@/lib/pricing'
import { resolverCoordsDeLink } from '@/lib/geo/resolver-coords-de-link'
import type { ProductCode } from '@/shared/domain'

function preview() {
  const pedidoRepo = new PrismaPedidoRepository()
  const clienteRepo = new PrismaClienteRepository()
  return new PreviewPedidoUseCase({
    pricingPort: new PrismaPricingAdapter(), clienteRepo, pedidoRepo,
    getFiadoStatusUseCase: new GetFiadoStatusUseCase(pedidoRepo, clienteRepo),
    getPrecioMinimos, resolverCoordsDeLink,
  })
}
function crear() {
  const pedidoRepo = new PrismaPedidoRepository()
  const clienteRepo = new PrismaClienteRepository()
  return new CrearPedidoUseCase(pedidoRepo, new PrismaFacturaRepository(), new PrismaPagoRepository(), clienteRepo,
    new PrismaPricingAdapter(), new PrismaTransactionManager(), resolverCoordsDeLink, new GetFiadoStatusUseCase(pedidoRepo, clienteRepo))
}
function actualizar() {
  return new ActualizarPedidoUseCase(new PrismaPedidoRepository(), new PrismaFacturaRepository(), new PrismaClienteRepository(),
    new PrismaPricingAdapter(), new PrismaTransactionManager(), resolverCoordsDeLink)
}

type Linea = { producto: ProductCode; cantidad: number; precioManual?: number }

async function tramo(codigo: string, cantMin: number) {
  return testPrisma.precioVolumen.findFirstOrThrow({ where: { producto: { codigo }, cantMin } })
}

let adminId: string
let clienteId: string

beforeEach(async () => {
  await resetAndSeed()
  adminId = (await getAdminUser()).id
  clienteId = (await createTestCliente(`Edicion1252-${Date.now()}`)).id
})
afterAll(async () => { await disconnect() })

/** Crea el pedido, aplica el cambio de precio, y compara la vista previa de la edición con lo que guarda el PUT. */
async function previewIgualAGuardado(original: Linea[], cambioDePrecio: () => Promise<void>, edicion: Linea[]) {
  const { pedido } = await crear().execute({
    clienteId, canal: 'PUNTO', origen: 'PEDIDO', items: original, pagos: [],
    createdById: adminId, createdByRole: 'ADMIN', offlineId: `e1252-${Date.now()}-${Math.random()}`,
  })
  await cambioDePrecio()

  const pv = await preview().execute({ clienteId, canal: 'PUNTO', pedidoId: pedido.id, items: edicion, actorId: adminId })
  await actualizar().execute({ pedidoId: pedido.id, items: edicion, usuarioId: adminId, usuarioRol: 'ADMIN' })
  const guardado = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { items: true } })

  const porProducto = Object.fromEntries(pv.calculation.items.map((i) => [i.producto, i]))
  expect(pv.calculation.items).toHaveLength(guardado.items.length)
  for (const it of guardado.items) {
    const linea = porProducto[it.producto]
    expect(linea, `la vista previa no trae ${it.producto}`).toBeDefined()
    expect({ producto: it.producto, precio: linea.precioUnitario, subtotal: linea.subtotal, origen: linea.precioOrigen })
      .toEqual({ producto: it.producto, precio: Number(it.precio), subtotal: Number(it.subtotal), origen: it.precioOrigen })
  }
  expect(pv.calculation.total).toBe(Number(guardado.total))
  expect(pv.calculation.saldoProyectado).toBe(Number(guardado.saldo))
  return { pv, guardado }
}

const ORIGINAL: Linea[] = [
  { producto: 'BOTELLON', cantidad: 1 },
  { producto: 'BOLSA_HIELO', cantidad: 1 },
  { producto: 'PACA_AGUA', cantidad: 5 },
]
const MAS_AGUA: Linea[] = [...ORIGINAL, { producto: 'BOLSA_AGUA', cantidad: 1 }]

describe('#1252 · vista previa de la edición == lo que guarda el PUT', () => {
  it('precio que SUBE después de crear: la línea vieja se proyecta a su precio guardado', async () => {
    const { guardado } = await previewIgualAGuardado(ORIGINAL, async () => {
      await testPrisma.precioVolumen.update({ where: { id: (await tramo('BOLSA_HIELO', 1)).id }, data: { precio: 600 } })
    }, MAS_AGUA)
    expect(Number(guardado.items.find((i) => i.producto === 'BOLSA_HIELO')!.precio)).toBe(500)
  })

  it('precio que BAJA', async () => {
    await previewIgualAGuardado(ORIGINAL, async () => {
      await testPrisma.precioVolumen.update({ where: { id: (await tramo('BOLSA_HIELO', 1)).id }, data: { precio: 400 } })
    }, MAS_AGUA)
  })

  it('producto que se queda SIN precio (#1245): la línea vieja conserva su precio, no $0', async () => {
    await previewIgualAGuardado(ORIGINAL, async () => {
      await testPrisma.precioVolumen.updateMany({ where: { producto: { codigo: 'BOLSA_HIELO' } }, data: { activo: false } })
      await testPrisma.producto.update({ where: { codigo: 'BOLSA_HIELO' }, data: { precioBase: 0 } })
    }, MAS_AGUA)
  })

  it('TRAMO desactivado (paca 5–9)', async () => {
    await previewIgualAGuardado(ORIGINAL, async () => {
      await testPrisma.precioVolumen.update({ where: { id: (await tramo('PACA_AGUA', 5)).id }, data: { activo: false } })
    }, MAS_AGUA)
  })

  it('precio ESPECIAL del cliente cambiado', async () => {
    await testPrisma.cliente.update({ where: { id: clienteId }, data: { preciosEspeciales: JSON.stringify({ PUNTO: { BOTELLON: 6000 } }) } })
    const { guardado } = await previewIgualAGuardado(ORIGINAL, async () => {
      await testPrisma.cliente.update({ where: { id: clienteId }, data: { preciosEspeciales: JSON.stringify({ PUNTO: { BOTELLON: 5500 } }) } })
    }, MAS_AGUA)
    const botellon = guardado.items.find((i) => i.producto === 'BOTELLON')!
    expect([Number(botellon.precio), botellon.precioOrigen]).toEqual([6000, 'cliente'])
  })

  it('precio A MANO repetido: se conserva aunque la tabla cambie', async () => {
    const conManual: Linea[] = [{ producto: 'BOLSA_HIELO', cantidad: 2, precioManual: 450 }, { producto: 'BOTELLON', cantidad: 1 }]
    await previewIgualAGuardado(conManual, async () => {
      await testPrisma.precioVolumen.update({ where: { id: (await tramo('BOLSA_HIELO', 1)).id }, data: { precio: 600 } })
    }, [...conManual, { producto: 'BOLSA_AGUA', cantidad: 1 }])
  })

  it('control: CAMBIAR la cantidad de la línea vieja la cobra al precio de hoy (en ambos)', async () => {
    const { guardado } = await previewIgualAGuardado(ORIGINAL, async () => {
      await testPrisma.precioVolumen.update({ where: { id: (await tramo('BOLSA_HIELO', 1)).id }, data: { precio: 600 } })
    }, [{ producto: 'BOTELLON', cantidad: 1 }, { producto: 'BOLSA_HIELO', cantidad: 2 }, { producto: 'PACA_AGUA', cantidad: 5 }])
    expect(Number(guardado.items.find((i) => i.producto === 'BOLSA_HIELO')!.precio)).toBe(600)
  })

  it('control: reenviar lo mismo (solo nota) no reprecia nada', async () => {
    await previewIgualAGuardado(ORIGINAL, async () => {
      await testPrisma.precioVolumen.update({ where: { id: (await tramo('BOLSA_HIELO', 1)).id }, data: { precio: 600 } })
    }, ORIGINAL)
  })
})
