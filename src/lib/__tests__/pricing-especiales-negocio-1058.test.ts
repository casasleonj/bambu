// @tests #1058 — los precios especiales de un negocio solo aplican a su dueño.
import { describe, it, expect } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import { cargarPreciosEspeciales, resolverPreciosPedido } from '@/lib/pricing'

interface NegocioFila { clienteId: string; preciosEspeciales: string | null }
interface ClienteFila { preciosEspeciales: string | null }

function dbFalsa(negocios: Record<string, NegocioFila>, clientes: Record<string, ClienteFila>): PrismaClient {
  const db = {
    negocio: { findUnique: async ({ where }: { where: { id: string } }) => negocios[where.id] ?? null },
    cliente: { findUnique: async ({ where }: { where: { id: string } }) => clientes[where.id] ?? null },
    precioVolumen: { findMany: async () => [] },
    producto: {
      findMany: async () => [{ codigo: 'PACA_AGUA', aplicaDomicilio: false, sobreCostoDomicilio: 0, precioBase: 2800 }],
    },
  }
  return db as unknown as PrismaClient
}

const NEGOCIOS = {
  n1: { clienteId: 'A', preciosEspeciales: JSON.stringify({ PACA_AGUA: 1000 }) },
  n2: { clienteId: 'B', preciosEspeciales: JSON.stringify({ PACA_AGUA: 900 }) },
}
const CLIENTES = {
  A: { preciosEspeciales: JSON.stringify({ PACA_AGUA: 2200 }) },
  B: { preciosEspeciales: null },
}

describe('#1058 · especiales de negocio solo para su dueño', () => {
  it('el negocio del cliente manda sobre el especial del cliente', async () => {
    expect(await cargarPreciosEspeciales(dbFalsa(NEGOCIOS, CLIENTES), 'A', 'n1')).toEqual({ PACA_AGUA: 1000 })
  })

  it('un negocio ajeno se ignora y rige el especial del cliente', async () => {
    expect(await cargarPreciosEspeciales(dbFalsa(NEGOCIOS, CLIENTES), 'A', 'n2')).toEqual({ PACA_AGUA: 2200 })
  })

  it('un negocio ajeno y un cliente sin especiales no devuelve nada', async () => {
    expect(await cargarPreciosEspeciales(dbFalsa(NEGOCIOS, CLIENTES), 'B', 'n1')).toBeNull()
  })

  it('negocio inexistente cae al cliente', async () => {
    expect(await cargarPreciosEspeciales(dbFalsa(NEGOCIOS, CLIENTES), 'A', 'nX')).toEqual({ PACA_AGUA: 2200 })
  })

  it('JSON inválido en el negocio cae al cliente; en ambos, sin especiales', async () => {
    const negocios = { n1: { clienteId: 'A', preciosEspeciales: '{roto' } }
    expect(await cargarPreciosEspeciales(dbFalsa(negocios, CLIENTES), 'A', 'n1')).toEqual({ PACA_AGUA: 2200 })
    expect(await cargarPreciosEspeciales(dbFalsa(negocios, { A: { preciosEspeciales: '{roto' } }), 'A', 'n1')).toBeNull()
  })

  it('sin negocio usa el cliente', async () => {
    expect(await cargarPreciosEspeciales(dbFalsa(NEGOCIOS, CLIENTES), 'A', null)).toEqual({ PACA_AGUA: 2200 })
  })

  it('resolverPreciosPedido: una venta con negocio ajeno NO cobra el especial de ese negocio', async () => {
    const r = await resolverPreciosPedido([{ codigo: 'PACA_AGUA', cantidad: 2 }], 'PUNTO', 'B', 'n1', dbFalsa(NEGOCIOS, CLIENTES))
    expect(r[0]).toMatchObject({ precio: 2800, origen: 'base' })
  })

  it('resolverPreciosPedido: el dueño sí cobra el especial de su negocio', async () => {
    const r = await resolverPreciosPedido([{ codigo: 'PACA_AGUA', cantidad: 2 }], 'PUNTO', 'A', 'n1', dbFalsa(NEGOCIOS, CLIENTES))
    expect(r[0]).toMatchObject({ precio: 1000, origen: 'cliente' })
  })
})
