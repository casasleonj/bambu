'use client'

// #630 F4B-2 — «¿Quién te acompañó?» del registro de producción, según la maqueta aprobada el 12-dic.
// Sale cerrado con un resumen de una línea. Abierto: cada acompañante (trabajador registrado) con lo que hizo (empacó,
// entubó) y, si la oficina le paga a cada uno, cuánto le paga por paca más un extra si hizo las dos cosas. Sin acompañantes
// no se pregunta la forma de pago: todo es del sellador. La única regla: lo de los acompañantes no pasa del total del
// equipo (la tarifa de pacas del sellador × pacas); al sellador le queda el resto. Los botellones no se reparten.
// Refs #630 (maqueta del 19-dic): en «el sellador reparte» también se puede escribir el monto por paca de cada uno (opcional).
// La oficina sigue pagándole todo al sellador; el monto solo sirve para mostrarle cuánto le toca a cada uno.

import { useEffect, useEffectEvent, useState } from 'react'
import { cn, formatCurrency } from '@/lib/utils'

export type FormaPagoTurno = 'SELLADOR' | 'OFICINA'

export interface FilaAcompanante {
  /** Clave local de la fila (no se envía). */
  clave: string
  trabajadorId: string
  empaco: boolean
  entubo: boolean
  /** Pesos por paca: en OFICINA lo paga la oficina; en SELLADOR es lo que le da el sellador (opcional, 0 = sin monto). */
  monto: number
  /** Extra por paca si hizo las dos tareas. */
  extra: number
}

export interface EquipoTurno { formaPago: FormaPagoTurno; filas: FilaAcompanante[] }

export const EQUIPO_VACIO: EquipoTurno = { formaPago: 'SELLADOR', filas: [] }

interface Candidato { id: string; nombre: string; rol: string }
interface UltimoMonto { montoPorPaca: number; extraPorPaca: number; fuente?: 'TURNO' | 'TARIFA' }
interface RespuestaEquipos {
  equipos: { selladorId: string; formaPago: string; miembros: { trabajadorId: string; empaco: boolean; entubo: boolean; activo: boolean }[] }[]
  candidatos: Candidato[]
  /** Para «la oficina paga»: solo de turnos en que pagó la oficina. */
  ultimosMontos?: Record<string, UltimoMonto>
  /** Para «el sellador reparte»: último turno con monto o, la primera vez, la tarifa de Trabajadores. */
  sugerenciasReparto?: Record<string, UltimoMonto>
  tarifa?: { comPacaAgua: number; comPacaHielo: number } | null
}

const ROL_CORTO: Record<string, string> = { SELLADOR: 'sellador', EMPACADOR: 'empacador', ENTUBADOR: 'entubador' }
const COLORES = ['bg-violet-500', 'bg-amber-500', 'bg-emerald-500', 'bg-pink-500']
let contador = 0
const nuevaClave = () => `a${Date.now().toString(36)}${(contador++).toString(36)}`

const dosTareas = (f: FilaAcompanante) => f.empaco && f.entubo
const porPaca = (f: FilaAcompanante) => f.monto + (dosTareas(f) ? f.extra : 0)
/** En «el sellador reparte» una fila sin monto no entra al reparto (lo decide el sellador). */
const conMonto = (f: FilaAcompanante) => porPaca(f) > 0
/** Lo que sale escrito según la forma de pago: la oficina nunca hereda el reparto informativo (QA #1275). */
const sugerenciaPara = (datos: RespuestaEquipos | null | undefined, forma: FormaPagoTurno, trabajadorId: string) =>
  (forma === 'OFICINA' ? datos?.ultimosMontos : datos?.sugerenciasReparto)?.[trabajadorId]

/** Errores por fila (índice → texto). Vacío = se puede guardar. */
export function erroresEquipo(equipo: EquipoTurno, selladorId: string): Record<number, string> {
  const e: Record<number, string> = {}
  const vistos = new Set<string>()
  equipo.filas.forEach((f, i) => {
    if (!f.trabajadorId) e[i] = 'Elige quién o quita esta fila.'
    else if (f.trabajadorId === selladorId) e[i] = 'Es el mismo sellador.'
    else if (vistos.has(f.trabajadorId)) e[i] = 'Ya está en la lista.'
    else if (!f.empaco && !f.entubo) e[i] = 'Marca qué hizo.'
    else if (equipo.formaPago === 'OFICINA' && !f.monto) e[i] = 'Escribe cuánto le pagas por paca.'
    if (f.trabajadorId) vistos.add(f.trabajadorId)
  })
  return e
}

