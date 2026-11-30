// @tests #1058 #1060 — F1: un solo algoritmo de precio.
// Caracterización: los MISMOS casos pasan por todas las rutas de cálculo puro y
// deben dar el mismo precio y origen. Se escribió ANTES de unificar las copias.
import { describe, it, expect } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import {
  resolverPreciosConContexto,
  resolverPrecio,
  type ProductCode,
  type TiersByCode,
  type ProductosByCode,
} from '@/lib/pricing'
import {
  resolverPreciosPedido as resolverDominio,
  resolverPrecioUnitario,
  type ProductoConfig,
} from '@/modules/pedidos/domain/services/pricing-algorithm.service'
import type { Canal, PrecioTier } from '@/modules/pedidos/domain/types'

type Origen = 'manual' | 'cliente' | 'volumen' | 'base'

interface Caso {
  nombre: string
  codigo: ProductCode
  cantidad: number
  canal: Canal
  precioManual?: number
  overrides?: Record<string, unknown> | null
  tiers: PrecioTier[]
  producto: ProductoConfig
  esperado: { precio: number; origen: Origen }
}

// Matriz de la política de #1060 (D5) y un producto con recargo de domicilio.
const TRAMOS_PACA: PrecioTier[] = [
  { cantMin: 1, cantMax: 3, precio: 2800 },
  { cantMin: 4, cantMax: 9, precio: 2500 },
  { cantMin: 10, cantMax: null, precio: 2300 },
]
// #1056: la misma matriz con un rango por canal para 1–3 y rangos `AMBOS` desde 4.
const TRAMOS_CANAL: PrecioTier[] = [
  { cantMin: 1, cantMax: 3, precio: 2800, canal: 'PUNTO' },
  { cantMin: 1, cantMax: 3, precio: 3000, canal: 'DOMICILIO' },
  { cantMin: 4, cantMax: 9, precio: 2500, canal: 'AMBOS' },
  { cantMin: 10, cantMax: null, precio: 2300, canal: 'AMBOS' },
]
const PACA: ProductoConfig = { aplicaDomicilio: true, sobreCostoDomicilio: 200, precioBase: 2800 }
const SIN_RECARGO: ProductoConfig = { aplicaDomicilio: false, sobreCostoDomicilio: 0, precioBase: 7000 }

