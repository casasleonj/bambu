'use client'

// #630 F4B-2 — Trabajadores › Equipos de producción. La oficina arma una vez cada equipo (sellador, quiénes lo acompañan y
// la forma de pago). Aquí no se fijan montos: cuánto gana cada uno se pone en cada turno; lo del último turno sale solo
// como información. Al registrar producción, el equipo sale ya puesto y se cambia si ese día fue distinto.

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'

type FormaPago = 'SELLADOR' | 'OFICINA'
interface Miembro { trabajadorId: string; nombre: string; rol: string; activo: boolean; empaco: boolean; entubo: boolean }
interface Equipo { id: string; selladorId: string; selladorNombre: string; selladorActivo: boolean; formaPago: string; miembros: Miembro[] }
interface Candidato { id: string; nombre: string; rol: string }
interface UltimoMonto { montoPorPaca: number; extraPorPaca: number }
interface Datos { equipos: Equipo[]; candidatos: Candidato[]; ultimosPorSellador: Record<string, Record<string, UltimoMonto>> }
interface Borrador { selladorId: string; formaPago: FormaPago; miembros: { clave: string; trabajadorId: string; empaco: boolean; entubo: boolean }[]; nuevo: boolean }

let contador = 0
const clave = () => `m${(contador++).toString(36)}`

const tareas = (m: { empaco: boolean; entubo: boolean }) => m.empaco && m.entubo ? 'empaca y entuba' : m.entubo ? 'entuba' : 'empaca'
const pillForma = (f: string) => f === 'OFICINA'
  ? <span className="shrink-0 rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-bold text-violet-800">🟣 La oficina paga a cada uno</span>
  : <span className="shrink-0 rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-bold text-blue-800">🔵 El sellador reparte</span>

function textoUltimo(u: UltimoMonto | undefined, m: Miembro, formaPago: string, sellador: string) {
  if (formaPago !== 'OFICINA') return `${sellador} le paga`
  if (!u) return 'Sin turnos con monto todavía'
  return `Último turno: ${u.montoPorPaca} por paca${u.extraPorPaca && m.empaco && m.entubo ? `, +${u.extraPorPaca} cuando hace las dos` : ''}`
}

