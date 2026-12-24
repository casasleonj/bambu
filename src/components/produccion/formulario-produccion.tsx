'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { AyudaTermino } from '@/components/ui/ayuda-termino'
import { Desplegable } from '@/components/ui/desplegable'
import { cn } from '@/lib/utils'
import type { ClaveBodega, HuellaBodega, VistaBodega } from '@/lib/foto-bodega'
import { hayCargaSinVerificar, fechaProduccionSinVerificar, mensajeProduccionSinVerificar, esConflictoBodega } from '@/lib/foto-bodega'
import { fetchResilient } from '@/lib/fetch-resilient'
import { AcompanantesProduccion, EQUIPO_VACIO, equipoParaEnviar, erroresEquipo, repartoEnPantalla, type EquipoTurno } from './acompanantes-produccion'

export const TURNOS_PRODUCCION: { valor: string; etiqueta: string; icono: string }[] = [
  { valor: 'MANANA', etiqueta: 'Mañana', icono: '☀️' },
  { valor: 'TARDE', etiqueta: 'Tarde', icono: '🌤️' },
  { valor: 'NOCHE', etiqueta: 'Noche', icono: '🌙' },
  { valor: 'JORNADA', etiqueta: 'Jornada completa', icono: '🕗' },
]
const TURNOS = TURNOS_PRODUCCION

interface Sellador { id: string; nombre: string }

export interface FormularioProduccionProps {
  fecha: string
  /** Stock esperado del día SIN la producción que se va a registrar: inicial + producido − vendido − pérdidas. */
  esperadoPrevio: { agua: number; hielo: number; botellon: number }
  botellonesVendidos: number
  bodega?: VistaBodega
  onReleerBodega?: () => Promise<VistaBodega | undefined>
  errorBodega?: boolean
  /** Si hay producciones ya registradas ese día se ofrece cancelar el formulario abierto. */
  onCancelar?: () => void
  onGuardada: () => void
  /** Texto bajo el título (cada pantalla explica a dónde ir para revisar el detalle). */
  textoAyuda?: string
  /**
   * `cierre` (por omisión): el conteo final se pide siempre, como hasta hoy.
   * `produccion`: el conteo final es opcional y declara hasta cuándo cuenta (del turno / del día / aún no se cuenta).
   */
  modo?: 'cierre' | 'produccion'
}

export type AlcanceConteo = 'TURNO' | 'DIA' | 'NINGUNO'

const VACIO = {
  trabajadorId: '', turno: 'MANANA', prodAgua: 0, prodHielo: 0, finAgua: 0, finHielo: 0, botellones: 0, finBotellones: 0,
  filtAgua: 0, mermaAgua: 0, consAgua: 0, filtHielo: 0, mermaHielo: 0, consHielo: 0, obs: '',
}

/**
 * Formulario único de registro de producción (#630 F4A). Lo usan Cierre y Producción: es el MISMO flujo y escribe el MISMO
 * registro por `POST /api/produccion`. Una cifra de unidades buenas por producto.
 */
