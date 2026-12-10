'use client'

/**
 * CoordsPreview — feedback client-side de qué tan parseable es el link.
 *
 * Detecta el formato del link de Google Maps y muestra:
 *   - ✓ Verde: "📍 4.6520, -74.0540 detectado"
 *   - ⚠️ Amber: "Link no reconocido, pegá el link 'Compartir' de Google Maps"
 *
 * Para links acortados (maps.app.goo.gl, goo.gl/maps) llama a la API
 * server-side /api/geo/expand-maps para resolverlos de forma segura.
 */

import { useEffect, useState } from 'react'
import {
  parseGoogleMapsLink,
  isShortMapsUrl,
  type ParsedCoords,
} from '@/lib/geo/parse-google-maps-link'

interface CoordsPreviewProps {
  url: string | null | undefined
}

type ExpandedState =
  | { status: 'loading' }
  | { status: 'done'; coords: ParsedCoords | null; error?: string }

const DEBOUNCE_MS = 500

function ShortCoordsPreview({ url }: { url: string }) {
  const [expanded, setExpanded] = useState<ExpandedState>({ status: 'loading' })

  useEffect(() => {
    const controller = new AbortController()
    const timeout = setTimeout(() => {
      fetch('/api/geo/expand-maps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
        signal: controller.signal,
      })
        .then(async response => {
          const data = await response.json().catch(() => ({}))
          if (controller.signal.aborted) return
          if (!response.ok) {
            setExpanded({
              status: 'done',
              coords: null,
              error: response.status === 401
                ? 'Tu sesión expiró. Vuelve a iniciar sesión para comprobar el enlace.'
                : data.error?.formErrors?.[0] || 'No se pudo comprobar el enlace por ahora.',
            })
            return
          }
          setExpanded({ status: 'done', coords: data.coords || null })
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setExpanded({ status: 'done', coords: null, error: 'No se pudo comprobar el enlace. Revisa tu conexión.' })
          }
        })
    }, DEBOUNCE_MS)
    return () => {
      clearTimeout(timeout)
      controller.abort()
    }
  }, [url])

  if (expanded.status === 'loading') {
    return (
      <div className="mt-1.5 text-xs text-blue-700 bg-blue-50 border border-blue-200 rounded px-2 py-1.5 flex items-center gap-2" data-testid="coords-preview-short-loading" role="status">
        <span className="inline-block w-3 h-3 border-2 border-blue-300 border-t-blue-600 rounded-full animate-spin" />
        Comprobando enlace de Google Maps…
      </div>
    )
  }

  if (expanded.coords) {
    return (
      <div className="mt-1.5 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-2 py-1.5 flex items-center gap-1.5" data-testid="coords-preview-short-ok">
        <span>📍</span>
        <span>
          <span className="font-medium">Detectado:</span>{' '}
          {expanded.coords.lat.toFixed(6)}, {expanded.coords.lng.toFixed(6)}
        </span>
      </div>
    )
  }

  return (
    <div className="mt-1.5 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1.5" data-testid="coords-preview-short">
      <span className="font-medium">⚠️ Link acortado.</span>{' '}
      {expanded.error || 'El enlace no devolvió un pin verificable. Pide que te envíen el pin exacto por WhatsApp.'}
    </div>
  )
}

export function CoordsPreview({ url }: CoordsPreviewProps) {
  const trimmed = url?.trim()
  if (!trimmed) return null
  if (isShortMapsUrl(trimmed)) return <ShortCoordsPreview key={trimmed} url={trimmed} />
  const immediateResult = parseGoogleMapsLink(trimmed)

  // Link reconocido con coords.
  if (immediateResult) {
    return (
      <div
        className="mt-1.5 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-2 py-1.5 flex items-center gap-1.5"
        data-testid="coords-preview-ok"
      >
        <span>📍</span>
        <span>
          <span className="font-medium">Detectado:</span>{' '}
          {immediateResult.lat.toFixed(6)}, {immediateResult.lng.toFixed(6)}
        </span>
        <span className="text-emerald-600/70 text-[10px] uppercase tracking-wide">
          ({immediateResult.source})
        </span>
      </div>
    )
  }

  // Link no reconocido.
  return (
    <div
      className="mt-1.5 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1.5"
      data-testid="coords-preview-unknown"
    >
      <span className="font-medium">⚠️ Link no reconocido.</span>{' '}
      Pegá el link &quot;Compartir&quot; de Google Maps. Formatos soportados:
      <code className="block mt-1 text-[11px] text-amber-800 bg-amber-100/50 rounded px-1.5 py-0.5 font-mono">
        https://maps.google.com/?q=4.65,-74.05
      </code>
    </div>
  )
}
