'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'

interface Autorizacion {
  id: string
  porcentaje: number
  referencia: string
  registradaAt: string
  registradaPor: string | null
  revocadaAt: string | null
}

const PORCENTAJES = [30, 40, 50] as const

/**
 * #569: autorización escrita del trabajador para descontar parte de sus pagos a deudas con plan en días.
 * La registran ADMIN y ASISTENTE; la nueva reemplaza a la vigente y la anterior queda en el historial.
 * Sin autorización vigente, el pago se hace completo y se avisa.
 */
export default function AutorizacionDescuentoPanel({ trabajadorId, puedeEditar }: { trabajadorId: string; puedeEditar: boolean }) {
  const [vigente, setVigente] = useState<Autorizacion | null>(null)
  const [cargando, setCargando] = useState(true)
  const [errorCarga, setErrorCarga] = useState(false)
  const [porcentaje, setPorcentaje] = useState<number>(40)
  const [referencia, setReferencia] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [errorForm, setErrorForm] = useState<string | null>(null)
  const [abierto, setAbierto] = useState(false)

  const cargar = useCallback(async () => {
    setCargando(true)
    setErrorCarga(false)
    try {
      const res = await fetch(`/api/trabajadores/${trabajadorId}/autorizacion-descuento`)
      if (!res.ok) throw new Error('carga')
      const data: { vigente: Autorizacion | null } = await res.json()
      setVigente(data.vigente)
    } catch {
      setErrorCarga(true)
    } finally {
      setCargando(false)
    }
  }, [trabajadorId])

  useEffect(() => {
    // Fetch al montar / cambiar de trabajador: efecto de red, no derivable en el render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void cargar()
  }, [cargar])

  async function guardar(e: React.FormEvent) {
    e.preventDefault()
    if (guardando) return
    if (referencia.trim().length < 5) { setErrorForm('La referencia es obligatoria (mín. 5 caracteres).'); return }
    setGuardando(true)
    setErrorForm(null)
    try {
      const res = await fetch(`/api/trabajadores/${trabajadorId}/autorizacion-descuento`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ porcentaje, referencia: referencia.trim() }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => null)
        throw new Error(data?.error?.message ?? 'No se pudo guardar. Nada cambió; puedes reintentar.')
      }
      toast.success(`Autorización registrada: ${porcentaje} %.`)
      setReferencia('')
      setAbierto(false)
      await cargar()
    } catch (err) {
      setErrorForm(err instanceof Error ? err.message : 'No se pudo guardar. Nada cambió; puedes reintentar.')
    } finally {
      setGuardando(false)
    }
  }

  async function revocar() {
    if (guardando) return
    setGuardando(true)
    try {
      const res = await fetch(`/api/trabajadores/${trabajadorId}/autorizacion-descuento`, { method: 'DELETE' })
      if (!res.ok) throw new Error('revocar')
      toast.success('Autorización revocada. Desde ahora no se descuenta.')
      await cargar()
    } catch {
      toast.error('No se pudo revocar. Nada cambió; puedes reintentar.')
    } finally {
      setGuardando(false)
    }
  }

  return (
    <section className="mb-4 rounded-xl border border-gray-200 bg-white p-4" data-testid="autorizacion-descuento">
      <h3 className="text-sm font-semibold text-gray-800">Autorización de descuento</h3>
      {cargando ? (
        <p className="mt-2 text-sm text-gray-500">Cargando…</p>
      ) : errorCarga ? (
        <p role="alert" className="mt-2 text-sm text-red-700">No se pudo cargar la autorización. <button type="button" className="underline" onClick={() => void cargar()}>Reintentar</button></p>
      ) : vigente ? (
        <div className="mt-2 text-sm text-gray-700" data-testid="autorizacion-vigente">
          <p><b>{vigente.porcentaje} %</b> de cada pago a deudas con plan en días.</p>
          <p className="text-xs text-gray-500">Referencia: {vigente.referencia} · {vigente.registradaPor ?? '—'} · {new Date(vigente.registradaAt).toLocaleDateString('es-CO')}</p>
        </div>
      ) : (
        <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900" data-testid="autorizacion-ninguna">
          Sin autorización registrada: no se descuenta nada de sus pagos; se le paga completo.
        </p>
      )}

      {puedeEditar && !cargando && !errorCarga && (
        abierto ? (
          <form onSubmit={guardar} className="mt-3 space-y-3" data-testid="autorizacion-form">
            <div role="radiogroup" aria-label="Porcentaje" className="flex gap-2">
              {PORCENTAJES.map((p) => (
                <button key={p} type="button" role="radio" aria-checked={porcentaje === p} disabled={guardando} onClick={() => setPorcentaje(p)}
                  className={`min-h-11 flex-1 rounded-lg border px-3 text-sm font-medium ${porcentaje === p ? 'border-blue-600 bg-blue-50 ring-1 ring-blue-600' : 'bg-white'}`}>{p} %</button>
              ))}
            </div>
            <label className="block text-sm text-gray-700">
              Referencia escrita (obligatoria)
              <input value={referencia} onChange={(e) => setReferencia(e.target.value)} maxLength={300} disabled={guardando} placeholder="Ej: Carta firmada 8 dic · F-0130"
                className="mt-1 min-h-11 w-full rounded-lg border border-gray-300 px-3" data-testid="autorizacion-referencia" />
            </label>
            <p className="text-xs text-gray-500">Registrarla reemplaza la vigente (queda en el historial). No se infiere de entregar ni convertir fiados.</p>
            {errorForm && <p role="alert" className="text-sm text-red-700">{errorForm}</p>}
            <div className="flex gap-2">
              <button type="button" disabled={guardando} onClick={() => { setAbierto(false); setErrorForm(null) }} className="min-h-11 flex-1 rounded-lg bg-gray-100 text-sm">Cancelar</button>
              <button type="submit" disabled={guardando} className="min-h-11 flex-1 rounded-lg bg-blue-600 text-sm font-medium text-white disabled:opacity-50" data-testid="autorizacion-guardar">{guardando ? 'Guardando…' : 'Guardar autorización'}</button>
            </div>
          </form>
        ) : (
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={() => { setAbierto(true); setPorcentaje(vigente?.porcentaje ?? 40) }} className="min-h-11 rounded-lg bg-blue-600 px-4 text-sm font-medium text-white" data-testid="autorizacion-abrir">{vigente ? 'Cambiar' : 'Registrar autorización'}</button>
            {vigente && <button type="button" disabled={guardando} onClick={() => void revocar()} className="min-h-11 rounded-lg border border-gray-300 px-4 text-sm" data-testid="autorizacion-revocar">Revocar</button>}
          </div>
        )
      )}
    </section>
  )
}
