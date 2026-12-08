'use client'

import { useState, useEffect } from 'react'
import { toast } from 'sonner'
import { formatCurrency } from '@/lib/utils'
import { METODOS_ABONO_DEUDA, type MetodoAbonoDeuda } from '@/lib/abono-deuda-caja'

const ETIQUETA_METODO: Record<MetodoAbonoDeuda, string> = {
  EFECTIVO: 'Efectivo', TRANSFERENCIA: 'Transferencia', NEQUI: 'Nequi', DAVIPLATA: 'Daviplata',
}

/**
 * #570: registra un abono a una deuda del trabajador con su medio de pago. El efectivo entra a la caja del día
 * (el servidor lo suma al cierre); los demás medios solo quedan informados. Confirmación antes de guardar: el abono no se edita.
 */
export default function AbonoDeudaDialog({
  deudaId,
  onClose,
  onAbonado,
}: {
  deudaId: string
  onClose: () => void
  onAbonado: () => void
}) {
  const [monto, setMonto] = useState('')
  const [nota, setNota] = useState('')
  const [metodo, setMetodo] = useState<MetodoAbonoDeuda>('EFECTIVO')
  const [maxMonto, setMaxMonto] = useState(0)
  const [trabajador, setTrabajador] = useState('')
  const [descripcion, setDescripcion] = useState('')
  const [loading, setLoading] = useState(true)
  const [cargaFallida, setCargaFallida] = useState(false)
  const [confirmando, setConfirmando] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function cargarDeuda() {
    try {
      const res = await fetch(`/api/deudas/${deudaId}`)
      if (!res.ok) throw new Error('Error cargando deuda')
      const data = await res.json()
      setMaxMonto(data.deuda.montoPendiente)
      setTrabajador(data.deuda.trabajador?.nombre ?? '')
      setDescripcion(data.deuda.descripcion ?? '')
      setCargaFallida(false)
    } catch {
      setCargaFallida(true)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let activo = true
    fetch(`/api/deudas/${deudaId}`)
      .then(async res => {
        if (!res.ok) throw new Error('Error cargando deuda')
        const data = await res.json()
        if (!activo) return
        setMaxMonto(data.deuda.montoPendiente)
        setTrabajador(data.deuda.trabajador?.nombre ?? '')
        setDescripcion(data.deuda.descripcion ?? '')
      })
      .catch(() => { if (activo) setCargaFallida(true) })
      .finally(() => { if (activo) setLoading(false) })
    return () => { activo = false }
  }, [deudaId])

  const montoNum = parseFloat(monto)
  const montoValido = Number.isFinite(montoNum) && montoNum > 0 && montoNum <= maxMonto
  const quedaria = montoValido ? maxMonto - montoNum : maxMonto

  function revisar(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (!Number.isFinite(montoNum) || montoNum <= 0) { setError('Ingresa un monto válido'); return }
    if (montoNum > maxMonto) { setError(`El abono (${formatCurrency(montoNum)}) supera la deuda pendiente (${formatCurrency(maxMonto)}).`); return }
    setConfirmando(true)
  }

  async function registrar() {
    setSubmitting(true)
    setError(null)
    try {
      const res = await fetch(`/api/deudas/${deudaId}/abonar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ monto: montoNum, metodo, nota: nota.trim() || null }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        const mensaje = typeof data?.error === 'string' ? data.error : data?.error?.message
        // El saldo cambió (otro abono o un descuento): se recarga y se vuelve al formulario para confirmar de nuevo.
        if (res.status === 400 && typeof mensaje === 'string' && mensaje.startsWith('El abono')) {
          await cargarDeuda()
          setConfirmando(false)
          setError('La deuda cambió mientras abonabas (otro abono o un descuento). Se recargó el saldo: revisa y confirma de nuevo.')
          return
        }
        setConfirmando(false)
        setError(mensaje || 'No se pudo registrar el abono')
        return
      }
      toast.success(metodo === 'EFECTIVO'
        ? `Abono de ${formatCurrency(montoNum)} registrado. Sumado a la caja de hoy.`
        : `Abono de ${formatCurrency(montoNum)} registrado (${ETIQUETA_METODO[metodo]}).`)
      onAbonado()
    } catch {
      setConfirmando(false)
      setError('No se pudo registrar. Sin conexión: el abono no se guardó, vuelve a intentarlo.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-end sm:items-center justify-center sm:p-4" data-testid="abono-deuda-dialog">
      <div className="bg-white rounded-t-2xl sm:rounded-xl shadow-lg w-full max-w-md max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between p-4 border-b">
          <h2 className="text-lg font-semibold text-gray-800">{confirmando ? `¿Confirmar abono en ${ETIQUETA_METODO[metodo].toLowerCase()}?` : 'Registrar abono'}</h2>
          <button onClick={onClose} disabled={submitting} aria-label="Cerrar" className="text-gray-400 hover:text-gray-600 text-xl">&times;</button>
        </div>

        {loading ? (
          <div className="p-4 space-y-3" data-testid="abono-cargando" aria-busy="true">
            <div className="h-4 w-2/3 rounded bg-gray-200 animate-pulse" />
            <div className="h-10 rounded bg-gray-100 animate-pulse" />
            <div className="h-10 rounded bg-gray-100 animate-pulse" />
          </div>
        ) : cargaFallida ? (
          <div className="p-4 space-y-3">
            <p className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">No se pudo cargar la deuda.</p>
            <button type="button" onClick={() => { setCargaFallida(false); setLoading(true); void cargarDeuda().finally(() => setLoading(false)) }} className="w-full rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium">Reintentar</button>
          </div>
        ) : confirmando ? (
          <div className="p-4 space-y-4" data-testid="abono-confirmacion">
            <p className="text-sm text-gray-700">
              {trabajador || 'El trabajador'} abona <b>{formatCurrency(montoNum)}</b> ({ETIQUETA_METODO[metodo]}).
              {metodo === 'EFECTIVO' ? ' Se suma a la caja de hoy y' : ' No suma a la caja y'} la deuda queda en <b>{formatCurrency(quedaria)}</b>.
              No se puede editar después.
            </p>
            {error && <p className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">{error}</p>}
            <div className="flex gap-3">
              <button type="button" onClick={() => setConfirmando(false)} disabled={submitting}
                className="flex-1 px-4 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition disabled:opacity-50">Volver</button>
              <button type="button" onClick={() => void registrar()} disabled={submitting} data-testid="abono-confirmar"
                className="flex-1 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition disabled:opacity-50">
                {submitting ? 'Registrando…' : 'Sí, registrar'}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="p-4 bg-amber-50 border-b border-amber-200">
              <p className="text-sm text-amber-700">
                Deuda pendiente: <span className="font-bold">{formatCurrency(maxMonto)}</span>
                {trabajador && <> · {trabajador}</>}{descripcion && <> · {descripcion}</>}
              </p>
            </div>
            <form onSubmit={revisar} className="p-4 space-y-4">
              <div>
                <span className="block text-sm font-medium text-gray-700 mb-1">Medio de pago</span>
                <div className="flex gap-2" role="radiogroup" aria-label="Medio de pago">
                  {METODOS_ABONO_DEUDA.map(m => (
                    <button key={m} type="button" role="radio" aria-checked={metodo === m} data-testid={`abono-metodo-${m}`}
                      onClick={() => setMetodo(m)}
                      className={`flex-1 rounded-lg border px-2 py-2 text-xs sm:text-sm font-semibold ${metodo === m ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-300 bg-white text-gray-700'}`}>
                      {ETIQUETA_METODO[m]}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="abono-monto" className="block text-sm font-medium text-gray-700 mb-1">Monto del Abono</label>
                <input id="abono-monto" type="number" inputMode="numeric" value={monto} onChange={e => setMonto(e.target.value)}
                  placeholder="0" min="0" step="100" className="w-full px-3 py-2 border border-gray-300 rounded-lg" required />
              </div>

              <div>
                <label htmlFor="abono-nota" className="block text-sm font-medium text-gray-700 mb-1">Nota (opcional)</label>
                <textarea id="abono-nota" value={nota} onChange={e => setNota(e.target.value)} placeholder="Observacion..." rows={2}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg" />
              </div>

              {montoValido && (
                <p className="rounded-lg border border-green-300 bg-green-50 p-2 text-xs text-green-800" data-testid="abono-efecto">
                  {metodo === 'EFECTIVO'
                    ? <>Entra a la caja de hoy: el efectivo del cierre sube <b>{formatCurrency(montoNum)}</b>. Pendiente después: <b>{formatCurrency(quedaria)}</b>.</>
                    : <>No suma a la caja (se informa aparte en el cierre). Pendiente después: <b>{formatCurrency(quedaria)}</b>.</>}
                </p>
              )}
              {error && <p className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert" data-testid="abono-error">{error}</p>}

              <div className="flex gap-3 pt-2">
                <button type="button" onClick={onClose} className="flex-1 px-4 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition">Cancelar</button>
                <button type="submit" data-testid="abono-revisar" className="flex-1 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition">Registrar Abono</button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  )
}