/** Reparto en pesos con las pacas y la tarifa que se ven en pantalla (el servidor lo vuelve a calcular al guardar). */
export function repartoEnPantalla(equipo: EquipoTurno, pacas: { agua: number; hielo: number }, tarifa: { comPacaAgua: number; comPacaHielo: number } | null) {
  const total = tarifa ? pacas.agua * tarifa.comPacaAgua + pacas.hielo * tarifa.comPacaHielo : null
  const unidades = pacas.agua + pacas.hielo
  const validas = equipo.filas.filter((f) => f.trabajadorId && (f.empaco || f.entubo))
  // En SELLADOR solo entran las filas con monto: es el reparto que se le muestra al sellador, que tampoco pasa del total.
  const partes = (equipo.formaPago === 'OFICINA' ? validas : validas.filter(conMonto)).map((f) => ({ fila: f, valor: porPaca(f) * unidades }))
  const sinMonto = equipo.formaPago === 'OFICINA' ? [] : validas.filter((f) => !conMonto(f))
  const suma = partes.reduce((s, p) => s + p.valor, 0)
  return { total, partes, sinMonto, suma, resto: total === null ? null : total - suma, pasa: total !== null && suma > total }
}

/** Lo que se envía a la API (`equipo`). Sin filas: el sellador solo. */
export function equipoParaEnviar(equipo: EquipoTurno) {
  const filas = equipo.filas.filter((f) => f.trabajadorId)
  return {
    formaPago: filas.length === 0 ? 'SELLADOR' as const : equipo.formaPago,
    participantes: filas.map((f) => ({
      trabajadorId: f.trabajadorId, empaco: f.empaco, entubo: f.entubo,
      montoPorPaca: f.monto,
      extraPorPaca: dosTareas(f) ? f.extra : 0,
    })),
  }
}

