// @tests #1299 — productos de domicilio para la pantalla del repartidor: solo código y si aplica a domicilio, sin
// ningún precio (BLOQUEAR_PRECIOS_REPARTIDOR), y respetando `aplicaDomicilio`. PostgreSQL real, datos sintéticos.
import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import { testPrisma as db, resetAndSeed, disconnect } from './setup'
import { productosParaRepartidor } from '@/lib/productos-repartidor'

describe('#1299 · productosParaRepartidor', () => {
  beforeAll(async () => {
    await resetAndSeed()
    await db.producto.update({ where: { codigo: 'BOTELLON' }, data: { aplicaDomicilio: false } })
  })
  afterAll(disconnect)

  it('devuelve los productos activos con aplicaDomicilio y sin campos de precio', async () => {
    const lista = await productosParaRepartidor()
    expect(lista.length).toBeGreaterThan(0)
    for (const p of lista) {
      expect(Object.keys(p).sort()).toEqual(['aplicaDomicilio', 'codigo'])
    }
    expect(lista.find((p) => p.codigo === 'BOTELLON')?.aplicaDomicilio).toBe(false)
  })

  it('no incluye productos inactivos', async () => {
    await db.producto.update({ where: { codigo: 'BOLSA_HIELO' }, data: { activo: false } })
    const lista = await productosParaRepartidor()
    expect(lista.some((p) => p.codigo === 'BOLSA_HIELO')).toBe(false)
    await db.producto.update({ where: { codigo: 'BOLSA_HIELO' }, data: { activo: true } })
  })
})