const CASOS: Caso[] = [
  // Límites de tramo, ambos canales: el tramo es precio final (incluye domicilio, #493).
  ...([1, 3, 4, 9, 10, 50] as const).flatMap((cantidad) =>
    (['PUNTO', 'DOMICILIO'] as const).map((canal): Caso => ({
      nombre: `tramo ${cantidad} u. ${canal}`,
      codigo: 'PACA_AGUA', cantidad, canal, tiers: TRAMOS_PACA, producto: PACA,
      esperado: { precio: cantidad <= 3 ? 2800 : cantidad <= 9 ? 2500 : 2300, origen: 'volumen' },
    })),
  ),
  // Rangos por canal (#1056): cada canal ve los suyos y los de ambos.
  ...([1, 3, 4, 9, 10] as const).flatMap((cantidad) =>
    (['PUNTO', 'DOMICILIO'] as const).map((canal): Caso => ({
      nombre: `canal: tramo ${cantidad} u. ${canal}`,
      codigo: 'PACA_AGUA', cantidad, canal, tiers: TRAMOS_CANAL, producto: PACA,
      esperado: {
        precio: cantidad <= 3 ? (canal === 'PUNTO' ? 2800 : 3000) : cantidad <= 9 ? 2500 : 2300,
        origen: 'volumen',
      },
    })),
  ),
  { nombre: 'canal: el rango de otro canal no cuenta (hueco → base + recargo)', codigo: 'PACA_AGUA', cantidad: 2, canal: 'DOMICILIO', tiers: [TRAMOS_CANAL[0]], producto: PACA, esperado: { precio: 3000, origen: 'base' } },
  { nombre: 'canal: a igualdad de inicio gana el del canal', codigo: 'PACA_AGUA', cantidad: 2, canal: 'PUNTO', tiers: [{ cantMin: 1, cantMax: null, precio: 2000, canal: 'AMBOS' }, { cantMin: 1, cantMax: null, precio: 2800, canal: 'PUNTO' }], producto: PACA, esperado: { precio: 2800, origen: 'volumen' } },
  // Sin tramo que cubra la cantidad: precio base; solo ahí se suma el recargo.
  { nombre: 'hueco entre tramos PUNTO', codigo: 'PACA_AGUA', cantidad: 5, canal: 'PUNTO', tiers: [TRAMOS_PACA[0], TRAMOS_PACA[2]], producto: PACA, esperado: { precio: 2800, origen: 'base' } },
  { nombre: 'hueco entre tramos DOMICILIO', codigo: 'PACA_AGUA', cantidad: 5, canal: 'DOMICILIO', tiers: [TRAMOS_PACA[0], TRAMOS_PACA[2]], producto: PACA, esperado: { precio: 3000, origen: 'base' } },
  { nombre: 'sin tramos DOMICILIO con recargo', codigo: 'PACA_AGUA', cantidad: 2, canal: 'DOMICILIO', tiers: [], producto: PACA, esperado: { precio: 3000, origen: 'base' } },
  { nombre: 'sin tramos PUNTO sin recargo', codigo: 'PACA_AGUA', cantidad: 2, canal: 'PUNTO', tiers: [], producto: PACA, esperado: { precio: 2800, origen: 'base' } },
  { nombre: 'aplicaDomicilio=false no suma recargo', codigo: 'BOTELLON', cantidad: 1, canal: 'DOMICILIO', tiers: [], producto: SIN_RECARGO, esperado: { precio: 7000, origen: 'base' } },
  { nombre: 'sin tramos ni base: precio 0', codigo: 'BOLSA_HIELO', cantidad: 1, canal: 'PUNTO', tiers: [], producto: { aplicaDomicilio: false, sobreCostoDomicilio: 0, precioBase: 0 }, esperado: { precio: 0, origen: 'base' } },
  { nombre: 'tramo con precio 0 cae al base', codigo: 'PACA_AGUA', cantidad: 2, canal: 'PUNTO', tiers: [{ cantMin: 1, cantMax: null, precio: 0 }], producto: PACA, esperado: { precio: 2800, origen: 'base' } },
  // Manual y especiales.
  { nombre: 'manual gana sobre tramo y especial', codigo: 'PACA_AGUA', cantidad: 5, canal: 'PUNTO', precioManual: 1999, overrides: { PACA_AGUA: 2100 }, tiers: TRAMOS_PACA, producto: PACA, esperado: { precio: 1999, origen: 'manual' } },
  { nombre: 'manual DOMICILIO no suma recargo', codigo: 'PACA_AGUA', cantidad: 2, canal: 'DOMICILIO', precioManual: 2900, tiers: TRAMOS_PACA, producto: PACA, esperado: { precio: 2900, origen: 'manual' } },
  { nombre: 'manual 0 se ignora', codigo: 'PACA_AGUA', cantidad: 5, canal: 'PUNTO', precioManual: 0, tiers: TRAMOS_PACA, producto: PACA, esperado: { precio: 2500, origen: 'volumen' } },
  { nombre: 'especial por canal DOMICILIO', codigo: 'PACA_AGUA', cantidad: 5, canal: 'DOMICILIO', overrides: { DOMICILIO: { PACA_AGUA: 3300 }, PUNTO: { PACA_AGUA: 2200 } }, tiers: TRAMOS_PACA, producto: PACA, esperado: { precio: 3300, origen: 'cliente' } },
  { nombre: 'especial por canal PUNTO', codigo: 'PACA_AGUA', cantidad: 5, canal: 'PUNTO', overrides: { DOMICILIO: { PACA_AGUA: 3300 }, PUNTO: { PACA_AGUA: 2200 } }, tiers: TRAMOS_PACA, producto: PACA, esperado: { precio: 2200, origen: 'cliente' } },
  { nombre: 'especial formato antiguo plano rige en ambos canales', codigo: 'PACA_AGUA', cantidad: 5, canal: 'DOMICILIO', overrides: { PACA_AGUA: 2400 }, tiers: TRAMOS_PACA, producto: PACA, esperado: { precio: 2400, origen: 'cliente' } },
  { nombre: 'especial de otro producto no aplica', codigo: 'PACA_AGUA', cantidad: 5, canal: 'PUNTO', overrides: { PACA_HIELO: 1000 }, tiers: TRAMOS_PACA, producto: PACA, esperado: { precio: 2500, origen: 'volumen' } },
  { nombre: 'especial en 0 se ignora', codigo: 'PACA_AGUA', cantidad: 5, canal: 'PUNTO', overrides: { PACA_AGUA: 0 }, tiers: TRAMOS_PACA, producto: PACA, esperado: { precio: 2500, origen: 'volumen' } },
]

// ── Rutas de cálculo ──────────────────────────────────────────────────