export function FormularioProduccion({ fecha, esperadoPrevio, botellonesVendidos, bodega, onReleerBodega, errorBodega, onCancelar, onGuardada, textoAyuda, modo = 'cierre' }: FormularioProduccionProps) {
  const hayProducciones = onCancelar !== undefined
  const [selladores, setSelladores] = useState<Sellador[]>([])
  const [form, setForm] = useState(VACIO)
  // #630 F4B-2: quién acompañó al sellador en el turno y cómo se paga.
  const [equipo, setEquipo] = useState<EquipoTurno>(EQUIPO_VACIO)
  const [tarifaEquipo, setTarifaEquipo] = useState<{ comPacaAgua: number; comPacaHielo: number } | null>(null)
  // #630 F4A: solo en modo producción el conteo final es opcional; «Aún no se cuenta» no es lo mismo que escribir 0.
  // Por omisión NO se cuenta: un conteo sin hacer no debe guardarse como 0 ni obligar a explicar una «diferencia» inexistente.
  const [alcance, setAlcance] = useState<AlcanceConteo>(modo === 'produccion' ? 'NINGUNO' : 'DIA')
  const [guardando, setGuardando] = useState(false)
  const [huellaContada, setHuellaContada] = useState<HuellaBodega | null>(null)
  const [conflictoBodega, setConflictoBodega] = useState(false)
  const [bodegaReleida, setBodegaReleida] = useState(false)
  const [conteosTocados, setConteosTocados] = useState<Partial<Record<ClaveBodega, boolean>>>({})
  const [revisandoBodega, setRevisandoBodega] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [errorSelladores, setErrorSelladores] = useState(false)
  const [intentosSelladores, setIntentosSelladores] = useState(0)
  // La misma clave en cada reintento del mismo borrador: una falla de red no duplica la producción.
  const claveRef = useRef<string | null>(null)

  useEffect(() => {
    if (selladores.length > 0) return
    const ctrl = new AbortController()
    void (async () => {
      try {
        const res = await fetch('/api/trabajadores?rol=SELLADOR&activo=true', { signal: ctrl.signal })
        const json = await res.json()
        setSelladores((json.trabajadores ?? []).map((t: { id: string; nombre: string }) => ({ id: t.id, nombre: t.nombre })))
        setErrorSelladores(false)
      } catch {
        if (!ctrl.signal.aborted) setErrorSelladores(true)
      }
    })()
    return () => ctrl.abort()
  }, [selladores.length, intentosSelladores])

  const set = useCallback(<K extends keyof typeof VACIO>(k: K, v: (typeof VACIO)[K]) => setForm((f) => ({ ...f, [k]: v })), [])
  const num = (v: string) => Math.max(0, Math.trunc(Number(v) || 0))

  const perdidasAgua = form.filtAgua + form.mermaAgua + form.consAgua
  const perdidasHielo = form.filtHielo + form.mermaHielo + form.consHielo
  const esperadoAgua = esperadoPrevio.agua + form.prodAgua - perdidasAgua
  const esperadoHielo = esperadoPrevio.hielo + form.prodHielo - perdidasHielo
  const cuenta = modo === 'cierre' || alcance !== 'NINGUNO'
  const claves: ClaveBodega[] = ['agua','hielo','botellon']
  const afectados = cuenta && bodega && huellaContada ? claves.filter(k => bodega.huella[k] !== huellaContada[k]) : []
  const sinEvidencia = cuenta && !!bodega && claves.some(k => bodega.movimientos[k].incierta)
  const fechaIncierta = fechaProduccionSinVerificar(claves.map(k=>bodega?.movimientos[k]))
  const cargaIncierta=claves.some(k=>hayCargaSinVerificar(bodega?.movimientos[k]))
  const motivoIncierto = fechaIncierta ? mensajeProduccionSinVerificar(fechaIncierta)+(cargaIncierta?' También hay cargas de embarque sin verificar.':'')+(modo==='produccion'?' Puedes registrar sin conteo final.':'') : 'Hay una carga sin verificar. Revisa el embarque o registra sin conteo final.'
  const faltaRevisar = cuenta && !!bodega && (sinEvidencia || conflictoBodega || afectados.length > 0 || !!errorBodega)
  const faltanConteos = cuenta && !!bodega && claves.some(k => !conteosTocados[k])
  const actualizarBodega = async () => {
    setRevisandoBodega(true)
    try {
      const vigente = onReleerBodega ? await onReleerBodega() : bodega
      if (!vigente) { setError('No pudimos actualizar el inventario. Inténtalo de nuevo.'); return }
      setBodegaReleida(true); setError(null)
    } finally { setRevisandoBodega(false) }
  }
  // Acepta exactamente las cifras ya visibles, jamás una respuesta futura.
  const revisarBodega = () => {
    if (!bodega || sinEvidencia || errorBodega || (conflictoBodega && !bodegaReleida)) return
    setHuellaContada(bodega.huella); setConflictoBodega(false); setBodegaReleida(false); setError(null)
  }
  const difAgua = cuenta ? form.finAgua - esperadoAgua : 0
  const difHielo = cuenta ? form.finHielo - esperadoHielo : 0
  // #618: botellones llenos: Inicial + Llenados − Vendidos (sin pérdidas) contra el conteo final
  const esperadoBotellon = esperadoPrevio.botellon + form.botellones
  const difBotellon = cuenta ? form.finBotellones - esperadoBotellon : 0
  const hayDiferencia = difAgua !== 0 || difHielo !== 0 || difBotellon !== 0
  const falta = !form.trabajadorId
  const faltaObs = !faltaRevisar && !faltanConteos && hayDiferencia && form.obs.trim() === ''
  const erroresAcomp = Object.keys(erroresEquipo(equipo, form.trabajadorId)).length > 0
  const repartoSePasa = repartoEnPantalla(equipo, { agua: form.prodAgua, hielo: form.prodHielo }, tarifaEquipo).pasa
  const faltaEquipo = !falta && (erroresAcomp || repartoSePasa)
  const motivo = sinEvidencia ? motivoIncierto : faltaRevisar ? 'Revisa el conteo con las cifras actualizadas.' : faltanConteos ? 'Escribe el conteo de los tres productos; si no hay, escribe 0.' : falta ? 'Falta elegir el sellador.'
    : erroresAcomp ? 'Abre «¿Quién te acompañó?» y revisa lo marcado en rojo.'
    : repartoSePasa ? 'Las partes se pasan del total del equipo.'
    : faltaObs ? 'Falta explicar la diferencia.' : null

  const guardar = async () => {
    if (falta || faltaObs || faltaEquipo || faltaRevisar || faltanConteos || guardando || revisandoBodega) return
    setError(null)
    setGuardando(true)
    claveRef.current ??= crypto.randomUUID()
    const cuerpo = {
      trabajadorId: form.trabajadorId, turno: form.turno, fecha, offlineId: claveRef.current,
      ...(cuenta && bodega ? { huellaBodegaEsperada: huellaContada ?? bodega.huella } : {}),
      botellonesLlenados: form.botellones, ...(cuenta ? { stockFinBotellones: form.finBotellones } : {}),
      // Cierre cuenta el día; en Producción la persona declara el alcance. Sin conteo no hay alcance.
      ...(cuenta ? { conteoFinalAlcance: modo === 'cierre' ? 'DIA' : alcance } : {}), obs: form.obs.trim() || undefined,
      // Sin acompañantes no se envía nada: el registro queda como siempre (todo del sellador).
      ...(equipo.filas.some((f) => f.trabajadorId) ? { equipo: equipoParaEnviar(equipo) } : {}),
      items: [
        { producto: 'PACA_AGUA', producido: form.prodAgua, ...(cuenta ? { stockFinFisico: form.finAgua } : {}), filtradas: form.filtAgua, rotas: form.mermaAgua, consumoInterno: form.consAgua },
        { producto: 'PACA_HIELO', producido: form.prodHielo, ...(cuenta ? { stockFinFisico: form.finHielo } : {}), filtradas: form.filtHielo, rotas: form.mermaHielo, consumoInterno: form.consHielo },
      ],
    }
    const terminar = () => { claveRef.current = null; setForm(VACIO); setEquipo(EQUIPO_VACIO); setAlcance(modo === 'produccion' ? 'NINGUNO' : 'DIA'); setHuellaContada(null); setConflictoBodega(false); setBodegaReleida(false); setConteosTocados({}); onGuardada() }
    try {
      if (modo === 'produccion') {
        // Producción conserva la cola offline (#630 F0): sin red se encola con el mismo offlineId y se envía al volver.
        const r = await fetchResilient<{ deduped?: boolean }>('/api/produccion', { method: 'POST', body: cuerpo, localEndpoint: 'produccion' })
        if (r.status === 'ok') {
          if (r.data?.deduped) toast.info('Producción ya estaba registrada (sincronizada)')
          else toast.success('Producción registrada')
          terminar()
        } else if (r.status === 'offline') {
          toast.info('Sin conexión. Producción guardada, se enviará al recuperar la red.')
          terminar()
        } else {
          setError(r.error || 'No se pudo registrar la producción')
          if (esConflictoBodega(r.code)) { setConflictoBodega(true); setBodegaReleida(false); void actualizarBodega() }
          if (r.statusCode !== 500) claveRef.current = null
        }
        return
      }
      const res = await fetch('/api/produccion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cuerpo),
      })
      if (res.ok) {
        toast.success('Producción registrada')
        terminar()
      } else {
        const cuerpoError = await res.json().catch(() => null)
        setError(cuerpoError?.error?.message ?? 'No se pudo registrar la producción')
        if (esConflictoBodega(cuerpoError?.error?.code)) { setConflictoBodega(true); setBodegaReleida(false); void actualizarBodega() }
        if (res.status !== 500) claveRef.current = null
      }
    } catch {
      setError('Sin conexión: no se guardó nada. Vuelve a intentarlo; no se duplicará.')
    } finally {
      setGuardando(false)
    }
  }

  const campo = (etiqueta: string, valor: number, onChange: (v: number) => void, id: string, ayuda?: string, error?: boolean, mostrarCero = false, onVaciar?: () => void) => (
    <div className="text-[11px] font-semibold text-slate-600">
      <label htmlFor={id}>{etiqueta}</label>
      <Input id={id} type="number" min="0" inputMode="numeric" value={mostrarCero ? valor : valor || ''} onChange={(e) => { if (e.target.value === '' && onVaciar) onVaciar(); else onChange(num(e.target.value)) }}
        className={cn('mt-1 h-11 bg-white text-base font-bold text-slate-900', error && 'border-red-300 bg-red-50')} disabled={guardando} />
      {ayuda && <p className="mt-0.5 text-[11px] font-normal text-slate-500">{ayuda}</p>}
    </div>
  )

  const campoPerdida = (etiqueta: string, valor: number, onChange: (v: number) => void, id: string) => (
    <div className="text-[11px] font-semibold text-slate-600">
      <label htmlFor={id}>{etiqueta}</label>
      <Input id={id} type="number" min="0" inputMode="numeric" value={valor || ''} onChange={(e) => onChange(num(e.target.value))} className="mt-1 h-10 bg-white text-base font-bold text-slate-900" disabled={guardando} />
    </div>
  )

  /** Estado de cada producto: «Falta llenar» mientras no se ha tocado y no hay nada que cuadrar. */
  const estado = (tocado: boolean, dif: number): 'ok' | 'no' | 'espera' | 'sin' => !cuenta ? 'sin' : (!tocado ? (dif === 0 ? 'ok' : 'espera') : dif === 0 ? 'ok' : 'no')
  const tocadoAgua = form.prodAgua > 0 || form.finAgua > 0 || perdidasAgua > 0
  const tocadoHielo = form.prodHielo > 0 || form.finHielo > 0 || perdidasHielo > 0
  const tocadoBotellon = form.botellones > 0 || form.finBotellones > 0
  const algunoTocado = tocadoAgua || tocadoHielo || tocadoBotellon
  const mostrarDiferencia = !faltaRevisar && !faltanConteos && hayDiferencia && (algunoTocado || !falta)
  const perdidasTotal = perdidasAgua + perdidasHielo
  const detallePerdidas = [perdidasAgua > 0 ? 'agua' : '', perdidasHielo > 0 ? 'hielo' : ''].filter(Boolean).join(' y ')

  const tarjeta = ({ clave, icono, titulo, tono, tocado, dif, prodId, prodEtiqueta, prodValor, onProd, finId, finValor, onFin, formula, extra }: {
    clave: ClaveBodega; icono: string; titulo: string; tono: string; tocado: boolean; dif: number
    prodId: string; prodEtiqueta: string; prodValor: number; onProd: (v: number) => void
    finId: string; finValor: number; onFin: (v: number) => void; formula: React.ReactNode; extra?: React.ReactNode
  }) => {
    const incierta = !!bodega?.movimientos[clave].incierta
    const revisar = cuenta && faltaRevisar && (afectados.includes(clave) || (conflictoBodega && !bodegaReleida) || !!errorBodega)
    const e = cuenta && incierta ? 'incierta' : revisar ? 'revisar' : cuenta && bodega && !conteosTocados[clave] ? 'espera' : estado(tocado, dif)
    return (
      <div key={clave} data-testid={`produccion-tarjeta-${clave}`} className={cn('rounded-2xl border p-3', tono)}>
        <div className="flex items-center gap-2 font-bold text-slate-800">
          <span aria-hidden className="text-xl">{icono}</span>{titulo}
          <span data-testid={`produccion-estado-${clave}`} className={cn('ml-auto rounded-full px-2.5 py-0.5 text-[11px] font-bold',
            e === 'ok' ? 'bg-green-100 text-green-800' : e === 'no' ? 'bg-red-100 text-red-800' : e === 'sin' ? 'bg-slate-100 text-slate-700' : 'bg-amber-100 text-amber-900')}>
            {e === 'ok' ? 'Cuadra' : e === 'no' ? 'No cuadra' : e === 'sin' ? 'Sin conteo final' : e === 'incierta' ? 'Sin verificar' : e === 'revisar' ? 'Revisar conteo' : 'Falta llenar'}
          </span>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          {campo(prodEtiqueta, prodValor, onProd, prodId)}
          {cuenta
            ? campo(bodega ? 'Conteo en bodega *' : 'Conteo final *', finValor, (v) => { onFin(v); setConteosTocados(c => ({ ...c, [clave]: true })) }, finId, undefined, e === 'no', !!bodega && !!conteosTocados[clave], bodega ? () => { onFin(0); setConteosTocados(c => ({ ...c, [clave]: false })) } : undefined)
            : <div className="text-[11px] font-semibold text-slate-600"><span>Conteo final</span><p className="mt-1 flex h-11 items-center rounded-md border border-dashed border-slate-300 bg-white px-3 text-sm font-normal text-slate-500" data-testid={`produccion-sin-conteo-${clave}`}>Aún no se cuenta</p></div>}
        </div>
        <p className="mt-2 border-t border-dashed border-black/10 pt-2 text-[11px] text-slate-600">
          {bodega?.movimientos[clave].incierta ? <b className="text-amber-900">{bodega.movimientos[clave].produccionInciertaDesde ? `Stock sin verificar: revisa la producción del ${bodega.movimientos[clave].produccionInciertaDesde}.` : 'Stock sin verificar: revisa las cargas.'}{bodega.movimientos[clave].produccionInciertaDesde && hayCargaSinVerificar(bodega.movimientos[clave]) && ' Revisa también las cargas.'}</b> : formula}{' '}
          {bodega && <span className="block mt-1" data-testid={`bodega-movimientos-${clave}`}>{incierta ? 'Salidas registradas' : 'Salidas de bodega'}: {bodega.movimientos[clave].salidas} · retornos: {bodega.movimientos[clave].entradas}.</span>}
          {bodega?.custodia && <span className="block mt-1 font-semibold" data-testid={`bodega-custodia-${clave}`}>En ruta: {bodega.custodia[clave].enRuta ?? 'Sin verificar'}{bodega.custodia[clave].cargadasSinSalir !== 0 && <> · cargadas sin salir: {bodega.custodia[clave].cargadasSinSalir ?? 'Sin verificar'}</>}</span>}
          {cuenta && !faltaRevisar && (!bodega || conteosTocados[clave]) && tocado && dif !== 0 && <b className={dif < 0 ? 'text-red-700' : 'text-blue-700'}>· {dif < 0 ? `Faltan ${-dif}` : `Sobran ${dif}`}</b>}
          {cuenta && !faltaRevisar && (!bodega || conteosTocados[clave]) && tocado && dif === 0 && <b className="text-green-700">· Cuadra ✔</b>}
        </p>
        {extra}
      </div>
    )
  }

  return (
        <div className="rounded-2xl border border-slate-200 bg-white p-4" data-testid="form-produccion-cierre">
          <h5 className="text-base font-bold text-slate-900">Registrar producción del {new Date(`${fecha}T12:00:00-05:00`).toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' })}</h5>
          <p className="mb-3 text-xs text-slate-500">{textoAyuda ?? 'Una cifra por producto. Para contar dos veces o revisar el detalle usa la sección Producción.'}</p>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_2fr]">
            <div>
              <label htmlFor="pc-sellador" className="text-[11px] font-semibold text-slate-600">Sellador *</label>
              {selladores.length === 0 && !errorSelladores ? (
                <div className="mt-1 h-10 animate-pulse rounded-lg bg-slate-200" aria-label="Cargando selladores" />
              ) : (
                <select id="pc-sellador" className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-2 text-sm" value={form.trabajadorId} onChange={(e) => { set('trabajadorId', e.target.value); setEquipo(EQUIPO_VACIO); setTarifaEquipo(null) }} disabled={guardando}>
                  <option value="">Elige…</option>
                  {selladores.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
                </select>
              )}
              {errorSelladores && selladores.length === 0 && (
                <p className="mt-2 rounded-lg bg-red-50 p-2 text-xs text-red-800" role="alert" data-testid="produccion-error-selladores">
                  No se pudo cargar la lista de selladores. Vuelve a intentarlo.{' '}
                  <button type="button" className="font-semibold underline" onClick={() => { setErrorSelladores(false); setIntentosSelladores((n) => n + 1) }}>Reintentar</button>
                </p>
              )}
            </div>
            <div>
              <span id="pc-turno-etiqueta" className="text-[11px] font-semibold text-slate-600">Turno *</span>
              <div role="radiogroup" aria-labelledby="pc-turno-etiqueta" id="pc-turno" className="mt-1 flex flex-wrap gap-2">
                {TURNOS.map((t) => (
                  <button key={t.valor} type="button" role="radio" aria-checked={form.turno === t.valor} disabled={guardando}
                    onClick={() => set('turno', t.valor)} data-testid={`pc-turno-${t.valor}`}
                    className={cn('inline-flex min-h-[40px] items-center gap-1 rounded-xl border px-3 text-xs font-semibold',
                      form.turno === t.valor ? 'border-blue-700 bg-blue-700 text-white' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50')}>
                    <span aria-hidden>{t.icono}</span>{t.etiqueta}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <AcompanantesProduccion selladorId={form.trabajadorId} selladorNombre={selladores.find((x) => x.id === form.trabajadorId)?.nombre ?? 'el sellador'}
            fecha={fecha} pacas={{ agua: form.prodAgua, hielo: form.prodHielo }} equipo={equipo} onChange={setEquipo} onTarifa={setTarifaEquipo} disabled={guardando} />

          {modo === 'produccion' && (
            <div className="mt-3" data-testid="alcance-conteo">
              <span id="pc-alcance-etiqueta" className="text-[11px] font-semibold text-slate-600">Conteo final del stock: ¿hasta cuándo cuenta?</span>
              <div role="radiogroup" aria-labelledby="pc-alcance-etiqueta" className="mt-1 flex flex-wrap gap-2">
                {([['TURNO', 'Del turno'], ['DIA', 'Del día'], ['NINGUNO', 'Aún no se cuenta']] as const).map(([v, t]) => (
                  <button key={v} type="button" role="radio" aria-checked={alcance === v} disabled={guardando} onClick={() => { setAlcance(v); if (v !== 'NINGUNO' && !huellaContada) setHuellaContada(bodega?.huella ?? null) }} data-testid={`pc-alcance-${v}`}
                    className={cn('inline-flex min-h-[40px] items-center rounded-xl border px-3 text-xs font-semibold',
                      alcance === v ? 'border-blue-700 bg-blue-700 text-white' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50')}>{t}</button>
                ))}
              </div>
              <p className="mt-1 text-[11px] text-slate-500">No hace falta contar a mediodía. «Aún no se cuenta» deja el conteo vacío; no es lo mismo que escribir 0. En Cierre el conteo final se pide como hoy.</p>
            </div>
          )}

          <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-3">
            {tarjeta({ clave: 'agua', icono: '💧', titulo: 'Agua', tono: 'border-blue-200 bg-blue-50/60', tocado: tocadoAgua, dif: difAgua,
              prodId: 'pc-prod-agua', prodEtiqueta: 'Pacas producidas *', prodValor: form.prodAgua, onProd: (v) => set('prodAgua', v),
              finId: 'pc-fin-agua', finValor: form.finAgua, onFin: (v) => set('finAgua', v),
              formula: <>Sin esta producción <b>{esperadoPrevio.agua}</b> + producido <b>{form.prodAgua || '—'}</b> − pérdidas <b>{perdidasAgua}</b> = debería haber <b>{esperadoAgua}</b></> })}
            {tarjeta({ clave: 'hielo', icono: '❄️', titulo: 'Hielo', tono: 'border-cyan-200 bg-cyan-50/60', tocado: tocadoHielo, dif: difHielo,
              prodId: 'pc-prod-hielo', prodEtiqueta: 'Pacas producidas *', prodValor: form.prodHielo, onProd: (v) => set('prodHielo', v),
              finId: 'pc-fin-hielo', finValor: form.finHielo, onFin: (v) => set('finHielo', v),
              formula: <>Sin esta producción <b>{esperadoPrevio.hielo}</b> + producido <b>{form.prodHielo || '—'}</b> − pérdidas <b>{perdidasHielo}</b> = debería haber <b>{esperadoHielo}</b></> })}
            {tarjeta({ clave: 'botellon', icono: '🫙', titulo: 'Botellones', tono: 'border-teal-200 bg-teal-50/60', tocado: tocadoBotellon, dif: difBotellon,
              prodId: 'pc-botellones', prodEtiqueta: 'Llenados *', prodValor: form.botellones, onProd: (v) => set('botellones', v),
              finId: 'pc-fin-botellones', finValor: form.finBotellones, onFin: (v) => set('finBotellones', v),
              formula: <>Sin esta producción <b>{esperadoPrevio.botellon}</b> + llenados <b>{form.botellones || '—'}</b> = debería haber <b>{esperadoBotellon}</b></>,
              extra: <p className="mt-1 text-[11px] text-slate-500">Vendidos ese día: {botellonesVendidos} (referencia). Conteo final: llenos que quedaron. Sin pérdidas.</p> })}
          </div>
          <p className="mt-1 flex items-center text-[11px] text-slate-500">
            {bodega ? 'Cuenta solo lo que está en bodega. Lo cargado o entregado no se vuelve a restar.' : '«Debería haber» es lo que tendrías contando lo vendido y las pérdidas.'}
            <AyudaTermino texto={bodega ? "Lo que había en bodega + lo producido − pérdidas − salidas reales + retornos. Los productos en ruta no son un faltante." : "Lo que había al terminar de vender + lo que produjiste − las pérdidas. Compáralo con tu conteo final."} />
          </p>

          <div className="mt-3">
            <Desplegable testid="produccion-perdidas" icono="🗑️" titulo="Pérdidas del día (opcional)" tono="gris"
              ayuda="Lo que se filtra, se rompe o se consume en la fábrica. No es venta ni queda en el stock: se descuenta para que el conteo final cuadre. Si no hubo, déjalas en 0."
              resumen={perdidasTotal > 0 ? `${perdidasTotal} · ${detallePerdidas}` : '0'}>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {campoPerdida('💧 Agua · filtradas', form.filtAgua, (v) => set('filtAgua', v), 'pc-filt-agua')}
                {campoPerdida('💧 Agua · merma (rotas)', form.mermaAgua, (v) => set('mermaAgua', v), 'pc-merma-agua')}
                {campoPerdida('💧 Agua · consumo interno', form.consAgua, (v) => set('consAgua', v), 'pc-cons-agua')}
                {campoPerdida('❄️ Hielo · filtradas', form.filtHielo, (v) => set('filtHielo', v), 'pc-filt-hielo')}
                {campoPerdida('❄️ Hielo · merma (rotas)', form.mermaHielo, (v) => set('mermaHielo', v), 'pc-merma-hielo')}
                {campoPerdida('❄️ Hielo · consumo interno', form.consHielo, (v) => set('consHielo', v), 'pc-cons-hielo')}
              </div>
            </Desplegable>
          </div>

          {mostrarDiferencia && (
            <div className="mt-3 space-y-2" data-testid="produccion-diferencia">
              <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                <b>Hay una diferencia.</b>{' '}
                {difAgua !== 0 && <>Agua: esperado {esperadoAgua}, contaste {form.finAgua} ({difAgua > 0 ? '+' : ''}{difAgua}). </>}
                {difHielo !== 0 && <>Hielo: esperado {esperadoHielo}, contaste {form.finHielo} ({difHielo > 0 ? '+' : ''}{difHielo}). </>}
                {difBotellon !== 0 && <>Botellones: esperado {esperadoBotellon}, contaste {form.finBotellones} ({difBotellon > 0 ? '+' : ''}{difBotellon}). </>}
                Cuenta de nuevo o explica la causa para guardar.
              </p>
              <label htmlFor="pc-obs" className="text-[11px] font-semibold text-slate-600">¿Qué pasó? (obligatorio con diferencia) *</label>
              <textarea id="pc-obs" rows={2} placeholder="Ej.: se rompieron 2 bolsas al cargar…" className={cn('w-full rounded-lg border bg-background p-2 text-sm', faltaObs && 'border-red-300 bg-red-50')} value={form.obs} onChange={(e) => set('obs', e.target.value)} disabled={guardando} />
            </div>
          )}

          {faltaRevisar && <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" role="alert" data-testid="bodega-revisar">
            {sinEvidencia ? <><b>{fechaIncierta?'Producción por verificar.':'Hay cargas de embarque sin verificar.'}</b> {motivoIncierto}</> : <><b>El inventario cambió durante el conteo.</b> {afectados.length > 0 ? `Revisa ${afectados.join(', ')}. ` : 'Revisa las cifras. '}</>} Conservamos lo que escribiste.
            <Button type="button" variant="outline" className="mt-2 min-h-11" onClick={() => void actualizarBodega()} disabled={revisandoBodega || guardando}>{revisandoBodega ? 'Actualizando…' : 'Actualizar cifras'}</Button>{' '}
            <Button type="button" variant="outline" className="mt-2 min-h-11" onClick={revisarBodega} disabled={revisandoBodega || guardando || sinEvidencia || errorBodega || (conflictoBodega && !bodegaReleida)}>Ya revisé el conteo</Button>
          </div>}
          {error && <p className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-800" role="alert" data-testid="produccion-error">{error}</p>}

          <div className="sticky bottom-[4.5rem] z-10 -mx-4 mt-4 bg-gradient-to-t from-white via-white/95 to-white/0 px-4 pb-1 pt-3 sm:static sm:mx-0 sm:bg-none sm:p-0">
            <div className="flex gap-2">
              {hayProducciones && <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => { setError(null); onCancelar?.() }} disabled={guardando}>Cancelar</Button>}
              <Button type="button" className="min-h-[44px] flex-1 sm:flex-none" onClick={guardar} disabled={falta || faltaObs || faltaEquipo || faltaRevisar || faltanConteos || guardando || revisandoBodega} data-testid="guardar-produccion">
                {guardando ? 'Guardando producción…' : 'Guardar producción'}
              </Button>
            </div>
            {motivo && !guardando && (
              <p className={cn('mt-1 text-center text-xs sm:text-left', faltaEquipo ? 'font-semibold text-red-700' : 'text-slate-500')} data-testid="produccion-motivo">{motivo}</p>
            )}
          </div>
        </div>
  )
}