export function AcompanantesProduccion({ selladorId, selladorNombre, fecha, pacas, equipo, onChange, onTarifa, disabled, cargarEquipoDelSellador = true }: {
  selladorId: string
  selladorNombre: string
  fecha: string
  pacas: { agua: number; hielo: number }
  equipo: EquipoTurno
  onChange: (e: EquipoTurno) => void
  /** Avisa la tarifa de pacas del sellador para bloquear el guardado si las partes se pasan. */
  onTarifa?: (t: { comPacaAgua: number; comPacaHielo: number } | null) => void
  disabled?: boolean
  /** En una corrección el equipo ya viene del registro: no se reemplaza con el equipo habitual. */
  cargarEquipoDelSellador?: boolean
}) {
  const [abierto, setAbierto] = useState(false)
  const [intentos, setIntentos] = useState(0)
  // La carga se guarda con su clave (sellador, fecha, intento): si la clave cambió, lo guardado ya no vale y se ve «cargando».
  const clave = selladorId ? `${selladorId}|${fecha}|${intentos}` : ''
  const [carga, setCarga] = useState<{ clave: string; datos?: RespuestaEquipos; error?: true } | null>(null)
  const vigente = carga && carga.clave === clave ? carga : null
  const datos = vigente?.datos ?? null
  const estado: 'cargando' | 'ok' | 'error' = !selladorId || vigente?.datos ? 'ok' : vigente?.error ? 'error' : 'cargando'

  // Al llegar los datos del sellador: su equipo y lo del último turno quedan escritos; se cambia lo que fue distinto hoy.
  const alCargar = useEffectEvent((json: RespuestaEquipos) => {
    onTarifa?.(json.tarifa ?? null)
    if (!cargarEquipoDelSellador) return
    const eq = json.equipos.find((x) => x.selladorId === selladorId)
    const activos = new Set(json.candidatos.map((c) => c.id))
    const forma: FormaPagoTurno = eq?.formaPago === 'OFICINA' ? 'OFICINA' : 'SELLADOR'
    const filas = (eq?.miembros ?? []).filter((m) => activos.has(m.trabajadorId) && m.trabajadorId !== selladorId).map((m) => {
      const sug = sugerenciaPara(json, forma, m.trabajadorId)
      return { clave: nuevaClave(), trabajadorId: m.trabajadorId, empaco: m.empaco, entubo: m.entubo, monto: sug?.montoPorPaca ?? 0, extra: sug?.extraPorPaca ?? 0 }
    })
    onChange({ formaPago: filas.length > 0 ? forma : 'SELLADOR', filas })
  })

  useEffect(() => {
    if (!selladorId) return
    const ctrl = new AbortController()
    const k = `${selladorId}|${fecha}|${intentos}`
    void (async () => {
      try {
        const res = await fetch(`/api/produccion/equipos?selladorId=${encodeURIComponent(selladorId)}&fecha=${encodeURIComponent(fecha)}`, { signal: ctrl.signal })
        if (!res.ok) throw new Error(String(res.status))
        const crudo = (await res.json()) as Partial<RespuestaEquipos>
        const json: RespuestaEquipos = { ...crudo, equipos: crudo.equipos ?? [], candidatos: crudo.candidatos ?? [] }
        setCarga({ clave: k, datos: json })
        alCargar(json)
      } catch {
        if (!ctrl.signal.aborted) setCarga({ clave: k, error: true })
      }
    })()
    return () => ctrl.abort()
  }, [selladorId, fecha, intentos])

  const candidatos = (datos?.candidatos ?? []).filter((c) => c.id !== selladorId)
  const nombreDe = (id: string) => datos?.candidatos.find((c) => c.id === id)?.nombre ?? '…'
  const tarifa = datos?.tarifa ?? null
  const unidades = pacas.agua + pacas.hielo
  const oficina = equipo.formaPago === 'OFICINA'
  const r = repartoEnPantalla(equipo, pacas, tarifa)
  const escala = Math.max(r.total ?? 0, r.suma, 1)
  const errores = erroresEquipo(equipo, selladorId)
  const conAlguien = equipo.filas.some((f) => f.trabajadorId)
  const filasValidas = equipo.filas.filter((f) => f.trabajadorId)
  const equipoHabitual = datos?.equipos.some((x) => x.selladorId === selladorId && x.miembros.length > 0) ?? false

  const cambiar = (filas: FilaAcompanante[], formaPago = equipo.formaPago) => onChange({ formaPago: filas.some((f) => f.trabajadorId) ? formaPago : 'SELLADOR', filas })
  const editarFila = (i: number, cambio: Partial<FilaAcompanante>) => cambiar(equipo.filas.map((f, j) => (j === i ? { ...f, ...cambio } : f)))
  const agregar = () => cambiar([...equipo.filas, { clave: nuevaClave(), trabajadorId: '', empaco: false, entubo: false, monto: 0, extra: 0 }])
  const abrir = () => { setAbierto(true); if (equipo.filas.length === 0) agregar() }
  const cerrar = () => { setAbierto(false); const filas = equipo.filas.filter((f) => f.trabajadorId); if (filas.length !== equipo.filas.length) cambiar(filas) }
  const quitar = (i: number) => {
    const filas = equipo.filas.filter((_, j) => j !== i)
    if (filas.length === 0) setAbierto(false)
    cambiar(filas)
  }
  const elegir = (i: number, trabajadorId: string) => {
    const c = datos?.candidatos.find((x) => x.id === trabajadorId)
    const sug = sugerenciaPara(datos, equipo.formaPago, trabajadorId)
    editarFila(i, { trabajadorId, empaco: c?.rol === 'EMPACADOR', entubo: c?.rol === 'ENTUBADOR', monto: sug?.montoPorPaca ?? 0, extra: sug?.extraPorPaca ?? 0 })
  }
  // Al cambiar de forma, cada monto se vuelve a escribir con la sugerencia de esa forma: en «la oficina paga» queda vacío
  // salvo lo que la oficina ya pagó antes, para que nadie guarde sin querer un pago que salió del reparto (QA #1275).
  const cambiarForma = (v: FormaPagoTurno) => {
    if (v === equipo.formaPago) return
    onChange({ formaPago: v, filas: equipo.filas.map((f) => {
      const sug = f.trabajadorId ? sugerenciaPara(datos, v, f.trabajadorId) : undefined
      return { ...f, monto: sug?.montoPorPaca ?? 0, extra: sug?.extraPorPaca ?? 0 }
    }) })
  }
  const pesos = (v: string) => Math.max(0, Math.min(100_000, Math.trunc(Number(v) || 0)))

  const resumen = !selladorId ? 'Elige primero el sellador'
    : filasValidas.length === 0 ? 'Solo el sellador'
    : oficina
      ? `🟣 Oficina paga: ${r.partes.map((p) => `${nombreDe(p.fila.trabajadorId)} ${formatCurrency(p.valor)}`).join(' · ')}${r.resto !== null ? ` · ${selladorNombre} ${formatCurrency(Math.max(0, r.resto))}` : ''}${r.pasa ? ' · se pasa del total' : ''}`
      : r.partes.length > 0
        ? `🔵 ${selladorNombre} reparte: ${[...r.partes.map((p) => `${nombreDe(p.fila.trabajadorId)} ${formatCurrency(p.valor)}`), ...r.sinMonto.map((f) => `${nombreDe(f.trabajadorId)} lo decide él`)].join(' · ')}${r.resto !== null ? ` · ${selladorNombre} ${formatCurrency(Math.max(0, r.resto))}` : ''}${r.pasa ? ' · se pasa del total' : ''}`
        : `${filasValidas.map((f) => nombreDe(f.trabajadorId)).join(' y ')} · 🔵 ${selladorNombre} reparte`

  const cajaReparto = unidades > 0 && filasValidas.length > 0 && r.total !== null && (
    <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3" data-testid="acomp-reparto">
      <div className="flex items-baseline justify-between gap-2 text-sm font-bold text-slate-800"><span>Total del equipo</span><span>{formatCurrency(r.total)}</span></div>
      <p className="text-[11px] text-slate-500">{pacas.agua} agua × {formatCurrency(tarifa?.comPacaAgua ?? 0)} + {pacas.hielo} hielo × {formatCurrency(tarifa?.comPacaHielo ?? 0)} (la tarifa de {selladorNombre}). Los botellones no se reparten.</p>
      {!oficina && r.partes.length > 0 ? (
        <>
          <div className="mt-2 flex h-2.5 overflow-hidden rounded-full bg-slate-100" aria-hidden>
            {r.partes.map((p, i) => <i key={p.fila.clave} className={COLORES[i % COLORES.length]} style={{ width: `${(p.valor / escala) * 100}%` }} />)}
            <i className="bg-blue-400" style={{ width: `${(Math.max(0, r.resto ?? 0) / escala) * 100}%` }} />
          </div>
          <p className="mt-2 text-xs font-bold text-blue-900">🔵 La oficina le paga todo a {selladorNombre}. Esto es lo que él le da a cada uno:</p>
          <ul className="mt-1 space-y-1 text-sm">
            {/* En el orden en que se agregaron (QA #1275): con monto su parte, sin monto «lo decide». */}
            {filasValidas.filter((f) => f.empaco || f.entubo).map((f) => {
              const i = r.partes.findIndex((p) => p.fila.clave === f.clave)
              return i >= 0 ? (
                <li key={f.clave} className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0"><span aria-hidden className={cn('mr-1.5 inline-block h-2 w-2 rounded-full', COLORES[i % COLORES.length])} />{nombreDe(f.trabajadorId)} <span className="text-[11px] text-slate-500">({porPaca(f)} × {unidades})</span></span>
                  <b className="shrink-0">{formatCurrency(r.partes[i].valor)}</b>
                </li>
              ) : (
                <li key={f.clave} className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0">{nombreDe(f.trabajadorId)}</span><span className="shrink-0 text-xs text-slate-500">lo decide {selladorNombre}</span>
                </li>
              )
            })}
            <li className="flex items-baseline justify-between gap-2">
              <span className="min-w-0"><span aria-hidden className="mr-1.5 inline-block h-2 w-2 rounded-full bg-blue-400" />{selladorNombre} · sellador, lo que queda{r.sinMonto.length ? ' (menos lo que les dé a los que no tienen monto)' : ''}</span>
              <b className="shrink-0" data-testid="acomp-resto">{formatCurrency(Math.max(0, r.resto ?? 0))}</b>
            </li>
          </ul>
          <p className={cn('mt-2 text-xs font-semibold', r.pasa ? 'text-red-700' : 'text-green-700')} data-testid="acomp-chequeo">
            {r.pasa ? '✖' : '✔'} Suman {formatCurrency(r.suma + Math.max(0, r.resto ?? 0))} de {formatCurrency(r.total)} del total del equipo
          </p>
        </>
      ) : !oficina ? (
        <>
          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-blue-400" aria-hidden />
          <div className="mt-1.5 flex items-baseline justify-between gap-2 text-sm"><span className="min-w-0">{selladorNombre} · todo el total</span><b className="shrink-0">{formatCurrency(r.total)}</b></div>
          <p className="mt-1 text-[11px] text-slate-500">{filasValidas.map((f) => nombreDe(f.trabajadorId)).join(' y ')} quedan anotados. {selladorNombre} decide cuánto les da y les paga; la empresa no les paga aparte.</p>
        </>
      ) : (
        <>
          <div className="mt-2 flex h-2.5 overflow-hidden rounded-full bg-slate-100" aria-hidden>
            {r.partes.map((p, i) => <i key={p.fila.clave} className={COLORES[i % COLORES.length]} style={{ width: `${(p.valor / escala) * 100}%` }} />)}
            <i className="bg-blue-400" style={{ width: `${(Math.max(0, r.resto ?? 0) / escala) * 100}%` }} />
          </div>
          <p className="mt-2 text-xs font-bold text-violet-800">🟣 Lo que paga la oficina en este turno</p>
          <ul className="mt-1 space-y-1 text-sm">
            {r.partes.map((p, i) => (
              <li key={p.fila.clave} className="flex items-baseline justify-between gap-2">
                <span className="min-w-0"><span aria-hidden className={cn('mr-1.5 inline-block h-2 w-2 rounded-full', COLORES[i % COLORES.length])} />{nombreDe(p.fila.trabajadorId)} <span className="text-[11px] text-slate-500">({porPaca(p.fila)} × {unidades})</span></span>
                <b className="shrink-0">{formatCurrency(p.valor)}</b>
              </li>
            ))}
            <li className="flex items-baseline justify-between gap-2">
              <span className="min-w-0"><span aria-hidden className="mr-1.5 inline-block h-2 w-2 rounded-full bg-blue-400" />{selladorNombre} · sellador, lo que queda</span>
              <b className="shrink-0" data-testid="acomp-resto">{formatCurrency(Math.max(0, r.resto ?? 0))}</b>
            </li>
          </ul>
          <p className={cn('mt-2 text-xs font-semibold', r.pasa ? 'text-red-700' : 'text-green-700')} data-testid="acomp-chequeo">
            {r.pasa ? '✖' : '✔'} Suman {formatCurrency(r.suma + Math.max(0, r.resto ?? 0))} de {formatCurrency(r.total)} del total del equipo
          </p>
        </>
      )}
    </div>
  )

  const avisoExceso = r.pasa && r.total !== null && (
    <p className="mt-2 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-800" role="alert" data-testid="acomp-se-pasa">
      Las partes suman {formatCurrency(r.suma)} y el total del equipo es {formatCurrency(r.total)}: se pasa por {formatCurrency(r.suma - r.total)}. Baja los montos para guardar.
    </p>
  )

  return (
    <div className="mt-3 rounded-2xl border border-violet-200 bg-violet-50/40 p-2" data-testid="acompanantes">
      {!abierto ? (
        <>
          <button type="button" onClick={abrir} disabled={disabled || !selladorId} aria-expanded={false} data-testid="acomp-abrir"
            className="flex min-h-[48px] w-full items-center justify-between gap-2 rounded-xl px-2 py-1.5 text-left disabled:opacity-60">
            <span className="min-w-0">
              <span className="block text-sm font-bold text-slate-800">👥 ¿Quién te acompañó? <small className="font-normal text-slate-500">opcional</small></span>
              <span className={cn('block break-words text-xs', oficina && r.pasa ? 'font-semibold text-red-700' : 'text-slate-600')} data-testid="acomp-resumen">
                {selladorId && estado === 'cargando' && !datos ? 'Cargando trabajadores…' : resumen}
              </span>
            </span>
            <span className="shrink-0 text-xs font-semibold text-violet-800">{filasValidas.length ? 'Cambiar' : '+ Agregar'} ▾</span>
          </button>
          {selladorId && estado === 'error' && (
            <p className="mt-1 rounded-lg bg-red-50 p-2 text-xs text-red-800" role="alert" data-testid="acomp-error-carga">
              No se pudo cargar la lista de trabajadores.{' '}
              <button type="button" className="min-h-[32px] font-semibold underline" onClick={() => setIntentos((n) => n + 1)}>Reintentar</button>
              <br />Puedes guardar la producción solo con el sellador y agregar a los demás después en Corregir.
            </p>
          )}
          {avisoExceso}
        </>
      ) : (
        <div>
          <button type="button" onClick={cerrar} aria-expanded data-testid="acomp-cerrar"
            className="flex min-h-[48px] w-full items-center justify-between gap-2 rounded-xl px-2 py-1.5 text-left">
            <span className="min-w-0 text-sm font-bold text-slate-800">👥 ¿Quién te acompañó? <small className="font-normal text-slate-500">opcional</small>
              {equipoHabitual && conAlguien && <span className="ml-1 rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-semibold text-violet-800">Equipo de {selladorNombre}</span>}
            </span>
            <span className="shrink-0 text-xs font-semibold text-violet-800">Listo ▴</span>
          </button>
          <p className="px-2 text-[11px] text-slate-500">{equipoHabitual && conAlguien ? 'Salen su equipo y lo del último turno. Cambia lo que fue distinto hoy.' : 'Trabajadores registrados. No suman pacas.'}</p>

          {estado === 'cargando' && !datos && <div className="mx-2 mt-2 h-11 animate-pulse rounded-lg bg-slate-200" aria-label="Cargando trabajadores" />}
          {estado === 'error' && (
            <p className="mx-2 mt-2 rounded-lg bg-red-50 p-2 text-xs text-red-800" role="alert">
              No se pudo cargar la lista de trabajadores.{' '}
              <button type="button" className="min-h-[32px] font-semibold underline" onClick={() => setIntentos((n) => n + 1)}>Reintentar</button>
            </p>
          )}

          {conAlguien && (
            <div className="mt-3 px-2">
              <span id="acomp-forma" className="text-[11px] font-semibold text-slate-600">Forma de pago de este turno</span>
              <div role="radiogroup" aria-labelledby="acomp-forma" className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {([['SELLADOR', '🔵 El sellador reparte', `Todo a ${selladorNombre}; él les paga`], ['OFICINA', '🟣 La oficina paga a cada uno', `Cada uno cobra lo que diga ${selladorNombre}`]] as const).map(([v, t, d]) => (
                  <button key={v} type="button" role="radio" aria-checked={equipo.formaPago === v} disabled={disabled} data-testid={`acomp-forma-${v}`}
                    onClick={() => cambiarForma(v)}
                    className={cn('min-h-[52px] rounded-xl border px-3 py-2 text-left text-xs',
                      equipo.formaPago === v ? (v === 'OFICINA' ? 'border-violet-600 bg-violet-600 text-white' : 'border-blue-700 bg-blue-700 text-white') : 'border-slate-200 bg-white text-slate-700')}>
                    <b className="block text-sm">{t}</b><span className={equipo.formaPago === v ? 'text-white/90' : 'text-slate-500'}>{d}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mt-2 space-y-2 px-2">
            {equipo.filas.map((f, i) => {
              const nombre = f.trabajadorId ? nombreDe(f.trabajadorId) : ''
              return (
                <div key={f.clave} className="rounded-xl border border-slate-200 bg-white p-2" data-testid={`acomp-fila-${i}`}>
                  <div className="flex items-center gap-2">
                    <select aria-label="Trabajador" className="h-11 min-w-0 flex-1 rounded-lg border border-input bg-background px-2 text-base" value={f.trabajadorId}
                      onChange={(e) => elegir(i, e.target.value)} disabled={disabled || !datos} data-testid={`acomp-trabajador-${i}`}>
                      <option value="">¿Quién?</option>
                      {candidatos.map((c) => <option key={c.id} value={c.id}>{c.nombre} · {ROL_CORTO[c.rol] ?? c.rol.toLowerCase()}</option>)}
                    </select>
                    <button type="button" aria-label={`Quitar ${nombre || 'esta fila'}`} onClick={() => quitar(i)} disabled={disabled}
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-lg text-slate-500">×</button>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {([['empaco', 'Empacó'], ['entubo', 'Entubó']] as const).map(([k, t]) => (
                      <button key={k} type="button" role="checkbox" aria-checked={f[k]} disabled={disabled} data-testid={`acomp-${k}-${i}`}
                        onClick={() => editarFila(i, { [k]: !f[k] })}
                        className={cn('min-h-[44px] rounded-xl border px-4 text-sm font-semibold', f[k] ? 'border-violet-600 bg-violet-100 text-violet-900' : 'border-slate-200 bg-white text-slate-700')}>
                        {f[k] ? '✓ ' : ''}{t}
                      </button>
                    ))}
                  </div>
                  {f.trabajadorId && (f.empaco || f.entubo) && (
                    <div className={cn('mt-2 rounded-xl border-2 p-2', oficina ? 'border-violet-300 bg-violet-50' : 'border-blue-300 bg-blue-50')} data-testid={`acomp-montos-${i}`}>
                      <p className={cn('text-xs font-bold', oficina ? 'text-violet-900' : 'text-blue-900')}>{oficina ? `👇 Aquí se escribe el monto de ${nombre}` : `👇 Cuánto le da ${selladorNombre} a ${nombre}`}{!oficina && <small className="ml-1 font-normal text-slate-500">opcional</small>}</p>
                      <label className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-sm text-slate-700">
                        <span className="min-w-0">{oficina ? '🟣 La oficina le paga' : `🔵 ${selladorNombre} le paga`}, <b>por paca</b></span>
                        <span className="flex items-center gap-1 text-base font-bold">$
                          <input type="number" min="0" inputMode="numeric" placeholder="0" value={f.monto || ''} disabled={disabled}
                            onChange={(e) => editarFila(i, { monto: pesos(e.target.value) })} data-testid={`acomp-monto-${i}`}
                            className={cn('h-11 w-28 rounded-lg border bg-white px-2 text-right text-base font-bold', errores[i] && !f.monto ? 'border-red-300 bg-red-50' : oficina ? 'border-violet-300' : 'border-blue-300')} />
                        </span>
                      </label>
                      {dosTareas(f) && (
                        <label className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-sm text-slate-700">
                          <span className="min-w-0">Extra por paca porque hizo las dos cosas</span>
                          <span className="flex items-center gap-1 text-base font-bold">+ $
                            <input type="number" min="0" inputMode="numeric" placeholder="0" value={f.extra || ''} disabled={disabled}
                              onChange={(e) => editarFila(i, { extra: pesos(e.target.value) })} data-testid={`acomp-extra-${i}`}
                              className={cn('h-11 w-28 rounded-lg border bg-white px-2 text-right text-base font-bold', oficina ? 'border-violet-300' : 'border-blue-300')} />
                          </span>
                        </label>
                      )}
                      {f.monto > 0 && (
                        <p className={cn('mt-1.5 text-xs font-semibold', oficina ? 'text-violet-900' : 'text-blue-900')} data-testid={`acomp-cobra-${i}`}>
                          {nombre} {oficina ? 'cobra' : 'recibe'} {dosTareas(f) ? `(${f.monto} + ${f.extra})` : f.monto} × {unidades} pacas = {formatCurrency(porPaca(f) * unidades)}
                        </p>
                      )}
                      <p className="mt-1 text-[11px] text-slate-500">
                        {oficina ? 'Lo decide el sellador en cada turno; se puede borrar y escribir otro.' : `Lo decide ${selladorNombre} en cada turno; si lo dejas vacío, lo decide él sin anotarlo.`}{' '}
                        {sugerenciaPara(datos, equipo.formaPago, f.trabajadorId)?.fuente === 'TARIFA' ? 'Si no hay turno anterior sale su tarifa de Trabajadores.' : 'Sale escrito lo del último turno.'}
                      </p>
                    </div>
                  )}
                  {errores[i] && <p className="mt-1 text-xs font-semibold text-red-700" data-testid={`acomp-error-${i}`}>{errores[i]}</p>}
                </div>
              )
            })}
            <button type="button" onClick={agregar} disabled={disabled || !datos} data-testid="acomp-agregar"
              className="min-h-[44px] w-full rounded-xl border border-dashed border-violet-300 bg-white text-sm font-semibold text-violet-800">+ Agregar acompañante</button>
          </div>
          <div className="px-2 pb-1">
            {cajaReparto}
            {avisoExceso}
          </div>
        </div>
      )}
    </div>
  )
}
