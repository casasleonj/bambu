import { describe, it, expect, vi } from 'vitest'

const estado = vi.hoisted(() => ({ origen: new Map<string, string>(), findUnique: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { config: { findUnique: estado.findUnique } } }))
// Modelo deliberadamente stale de la caché: si la política dependiera de
// unstable_cache, este test seguiría viendo false tras activar el bloqueo.
vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => Promise<unknown>) => {
    const cache = new Map<string, unknown>()
    return async (...args: unknown[]) => {
      const key = JSON.stringify(args)
      if (!cache.has(key)) cache.set(key, await fn(...args))
      return cache.get(key)
    }
  },
  revalidateTag: vi.fn(),
}))
import { getConfigBool } from '@/lib/config'

describe('#1362 política de precios independiente de caché stale', () => {
  it('conserva caché de otras claves y aplica cambios de autorización inmediatamente', async () => {
    estado.findUnique.mockImplementation(async ({ where: { clave } }) =>
      estado.origen.has(clave) ? { valor: estado.origen.get(clave) } : null)
    const clave = 'BLOQUEAR_PRECIOS_REPARTIDOR'
    estado.origen.set(clave, 'false')
    estado.origen.set('PREFERENCIA_QA', 'false')
    expect(await getConfigBool(clave)).toBe(false)
    expect(await getConfigBool('PREFERENCIA_QA')).toBe(false)
    estado.origen.set(clave, 'true')
    estado.origen.set('PREFERENCIA_QA', 'true')
    expect(await Promise.all([getConfigBool(clave), getConfigBool(clave), getConfigBool(clave)])).toEqual([true, true, true])
    expect(await getConfigBool('PREFERENCIA_QA')).toBe(false)
    estado.origen.set(clave, 'false')
    expect(await getConfigBool(clave)).toBe(false)
    expect(estado.findUnique).toHaveBeenCalledWith({ where: { clave }, select: { valor: true } })
  })
  it('no convierte una lectura fallida en permiso de ver o cobrar', async () => {
    estado.findUnique.mockRejectedValueOnce(new Error('DB no disponible'))
    await expect(getConfigBool('BLOQUEAR_PRECIOS_REPARTIDOR', false)).rejects.toThrow('DB no disponible')
  })
})
