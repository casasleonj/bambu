'use client'

import { useCallback, useEffect, useState } from 'react'
import { formatCurrency } from '@/lib/utils'
import type { TareaCobroItem } from '@/lib/fiados/cobro-semanal-lista'

export interface EstadoCobroSemanal {
  items: TareaCobroItem[]
  loading: boolean
  error: boolean
  recargar: () => void
}

/** #1060 D10: carga las tareas de cobro (solo si el rol las puede ver). */
export function useCobroSemanal(habilitado: boolean): EstadoCobroSemanal {
  const [items, setItems] = useState<TareaCobroItem[]>([])
  const [loading, setLoading] = useState(habilitado)
  const [error, setError] = useState(false)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!habilitado) return
    const ac = new AbortController()
    fetch('/api/pedidos/cobro-semanal', { signal: ac.signal })
      .then(async (res) => {
        const json: { items?: TareaCobroItem[] } = await res.json()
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

export function CobroSemanalLista({ estado }: { estado: EstadoCobroSemanal }) {
  const { items, loading, error, recargar } = estado
  if (loading && !items.length) return <p role="status" className="rounded-xl border bg-white p-8 text-center">Cargando cobros de la semana…</p>
  if (error && !items.length) return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
      <p>No se pudieron cargar los cobros de la semana. No podemos confirmar si hay fiados vencidos por cobrar.</p>
      <button type="button" className="min-h-11 px-3 font-medium underline" onClick={recargar}>Reintentar</button>
    </div>
  )
  if (!items.length) return (
    <div className="rounded-xl border bg-white p-8 text-center">
      <h3 className="font-semibold">No hay cobros vencidos esta semana</h3>
      <p className="mt-2 text-sm text-gray-500">Los fiados con 7 días o más de vencidos aparecerán aquí.</p>
    </div>
  )
  return (
    <div className="space-y-3 rounded-xl border bg-white p-4" data-testid="cobro-semanal-lista">
      <p className="text-sm text-gray-600">Fiados vencidos hace 7 días o más. A los 14 días pasan a los dueños. Esta lista no cambia ningún saldo: la deuda sigue siendo del cliente hasta que se cobre o se traslade.</p>
      {error && <p role="alert" className="text-sm text-amber-800">No se pudo actualizar. Se conservan los datos anteriores.</p>}
      <ul className="divide-y">
        {items.map(t => (
          <li key={t.pedidoId} className="space-y-1 py-3" data-testid="cobro-semanal-fila">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <p className="text-sm font-medium">Pedido #{t.numero} · {t.cliente}
                <span className="block text-xs font-normal text-gray-500">Venció el {fecha(t.vencimiento)} · día {t.dias}</span></p>
              <p className="text-sm"><strong className="text-red-600">{formatCurrency(t.saldo)}</strong>
                {' · '}{t.escalada ? <span className="font-medium text-red-700">escalada a los dueños</span> : <span className="text-amber-700">tarea de cobro</span>}</p>
            </div>
            <p className="text-xs text-gray-600">Dueño: {t.dueno ?? 'Administración'}
              {t.avisadaAt && <> · tarea creada el {fecha(t.avisadaAt)}</>}
              {t.escaladaAt && <> · escalada el {fecha(t.escaladaAt)}</>}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}
