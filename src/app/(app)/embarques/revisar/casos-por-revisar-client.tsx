'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Modal } from '@/components/modal'
import { formatMontoConciliacion as formatCurrency } from '@/lib/embarque-caja-diferencia'
import { ETIQUETA_CASO_LABEL, textoCaso, type EtiquetaCaso } from '@/lib/casos-revision'

interface Caso {
  id: string
  tipo: string
  descripcion: string
  montoEstimado: number | null
  createdAt: string
  trabajador: { id: string; nombre: string }
  embarque: { id: string; numero: number; fecha: string } | null
  etiqueta: EtiquetaCaso
  puedeDescontar: boolean
  /** #1029 HU-03-B: caso de inventario del cierre: al revisarlo se puede corregir el inventario. */
  corrigeInventario?: boolean
}
interface GrupoAjustes {
  casoId: string
  descripcion: string
  trabajador: string
  total: number
  ajustes: { id: string; cantidad: number; motivo: string; dia: string; correccion: boolean }[]
}
interface Resumen { trabajadorId: string; nombre: string; total: number; sobrantes: number; faltantes: number; porVerificar?:number }
interface Datos {
  casos: Caso[]; resumen: Resumen[]; diasResumen: number; autorizadores: Array<{ id: string; nombre: string }>
  ajustesInventario?: GrupoAjustes[]; puedeCorregirAjuste?: boolean
}
type Accion = { tipo: 'revisar' | 'descontar'; caso: Caso } | { tipo: 'corregirAjuste'; grupo: GrupoAjustes }
const conSigno = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0')
const diaCorto = (iso: string) => new Date(iso).toLocaleDateString('es-CO', { timeZone: 'America/Bogota', weekday: 'short', day: 'numeric', month: 'short' })

