'use client'

import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { formatCurrency } from '@/lib/utils'
import { calcularEntregaRedondeo } from '@/lib/redondeo-pago'
import { etiquetaSaldoAnterior, leerVistaRedondeo, leyendaSaldoQueda } from '@/components/redondeo-pago'
import { ConfirmarPagoSueldo, type VistaDescuento } from './confirmar-pago-comision'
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

 type Previa = { estado: 'cargando' | 'ok' | 'error'; datos: VistaDescuento | null }

/** #1029 HU-06 parte 2: lo que se entregaría con el saldo que trae la fila (la ventana lo vuelve a pedir al servidor). */
function entregaDeFila(s: Sueldo, medio: Medio): number | null {
  if (s.saldoRedondeo === undefined || s.monto < 0) return null
  const r = calcularEntregaRedondeo({
    netoCentavos: Math.round(s.monto * 100), saldoAnteriorCentavos: Math.round(s.saldoRedondeo * 100),
    metodo: medio === 'FUERA_DE_CAJA' ? 'EFECTIVO' : medio,
  })
  return r.entregadoCentavos / 100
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
  // #1264: en sueldo no hay clave de reintento: tras un envío incierto, la observación queda en solo lectura
  // y el reintento puede responder «ya pagada»; se refresca y se muestra el registro real.
  const [incierto, setIncierto] = useState(false)
  const [previa, setPrevia] = useState<Previa>({ estado: 'cargando', datos: null })
  const enCurso = useRef(false)
  const pedido = useRef(0)
  const llave = (s: Sueldo) => `${s.trabajadorId}|${s.fecha}`
  const medioDe = (s: Sueldo): Medio => medios[llave(s)] ?? (s.fueraDeCaja ? 'FUERA_DE_CAJA' : 'EFECTIVO')

  // #1029 HU-06 parte 2: el servidor calcula lo que se entrega (saldo de redondeo aplicado; efectivo a la centena). El pago manda
  // lo que se mostró y, si algo cambió entre tanto, el servidor responde 409 sin pagar y aquí se vuelve a pedir la cuenta.
  const cargarPrevia = useCallback(async (s: Sueldo, medio: Medio) => {
    const n = ++pedido.current
    setPrevia({ estado: 'cargando', datos: null })
    try {
      const metodo = medio === 'FUERA_DE_CAJA' ? 'EFECTIVO' : medio
      const res = await fetch(`/api/nomina/redondeo?trabajadorId=${encodeURIComponent(s.trabajadorId)}&fecha=${s.fecha}&metodo=${metodo}`)
      const cuerpo = await res.json().catch(() => null) as { neto?: unknown; redondeo?: unknown } | null
      const redondeo = leerVistaRedondeo(cuerpo?.redondeo)
      if (n !== pedido.current) return
      if (!res.ok || !redondeo || typeof cuerpo?.neto !== 'number') { setPrevia({ estado: 'error', datos: null }); return }
      setPrevia({ estado: 'ok', datos: { bruto: cuerpo.neto, descuento: 0, neto: cuerpo.neto, vencidoSinCobrar: 0, autorizacion: null, sinAutorizacionConDeuda: false, redondeo } })
    } catch {
      if (n === pedido.current) setPrevia({ estado: 'error', datos: null })
    }
  }, [])

  const confirmar = async (fechaPago: string, motivoFecha: string, observacion: string) => {
    if (!revision || enCurso.current || !puedePagar || diaCerrado) return
    const vista = previa.estado === 'ok' ? previa.datos?.redondeo : undefined
    if (!vista) return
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
          ...(observacion.trim() ? { observacion: observacion.trim() } : {}),
          saldoEsperado: vista.saldoAnterior, entregadoEsperado: vista.entregado,
        }),
      })
      if (res.ok) {
        const cuerpo = await res.json().catch(() => null) as { entregado?: number | null; saldoRedondeo?: number | null } | null
        const entregado = typeof cuerpo?.entregado === 'number' ? cuerpo.entregado : vista.entregado
        const leyenda = typeof cuerpo?.saldoRedondeo === 'number' ? leyendaSaldoQueda(cuerpo.saldoRedondeo) : null
        const como = medio === 'EFECTIVO' ? `en efectivo. Resta de la caja del ${fechaLegible(fechaPago)}` : medio === 'FUERA_DE_CAJA' ? 'en efectivo por fuera de la caja' : `por ${ETIQUETAS[medio]}`
        toast.success(`Sueldo pagado a ${s.nombre}: ${formatCurrency(entregado)} ${como}.${leyenda ? ` ${leyenda}.` : ''}`)
        setIncierto(false)
        setRevision(null)
        onPagado()
      } else {
        const cuerpo = await res.json().catch(() => null) as { error?: { message?: string; code?: string; impacto?: { entregado?: number } } } | null
        const mensaje = cuerpo?.error?.message ?? 'No se pudo pagar el sueldo'
        if (res.status === 409 && (cuerpo?.error?.code === 'SUELDO_NO_PENDIENTE' || /ya está pagada|ya estaba/i.test(mensaje))) {
          // #1264: «ya pagada» no prueba que este intento escribió la nota; se refresca y se muestra el registro
          // real en Nómina. El modal queda abierto con el aviso (la nota visible no es prueba de lo guardado).
          // El mensaje del servidor se sigue avisando con toast (contrato existente de la pantalla).
          setIncierto(true)
          setError('Esta nómina ya estaba registrada como pagada. Se actualizó la pantalla con el registro guardado; revisa allí la observación que quedó. No se registró otro pago.')
          toast.error(mensaje)
          onPagado()
          return
        }
        if (res.status === 409 && cuerpo?.error?.code === 'SALDO_REDONDEO_CAMBIO') {
          const nuevo = cuerpo.error.impacto?.entregado
          setError(`Lo que se entrega a ${s.nombre} cambió mientras mirabas la pantalla (saldo de redondeo o descuentos de la nómina). No se pagó nada.${typeof nuevo === 'number' ? ` Ahora se entregan ${formatCurrency(nuevo)}.` : ''} Revisa las cifras nuevas.`)
          void cargarPrevia(s, medio)
          return
        }
        if (res.status === 400 || res.status === 422) { setError(mensaje); return }
        if (res.status >= 500) {
          // #1264: se conserva el modal y el texto; la nota pasa a solo lectura.
          setIncierto(true)
          setError('No sabemos si el pago se registró. Reintenta desde aquí; si ya estaba pagado, te mostraremos el registro guardado tal como quedó.')
          return
        }
        toast.error(mensaje)
        setRevision(null)
        onPagado()
      }
    } catch {
      // #1264: sin respuesta, no se sabe si se guardó: se conserva el texto y la nota queda en solo lectura.
      setIncierto(true)
      setError('No sabemos si el pago se registró. Reintenta desde aquí; si ya estaba pagado, te mostraremos el registro guardado tal como quedó.')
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
            <div className="ml-12 flex flex-wrap items-center gap-1 sm:ml-0 sm:flex-col sm:items-end">
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900">
                Pendiente{s.fueraDeCaja ? ' · por fuera de la caja' : ''}
              </span>
              {s.saldoRedondeo !== undefined && etiquetaSaldoAnterior(s.saldoRedondeo) && (
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${s.saldoRedondeo > 0 ? 'bg-blue-100 text-blue-800' : 'bg-amber-100 text-amber-900'}`} data-testid={`sueldo-saldo-${s.trabajadorId}`}>
                  {etiquetaSaldoAnterior(s.saldoRedondeo)}
                </span>
              )}
            </div>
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
              <Button size="sm" className="bg-green-600 hover:bg-green-700" disabled={pagando} onClick={() => { setError(null); setIncierto(false); setRevision({ sueldo: s, medio: medioDe(s) }); void cargarPrevia(s, medioDe(s)) }} data-testid={`pagar-sueldo-${s.trabajadorId}`}>
                {pagando && revision?.sueldo === s ? 'Pagando…' : `Pagar ${formatCurrency(entregaDeFila(s, medioDe(s)) ?? s.monto)}`}
              </Button>
              <span className="text-[11px] text-slate-500" data-testid={`sueldo-explica-${s.trabajadorId}`}>{explicacionFila(s, medioDe(s))}</span>
            </div>
          )}
        </div>
      ))}
      {!puedePagar && !diaCerrado && <p className="text-xs text-slate-500">Solo un administrador puede registrar el pago de estos sueldos.</p>}
      {revision && puedePagar && !diaCerrado && <ConfirmarPagoSueldo
        key={llave(revision.sueldo)} id={`${revision.sueldo.trabajadorId}-${revision.sueldo.fecha}`}
        nombre={revision.sueldo.nombre} monto={revision.sueldo.monto} fechaTrabajo={revision.sueldo.fecha}
        medio={ETIQUETAS[revision.medio]} fechaInicial="" ocupado={pagando} error={error} incierto={incierto}
        descuento={{ ...previa, onReintentar: () => { void cargarPrevia(revision.sueldo, revision.medio) } }}
        onClose={() => { setRevision(null); setError(null); setIncierto(false); if (error) onPagado() }} onConfirmar={confirmar}
      />}
    </div>
  )
}

/** Texto bajo el botón: de dónde sale el número del botón y si resta de la caja. */
function explicacionFila(s: Sueldo, medio: Medio): string {
  const caja = medio === 'EFECTIVO' ? 'Confirmarás de qué día salió el efectivo.' : 'No resta de la caja.'
  const entrega = entregaDeFila(s, medio)
  if (entrega === null || s.saldoRedondeo === undefined) return caja
  const saldo = Math.round(s.saldoRedondeo * 100)
  const conSaldo = saldo === 0 ? '' : saldo > 0 ? ` + ${formatCurrency(s.saldoRedondeo)} a su favor` : ` − ${formatCurrency(-s.saldoRedondeo)} que debe`
  if (Math.round(entrega * 100) === Math.round(s.monto * 100)) return caja
  const como = medio === 'EFECTIVO' || medio === 'FUERA_DE_CAJA' ? `redondeado a ${formatCurrency(entrega)}` : `exacto: ${formatCurrency(entrega)}`
  return `Sueldo ${formatCurrency(s.monto)}${conSaldo}, ${como}. ${caja}`
}
