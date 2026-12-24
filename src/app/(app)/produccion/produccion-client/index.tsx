'use client'

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { toast } from 'sonner'
import { formatCurrency } from '@/lib/utils'
import { SkeletonPage } from '@/components/skeleton'
import { todayStringBogota } from '@/lib/dates'
import { DIAS_MAX_PRODUCCION_ATRASADA, motivoFechaProduccionInvalida } from '@/lib/produccion-fecha'
import { ProduccionPendingBadge } from '@/components/produccion/pending-sync-badge'
import { FormularioProduccion } from '@/components/produccion/formulario-produccion'
import { ConciliarCargasPanel } from '@/components/cierre/conciliar-cargas-panel'
import { hayCargaSinVerificar } from '@/lib/foto-bodega'
import { usePollingRefetch } from '@/hooks/use-polling-refetch'
import type { PreviewData, ProduccionRegistro, TrabajadorOption } from './types'
import { textoRepartoTurno } from './reparto-turno'
import { TURNO_LABEL } from './types'
import { ProduccionEditModal } from './edit-modal'

const TURNOS_FILTRO = ['MANANA', 'TARDE', 'NOCHE', 'JORNADA'] as const
const restarDias = (dia: string, n: number) => new Date(Date.parse(`${dia}T12:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10)
const diaCorto = (iso: string) => new Date(iso).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', timeZone: 'America/Bogota' }).replace('.', '')

/**
 * Conteo final de cada producto. La diferencia («contaste − esperado») va en una etiqueta de color, porque indica que en
 * ese momento algo no cuadró (maqueta aprobada 23-dic): rojo «faltan N», ámbar «sobran N».
 */
function ConteoFinal({ r }: { r: ProduccionRegistro }) {
  const agua = r.items.find((i) => i.producto === 'PACA_AGUA')
  const hielo = r.items.find((i) => i.producto === 'PACA_HIELO')
  if (agua?.stockFinFisico == null && hielo?.stockFinFisico == null) return <>Conteo final: aún no se contó.</>
  const alcance = r.conteoFinalAlcance === 'DIA' ? 'del día' : r.conteoFinalAlcance === 'TURNO' ? 'del turno' : ''
  const partes = ([['agua', agua], ['hielo', hielo]] as const).flatMap(([nombre, i]) => {
    if (!i || i.stockFinFisico == null) return []
    const dif = -(i.diferenciaRevision?.diferencia ?? i.diferencia)
    return [(
      <span key={nombre}>
        {nombre} {i.stockFinFisico}
        {i.diferenciaRevision?.sinEvidencia ? <span className="ml-1 text-amber-800 text-[11px]">diferencia sin verificar</span> : dif !== 0 && (
          <span data-diferencia={dif < 0 ? 'faltan' : 'sobran'} className={dif < 0
            ? 'ml-1 inline-block whitespace-nowrap rounded-full border border-red-200 bg-red-100 px-2 text-[11px] font-bold text-red-800'
            : 'ml-1 inline-block whitespace-nowrap rounded-full border border-amber-200 bg-amber-100 px-2 text-[11px] font-bold text-amber-800'}>
            {dif < 0 ? 'faltan' : 'sobran'} {Math.abs(dif)}
          </span>
        )}
        {i.diferenciaRevision?.corregida && <span className="ml-1 text-[11px] text-muted-foreground">{i.diferenciaRevision?.produccionTardia ? (dif===0?'cuadra tras revisar producción':'revisado con producción registrada después') : (dif===0?'cuadra tras revisar carga':'revisado con evidencia')}</span>}
      </span>
    )]
  })
  return <>Conteo final{alcance ? ` ${alcance}` : ''}: {partes.map((p, k) => <span key={k}>{k > 0 && ' · '}{p}</span>)}.</>
}

/** Qué hizo cada ayudante en ese turno: «empacó», «entubó» o «empacó y entubó». */
export function conRolesAyudantes(participantes: NonNullable<ProduccionRegistro['participantes']>): string {
  if (participantes.length === 0) return ''
  const uno = (p: (typeof participantes)[number]) => {
    const rol = [p.empaco ? 'empacó' : null, p.entubo ? 'entubó' : null].filter(Boolean).join(' y ')
    return rol ? `${p.trabajador.nombre} (${rol})` : p.trabajador.nombre
  }
  return ` · con ${participantes.map(uno).join(' y ')}`
}

/** #1207: la fecha que llega en el enlace solo se usa si es un día que se puede registrar (hoy o la ventana atrasada). */
export function fechaInicialValida(fechaInicial: string | undefined, hoy: string): string {
  if (!fechaInicial || !/^\d{4}-\d{2}-\d{2}$/.test(fechaInicial)) return hoy
  return motivoFechaProduccionInvalida(fechaInicial, hoy) === null ? fechaInicial : hoy
}

/**
 * #1306 (decisiones del PO del 22 y 23-dic): ADMIN y ASISTENTE registran; solo el ADMIN corrige y entra a Cierre;
 * el SELLADOR solo lee su propio historial (el servidor ya filtra por su ficha).
 */
export default function ProduccionClient({ fechaInicial, rol = null }: { fechaInicial?: string; rol?: string | null } = {}) {
  const gestiona = rol === 'ADMIN' || rol === 'ASISTENTE'
  const esAdmin = rol === 'ADMIN'
  const router = useRouter()
  const hoy = todayStringBogota()
  const [fecha, setFecha] = useState(() => fechaInicialValida(fechaInicial, hoy))
  const [previewGuardada, setPreview] = useState<{ fecha: string; data: PreviewData } | null>(null)
  const preview = previewGuardada?.fecha === fecha ? previewGuardada.data : null
  const secuenciaPreview = useRef(0)
  const [loading, setLoading] = useState(gestiona)
  const [sinAcceso, setSinAcceso] = useState(false)
  const [errorPreview, setErrorPreview] = useState(false)
  const [diaCerradoForm, setDiaCerradoForm] = useState(false)
  const [selladores, setSelladores] = useState<TrabajadorOption[]>([])
  // #1207: si el enlace trae un día anterior a la semana visible, el historial arranca en ese día para mostrar su producción.
  const [desde, setDesde] = useState(() => {
    const semana = restarDias(hoy, 6)
    const dia = fechaInicialValida(fechaInicial, hoy)
    return dia < semana ? dia : semana
  })
  const [hasta, setHasta] = useState(hoy)
  const [filtroSellador, setFiltroSellador] = useState('')
  const [filtroTurno, setFiltroTurno] = useState('')
  const [registros, setRegistros] = useState<ProduccionRegistro[]>([])
  const [diasCerrados, setDiasCerrados] = useState<string[]>([])
  const [loadingHistorial, setLoadingHistorial] = useState(true)
  const [errorHistorial, setErrorHistorial] = useState<string | null>(null)
  const [editRegistro, setEditRegistro] = useState<ProduccionRegistro | null>(null)

  const motivoFecha = motivoFechaProduccionInvalida(fecha, hoy)

  const login = useCallback(() => router.push(`/login?callbackUrl=${encodeURIComponent('/produccion')}`), [router])

  const fetchPreview = useCallback(async (signal?: AbortSignal) => {
    if (!gestiona) return
    const secuencia = ++secuenciaPreview.current
    try {
      // Hoy sin parámetro (como siempre); otro día, con su fecha: el inicial sale del último cierre anterior a ese día.
      const qs = fecha === hoy ? '' : `?fecha=${fecha}`
      const res = await fetch(`/api/produccion/preview${qs}`, { signal })
      if (res.status === 401) return login()
      if (res.status === 403) { setSinAcceso(true); return }
      if (!res.ok) throw new Error('preview')
      const data = await res.json() as PreviewData
      if (signal?.aborted || secuencia !== secuenciaPreview.current) return
      setPreview({ fecha, data })
      setErrorPreview(false)
      return data
    } catch {
      if (!signal?.aborted && secuencia === secuenciaPreview.current) setErrorPreview(true)
    } finally {
      if (secuencia === secuenciaPreview.current) setLoading(false)
    }
  }, [fecha, hoy, login, gestiona])

  // ¿El día del formulario ya está cerrado? Si lo está, el formulario no se ofrece.
  const fetchDiaForm = useCallback(async (signal?: AbortSignal) => {
    if (!gestiona) return
    try {
      const res = await fetch(`/api/produccion?fecha=${fecha}`, { signal })
      if (!res.ok) return
      const data = await res.json() as { diasCerrados?: string[] }
      setDiaCerradoForm((data.diasCerrados ?? []).includes(fecha))
    } catch {
      /* sin dato: el servidor igualmente rechaza el alta de un día cerrado */
    }
  }, [fecha, gestiona])

  const fetchHistorial = useCallback(async (signal?: AbortSignal): Promise<ProduccionRegistro[] | null> => {
    try {
      const qs = new URLSearchParams({ desde, hasta })
      if (filtroSellador) qs.set('trabajadorId', filtroSellador)
      if (filtroTurno) qs.set('turno', filtroTurno)
      const res = await fetch(`/api/produccion?${qs.toString()}`, { signal })
      if (res.status === 401) { login(); return null }
      // #1306: un 403 es falta de permiso del rol, no sesión vencida.
      if (res.status === 403) { setSinAcceso(true); return null }
      const data = await res.json()
      if (!res.ok) { setErrorHistorial(data?.error?.message ?? 'No se pudo cargar el historial'); return null }
      setRegistros(data.produccion ?? [])
      setDiasCerrados(data.diasCerrados ?? [])
      setErrorHistorial(null)
      return data.produccion ?? []
    } catch {
      if (!signal?.aborted) setErrorHistorial('No se pudo cargar el historial')
      return null
    } finally {
      setLoadingHistorial(false)
    }
  }, [desde, hasta, filtroSellador, filtroTurno, login])

  useEffect(() => {
    // Fetch de datos al montar y al cambiar de fecha: side effects de red reales.
    /* eslint-disable react-hooks/set-state-in-effect */
    const c = new AbortController()
    setLoading(true)
    void fetchPreview(c.signal)
    void fetchDiaForm(c.signal)
    /* eslint-enable react-hooks/set-state-in-effect */
    return () => c.abort()
  }, [fetchPreview, fetchDiaForm])

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    const c = new AbortController()
    setLoadingHistorial(true)
    void fetchHistorial(c.signal)
    /* eslint-enable react-hooks/set-state-in-effect */
    return () => c.abort()
  }, [fetchHistorial])

  useEffect(() => {
    if (!gestiona) return
    const c = new AbortController()
    void (async () => {
      try {
        const res = await fetch('/api/trabajadores?rol=SELLADOR&activo=true', { signal: c.signal })
        if (res.ok) setSelladores((await res.json()).trabajadores ?? [])
      } catch { /* el filtro de sellador queda vacío */ }
    })()
    return () => c.abort()
  }, [gestiona])

  usePollingRefetch(() => { void fetchPreview(); void fetchHistorial() }, 60_000)

  const esperadoPrevio = useMemo(() => preview ? preview.bodega?.esperadoPrevio ?? {
    // #1029 HU-03-B: los ajustes de revisión del día suman a lo esperado (el servidor hace lo mismo).
    agua: preview.stockIniAgua + (preview.ajustesAgua ?? 0) - preview.ventasAgua,
    hielo: preview.stockIniHielo + (preview.ajustesHielo ?? 0) - preview.ventasHielo,
    botellon: preview.stockIniBotellon + (preview.ajustesBotellon ?? 0) - preview.ventasBotellon,
  } : null, [preview])

  const alGuardar = () => {
    router.refresh()
    void fetchPreview()
    void fetchDiaForm()
    void fetchHistorial()
  }

  // El registro cambió por otra persona: se recarga el historial y se vuelve a abrir con la versión nueva.
  const recargarEdicion = async () => {
    const id = editRegistro?.id
    setEditRegistro(null)
    const lista = await fetchHistorial()
    const nuevo = lista?.find((r) => r.id === id)
    if (nuevo) setEditRegistro(nuevo)
    else toast.info('El registro ya no está en la lista')
  }

  if (sinAcceso) return (
    <div className="mx-auto max-w-5xl space-y-4 p-4 lg:p-6">
      <h1 className="text-2xl font-bold text-gray-900 lg:text-3xl">Producción</h1>
      <p className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700" role="alert" data-testid="produccion-sin-acceso">
        Tu usuario no tiene acceso a Producción. Si lo necesitas, pídeselo al administrador.
      </p>
    </div>
  )
  if (gestiona && loading && !preview) return <SkeletonPage />

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 lg:p-6">
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 lg:text-3xl">Producción</h1>
          <p className="mt-1 text-gray-500">{gestiona ? 'Una cifra por producto. El mismo formulario se usa en Cierre.' : 'Tu producción registrada. Solo lectura.'}</p>
        </div>
        {gestiona && <ProduccionPendingBadge />}
      </div>

      {gestiona && <section className="space-y-3" data-testid="seccion-registro">
        <div className="max-w-xs">
          <label htmlFor="prod-fecha" className="text-[11px] font-semibold text-slate-600">Fecha de la producción *</label>
          <input id="prod-fecha" type="date" value={fecha} min={restarDias(hoy, DIAS_MAX_PRODUCCION_ATRASADA)} max={hoy}
            onChange={(e) => { if (e.target.value) setFecha(e.target.value) }}
            className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-2 text-sm" data-testid="produccion-fecha" />
        </div>

        {motivoFecha ? (
          <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800" data-testid="produccion-fecha-invalida">
            {motivoFecha === 'FECHA_FUTURA'
              ? 'Ese día aún no llega: no se puede registrar producción.'
              : `Solo se registra producción de hoy y de los ${DIAS_MAX_PRODUCCION_ATRASADA} días anteriores. Para fechas más antiguas, el registro requiere regularización.`}
          </p>
        ) : diaCerradoForm ? (
          <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700" data-testid="produccion-dia-cerrado">
            Cierre confirmado: este día es solo lectura. Para registrar producción de un día cerrado se requiere regularización.
          </p>
        ) : errorPreview && !preview ? (
          <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800" role="alert" data-testid="produccion-error-preview">
            No se pudo cargar el stock del día.{' '}
            <button type="button" className="font-semibold underline" onClick={() => { setLoading(true); void fetchPreview() }}>Reintentar</button>
          </p>
        ) : esperadoPrevio && preview ? (
          <>
          {esAdmin && preview.bodega && (Object.values(preview.bodega.movimientos).some(hayCargaSinVerificar)||Object.values(preview.bodega.custodia??{}).some(m=>m.enRuta===null||m.cargadasSinSalir===null)) && <ConciliarCargasPanel key={'conciliar-'+fecha} fecha={fecha} onActualizada={()=>void fetchPreview()} />}
          <FormularioProduccion
            key={fecha}
            modo="produccion"
            fecha={fecha}
            esperadoPrevio={esperadoPrevio}
            bodega={preview.bodega}
            errorBodega={errorPreview}
            onReleerBodega={async () => (await fetchPreview())?.bodega}
            botellonesVendidos={preview.ventasBotellon}
            onGuardada={alGuardar}
            textoAyuda="Una cifra por producto. El mismo formulario se usa en Cierre."
          />
          </>
        ) : null}
      </section>}

      <section className="rounded-2xl border bg-white p-4" data-testid="historial-produccion">
        <h2 className="text-lg font-semibold text-gray-800">Historial</h2>
        <div className={`mt-3 grid grid-cols-2 gap-3 ${gestiona ? 'md:grid-cols-4' : 'md:grid-cols-3'}`}>
          <div>
            <label htmlFor="hist-desde" className="text-[11px] font-semibold text-slate-600">Desde</label>
            <input id="hist-desde" type="date" value={desde} max={hasta} onChange={(e) => e.target.value && setDesde(e.target.value)} className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-2 text-sm" />
          </div>
          <div>
            <label htmlFor="hist-hasta" className="text-[11px] font-semibold text-slate-600">Hasta</label>
            <input id="hist-hasta" type="date" value={hasta} min={desde} max={hoy} onChange={(e) => e.target.value && setHasta(e.target.value)} className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-2 text-sm" />
          </div>
          {gestiona && <div>
            <label htmlFor="hist-sellador" className="text-[11px] font-semibold text-slate-600">Sellador</label>
            <select id="hist-sellador" value={filtroSellador} onChange={(e) => setFiltroSellador(e.target.value)} className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-2 text-sm">
              <option value="">Todos</option>
              {selladores.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
            </select>
          </div>}
          <div className={gestiona ? undefined : 'col-span-2 md:col-span-1'}>
            <label htmlFor="hist-turno" className="text-[11px] font-semibold text-slate-600">Turno</label>
            <select id="hist-turno" value={filtroTurno} onChange={(e) => setFiltroTurno(e.target.value)} className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-2 text-sm">
              <option value="">Todos</option>
              {TURNOS_FILTRO.map((t) => <option key={t} value={t}>{TURNO_LABEL[t]}</option>)}
            </select>
          </div>
        </div>

        {errorHistorial && (
          <p className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-800" role="alert" data-testid="historial-error">
            {errorHistorial}{' '}
            <button type="button" className="font-semibold underline" onClick={() => { setLoadingHistorial(true); void fetchHistorial() }}>Reintentar</button>
          </p>
        )}

        {loadingHistorial ? (
          <div className="mt-3 h-16 animate-pulse rounded-lg bg-slate-200" aria-label="Cargando historial" />
        ) : registros.length === 0 && !errorHistorial ? (
          <p className="mt-4 text-sm text-gray-500" data-testid="historial-vacio">No hay producción registrada con estos filtros.</p>
        ) : (
          <ul className="mt-3 divide-y divide-gray-100">
            {registros.map((r) => {
              const agua = r.items.find((i) => i.producto === 'PACA_AGUA')
              const hielo = r.items.find((i) => i.producto === 'PACA_HIELO')
              const dia = r.fecha.slice(0, 10)
              const cerrado = diasCerrados.includes(dia)
              const formatoAnterior = [agua && agua.conteoA !== agua.conteoB ? `agua A ${agua.conteoA} · B ${agua.conteoB}` : null,
                hielo && hielo.conteoA !== hielo.conteoB ? `hielo A ${hielo.conteoA} · B ${hielo.conteoB}` : null].filter(Boolean).join(' · ')
              const comision = r.comSellTotal != null ? Number(r.comSellTotal) : null
              // #630 F4B-2: con quién trabajó y, si la oficina paga a cada uno, cuánto le toca a cada quien.
              const acomp = r.participantes ?? []
              const conQuien = conRolesAyudantes(acomp)
              const oficinaPaga = r.formaPago === 'OFICINA' && acomp.length > 0
              const partes = acomp.reduce((t, p) => t + Math.round(Number(p.comision) * 100), 0) / 100
              return (
                <li key={r.id} className="flex flex-wrap items-start justify-between gap-2 py-3" data-testid={`historial-fila-${r.id}`}>
                  <div className="min-w-0 text-sm">
                    <p className="font-semibold text-gray-800">{diaCorto(r.fecha)} · {TURNO_LABEL[r.turno] ?? r.turno} · {r.trabajador.nombre}<span className="font-normal text-gray-600" data-testid="historial-con">{conQuien}</span></p>
                    <p className="text-gray-700">
                      Agua <b className="text-blue-700">{agua?.producido ?? 0}</b> · Hielo <b className="text-cyan-700">{hielo?.producido ?? 0}</b>
                      {formatoAnterior && <span className="ml-1 text-xs text-gray-500" data-testid="formato-anterior">(formato anterior: {formatoAnterior})</span>}
                    </p>
                    <p className="text-xs text-gray-600"><ConteoFinal r={r} />{r.obs ? ` Observación: ${r.obs}` : ''}</p>
                    {comision !== null && comision > 0 && (oficinaPaga ? (
                      <p className="text-xs text-purple-700" data-testid="historial-comision">
                        🟣 Oficina paga: {acomp.map((p) => `${p.trabajador.nombre} ${formatCurrency(Number(p.comision))}`).join(' · ')} · {r.trabajador.nombre} {formatCurrency(Math.max(0, comision - partes))}
                      </p>
                    ) : (
                      <p className="text-xs text-purple-700" data-testid="historial-comision">Comisión del sellador: {formatCurrency(comision)}{acomp.length ? ' (él reparte)' : ''}</p>
                    ))}
                    {comision !== null && comision > 0 && !oficinaPaga && (() => {
                      const reparto = textoRepartoTurno(r)
                      return reparto ? <p className="text-xs text-blue-900" data-testid="historial-reparto">{reparto}</p> : null
                    })()}
                  </div>
                  <div className="text-right text-xs">
                    {cerrado ? (
                      <span className="text-slate-600" data-testid="historial-cerrado">
                        Cierre confirmado: solo lectura{esAdmin && <> · <Link href="/cierre" className="font-semibold underline">En Cierre</Link></>}
                      </span>
                    ) : esAdmin ? (
                      <button type="button" onClick={() => setEditRegistro(r)} data-testid={`editar-${r.id}`}
                        className="rounded bg-blue-50 px-3 py-1.5 text-xs text-blue-600 transition hover:bg-blue-100 hover:text-blue-800">Editar</button>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <ProduccionEditModal
        key={editRegistro ? `${editRegistro.id}:${editRegistro.updatedAt}` : 'sin-registro'}
        open={editRegistro !== null}
        onClose={() => setEditRegistro(null)}
        registro={editRegistro}
        onSaved={() => { void fetchHistorial(); void fetchPreview(); router.refresh() }}
        onRecargar={() => { void recargarEdicion() }}
      />
    </div>
  )
}
