'use client'
// #1222 fase 2: marcar «Entregado al encargado» el efectivo que una persona recibió después del cierre.
// Nadie escribe montos: se marcan cobros completos y el total sale de ellos. El servidor vuelve a
// calcular todo y rechaza lo que ya se entregó; esta pantalla solo muestra y manda los cobros marcados.
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Modal } from '@/components/modal'
import { formatCurrency } from '@/lib/utils'
import type { CobroPostCierre, CobrosPostCierre } from '@/lib/cobros-post-cierre'
import { descripcionCobro, etiquetaMetodoCobro, horaCobro, idCobroFila } from './cobros-post-cierre'

const idDe = idCobroFila
const sumar = (cs: CobroPostCierre[]) => cs.reduce((t, c) => t + Math.round(c.neto * 100), 0) / 100
const ERROR_GENERAL = 'No se pudo guardar la entrega. No se marcó nada; inténtalo de nuevo.'

interface Encargado { id: string; nombre: string }

export function EntregaEncargadoDialog({ fecha, responsable, cobros, onClose, onEntregado }: {
  fecha: string
  responsable: string
  /** Cobros entregables de esta persona. */
  cobros: CobroPostCierre[]
  onClose: () => void
  onEntregado: () => void
}) {
  const [marcados, setMarcados] = useState<Set<string>>(() => new Set(cobros.map(idDe)))
  const [encargados, setEncargados] = useState<Encargado[] | null>(null)
  const [encargadoId, setEncargadoId] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const ctrl = new AbortController()
    fetch('/api/cierre/entregas-encargado', { signal: ctrl.signal })
      .then(async res => {
        const json = await res.json()
        if (!res.ok) throw new Error(json.error?.message ?? 'No se pudo leer la lista de encargados.')
        setEncargados(json.encargados as Encargado[])
      })
      .catch((e: unknown) => {
        if (e instanceof DOMException && e.name === 'AbortError') return
        setEncargados([])
        setError(e instanceof Error ? e.message : 'No se pudo leer la lista de encargados.')
      })
    return () => ctrl.abort()
  }, [])

  const elegidos = useMemo(() => cobros.filter(c => marcados.has(idDe(c))), [cobros, marcados])
  const quedan = useMemo(() => cobros.filter(c => !marcados.has(idDe(c))), [cobros, marcados])
  const total = sumar(elegidos)
  const encargado = encargados?.find(e => e.id === encargadoId)
  const puedeGuardar = elegidos.length > 0 && !!encargado && !guardando

  const alternar = (id: string) => setMarcados(prev => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  async function guardar() {
    if (!puedeGuardar || !encargado) return
    setGuardando(true)
    setError(null)
    try {
      const res = await fetch('/api/cierre/entregas-encargado', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fecha, encargadoId,
          pagoIds: elegidos.flatMap(c => (c.pagoId ? [c.pagoId] : [])),
          abonoIds: elegidos.flatMap(c => (c.abonoId ? [c.abonoId] : [])),
          ingresoSaldoFavorIds: elegidos.flatMap(c => (c.ingresoSaldoFavorId ? [c.ingresoSaldoFavorId] : [])),
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (res.status === 201) {
        const guardada = json.entrega as { total: number; encargado: string }
        const resto = sumar(quedan)
        toast.success(`Entrega guardada: ${formatCurrency(guardada.total)} a ${guardada.encargado}.`, {
          description: resto > 0 ? `${responsable} tiene ${formatCurrency(resto)} por entregar.` : undefined,
        })
        onEntregado()
        onClose()
        return
      }
      setError(res.status >= 500 ? ERROR_GENERAL : (json.error?.message ?? ERROR_GENERAL))
      // Otra pestaña ya marcó algo: la lista que se ve está vieja.
      if (res.status === 409) onEntregado()
    } catch {
      setError(ERROR_GENERAL)
    } finally {
      setGuardando(false)
    }
  }

  return (
    <Modal open onClose={guardando ? () => {} : onClose} title={`Entregar al encargado del dinero · cobros de ${responsable}`} data-testid="entrega-encargado-dialog">
      <h3 className="mb-1 text-base font-semibold text-emerald-900">Entregar al encargado del dinero · cobros de {responsable}</h3>
      <p className="mb-3 text-xs text-muted-foreground">
        Marca los cobros en efectivo que entregaste. El total lo calcula el sistema; lo que desmarques sigue «Por entregar».
      </p>
      <ul className="mb-3 space-y-1">
        {cobros.map(c => {
          const id = idDe(c)
          const marcado = marcados.has(id)
          return (
            <li key={id}>
              <label className="flex cursor-pointer items-start gap-2 rounded border border-slate-200 p-2 text-sm">
                <input type="checkbox" className="mt-1 h-4 w-4" checked={marcado} onChange={() => alternar(id)} disabled={guardando} data-testid={`entrega-cobro-${id}`} />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap justify-between gap-2">
                    <b className="tabular-nums">{formatCurrency(c.neto)} · {etiquetaMetodoCobro(c.metodo)}</b>
                    <span className="text-xs text-muted-foreground">{marcado ? horaCobro(c.registradoAt) : 'Sigue por entregar'}</span>
                  </span>
                  <span className="block">{descripcionCobro(c)}</span>
                </span>
              </label>
            </li>
          )
        })}
      </ul>
      <div className="mb-3 flex items-center justify-between rounded-lg bg-emerald-50 p-3 text-sm">
        <span>Total a entregar <span className="text-xs text-muted-foreground">(calculado, {elegidos.length} {elegidos.length === 1 ? 'cobro' : 'cobros'})</span></span>
        <b className="text-lg tabular-nums" data-testid="entrega-total">{formatCurrency(total)}</b>
      </div>
      {quedan.length > 0 && elegidos.length > 0 && (
        <p className="mb-3 rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
          {quedan.length === 1 ? 'El cobro' : 'Los cobros'} {quedan.map(c => (c.pedidoNumero != null ? `#${c.pedidoNumero}` : descripcionCobro(c))).join(', ')} ({formatCurrency(sumar(quedan))}) {quedan.length === 1 ? 'sigue' : 'siguen'} «Por entregar» a nombre de {responsable} y se ve en el cierre y en los reportes hasta que se entregue.
        </p>
      )}
      <label className="mb-1 block text-sm font-medium" htmlFor="entrega-encargado-select">¿A quién se lo entregaste?</label>
      <select
        id="entrega-encargado-select"
        className="mb-3 w-full rounded-lg border border-slate-300 p-2 text-sm"
        value={encargadoId}
        onChange={e => setEncargadoId(e.target.value)}
        disabled={guardando || encargados === null}
      >
        <option value="">{encargados === null ? 'Cargando…' : 'Elige al encargado del dinero'}</option>
        {encargados?.map(e => <option key={e.id} value={e.id}>{e.nombre}</option>)}
      </select>
      {error && <p role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 p-2 text-sm text-red-800">{error}</p>}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" className="min-h-11 rounded-lg border border-slate-300 px-4 py-2 text-sm" onClick={onClose} disabled={guardando}>Cancelar</button>
        <button
          type="button"
          className="min-h-11 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          onClick={guardar}
          disabled={!puedeGuardar}
          data-testid="entrega-confirmar"
        >
          {guardando ? 'Guardando…' : encargado ? `Sí, le entregué ${formatCurrency(total)} a ${encargado.nombre}` : 'Sí, la entregué'}
        </button>
      </div>
    </Modal>
  )
}

/** «Por entregar, por persona»: un botón por quien tiene efectivo sin entregar (solo ADMIN). */
export function PorEntregarPorPersona({ fecha, cobros, onEntregado }: {
  fecha: string
  cobros: CobrosPostCierre
  onEntregado: () => void
}) {
  const [abierto, setAbierto] = useState<string | null>(null)
  const grupos = cobros.totales.porEntregarPorResponsable
  if (grupos.length === 0) return null
  const cobrosDe = (clave: string) => cobros.filas.filter(c => c.entregable && c.responsableClave === clave)
  const grupoAbierto = grupos.find(g => g.responsableClave === abierto)
  return (
    <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-3" data-testid="por-entregar-por-persona">
      <h5 className="mb-2 text-sm font-semibold text-amber-900">Por entregar, por persona</h5>
      <ul className="space-y-2">
        {grupos.map(g => (
          <li key={g.responsableClave} className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-sm">
              <b>{g.responsable}</b> · <span className="tabular-nums">{formatCurrency(g.total)}</span> en {g.cantidad} {g.cantidad === 1 ? 'cobro' : 'cobros'}
            </span>
            <button
              type="button"
              className="min-h-11 rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white"
              onClick={() => setAbierto(g.responsableClave)}
              data-testid={`entregar-${g.responsableClave}`}
            >
              Entregar al encargado ({formatCurrency(g.total)} · {g.cantidad} {g.cantidad === 1 ? 'cobro' : 'cobros'})
            </button>
          </li>
        ))}
      </ul>
      {grupoAbierto && (
        <EntregaEncargadoDialog
          key={grupoAbierto.responsableClave}
          fecha={fecha}
          responsable={grupoAbierto.responsable}
          cobros={cobrosDe(grupoAbierto.responsableClave)}
          onClose={() => setAbierto(null)}
          onEntregado={onEntregado}
        />
      )}
    </div>
  )
}
