'use client'

import { useRef, useState } from 'react'
import { Modal } from '@/components/modal'
import { DIAS_MAX_RENOVACION, DIA_MS } from '@/lib/fiados/cobro-semanal-d10'
import type { Pedido } from './types'

type Paso = 'datos' | 'enviando' | 'listo'

const fechaBogota = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
const fechaLegible = (d: Date) => d.toLocaleDateString('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'long', year: 'numeric' })

/** Tope de la renovación: vencimiento vigente + 7 días (D10). */
export function limitesRenovacion(promesa: Date, ahora: Date): { min: string; max: string; posible: boolean } {
  const min = fechaBogota(new Date(ahora.getTime() + DIA_MS))
  const max = fechaBogota(new Date(promesa.getTime() + DIAS_MAX_RENOVACION * DIA_MS))
  return { min, max, posible: min <= max }
}

interface Props { pedido: Pedido; onClose: () => void; onCambio: () => void }

/** #865 D10: renovar la promesa de pago de UN fiado, una sola vez y hasta 7 días más, con motivo. */
export function RenovarPromesaDialog({ pedido, onClose, onCambio }: Props) {
  const promesa = pedido.promesaPagoFecha ? new Date(pedido.promesaPagoFecha) : null
  const limites = promesa ? limitesRenovacion(promesa, new Date()) : null
  const [fecha, setFecha] = useState('')
  const [motivo, setMotivo] = useState('')
  const [paso, setPaso] = useState<Paso>('datos')
  const [error, setError] = useState('')
  const [ok, setOk] = useState(false)
  const enviando = useRef(false)

  const valida = Boolean(limites) && fecha >= (limites?.min ?? '') && fecha <= (limites?.max ?? '') && motivo.trim().length >= 3

  const enviar = async () => {
    if (enviando.current) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setError('Necesitas conexión para renovar. No se guarda para después.'); setPaso('listo'); return
    }
    enviando.current = true
    setPaso('enviando')
    try {
      const res = await fetch(`/api/pedidos/${pedido.id}/renovar-promesa`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nuevaFecha: fecha, motivo: motivo.trim() }), signal: AbortSignal.timeout(20_000),
      })
      if (res.ok) { setOk(true); onCambio() }
      else {
        const json = await res.json().catch(() => null) as { error?: { message?: string } | string } | null
        const msg = typeof json?.error === 'string' ? json.error : json?.error?.message
        setError(msg ?? 'No se pudo renovar. Nada cambió; puedes reintentar.')
      }
    } catch {
      setError('No se pudo renovar. Nada cambió; puedes reintentar.')
    }
    enviando.current = false
    setPaso('listo')
  }

  const titulo = `Renovar promesa · pedido #${pedido.numero}`
  return <Modal open onClose={paso === 'enviando' ? () => undefined : onClose} title={titulo} data-testid="renovar-promesa-dialog" className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl bg-white p-4 shadow-xl">
    <div className="space-y-4">
      <h2 className="text-lg font-bold">{titulo}</h2>
      <p className="text-sm text-gray-600">Cliente: {pedido.nombreCli}{promesa && <> · Promesa actual: <strong>{fechaLegible(promesa)}</strong></>}</p>
      {paso === 'datos' && <>
        {limites && !limites.posible
          ? <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">Esta promesa venció hace más de 7 días y ya no se puede renovar. Sigue cobrando o traslada el fiado.</p>
          : <>
            <label className="block text-sm font-medium">Nueva fecha
              <input type="date" aria-label="Nueva fecha" value={fecha} min={limites?.min} max={limites?.max} onChange={e => setFecha(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border p-2 text-sm" /></label>
            <p className="text-xs text-gray-500">Hasta 7 días después del vencimiento actual{limites && <> (máximo {fechaLegible(new Date(`${limites.max}T12:00:00-05:00`))})</>}.</p>
            <label className="block text-sm font-medium">Motivo (obligatorio)
              <textarea aria-label="Motivo de la renovación" value={motivo} onChange={e => setMotivo(e.target.value)} rows={3} maxLength={500} className="mt-1 w-full rounded-lg border p-2 text-sm" /></label>
            <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">Solo se puede renovar una vez. No cambia lo que debe el cliente.</p></>}
        <div className="flex justify-end gap-2">
          <button type="button" className="min-h-11 rounded-lg border px-4" onClick={onClose}>Cancelar</button>
          {limites?.posible && <button type="button" className="min-h-11 rounded-lg bg-blue-600 px-4 text-white disabled:opacity-50" disabled={!valida} onClick={enviar}>Renovar promesa</button>}
        </div></>}
      {paso === 'enviando' && <p role="status" className="rounded-lg border p-4 text-center text-sm">Renovando… no cierres esta pantalla.</p>}
      {paso === 'listo' && <>
        {ok ? <p role="status" className="rounded-lg border border-green-300 bg-green-50 p-3 text-sm text-green-900">Listo. La promesa se renovó hasta el {fecha && fechaLegible(new Date(`${fecha}T12:00:00-05:00`))}.</p>
          : <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900">{error}</p>}
        <div className="flex justify-end gap-2">
          {!ok && <button type="button" className="min-h-11 rounded-lg bg-blue-600 px-4 text-white" onClick={() => setPaso('datos')}>Reintentar</button>}
          <button type="button" className="min-h-11 rounded-lg border px-4" onClick={onClose}>Cerrar</button>
        </div></>}
    </div>
  </Modal>
}
