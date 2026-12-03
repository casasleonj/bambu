'use client'

import { useCallback, useEffect, useState } from 'react'
import { formatCurrency } from '@/lib/utils'
import type { TrasladadoItem } from '@/lib/fiados-trasladados'

export interface EstadoTrasladados {
  items: TrasladadoItem[]
  loading: boolean
  error: boolean
  recargar: () => void
}

/** #865 F3d: carga los fiados trasladados (solo si el rol los puede ver). */
export function useTrasladados(habilitado: boolean): EstadoTrasladados {
  const [items, setItems] = useState<TrasladadoItem[]>([])
  const [loading, setLoading] = useState(habilitado)
  const [error, setError] = useState(false)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!habilitado) return
    const ac = new AbortController()
    fetch('/api/pedidos/trasladados', { signal: ac.signal })
      .then(async (res) => {
        const json: { items?: TrasladadoItem[] } = await res.json()
        if (!res.ok || !json.items) throw new Error('respuesta')
        setItems(json.items); setError(false)
      })
      .catch((e: unknown) => { if (!(e instanceof DOMException && e.name === 'AbortError')) setError(true) })
      .finally(() => { if (!ac.signal.aborted) setLoading(false) })
    return () => ac.abort()
  }, [habilitado, tick])
  const recargar = useCallback(() => { setLoading(true); setTick(t => t + 1) }, [])
  return { items, loading, error, recargar }
}

const fecha = (iso: string) => new Date(iso).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Bogota' })

export function TrasladadosLista({ estado }: { estado: EstadoTrasladados }) {
  const { items, loading, error, recargar } = estado
  if (loading && !items.length) return <p role="status" className="rounded-xl border bg-white p-8 text-center">Cargando trasladados…</p>
  if (error && !items.length) return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
      <p>No se pudieron cargar los trasladados. No podemos confirmar si hay fiados pasados a trabajadores.</p>
      <button type="button" className="min-h-11 px-3 font-medium underline" onClick={recargar}>Reintentar</button>
    </div>
  )
  if (!items.length) return (
    <div className="rounded-xl border bg-white p-8 text-center">
      <h3 className="font-semibold">Aún no hay fiados trasladados</h3>
      <p className="mt-2 text-sm text-gray-500">Cuando un fiado pase a un trabajador aparecerá aquí.</p>
    </div>
  )
  return (
    <div className="space-y-3 rounded-xl border bg-white p-4" data-testid="trasladados-lista">
      <p className="text-sm text-gray-600">Estos fiados ya no son deuda del cliente: pasaron a un trabajador y no suman al total de «Por cobrar».</p>
      {error && <p role="alert" className="text-sm text-amber-800">No se pudo actualizar. Se conservan los datos anteriores.</p>}
      <ul className="divide-y">
        {items.map(t => (
          <li key={t.pedidoId} className="space-y-1 py-3" data-testid="trasladado-fila">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <p className="text-sm font-medium">Pedido #{t.numero} · {t.cliente}
                <span className="block text-xs font-normal text-gray-500">Pedido del {fecha(t.fecha)} · total {formatCurrency(t.total)}</span></p>
              <p className="text-sm">Trasladado a <strong>{t.trabajador}</strong> · {t.saldada
                ? <span className="font-medium text-green-700">Saldada</span>
                : <>pendiente <strong className="text-red-600">{formatCurrency(t.pendiente)}</strong></>}</p>
            </div>
            <p className="text-xs text-gray-600">{fecha(t.trasladadoAt)} · la registró {t.registradoPor}, la autorizó {t.autorizadoPor}. Motivo: {t.motivo}</p>
            <a className="inline-flex min-h-11 items-center text-sm text-blue-700 underline" href={`/trabajadores/${t.trabajadorId}`}>Ver deuda</a>
          </li>
        ))}
      </ul>
    </div>
  )
}
