'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { etiquetaMetodoGasto, MEDIOS_GASTO } from '@/lib/gastos-medios'
import { ConfirmarDescarte } from './confirmar-descarte'

const importe = z.union([z.number().finite(), z.string().regex(/^-?\d+(?:\.\d+)?$/)])
const ConsultaSchema = z.object({
  success: z.literal(true), original: z.object({ version: z.number().int(), monto: importe, fecha: z.string() }),
  vigente: z.object({ monto: importe, metodoPago: z.string().nullable(), revisionAjuste: z.number().int(), anuladoPorAjuste: z.boolean() }),
  puedeAjustar: z.boolean(), origenVerificable: z.boolean(), originalCompatible: z.boolean(),
  evidenciaCierre: z.object({ estado: z.enum(['VERIFICABLE', 'NO_VERIFICABLE']) }),
  historial: z.array(z.object({ id: z.string(), revision: z.number(), tipo: z.string(), montoAnterior: importe, montoNuevo: importe,
    metodoAnterior: z.string().nullable(), metodoNuevo: z.string().nullable(), motivo: z.string(), evidencia: z.string(), createdAt: z.string(),
    autorizadoPor: z.object({ nombre: z.string(), username: z.string() }) })),
  total: z.number().int(), page: z.number().int(), totalPages: z.number().int(),
})
type Consulta = z.infer<typeof ConsultaSchema>
const FalloSchema = z.object({ error: z.object({ message: z.string() }) })
export const monedaGasto = (n: number) => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(n)
const tamanoImporte = (n: number) => monedaGasto(n).length > 12 ? 'text-sm sm:text-lg' : 'text-lg'
const fecha = (s: string) => new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', dateStyle: 'short', timeStyle: 'short' }).format(new Date(s))

