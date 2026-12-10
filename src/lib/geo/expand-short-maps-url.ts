/**
 * Expansión de short URLs de Google Maps (`maps.app.goo.gl/...`, `goo.gl/maps/...`)
 * vía cadena de HTTP redirects. Server-only (hace I/O con fetch).
 *
 * Extraído de `src/app/api/geo/expand-maps/route.ts` para compartirse con los
 * backfills de coordenadas (cliente y negocio): el parseo puro no puede
 * resolver short URLs, pero el servidor sí puede seguir el redirect.
 *
 * Seguridad (SSRF): allowlist de hosts Google + tope de redirects + timeout.
 * Verificado con docs Next.js 16: el fetch server-side pasa `redirect`
 * verbatim sin protección de framework — la allowlist es obligatoria.
 */

import { isShortMapsUrl } from './parse-google-maps-link'

const MAX_REDIRECTS = 5
const FETCH_TIMEOUT_MS = 8000

/** Hosts permitidos para short URLs de Google Maps. */
export const ALLOWED_SHORT_HOSTS = new Set([
  'maps.app.goo.gl',
  'goo.gl',
  'www.google.com',
  'google.com',
  'maps.google.com',
])

export function isAllowedMapsHost(url: string): boolean {
  try {
    const u = new URL(url)
    return (u.protocol === 'https:' || u.protocol === 'http:')
      && !u.username && !u.password && !u.port
      && ALLOWED_SHORT_HOSTS.has(u.hostname.toLowerCase())
  } catch {
    return false
  }
}

interface FetchRedirectResult {
  status: number
  location: string | null
}

async function fetchRedirect(
  url: string,
  method: 'HEAD' | 'GET',
  signal: AbortSignal,
): Promise<FetchRedirectResult | null> {
  try {
    const res = await fetch(url, {
      method,
      redirect: 'manual',
      signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; BambuBot/1.0)',
      },
    })
    const result = { status: res.status, location: res.headers.get('location') }
    void res.body?.cancel().catch(() => {})
    return result
  } catch {
    return null

  }
}

function redirectLocation(result: FetchRedirectResult | null): string | null {
  return result && result.status >= 300 && result.status < 400 ? result.location : null
}

/** Resuelve sólo redirecciones HTTP de hosts de Maps permitidos. */
export async function expandShortMapsUrl(input: string): Promise<string | null> {
  let url = input.trim()
  if (!isAllowedMapsHost(url)) return null

  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS)
  for (let hops = 0; hops <= MAX_REDIRECTS && !signal.aborted; hops++) {
    let result = await fetchRedirect(url, 'HEAD', signal)
    let location = redirectLocation(result)
    // Algunos enlaces cortos devuelven 200/405 a HEAD y sólo redirigen con GET.
    // Una respuesta sin Location no demuestra que ya llegamos al destino.
    if (!location && (isShortMapsUrl(url) || !result || result.status === 405 || result.status === 501)) {
      result = await fetchRedirect(url, 'GET', signal)
      location = redirectLocation(result)
    }
    if (!location) {
      return result && result.status >= 200 && result.status < 300 && !isShortMapsUrl(url) ? url : null
    }
    if (hops === MAX_REDIRECTS) return null
    try {
      const nextUrl = new URL(location, url).toString()
      if (!isAllowedMapsHost(nextUrl)) return null
      url = nextUrl
    } catch {
      return null
    }
  }
  return null
}
