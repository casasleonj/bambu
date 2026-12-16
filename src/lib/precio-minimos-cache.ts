import { revalidateTag, unstable_cache } from 'next/cache'
import { getPrecioMinimos } from './pricing'

const CACHE_TAG = 'alertas-precio-minimos'
const CACHE_TTL = 60

export const cachedGetPrecioMinimos = unstable_cache(
  async () => getPrecioMinimos(),
  ['alertas-precio-minimos-get'],
  { revalidate: CACHE_TTL, tags: [CACHE_TAG] },
)

/**
 * Invalidate cache despues de que el admin actualice precioMinimo
 * via PATCH /api/precios. Llamar desde ese endpoint.
 */
export function revalidatePrecioMinimosCache(): void {
  revalidateTag(CACHE_TAG, 'max')
}
