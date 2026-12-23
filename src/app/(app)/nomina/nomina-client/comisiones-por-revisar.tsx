'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useConfirm } from '@/components/confirm-modal'
import { formatCurrency } from '@/lib/utils'
import { diaCorto } from '@/components/pedidos/anular-pedido-dialog'
import type { ComisionPorRevisarVista } from '@/lib/comisiones-por-revisar'

/**
 * #1029 HU-05 (decisión PO 22-12, «Queda para revisar»): comisión ya pagada de pedidos anulados que no le
 * corresponde. Solo ADMIN y solo cuando hay algo. Nada se descuenta solo: perdonar o pasar a deuda.
 */
export function ComisionesPorRevisar() {
  const [filas, setFilas] = useState<ComisionPorRevisarVista[] | null>(null)
  const [error, setError] = useState(false)
  const [trabajando, setTrabajando] = useState<string | null>(null)
  const { confirm, modal } = useConfirm()

  const leer = useCallback(async (): Promise<ComisionPorRevisarVista[] | null> => {
    try {
      const res = await fetch('/api/nomina/comisiones-por-revisar', { credentials: 'include', signal: AbortSignal.timeout(15_000) })
      const cuerpo = await res.json().catch(() => null) as { data?: { filas?: ComisionPorRevisarVista[] }; filas?: ComisionPorRevisarVista[] } | null
      const lista = cuerpo?.data?.filas ?? cuerpo?.filas
      return res.ok && Array.isArray(lista) ? lista : null
    } catch { return null }
  }, [])

  useEffect(() => {
    let vigente = true
    void leer().then((l) => { if (!vigente) return; if (l) { setFilas(l); setError(false) } else setError(true) })
    return () => { vigente = false }
  }, [leer])

  const resolver = async (f: ComisionPorRevisarVista, accion: 'PERDONAR' | 'DEUDA') => {
    const ok = await confirm(accion === 'DEUDA' ? {
      title: `¿Pasar ${formatCurrency(f.monto)} de ${f.trabajador} a deuda?`,
      message: `Se crea una deuda por el pedido #${f.pedidoNumero} en Deudas. Se descuenta como las demás deudas, con su autorización.`,
      description: `Descuéntala solo si ${f.trabajador} está de acuerdo.`,
      confirmLabel: 'Pasar a deuda', cancelLabel: 'Cancelar',
    } : {
      title: `¿Perdonar ${formatCurrency(f.monto)} a ${f.trabajador}?`,
      message: 'No se le cobra. Queda guardado que lo decidiste tú y cuándo.',
      confirmLabel: 'Perdonar', cancelLabel: 'Cancelar',
    })
    if (!ok) return
    setTrabajando(f.id)
    try {
      const res = await fetch(`/api/nomina/comisiones-por-revisar/${f.id}`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion }), signal: AbortSignal.timeout(15_000),
      })
      const cuerpo = await res.json().catch(() => null) as { error?: { message?: string } } | null
      if (!res.ok) { toast.error(cuerpo?.error?.message || 'No se pudo guardar la revisión. Intenta de nuevo.'); return }
      toast.success(accion === 'DEUDA' ? `Deuda de ${formatCurrency(f.monto)} creada para ${f.trabajador}` : `Perdonaste ${formatCurrency(f.monto)} a ${f.trabajador}`)
    } catch {
      toast.error('Sin conexión. No se guardó la revisión.')
    } finally {
      setTrabajando(null)
      const l = await leer()
      if (l) setFilas(l)
    }
  }

  if (error) return <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">No se pudieron leer las comisiones por revisar.</p>
  if (!filas || filas.length === 0) return null
  const total = filas.reduce((s, f) => s + Math.round(f.monto * 100), 0) / 100
  return (
    <section className="rounded-xl border-2 border-amber-300 bg-white p-4" data-testid="comisiones-por-revisar">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-bold text-gray-900">Comisiones por revisar ({filas.length})</h2>
        <span className="text-sm text-gray-600">Total {formatCurrency(total)}</span>
      </div>
      <p className="mt-1 text-sm text-gray-600">Comisiones ya pagadas de pedidos anulados que no les corresponden. No se descuentan solas.</p>
      <ul className="mt-2 divide-y divide-gray-100">
        {filas.map(f => (
          <li key={f.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between" data-testid={`por-revisar-${f.id}`}>
            <div className="min-w-0 text-sm">
              <p><strong>{f.trabajador}</strong> · <strong>{formatCurrency(f.monto)}</strong></p>
              <p>
                <a className="text-blue-700 underline" href={`/pedidos/${encodeURIComponent(f.pedidoId)}`}>Pedido #{f.pedidoNumero}</a>
                {' '}· comisión del {diaCorto(f.dia)}{f.origen === 'NOMINA' ? ' (pagada en su nómina)' : ''}
              </p>
              <p className="text-gray-600">Anulado {diaCorto(new Date(f.anuladoEn).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }))}{f.anuladoPor ? ` por ${f.anuladoPor}` : ''} · {f.motivo}</p>
            </div>
            <div className="flex gap-2">
              <button type="button" disabled={trabajando === f.id} onClick={() => void resolver(f, 'PERDONAR')}
                className="min-h-11 flex-1 rounded-lg border border-gray-300 bg-gray-100 px-4 text-sm font-semibold text-gray-900 disabled:opacity-50 sm:flex-none">Perdonar</button>
              <button type="button" disabled={trabajando === f.id} onClick={() => void resolver(f, 'DEUDA')}
                className="min-h-11 flex-1 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white disabled:opacity-50 sm:flex-none">Pasar a deuda</button>
            </div>
          </li>
        ))}
      </ul>
      {modal}
    </section>
  )
}
