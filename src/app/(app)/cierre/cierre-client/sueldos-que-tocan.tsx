'use client'

import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { formatCurrency } from '@/lib/utils'
import { ConfirmarPagoSueldo } from './confirmar-pago-comision'
import type { CierreData } from './types'

type Sueldo = NonNullable<CierreData['sueldosQueTocan']>[number]
type Medio = 'EFECTIVO' | 'NEQUI' | 'TRANSFERENCIA' | 'DAVIPLATA' | 'FUERA_DE_CAJA'

const ETIQUETAS: Record<Medio, string> = {
  EFECTIVO: 'Efectivo de la caja',
  NEQUI: 'Nequi',
  TRANSFERENCIA: 'Transferencia',
  DAVIPLATA: 'Daviplata',
  FUERA_DE_CAJA: 'Por fuera de la caja',
}

const fechaLegible = (f: string) => new Date(`${f}T12:00:00-05:00`).toLocaleDateString('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'long' })

/** #644 / #1029: confirmar explícitamente la fecha efectiva, incluso si no sale de caja. */
export function SueldosQueTocan({ sueldos, puedePagar, diaCerrado, onPagado }: {
  sueldos: Sueldo[]
  puedePagar: boolean
  diaCerrado: boolean
  onPagado: () => void
}) {
  const [pagando, setPagando] = useState(false)
  const [medios, setMedios] = useState<Record<string, Medio>>({})
  const [revision, setRevision] = useState<{ sueldo: Sueldo; medio: Medio } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const enCurso = useRef(false)
  const llave = (s: Sueldo) => `${s.trabajadorId}|${s.fecha}`
  const medioDe = (s: Sueldo): Medio => medios[llave(s)] ?? (s.fueraDeCaja ? 'FUERA_DE_CAJA' : 'EFECTIVO')

  const confirmar = async (fechaPago: string, motivoFecha: string) => {
    if (!revision || enCurso.current || !puedePagar || diaCerrado) return
    const { sueldo: s, medio } = revision
    enCurso.current = true
    setPagando(true)
    setError(null)
    try {
      const res = await fetch('/api/nomina/sueldo/pagar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trabajadorId: s.trabajadorId, fecha: s.fecha,
          metodo: medio === 'FUERA_DE_CAJA' ? 'EFECTIVO' : medio,
          fueraDeCaja: medio === 'FUERA_DE_CAJA',
          fechaPago, ...(motivoFecha ? { motivoFecha } : {}),
        }),
      })
      if (res.ok) {
        toast.success(`Sueldo pagado a ${s.nombre}${medio === 'EFECTIVO' ? `. Resta de la caja del ${fechaLegible(fechaPago)}.` : ''}`)
        setRevision(null)
        onPagado()
      } else {
        const cuerpo = await res.json().catch(() => null)
        const mensaje = cuerpo?.error?.message ?? 'No se pudo pagar el sueldo'
        if (res.status === 400 || res.status === 422) { setError(mensaje); return }
        toast.error(mensaje)
        setRevision(null)
        onPagado()
      }
    } catch {
      setError('No se pudo comprobar el resultado del pago. Consulta Nómina antes de volver a registrarlo.')
    } finally {
      enCurso.current = false
      setPagando(false)
    }
  }

  if (sueldos.length === 0) return <p className="text-sm text-muted-foreground" data-testid="sueldos-vacio">No hay sueldos por pagar hoy.</p>

  return (
    <div className="space-y-2" data-testid="sueldos-que-tocan">
      {sueldos.map((s) => (
        <div key={llave(s)} className="rounded-xl border border-slate-200 bg-white p-3" data-testid={`sueldo-${s.trabajadorId}-${s.fecha}`}>
          <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
            <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-100 text-base">💼</span>
            <div className="min-w-[10rem] flex-1">
              <p className="font-bold text-slate-800">{s.nombre}</p>
              <p className="text-xs text-slate-500">Sueldo del {fechaLegible(s.fecha)} (toca hoy) · {formatCurrency(s.monto)}</p>
            </div>
            <span className="ml-12 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900 sm:ml-0">
              Pendiente{s.fueraDeCaja ? ' · por fuera de la caja' : ''}
            </span>
          </div>
          {puedePagar && !diaCerrado && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <select
                aria-label={`Con qué se paga a ${s.nombre}`}
                className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                value={medioDe(s)}
                disabled={pagando}
                onChange={(e) => setMedios({ ...medios, [llave(s)]: e.target.value as Medio })}
                data-testid={`sueldo-medio-${s.trabajadorId}`}
              >
                {(Object.keys(ETIQUETAS) as Medio[]).map((m) => <option key={m} value={m}>{ETIQUETAS[m]}</option>)}
              </select>
              <Button size="sm" className="bg-green-600 hover:bg-green-700" disabled={pagando} onClick={() => { setError(null); setRevision({ sueldo: s, medio: medioDe(s) }) }} data-testid={`pagar-sueldo-${s.trabajadorId}`}>
                {pagando && revision?.sueldo === s ? 'Pagando…' : `Pagar ${formatCurrency(s.monto)}`}
              </Button>
              <span className="text-[11px] text-slate-500">
                {medioDe(s) === 'EFECTIVO' ? 'Confirmarás de qué día salió el efectivo' : 'No resta de la caja'}
              </span>
            </div>
          )}
        </div>
      ))}
      {!puedePagar && !diaCerrado && <p className="text-xs text-slate-500">Solo un administrador puede registrar el pago de estos sueldos.</p>}
      {revision && puedePagar && !diaCerrado && <ConfirmarPagoSueldo
        key={llave(revision.sueldo)} id={`${revision.sueldo.trabajadorId}-${revision.sueldo.fecha}`}
        nombre={revision.sueldo.nombre} monto={revision.sueldo.monto} fechaTrabajo={revision.sueldo.fecha}
        medio={ETIQUETAS[revision.medio]} fechaInicial="" ocupado={pagando} error={error}
        onClose={() => { setRevision(null); setError(null); if (error) onPagado() }} onConfirmar={confirmar}
      />}
    </div>
  )
}