const BADGE: Record<EtiquetaCaso, string> = {
  SOBRANTE: 'bg-orange-100 text-orange-800',
  FALTANTE_INVENTARIO: 'bg-indigo-100 text-indigo-800',
  FALTANTE_CAJA: 'bg-indigo-100 text-indigo-800',
  INVENTARIO_POR_VERIFICAR: 'bg-amber-100 text-amber-800',
}
const fecha = (iso: string) =>
  new Date(iso).toLocaleString('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

export function CasosPorRevisarClient({ embarqueId }: { embarqueId?: string } = {}) {
  const urlCasos = embarqueId ? `/api/responsabilidades?embarqueId=${encodeURIComponent(embarqueId)}` : '/api/responsabilidades'
  const [datos, setDatos] = useState<Datos | null>(null)
  const [error, setError] = useState(false)
  const [repartidor, setRepartidor] = useState('')
  const [etiqueta, setEtiqueta] = useState<'' | EtiquetaCaso>('')
  const [accion, setAccion] = useState<Accion | null>(null)
  const [nota, setNota] = useState('')
  const [autorizador, setAutorizador] = useState('')
  const [enviando, setEnviando] = useState(false)
  // #1029 HU-03-B: corregir el inventario al revisar (o corregir un ajuste ya hecho).
  const [corregir, setCorregir] = useState(false)
  const [sentido, setSentido] = useState<'sobran' | 'faltan'>('faltan')
  const [cuantas, setCuantas] = useState('')
  const [motivo, setMotivo] = useState('')

  const cargar = useCallback(async () => {
    try {
      const r = await fetch(urlCasos, { credentials: 'include' })
      if (!r.ok) throw new Error(String(r.status))
      setDatos(await r.json())
      setError(false)
    } catch {
      setError(true)
    }
  }, [urlCasos])
  useEffect(() => {
    let cancelado = false
    fetch(urlCasos, { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: Datos) => { if (!cancelado) setDatos(d) })
      .catch(() => { if (!cancelado) setError(true) })
    return () => { cancelado = true }
  }, [urlCasos])

  const visibles = useMemo(
    () => (datos?.casos ?? []).filter((c) => (!repartidor || c.trabajador.id === repartidor) && (!etiqueta || c.etiqueta === etiqueta)),
    [datos, repartidor, etiqueta],
  )
  const repartidores = useMemo(() => {
    const m = new Map<string, string>()
    for (const c of datos?.casos ?? []) m.set(c.trabajador.id, c.trabajador.nombre)
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], 'es'))
  }, [datos])

  function abrir(tipo: 'revisar' | 'descontar', caso: Caso) {
    setNota('')
    setAutorizador('')
    setCorregir(false)
    setSentido('faltan')
    setCuantas('')
    setMotivo('')
    setAccion({ tipo, caso })
  }
  function abrirCorreccion(grupo: GrupoAjustes) {
    setSentido('faltan')
    setCuantas('')
    setMotivo('')
    setAccion({ tipo: 'corregirAjuste', grupo })
  }
  const cantidadAjuste = /^\d+$/.test(cuantas.trim()) && Number(cuantas) > 0 ? (sentido === 'sobran' ? 1 : -1) * Number(cuantas) : null
  const conAjuste = accion?.tipo === 'corregirAjuste' || (accion?.tipo === 'revisar' && corregir)
  const ajusteIncompleto = conAjuste && (cantidadAjuste === null || !motivo.trim())

  async function guardarAjuste() {
    if (!accion || accion.tipo === 'descontar' || cantidadAjuste === null) return
    const body = accion.tipo === 'corregirAjuste'
      ? { casoId: accion.grupo.casoId, cantidad: cantidadAjuste, motivo: motivo.trim(), corrigeAId: accion.grupo.ajustes[accion.grupo.ajustes.length - 1].id }
      : { casoId: accion.caso.id, cantidad: cantidadAjuste, motivo: motivo.trim() }
    const r = await fetch('/api/inventario/ajustes', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const json = await r.json().catch(() => null)
    if (!r.ok) {
      toast.error(json?.error?.message ?? json?.error ?? 'No se pudo guardar el ajuste. Intenta de nuevo.')
      return false
    }
    toast.success(`Ajuste de ${conSigno(cantidadAjuste)} guardado. Entra en el inventario del ${diaCorto(json.ajuste.dia)}; el cierre anterior no cambia.`)
    return true
  }

  async function confirmar() {
    if (!accion || enviando) return
    if (accion.tipo === 'descontar' && !autorizador) return
    if (ajusteIncompleto) return
    setEnviando(true)
    try {
      if (conAjuste) {
        if (await guardarAjuste()) { setAccion(null); await cargar() }
        return
      }
      const body = accion.tipo === 'revisar'
        ? { resolucion: 'SIN_CARGO', motivo: nota.trim() || undefined }
        : { resolucion: 'CON_CARGO', autorizadoPorId: autorizador }
      const r = await fetch(`/api/responsabilidades/${accion.caso.id}/resolver`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      const json = await r.json().catch(() => null)
      if (!r.ok) {
        toast.error(json?.error ?? 'No se pudo guardar. Intenta de nuevo.')
        return
      }
      const numero = accion.caso.embarque ? `del embarque #${accion.caso.embarque.numero}` : ''
      toast.success(accion.tipo === 'revisar'
        ? `Caso ${numero} revisado. Sale de la lista.`
        : `Descuento de ${formatCurrency(accion.caso.montoEstimado ?? 0)} a ${accion.caso.trabajador.nombre} registrado.`)
      setAccion(null)
      await cargar()
    } catch {
      toast.error('No se pudo guardar. Revisa la conexión e intenta de nuevo.')
    } finally {
      setEnviando(false)
    }
  }

  const resumenTop = (datos?.resumen ?? []).slice(0, 3)
  const sobrantes = (datos?.casos ?? []).filter((c) => c.etiqueta === 'SOBRANTE').length

  return (
    <div className="max-w-6xl mx-auto flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <Link href="/embarques" className="text-sm text-blue-700 hover:text-blue-900">← Embarques</Link>
          <h1 className="text-2xl font-bold text-gray-800">Casos por revisar</h1>
          {embarqueId && <p className="text-sm text-gray-600">Solo este embarque · <Link className="text-blue-700 underline" href="/embarques/revisar">Ver todos</Link></p>}
          <p className="text-sm text-gray-600">Lo que los cierres dejaron marcado. Cada caso sigue aquí hasta que alguien lo revise.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <label className="flex flex-col gap-1 text-xs text-gray-600">Persona
            <select value={repartidor} onChange={(e) => setRepartidor(e.target.value)} className="min-h-11 rounded-lg border border-gray-300 bg-white px-2 text-sm text-gray-900">
              <option value="">Todos</option>
              {repartidores.map(([id, nombre]) => <option key={id} value={id}>{nombre}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-gray-600">Tipo
            <select value={etiqueta} onChange={(e) => setEtiqueta(e.target.value as '' | EtiquetaCaso)} className="min-h-11 rounded-lg border border-gray-300 bg-white px-2 text-sm text-gray-900">
              <option value="">Todos</option>
              {(Object.keys(ETIQUETA_CASO_LABEL) as EtiquetaCaso[]).map((k) => <option key={k} value={k}>{ETIQUETA_CASO_LABEL[k]}</option>)}
            </select>
          </label>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-white p-4" role="alert">
          <p className="font-semibold text-red-700">No se pudieron cargar los casos.</p>
          <button type="button" onClick={() => void cargar()} className="mt-2 min-h-11 rounded-lg border border-gray-300 bg-white px-3 text-sm">Reintentar</button>
        </div>
      )}

      {!error && !datos && (
        <div className="rounded-xl border border-gray-200 bg-white p-4 flex flex-col gap-2" aria-busy="true" aria-label="Cargando casos">
          <div className="h-3 rounded bg-gray-200" />
          <div className="h-3 w-2/3 rounded bg-gray-200" />
        </div>
      )}

      {datos && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-xl border border-gray-200 bg-white p-4">
              <p className="text-xs text-gray-600">Abiertos</p>
              <p className="text-2xl font-bold">{datos.casos.length}</p>
            </div>
            <div className="rounded-xl border border-gray-200 bg-white p-4">
              <p className="text-xs text-gray-600">Sobrantes</p>
              <p className="text-2xl font-bold text-orange-800">{sobrantes}</p>
            </div>
            <div className="rounded-xl border border-gray-200 bg-white p-4">
              <p className="text-xs text-gray-600">Por persona, últimos {datos.diasResumen} días</p>
              {resumenTop.length === 0 && <p className="mt-1 text-sm text-gray-600">Sin casos.</p>}
              {resumenTop.map((r) => (
                <p key={r.trabajadorId} className="mt-1 text-sm">
                  <b>{r.nombre}</b> · {[r.sobrantes ? `${r.sobrantes} ${r.sobrantes === 1 ? 'sobrante' : 'sobrantes'}` : '', r.faltantes ? `${r.faltantes} ${r.faltantes === 1 ? 'faltante' : 'faltantes'}` : '', r.porVerificar ? `${r.porVerificar} por verificar`:''].filter(Boolean).join(', ')}
                </p>
              ))}
            </div>
          </div>

          {visibles.length === 0 ? (
            <div className="rounded-xl border border-gray-200 bg-white p-4 text-sm text-gray-600">
              {(datos?.casos.length ?? 0) > 0 ? 'Ningún caso coincide con el filtro.' : 'No hay casos por revisar.'}
            </div>
          ) : (
            <ul className="flex flex-col gap-3" aria-label="Casos por revisar">
              {visibles.map((c) => (
                <li key={c.id} className="rounded-xl border border-gray-200 bg-white p-4 flex flex-col gap-3 md:flex-row md:items-start md:justify-between" data-testid="caso-por-revisar">
                  <div className="flex flex-col gap-1 text-sm min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${BADGE[c.etiqueta]}`}>{ETIQUETA_CASO_LABEL[c.etiqueta]}</span>
                      {c.embarque
                        ? <Link href={`/embarques/${c.embarque.id}`} className="text-blue-700 hover:text-blue-900">Embarque #{c.embarque.numero}</Link>
                        : <span className="text-gray-600">Sin embarque</span>}
                      <span className="text-xs text-gray-600">{fecha(c.embarque?.fecha ?? c.createdAt)}</span>
                    </div>
                    <b>{c.trabajador.nombre}</b>
                    <p className="break-words text-gray-800">{textoCaso(c.descripcion)}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 md:justify-end md:shrink-0">
                    {c.montoEstimado != null && c.montoEstimado > 0 && <span className="font-semibold">{formatCurrency(c.montoEstimado)}</span>}
                    {c.puedeDescontar && (
                      <button type="button" onClick={() => abrir('descontar', c)} className="min-h-11 flex-1 md:flex-none rounded-lg border border-gray-300 bg-white px-3 text-sm font-semibold">
                        Descontar {formatCurrency(c.montoEstimado ?? 0)}
                      </button>
                    )}
                    <button type="button" onClick={() => abrir('revisar', c)} className="min-h-11 flex-1 md:flex-none rounded-lg border border-blue-700 bg-blue-700 px-3 text-sm font-semibold text-white">
                      Marcar revisado
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {(datos.ajustesInventario?.length ?? 0) > 0 && (
            <section className="flex flex-col gap-2" aria-label="Correcciones de inventario" data-testid="ajustes-inventario">
              <h2 className="text-base font-semibold text-gray-800">Correcciones de inventario, últimos {datos.diasResumen} días</h2>
              {datos.ajustesInventario!.map((g) => (
                <div key={g.casoId} className="rounded-xl border border-gray-200 bg-white p-4 text-sm flex flex-col gap-1">
                  <b>{g.trabajador}</b>
                  <p className="break-words text-gray-700">{textoCaso(g.descripcion)}</p>
                  {g.ajustes.map((a) => (
                    <div key={a.id} className="flex justify-between gap-3">
                      <span className="min-w-0 break-words text-gray-600">{a.correccion ? 'Corrección' : 'Ajuste'} · {diaCorto(a.dia)} · «{a.motivo}»</span>
                      <b className="shrink-0">{conSigno(a.cantidad)}</b>
                    </div>
                  ))}
                  {g.ajustes.length > 1 && <div className="flex justify-between gap-3 font-semibold"><span>Total ajustado por este caso</span><b>{conSigno(g.total)}</b></div>}
                  {datos.puedeCorregirAjuste && (
                    <div className="flex justify-end">
                      <button type="button" onClick={() => abrirCorreccion(g)} className="min-h-11 rounded-lg border border-gray-300 bg-white px-3 text-sm font-semibold">Corregir el ajuste</button>
                    </div>
                  )}
                </div>
              ))}
            </section>
          )}
        </>
      )}

      <Modal
        open={!!accion}
        onClose={() => !enviando && setAccion(null)}
        title={!accion ? '' : accion.tipo === 'corregirAjuste'
          ? 'Corregir el ajuste'
          : accion.tipo === 'descontar'
            ? `Descontar ${formatCurrency(accion.caso.montoEstimado ?? 0)} a ${accion.caso.trabajador.nombre}`
            : `Marcar revisado${accion.caso.embarque ? `: embarque #${accion.caso.embarque.numero}` : ''}`}
      >
        {accion && (
          <div className="flex flex-col gap-3">
            {accion.tipo === 'corregirAjuste' ? (
              <p className="text-sm text-gray-700">
                Ya se ajustó {conSigno(accion.grupo.total)}. Escribe solo la diferencia: queda como una línea nueva con quién y por qué; la anterior no se borra.
              </p>
            ) : (
              <p className="text-sm text-gray-700">
                {accion.tipo === 'descontar'
                  ? 'Queda como descuento en su próximo pago.'
                  : `${accion.caso.trabajador.nombre}. No se le descuenta nada.`}
              </p>
            )}
            {accion.tipo === 'revisar' && accion.caso.corrigeInventario && (
              <fieldset className="flex flex-col gap-2 text-sm" data-testid="revisar-inventario-opciones">
                <legend className="mb-1 text-xs font-semibold text-gray-600">¿Qué encontraste?</legend>
                <label className="flex min-h-11 items-center gap-2 rounded-lg border border-gray-300 px-3">
                  <input type="radio" name="que-encontraste" checked={!corregir} onChange={() => setCorregir(false)} />
                  {accion.caso.etiqueta==='INVENTARIO_POR_VERIFICAR' ? 'Solo marcar revisado, sin ajuste' : 'Faltaban de verdad: solo marcar revisado'}
                </label>
                <label className="flex min-h-11 items-center gap-2 rounded-lg border border-gray-300 px-3">
                  <input type="radio" name="que-encontraste" checked={corregir} onChange={() => setCorregir(true)} />
                  {accion.caso.etiqueta==='INVENTARIO_POR_VERIFICAR' ? 'Confirmé un error de conteo: corregir el inventario' : 'El conteo estaba mal: corregir el inventario'}
                </label>
              </fieldset>
            )}
            {conAjuste && (
              <div className="flex flex-col gap-2" data-testid="ajuste-inventario-form">
                <div className="flex flex-wrap gap-3">
                  <div className="flex flex-col gap-1 text-sm text-gray-600">Pacas
                    <div className="flex gap-2" role="group" aria-label="Sobran o faltan">
                      {(['sobran', 'faltan'] as const).map((v) => (
                        <button key={v} type="button" aria-pressed={sentido === v} onClick={() => setSentido(v)}
                          className={`min-h-11 rounded-lg border px-3 text-sm font-semibold ${sentido === v ? 'border-blue-700 bg-blue-700 text-white' : 'border-gray-300 bg-white text-gray-800'}`}>
                          {v === 'sobran' ? 'Sobran' : 'Faltan'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <label className="flex flex-col gap-1 text-sm text-gray-600">Cuántas
                    <input type="number" inputMode="numeric" min={1} value={cuantas} onChange={(e) => setCuantas(e.target.value)}
                      className="min-h-11 w-24 rounded-lg border border-gray-300 px-2 text-sm text-gray-900" />
                  </label>
                </div>
                <label className="flex flex-col gap-1 text-sm text-gray-600">Motivo *
                  <input value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={500}
                    className="min-h-11 rounded-lg border border-gray-300 px-2 text-sm text-gray-900" />
                </label>
                <p className="rounded-lg bg-blue-50 p-2 text-xs text-blue-900">Entra como ajuste en el inventario del primer día sin cerrar. El cierre ya guardado no cambia.</p>
              </div>
            )}
            {accion.tipo === 'revisar' && !corregir && (
              <label className="flex flex-col gap-1 text-sm text-gray-600">Nota (opcional)
                <textarea value={nota} onChange={(e) => setNota(e.target.value)} rows={2} maxLength={300} className="rounded-lg border border-gray-300 p-2 text-sm text-gray-900" />
              </label>
            )}
            {accion.tipo === 'descontar' && (
              <label className="flex flex-col gap-1 text-sm text-gray-600">Autorizado por
                <select value={autorizador} onChange={(e) => setAutorizador(e.target.value)} className="min-h-11 rounded-lg border border-gray-300 bg-white px-2 text-sm text-gray-900">
                  <option value="">Elige quién autoriza</option>
                  {datos?.autorizadores.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
                </select>
              </label>
            )}
            <div className="flex gap-2 justify-end">
              <button type="button" onClick={() => setAccion(null)} disabled={enviando} className="min-h-11 rounded-lg border border-gray-300 bg-white px-4 text-sm">Cancelar</button>
              <button
                type="button"
                onClick={() => void confirmar()}
                disabled={enviando || (accion.tipo === 'descontar' && !autorizador) || !!ajusteIncompleto}
                className={`min-h-11 rounded-lg px-4 text-sm font-semibold text-white disabled:opacity-50 ${accion.tipo === 'descontar' ? 'border border-red-700 bg-red-700' : 'border border-blue-700 bg-blue-700'}`}
              >
                {enviando ? 'Guardando…'
                  : accion.tipo === 'descontar' ? `Descontar ${formatCurrency(accion.caso.montoEstimado ?? 0)}`
                  : accion.tipo === 'corregirAjuste' ? 'Agregar corrección'
                  : corregir ? 'Corregir y marcar revisado' : 'Marcar revisado'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