export function CorreccionesGasto({ gastoId, onChanged, onDirtyChange, onSavingChange }: {
  gastoId: string; onChanged: () => void; onDirtyChange: (dirty: boolean) => void; onSavingChange: (saving: boolean) => void
}) {
  const [datos, setDatos] = useState<Consulta | null>(null)
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [paso, setPaso] = useState<'CONSULTA' | 'FORMULARIO' | 'CONFIRMACION'>('CONSULTA')
  const [tipo, setTipo] = useState('IMPORTE')
  const [monto, setMonto] = useState('')
  const [metodo, setMetodo] = useState('')
  const [motivo, setMotivo] = useState('')
  const [evidencia, setEvidencia] = useState('')
  const [confirmado, setConfirmado] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [conflicto, setConflicto] = useState(false)
  const [ambiguo, setAmbiguo] = useState(false)
  const [descartar, setDescartar] = useState(false)
  const secuencia = useRef(0)
  const envio = useRef(false)
  const solicitud = useRef<string | null>(null)

  const cargar = useCallback(async (page = 1, signal?: AbortSignal) => {
    const actual = ++secuencia.current
    try {
      const res = await fetch(`/api/gastos/${encodeURIComponent(gastoId)}/ajustes?page=${page}`, { cache: 'no-store', signal })
      const body: unknown = await res.json()
      if (!res.ok) { const f = FalloSchema.safeParse(body); throw new Error(f.success ? f.data.error.message : 'No se pudo consultar el historial.') }
      const parsed = ConsultaSchema.parse(body)
      if (actual === secuencia.current && !signal?.aborted) { setDatos(parsed); setError(null); return true }
      return false
    } catch (e) {
      if (actual === secuencia.current && !signal?.aborted) setError(e instanceof Error && !(e instanceof z.ZodError) ? e.message : 'La consulta no contiene datos verificables.')
      return false
    } finally { if (actual === secuencia.current && !signal?.aborted) setCargando(false) }
  }, [gastoId])
  useEffect(() => {
    const controller = new AbortController()
    queueMicrotask(() => { if (!controller.signal.aborted) void cargar(1, controller.signal) })
    return () => controller.abort()
  }, [cargar])

  function iniciar() {
    if (!datos?.puedeAjustar) return
    solicitud.current = null
    setTipo('IMPORTE'); setMonto(String(datos.vigente.monto)); setMetodo(datos.vigente.metodoPago ?? '')
    setMotivo(''); setEvidencia(''); setConfirmado(false); setError(null); setConflicto(false); setAmbiguo(false)
    setPaso('FORMULARIO'); onDirtyChange(true)
  }
  function cancelar() { setPaso('CONSULTA'); setDescartar(false); onDirtyChange(false); setError(null) }
  async function consultarActual() {
    setCargando(true)
    if (await cargar()) {
      setPaso('CONSULTA'); onDirtyChange(false); setConflicto(false); setAmbiguo(false); solicitud.current = null
    }
  }
  const montoNuevo = tipo === 'ANULAR' ? 0 : tipo === 'MEDIO' ? Number(datos?.vigente.monto) : Number(monto)
  const numeroValido = tipo !== 'IMPORTE' || (/^\d{1,8}(?:\.\d{1,2})?$/.test(monto) && montoNuevo > 0 && montoNuevo <= 99_999_999.99)
  function revisar(e: React.FormEvent) {
    e.preventDefault()
    if (!datos || !numeroValido || !confirmado || motivo.trim().length < 5 || evidencia.trim().length < 3 || (tipo === 'MEDIO' && !MEDIOS_GASTO.some(m => m === metodo))) {
      setError('Revisa el importe, medio, motivo, evidencia y confirmación.'); return
    }
    setPaso('CONFIRMACION'); setError(null)
  }
  async function guardar() {
    if (!datos || envio.current || conflicto) return
    if (!solicitud.current) solicitud.current = JSON.stringify({ solicitudId: crypto.randomUUID(), revision: datos.vigente.revisionAjuste,
      versionGasto: datos.original.version, tipo, motivo: motivo.trim(), evidencia: evidencia.trim(), confirmarRegistroOriginal: true,
      ...(tipo === 'IMPORTE' ? { monto } : tipo === 'MEDIO' ? { metodoPago: metodo } : {}) })
    envio.current = true; setGuardando(true); onSavingChange(true); setError(null)
    try {
      const res = await fetch(`/api/gastos/${encodeURIComponent(gastoId)}/ajustes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: solicitud.current })
      const body: unknown = await res.json()
      if (!res.ok) {
        const f = FalloSchema.safeParse(body)
        if (res.status === 409) setConflicto(true)
        if (res.status >= 500) { setAmbiguo(true); onDirtyChange(false) }
        else solicitud.current = null
        throw new Error(f.success ? f.data.error.message : 'No se pudo confirmar el registro.')
      }
      const resultado = z.object({ success: z.literal(true) }).parse(body)
      if (!resultado.success) throw new Error('Respuesta no verificable.')
      solicitud.current = null; setAmbiguo(false); setPaso('CONSULTA'); onDirtyChange(false)
      toast.success('Ajuste registrado con trazabilidad. El cierre guardado se conserva.')
      onChanged(); await cargar()
    } catch (e) {
      // Una respuesta perdida conserva EXACTAMENTE la solicitud para recuperarla sin duplicar.
      if (!(e instanceof Error)) setError('No se pudo confirmar la operación.')
      else setError(e instanceof z.ZodError || e instanceof SyntaxError || e instanceof TypeError ? 'No pudimos confirmar el guardado. Reintenta la misma solicitud o consulta el historial.' : e.message)
      if (solicitud.current) { setAmbiguo(true); onDirtyChange(false) }
    } finally { envio.current = false; setGuardando(false); onSavingChange(false) }
  }
  const aviso = <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
    <strong>Corrección del registro, con trazabilidad.</strong><p className="mt-1">Conserva el original y el cierre. No registra una devolución de dinero ni una entrada en la caja de hoy.</p>
  </div>
  const resumen = datos && <div className="rounded-xl border border-slate-200 p-4">
    <h3 className="font-semibold">{paso === 'CONSULTA' ? 'Registro vigente' : 'Qué cambiaría en el registro'}</h3>
    <div className="mt-3 grid grid-cols-1 min-[380px]:grid-cols-2 gap-2 text-sm">
      <div className="rounded-lg bg-slate-50 p-3"><span className="text-xs text-slate-600">{paso === 'CONSULTA' ? 'Importe original' : 'Vigente antes del ajuste'}</span><p className={`mt-1 whitespace-nowrap font-bold tabular-nums ${tamanoImporte(Number(paso === 'CONSULTA' ? datos.original.monto : datos.vigente.monto))}`}>{monedaGasto(Number(paso === 'CONSULTA' ? datos.original.monto : datos.vigente.monto))}</p></div>
      <div className="rounded-lg bg-slate-50 p-3"><span className="text-xs text-slate-600">{paso === 'CONSULTA' ? 'Importe vigente' : 'Importe tras el ajuste'}</span><p className={`mt-1 whitespace-nowrap font-bold tabular-nums ${tamanoImporte(Number(paso === 'CONSULTA' ? datos.vigente.monto : montoNuevo))}`}>{paso === 'CONSULTA' || numeroValido ? monedaGasto(Number(paso === 'CONSULTA' ? datos.vigente.monto : montoNuevo)) : 'Por completar'}</p></div>
    </div>
    <p className="mt-3 text-sm">{paso === 'CONSULTA' ? etiquetaMetodoGasto(datos.vigente.metodoPago) : tipo === 'MEDIO' ? `${etiquetaMetodoGasto(datos.vigente.metodoPago)} → ${etiquetaMetodoGasto(metodo)}` : numeroValido ? `Cambio del registro: ${monedaGasto(montoNuevo - Number(datos.vigente.monto))}` : 'Completa el importe.'}</p>
    {datos.vigente.anuladoPorAjuste && paso === 'CONSULTA' && <p className="mt-2 text-sm font-semibold">Registro anulado mediante ajuste. El original se conserva.</p>}
    <p className="mt-2 text-xs text-slate-600">La corrección no representa dinero recibido hoy ni un saldo de caja.</p>
  </div>
  return <section className="space-y-4 border-t border-slate-200 pt-4" aria-label="Correcciones del gasto cerrado" data-testid="gasto-ajustes">
    {cargando && <p role="status" className="text-sm text-slate-600">Consultando el gasto y su historial…</p>}
    {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}
    {ambiguo && <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">No pudimos confirmar si quedó registrado. Reintenta la misma solicitud o consulta la versión vigente antes de iniciar otra corrección.</p>}
    {datos?.evidenciaCierre.estado === 'NO_VERIFICABLE' && <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950"><strong>Participación en el cierre: no verificable.</strong> El cierre antiguo no tiene un desglose suficiente para confirmar si incluyó este gasto. No se calculará una diferencia atribuida al cierre.</p>}
    {!cargando && !datos && <Button variant="outline" onClick={() => { setCargando(true); void cargar() }}>Reintentar consulta</Button>}
    {datos && <>
      {paso === 'CONSULTA' ? <>
        {datos.vigente.revisionAjuste > 0 && resumen}
        {datos.puedeAjustar ? <Button onClick={iniciar} disabled={cargando}>Registrar ajuste</Button> : <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">{!datos.originalCompatible ? 'El registro original cambió fuera del procedimiento. Requiere conciliación antes de otro ajuste.' : !datos.origenVerificable ? 'No se puede verificar un gasto operativo corregible. Revisa su procedencia.' : 'Solo un administrador puede registrar ajustes de jornadas cerradas.'}</p>}
        <details><summary className="cursor-pointer py-3 font-semibold">Historial de ajustes ({datos.total})</summary>
          {datos.total === 0 ? <p className="text-sm text-slate-600">No hay ajustes registrados para este gasto.</p> : <div className="space-y-3">{datos.historial.map(a => <article key={a.id} className="rounded-xl border border-slate-200 p-3 text-sm">
            <p className="font-semibold">Revisión {a.revision} · {a.tipo === 'MEDIO' ? 'Medio de pago' : a.tipo === 'ANULAR' ? 'Anulación del registro' : 'Importe'}</p>
            <p>{monedaGasto(Number(a.montoAnterior))} → {monedaGasto(Number(a.montoNuevo))}</p>
            {a.metodoAnterior !== a.metodoNuevo && <p>{etiquetaMetodoGasto(a.metodoAnterior)} → {etiquetaMetodoGasto(a.metodoNuevo)}</p>}
            <p className="mt-2 break-words"><strong>Motivo:</strong> {a.motivo}</p><p className="break-words"><strong>Evidencia:</strong> {a.evidencia}</p>
            <p className="mt-2 text-xs text-slate-600">Registró {a.autorizadoPor.nombre || a.autorizadoPor.username} · {fecha(a.createdAt)} (Bogotá)</p>
          </article>)}</div>}
          {datos.totalPages > 1 && <nav aria-label="Páginas del historial" className="mt-3 flex flex-wrap items-center gap-2">
            <Button variant="outline" disabled={cargando || datos.page === 1} onClick={() => { setCargando(true); void cargar(datos.page - 1) }}>Anterior</Button><span className="text-sm">{datos.page} / {datos.totalPages}</span><Button variant="outline" disabled={cargando || datos.page >= datos.totalPages} onClick={() => { setCargando(true); void cargar(datos.page + 1) }}>Siguiente</Button>
          </nav>}
        </details>
      </> : <>
        {aviso}
        {paso === 'FORMULARIO' ? <form onSubmit={revisar} className="space-y-4">
          <fieldset disabled={guardando || conflicto || ambiguo} className="space-y-4">
            <div><label className="mb-1 block text-sm font-semibold" htmlFor="ajuste-tipo">¿Qué necesitas corregir?</label><select id="ajuste-tipo" className="min-h-11 w-full rounded-lg border p-2" value={tipo} onChange={e => { setTipo(e.target.value); setConfirmado(false) }}><option value="IMPORTE">Importe que quedó mal registrado</option><option value="MEDIO">Medio de pago que quedó mal registrado</option><option value="ANULAR">Duplicado o dinero que nunca salió</option></select></div>
            {tipo === 'IMPORTE' && <div><label htmlFor="ajuste-monto" className="mb-1 block text-sm font-semibold">Importe realmente desembolsado ese día</label><input id="ajuste-monto" required type="number" min="0.01" max="99999999.99" step="0.01" inputMode="decimal" className="min-h-11 w-full rounded-lg border p-2" value={monto} onChange={e => setMonto(e.target.value)} /><p className="mt-1 text-xs text-slate-600">Según el comprobante original. No incluye devoluciones posteriores.</p></div>}
            {tipo === 'MEDIO' && <div><label htmlFor="ajuste-medio" className="mb-1 block text-sm font-semibold">Medio realmente usado ese día</label><select id="ajuste-medio" required className="min-h-11 w-full rounded-lg border p-2" value={metodo} onChange={e => setMetodo(e.target.value)}><option value="" disabled>Selecciona un medio</option>{MEDIOS_GASTO.map(m => <option key={m} value={m}>{etiquetaMetodoGasto(m)}</option>)}</select></div>}
            {tipo === 'ANULAR' && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">El importe vigente sería $0; el original y el cierre se conservan. Identifica el registro válido en la evidencia si es un duplicado.</p>}
            <div><label htmlFor="ajuste-evidencia" className="mb-1 block text-sm font-semibold">Referencia del comprobante o registro válido</label><input id="ajuste-evidencia" required minLength={3} maxLength={500} className="min-h-11 w-full rounded-lg border p-2" value={evidencia} onChange={e => setEvidencia(e.target.value)} /></div>
            <div><label htmlFor="ajuste-motivo" className="mb-1 block text-sm font-semibold">Motivo de la corrección</label><textarea id="ajuste-motivo" required minLength={5} maxLength={450} rows={3} className="w-full rounded-lg border p-2" value={motivo} onChange={e => setMotivo(e.target.value)} /></div>
            {resumen}<label className="flex items-start gap-2 text-sm"><input type="checkbox" required className="mt-0.5 h-5 w-5 shrink-0" checked={confirmado} onChange={e => setConfirmado(e.target.checked)} /><span>Confirmo que la evidencia respalda el desembolso original y que no estoy registrando una devolución posterior.</span></label>
          </fieldset>
          <div className="flex flex-wrap gap-2"><Button variant="outline" type="button" disabled={guardando || ambiguo} onClick={() => setDescartar(true)}>Cancelar ajuste</Button><Button type="submit" disabled={guardando || conflicto || ambiguo || !confirmado}>Revisar ajuste</Button></div>
        </form> : <div className="space-y-4">
          {resumen}<div className="rounded-xl border p-3 text-sm"><p className="break-words"><strong>Evidencia:</strong> {evidencia}</p><p className="mt-2 break-words"><strong>Motivo:</strong> {motivo}</p><p className="mt-2">Se registrará con el administrador de tu sesión y la fecha actual de Bogotá.</p></div>
          <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={guardando || ambiguo} onClick={() => setPaso('FORMULARIO')}>Volver a revisar</Button><Button disabled={guardando || conflicto} onClick={() => void guardar()}>{guardando ? 'Guardando…' : ambiguo ? 'Reintentar misma solicitud' : 'Registrar ajuste'}</Button></div>
        </div>}
        {(conflicto || ambiguo) && <Button variant="outline" disabled={guardando} onClick={() => void consultarActual()}>Consultar versión vigente</Button>}
      </>}
    </>}
    <ConfirmarDescarte open={descartar} onSeguirEditando={() => setDescartar(false)} onDescartar={cancelar} />
  </section>
}