function viaDominioLote(c: Caso) {
  const r = resolverDominio({
    items: [{ codigo: c.codigo, cantidad: c.cantidad, precioManual: c.precioManual }],
    canal: c.canal,
    clienteOverrides: (c.overrides ?? null) as Record<string, number> | null,
    tiersByCode: { [c.codigo]: c.tiers },
    productosByCode: { [c.codigo]: c.producto },
  })
  return { precio: r[0].precio, origen: r[0].origen }
}

function viaDominioUnitario(c: Caso) {
  return resolverPrecioUnitario(
    c.codigo, c.cantidad, c.canal,
    (c.overrides ?? null) as Record<string, number> | null,
    c.precioManual, c.tiers, c.producto,
  )
}

function viaLibContexto(c: Caso) {
  const tiersByCode: TiersByCode = { [c.codigo]: c.tiers }
  const productosByCode: ProductosByCode = { [c.codigo]: c.producto }
  const r = resolverPreciosConContexto(
    [{ codigo: c.codigo, cantidad: c.cantidad, precioManual: c.precioManual }],
    c.canal,
    (c.overrides ?? null) as Record<string, number> | null,
    tiersByCode,
    productosByCode,
  )
  return { precio: r[0].precio, origen: r[0].origen }
}

/** Base de datos mínima que contesta como Prisma a las dos consultas de `resolverPrecio`. */
function dbFalsa(c: Caso): PrismaClient {
  const db = {
    precioVolumen: {
      findFirst: async (args: { where: { cantMin: { lte: number }; canal: { in: string[] } }; orderBy: unknown }) => {
        const q = args.where.cantMin.lte
        const coinciden = c.tiers
          .filter((t) => args.where.canal.in.includes(t.canal ?? 'AMBOS'))
          .filter((t) => t.cantMin <= q && (t.cantMax === null || t.cantMax >= q))
          // orderBy real: cantMin desc, canal desc ('PUNTO' > 'DOMICILIO' > 'AMBOS')
          .sort((a, b) => b.cantMin - a.cantMin || (b.canal ?? 'AMBOS').localeCompare(a.canal ?? 'AMBOS'))
        return coinciden[0] ? { ...coinciden[0], precio: coinciden[0].precio } : null
      },
    },
    producto: {
      findUnique: async () => ({
        aplicaDomicilio: c.producto.aplicaDomicilio,
        sobreCostoDomicilio: c.producto.sobreCostoDomicilio,
        precioBase: c.producto.precioBase,
      }),
    },
  }
  return db as unknown as PrismaClient
}

async function viaLibUnitario(c: Caso) {
  return resolverPrecio(
    c.codigo, c.cantidad, c.canal,
    (c.overrides ?? null) as Record<string, number> | null,
    c.precioManual, dbFalsa(c),
  )
}

describe('#1058 F1 · paridad de las rutas de cálculo de precio', () => {
  for (const c of CASOS) {
    describe(c.nombre, () => {
      it('dominio (lote)', () => expect(viaDominioLote(c)).toEqual(c.esperado))
      it('dominio (unitario)', () => expect(viaDominioUnitario(c)).toEqual(c.esperado))
      it('lib (con contexto)', () => expect(viaLibContexto(c)).toEqual(c.esperado))
      it('lib (unitario con base de datos)', async () => expect(await viaLibUnitario(c)).toEqual(c.esperado))
    })
  }

  it('cantidad 0 o negativa se omite en las rutas por lote', () => {
    const c = CASOS[0]
    const dominio = resolverDominio({
      items: [{ codigo: c.codigo, cantidad: 0 }, { codigo: c.codigo, cantidad: -2 }],
      canal: 'PUNTO', clienteOverrides: null,
      tiersByCode: { [c.codigo]: c.tiers }, productosByCode: { [c.codigo]: c.producto },
    })
    const lib = resolverPreciosConContexto(
      [{ codigo: c.codigo, cantidad: 0 }, { codigo: c.codigo, cantidad: -2 }],
      'PUNTO', null, { [c.codigo]: c.tiers }, { [c.codigo]: c.producto },
    )
    expect(dominio).toEqual([])
    expect(lib).toEqual([])
  })

  it('el subtotal es cantidad × precio en centavos exactos', () => {
    const r = resolverPreciosConContexto(
      [{ codigo: 'PACA_AGUA', cantidad: 3, precioManual: 0.1 }],
      'PUNTO', null, {}, { PACA_AGUA: PACA },
    )
    expect(r[0].subtotal).toBe(0.3)
  })
})