export function EquiposProduccion() {
  // Se carga al abrir la sección: la lista de trabajadores no espera por los equipos.
  const [abierta, setAbierta] = useState(false)
  const [datos, setDatos] = useState<Datos | null>(null)
  const [error, setError] = useState(false)
  const [intentos, setIntentos] = useState(0)
  const [borrador, setBorrador] = useState<Borrador | null>(null)
  const [guardando, setGuardando] = useState(false)
  const [errorGuardar, setErrorGuardar] = useState<string | null>(null)

  useEffect(() => {
    if (!abierta) return
    const ctrl = new AbortController()
    void (async () => {
      try {
        const res = await fetch('/api/produccion/equipos', { signal: ctrl.signal, cache: 'no-store' })
        if (!res.ok) throw new Error(String(res.status))
        const j = (await res.json()) as Partial<Datos>
        setDatos({ equipos: j.equipos ?? [], candidatos: j.candidatos ?? [], ultimosPorSellador: j.ultimosPorSellador ?? {} })
        setError(false)
      } catch {
        if (!ctrl.signal.aborted) setError(true)
      }
    })()
    return () => ctrl.abort()
  }, [abierta, intentos])

  const selladores = (datos?.candidatos ?? []).filter((c) => c.rol === 'SELLADOR')
  const sinEquipo = selladores.filter((s) => !datos?.equipos.some((e) => e.selladorId === s.id))
  const nombre = (id: string) => datos?.candidatos.find((c) => c.id === id)?.nombre ?? '…'

  const editar = (e: Equipo) => {
    setErrorGuardar(null)
    setBorrador({ selladorId: e.selladorId, formaPago: e.formaPago === 'OFICINA' ? 'OFICINA' : 'SELLADOR', nuevo: false,
      miembros: e.miembros.filter((m) => m.activo).map((m) => ({ clave: clave(), trabajadorId: m.trabajadorId, empaco: m.empaco, entubo: m.entubo })) })
  }
  const nuevo = () => { setErrorGuardar(null); setBorrador({ selladorId: sinEquipo[0]?.id ?? '', formaPago: 'SELLADOR', miembros: [], nuevo: true }) }

  const erroresBorrador = (b: Borrador): Record<number, string> => {
    const e: Record<number, string> = {}
    const vistos = new Set<string>()
    b.miembros.forEach((m, i) => {
      if (!m.trabajadorId) e[i] = 'Elige quién o quita esta fila.'
      else if (m.trabajadorId === b.selladorId) e[i] = 'Es el mismo sellador.'
      else if (vistos.has(m.trabajadorId)) e[i] = 'Ya está en el equipo.'
      else if (!m.empaco && !m.entubo) e[i] = 'Marca qué hace.'
      if (m.trabajadorId) vistos.add(m.trabajadorId)
    })
    return e
  }

  const guardar = async () => {
    if (!borrador || guardando) return
    setGuardando(true)
    setErrorGuardar(null)
    try {
      const res = await fetch('/api/produccion/equipos', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selladorId: borrador.selladorId, formaPago: borrador.formaPago,
          miembros: borrador.miembros.map(({ trabajadorId, empaco, entubo }) => ({ trabajadorId, empaco, entubo })) }),
      })
      if (!res.ok) {
        const j = await res.json().catch(() => null) as { error?: { message?: string } } | null
        setErrorGuardar(j?.error?.message ?? 'No se pudo guardar el equipo.')
        return
      }
      toast.success(`Equipo de ${nombre(borrador.selladorId)} guardado`)
      setBorrador(null)
      setIntentos((n) => n + 1)
    } catch {
      setErrorGuardar('Sin conexión: no se guardó. Vuelve a intentarlo.')
    } finally {
      setGuardando(false)
    }
  }

  const editor = (b: Borrador) => {
    const errores = erroresBorrador(b)
    const hayError = Object.keys(errores).length > 0 || !b.selladorId
    const sellNombre = b.selladorId ? nombre(b.selladorId) : 'el sellador'
    const cambiar = (c: Partial<Borrador>) => setBorrador({ ...b, ...c })
    const cambiarMiembro = (i: number, c: Partial<Borrador['miembros'][number]>) => cambiar({ miembros: b.miembros.map((m, j) => (j === i ? { ...m, ...c } : m)) })
    const opciones = (datos?.candidatos ?? []).filter((c) => c.id !== b.selladorId)
    return (
      <div className="rounded-xl border-2 border-violet-300 bg-white p-3" data-testid="equipo-editor">
        {b.nuevo ? (
          <label className="block text-[11px] font-semibold text-slate-600">Sellador
            <select className="mt-1 h-11 w-full rounded-lg border border-input bg-background px-2 text-base" value={b.selladorId}
              onChange={(e) => cambiar({ selladorId: e.target.value })} data-testid="equipo-sellador">
              <option value="">Elige…</option>
              {sinEquipo.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
            </select>
          </label>
        ) : <p className="font-bold text-slate-800">Equipo de {sellNombre}</p>}

        <span id="equipo-forma" className="mt-3 block text-[11px] font-semibold text-slate-600">Forma de pago</span>
        <div role="radiogroup" aria-labelledby="equipo-forma" className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {([['SELLADOR', '🔵 El sellador reparte', `Todo a ${sellNombre}; él les paga`], ['OFICINA', '🟣 La oficina paga a cada uno', `Cada uno cobra lo que diga ${sellNombre}`]] as const).map(([v, t, d]) => (
            <button key={v} type="button" role="radio" aria-checked={b.formaPago === v} onClick={() => cambiar({ formaPago: v })} data-testid={`equipo-forma-${v}`}
              className={cn('min-h-[52px] rounded-xl border px-3 py-2 text-left text-xs',
                b.formaPago === v ? (v === 'OFICINA' ? 'border-violet-600 bg-violet-600 text-white' : 'border-blue-700 bg-blue-700 text-white') : 'border-slate-200 bg-white text-slate-700')}>
              <b className="block text-sm">{t}</b><span className={b.formaPago === v ? 'text-white/90' : 'text-slate-500'}>{d}</span>
            </button>
          ))}
        </div>

        <div className="mt-3 space-y-2">
          {b.miembros.map((m, i) => (
            <div key={m.clave} className="rounded-lg border border-slate-200 p-2" data-testid={`equipo-miembro-${i}`}>
              <div className="flex items-center gap-2">
                <select aria-label="Trabajador" className="h-11 min-w-0 flex-1 rounded-lg border border-input bg-background px-2 text-base" value={m.trabajadorId}
                  onChange={(e) => {
                    const c = datos?.candidatos.find((x) => x.id === e.target.value)
                    cambiarMiembro(i, { trabajadorId: e.target.value, empaco: c?.rol !== 'ENTUBADOR', entubo: c?.rol === 'ENTUBADOR' })
                  }}>
                  <option value="">¿Quién?</option>
                  {opciones.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                </select>
                <button type="button" aria-label={`Quitar ${m.trabajadorId ? nombre(m.trabajadorId) : 'esta fila'}`} onClick={() => cambiar({ miembros: b.miembros.filter((_, j) => j !== i) })}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-lg text-slate-500">×</button>
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {([['empaco', 'Empaca'], ['entubo', 'Entuba']] as const).map(([k, t]) => (
                  <button key={k} type="button" role="checkbox" aria-checked={m[k]} onClick={() => cambiarMiembro(i, { [k]: !m[k] })}
                    className={cn('min-h-[44px] rounded-xl border px-4 text-sm font-semibold', m[k] ? 'border-violet-600 bg-violet-100 text-violet-900' : 'border-slate-200 bg-white text-slate-700')}>
                    {m[k] ? '✓ ' : ''}{t}
                  </button>
                ))}
              </div>
              {errores[i] && <p className="mt-1 text-xs font-semibold text-red-700">{errores[i]}</p>}
            </div>
          ))}
          <button type="button" onClick={() => cambiar({ miembros: [...b.miembros, { clave: clave(), trabajadorId: '', empaco: true, entubo: false }] })}
            className="min-h-[44px] w-full rounded-xl border border-dashed border-violet-300 text-sm font-semibold text-violet-800" data-testid="equipo-agregar">+ Agregar trabajador</button>
        </div>
        <p className="mt-2 text-[11px] text-slate-500">Aquí no se fijan montos: cuánto gana cada uno se pone en cada turno.</p>
        {errorGuardar && <p className="mt-2 rounded-lg bg-red-50 p-2 text-xs text-red-800" role="alert">{errorGuardar}</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => setBorrador(null)} disabled={guardando} className="min-h-[44px] rounded-lg border border-slate-300 px-4 text-sm">Cancelar</button>
          <button type="button" onClick={guardar} disabled={guardando || hayError} data-testid="equipo-guardar"
            className="min-h-[44px] flex-1 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white disabled:opacity-50 sm:flex-none">
            {guardando ? 'Guardando…' : 'Guardar equipo'}
          </button>
        </div>
      </div>
    )
  }

  return (
    <section className="mt-8" data-testid="equipos-produccion">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={() => setAbierta((a) => !a)} aria-expanded={abierta} data-testid="equipos-abrir"
          className="flex min-h-[48px] min-w-0 flex-1 items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-left">
          <span className="min-w-0">
            <span className="block text-lg font-bold text-gray-800">👥 Equipos de producción</span>
            <span className="block text-xs text-slate-500">Quién acompaña a cada sellador y cómo se paga. Al registrar producción salen ya puestos.</span>
          </span>
          <span className="shrink-0 text-xs font-semibold text-violet-800">{abierta ? 'Cerrar ▴' : 'Ver ▾'}</span>
        </button>
        {abierta && datos && sinEquipo.length > 0 && !borrador && (
          <button type="button" onClick={nuevo} className="min-h-[44px] rounded-lg bg-blue-600 px-4 text-sm text-white" data-testid="equipo-nuevo">+ Nuevo equipo</button>
        )}
      </div>

      {abierta && !datos && !error && <div className="h-24 animate-pulse rounded-xl bg-slate-200" aria-label="Cargando equipos" />}
      {abierta && error && !datos && (
        <p className="rounded-xl bg-red-50 p-3 text-sm text-red-800" role="alert">
          No se pudieron cargar los equipos.{' '}
          <button type="button" className="min-h-[32px] font-semibold underline" onClick={() => { setError(false); setIntentos((n) => n + 1) }}>Reintentar</button>
        </p>
      )}

      {abierta && datos && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {borrador?.nuevo && editor(borrador)}
          {datos.equipos.length === 0 && !borrador && (
            <p className="rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-500">Todavía no hay equipos. Sin equipo, el sellador registra solo y puede anotar acompañantes en cada turno.</p>
          )}
          {datos.equipos.map((e) => borrador && !borrador.nuevo && borrador.selladorId === e.selladorId ? <div key={e.id}>{editor(borrador)}</div> : (
            <div key={e.id} className="rounded-xl border border-slate-200 bg-white p-3" data-testid={`equipo-${e.selladorId}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="min-w-0 text-slate-800">Equipo de {e.selladorNombre}</b>
                {pillForma(e.formaPago)}
              </div>
              <ul className="mt-2 divide-y divide-slate-100 text-sm">
                <li className="flex flex-wrap justify-between gap-x-3 py-1.5"><span>{e.selladorNombre} · sellador</span><span className="text-xs text-slate-500">Total del equipo: su tarifa por paca</span></li>
                {e.miembros.map((m) => (
                  <li key={m.trabajadorId} className={cn('flex flex-wrap justify-between gap-x-3 py-1.5', !m.activo && 'text-slate-400')}>
                    <span>{m.nombre} · {tareas(m)}{!m.activo && ' (desactivado)'}</span>
                    <span className="text-xs text-slate-500">{textoUltimo(datos.ultimosPorSellador[e.selladorId]?.[m.trabajadorId], m, e.formaPago, e.selladorNombre)}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-500">{e.formaPago === 'OFICINA' ? `${e.selladorNombre} recibe lo que queda en cada turno.` : `${e.selladorNombre} recibe todo y les paga.`}</p>
                {!borrador && <button type="button" onClick={() => editar(e)} className="min-h-[44px] rounded-lg border border-slate-300 px-4 text-sm" data-testid={`equipo-editar-${e.selladorId}`}>Editar</button>}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
