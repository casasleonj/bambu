'use client'

import { useCallback, useEffect, useState } from 'react'
import { useEscapeGuard } from '@/hooks/use-escape-guard'
import { formatCurrency } from '@/lib/utils'
import { SaldoFavorAnulacionAviso } from '@/components/saldo-favor/saldo-favor-anulacion-aviso'
import type { ImpactoComisionFila } from '@/lib/anulacion-comision'

/**
 * #1029 HU-05: ventana para anular un pedido entregado. Antes de confirmar revisa en el servidor
 * qué afecta (día ya cerrado, comisión de repartidor). Con comisión, el ADMIN elige si le corresponde;
 * sin elegir no se puede confirmar. Sin conexión, la anulación se encola como antes y el servidor
 * vuelve a exigir la revisión al sincronizar.
 */

export interface ImpactoAnulacion {
  diasCerrados: string[]
  comision: ImpactoComisionFila[]
  token: string
  requiereRevision: boolean
  puedeAnular: boolean
  motivoBloqueo?: string
}

export interface DatosAnulacion {
  motivo: string
  decisionComision?: 'CONSERVA' | 'NO_CORRESPONDE'
  impactoToken?: string
}

type Estado =
  | { tipo: 'cargando' }
  | { tipo: 'error'; sinConexion: boolean }
  | { tipo: 'listo'; impacto: ImpactoAnulacion }

const dinero = (n: number) => formatCurrency(n)
/** «lunes 15 dic» desde YYYY-MM-DD (el día ya viene en Bogotá). */
export function diaCorto(dia: string): string {
  const d = new Date(`${dia}T12:00:00Z`)
  return new Intl.DateTimeFormat('es-CO', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(d).replace(/\./g, '').replace(',', '').replace(/ de /g, ' ')
}

/** Frase de lo que pasa con la comisión de una fila si «No le corresponde». */
export function fraseNoCorresponde(f: ImpactoComisionFila): string {
  const partes: string[] = []
  if (f.sobrepago > 0) partes.push(`Los ${dinero(f.sobrepago)} ya pagados quedan para revisar en Nómina. Su próximo pago no cambia.`)
  if (f.pendienteAntes > f.pendienteDespues) partes.push(`Su comisión pendiente del ${diaCorto(f.dia)} baja de ${dinero(f.pendienteAntes)} a ${dinero(f.pendienteDespues)}.`)
  return partes.join(' ') || 'Su comisión de ese día baja.'
}

export function AnularPedidoDialog({ pedidoId, aviso, onCancel, onConfirm }: {
  pedidoId: string
  /** Mensaje del servidor cuando el impacto cambió al confirmar (se muestra arriba y se revisa de nuevo). */
  aviso?: string
  onCancel: () => void
  onConfirm: (datos: DatosAnulacion) => void
}) {
  const [estado, setEstado] = useState<Estado>({ tipo: 'cargando' })
  const [motivo, setMotivo] = useState('')
  const [decision, setDecision] = useState<'CONSERVA' | 'NO_CORRESPONDE' | null>(null)

  /** Lee el impacto; no toca el estado (el llamador decide cuándo aplicarlo). */
  const pedir = useCallback(async (): Promise<Estado> => {
    try {
      const res = await fetch(`/api/pedidos/${pedidoId}/anular/impacto`, { credentials: 'include', signal: AbortSignal.timeout(15_000) })
      const cuerpo = await res.json().catch(() => null) as { data?: ImpactoAnulacion } | ImpactoAnulacion | null
      const datos = cuerpo && 'token' in cuerpo ? cuerpo : (cuerpo as { data?: ImpactoAnulacion } | null)?.data
      if (!res.ok || !datos) return { tipo: 'error', sinConexion: false }
      return { tipo: 'listo', impacto: datos }
    } catch {
      return { tipo: 'error', sinConexion: typeof navigator !== 'undefined' && navigator.onLine === false }
    }
  }, [pedidoId])

  useEffect(() => {
    let vigente = true
    void pedir().then((e) => { if (vigente) setEstado(e) })
    return () => { vigente = false }
  }, [pedir])

  const reintentar = async () => {
    setEstado({ tipo: 'cargando' })
    setDecision(null)
    setEstado(await pedir())
  }
  useEscapeGuard(true, onCancel)

  const impacto = estado.tipo === 'listo' ? estado.impacto : null
  const conComision = !!impacto && impacto.comision.length > 0
  const sinConexion = estado.tipo === 'error' && estado.sinConexion
  const puedeConfirmar = motivo.trim().length > 0 && (
    (impacto && impacto.puedeAnular && (!conComision || decision !== null)) || sinConexion
  )
  const nombres = impacto ? [...new Set(impacto.comision.map(f => f.nombre))] : []
  const sobrepagoTotal = impacto ? impacto.comision.reduce((s, f) => s + Math.round(f.sobrepago * 100), 0) / 100 : 0
  const yaPagada = !!impacto && impacto.comision.some(f => f.sobrepago > 0 || f.enNomina)

  const confirmar = () => {
    if (!puedeConfirmar) return
    onConfirm({
      motivo: motivo.trim(),
      ...(decision ? { decisionComision: decision } : {}),
      ...(impacto ? { impactoToken: impacto.token } : {}),
    })
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onCancel}>
      <div role="dialog" aria-modal="true" aria-labelledby="anular-titulo" data-testid="anular-pedido-dialog"
        className="max-h-[92vh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 shadow-2xl sm:max-w-md sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}>
        <h3 id="anular-titulo" className="text-lg font-bold text-gray-900">Anular pedido entregado</h3>

        {aviso && (
          <p className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="anular-aviso-cambio">{aviso}</p>
        )}

        {estado.tipo === 'cargando' && (
          <div className="mt-4" aria-busy="true" data-testid="anular-cargando">
            <p className="text-sm text-gray-600">Revisando qué afecta esta anulación…</p>
            <div className="mt-2 h-3 w-2/3 animate-pulse rounded bg-gray-200 motion-reduce:animate-none" />
            <div className="mt-2 h-10 animate-pulse rounded bg-gray-200 motion-reduce:animate-none" />
          </div>
        )}

        {estado.tipo === 'error' && (
          <div className="mt-4 space-y-2" data-testid="anular-error">
            {sinConexion ? (
              <p className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
                Sin conexión. Si el pedido no afecta comisiones ni días cerrados, se anula al volver la conexión. Si los afecta, no se anula: te lo pediremos revisar con conexión.
              </p>
            ) : (
              <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900">
                No pude revisar qué afecta esta anulación. Revisa la conexión y vuelve a intentar.
              </p>
            )}
            <button type="button" onClick={() => void reintentar()} className="min-h-11 rounded-lg border border-gray-300 bg-white px-4 text-sm font-semibold text-gray-800">Reintentar</button>
          </div>
        )}

        {impacto && !impacto.puedeAnular && (
          <>
            <p className="mt-4 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900" data-testid="anular-solo-admin">
              {impacto.motivoBloqueo ?? (conComision
                ? `Este pedido le dio comisión a ${nombres.join(' y ')}. Solo un administrador puede anularlo y decidir si la comisión le corresponde.`
                : `El ${diaCorto(impacto.diasCerrados[0])} ya está cerrado. Solo un administrador puede anular este pedido.`)}
            </p>
            <div className="mt-4 flex justify-end">
              <button type="button" onClick={onCancel} className="min-h-11 rounded-lg border border-gray-300 bg-gray-100 px-4 text-sm font-semibold text-gray-900">Entendido</button>
            </div>
          </>
        )}

        {(impacto?.puedeAnular || sinConexion) && (
          <>
            <p className="mt-1 text-sm text-gray-600">Esta acción es irreversible y afectará el historial de ventas.</p>
            {impacto && impacto.diasCerrados.length > 0 && (
              <p className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="anular-dia-cerrado">
                <strong>El {impacto.diasCerrados.map(diaCorto).join(' y el ')} ya {impacto.diasCerrados.length === 1 ? 'está cerrado' : 'están cerrados'}.</strong>{' '}
                Ese cierre guardado no cambia. La nota de crédito y los ajustes salen en el cierre de hoy.
              </p>
            )}
            <label className="mt-3 block">
              <span className="mb-1 block text-xs font-medium text-gray-600">Motivo de anulación *</span>
              <input type="text" value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={500} autoFocus
                placeholder="Ej: error en facturación, cliente devolvió..." data-testid="anular-motivo"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-base outline-none transition focus:border-red-500 focus:ring-2 focus:ring-red-200" />
            </label>

            {impacto && conComision && (
              <fieldset className="mt-4" data-testid="anular-comision">
                <legend className="text-xs font-semibold uppercase tracking-wide text-gray-500">Comisión del repartidor</legend>
                <ul className="mt-1 space-y-1 text-sm text-gray-800">
                  {impacto.comision.map(f => (
                    <li key={`${f.trabajadorId}-${f.dia}`}>
                      {f.nombre} ganó <strong>{dinero(f.comision)}</strong> por este pedido ({diaCorto(f.dia)}).
                      {f.enNomina ? <strong> Ya está en su nómina.</strong> : f.sobrepago > 0 ? <strong> Ya se le pagó.</strong> : null}
                    </li>
                  ))}
                </ul>
                <label className={`mt-2 flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm ${decision === 'CONSERVA' ? 'border-blue-600 bg-blue-50' : 'border-gray-300'}`}>
                  <input type="radio" name="decision-comision" className="mt-1 h-4 w-4" checked={decision === 'CONSERVA'} onChange={() => setDecision('CONSERVA')} data-testid="anular-conserva" />
                  <span><strong>Le corresponde</strong><br /><span className="text-gray-600">La comisión se conserva. Nada cambia en sus pagos.</span></span>
                </label>
                <label className={`mt-2 flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm ${decision === 'NO_CORRESPONDE' ? 'border-blue-600 bg-blue-50' : 'border-gray-300'}`}>
                  <input type="radio" name="decision-comision" className="mt-1 h-4 w-4" checked={decision === 'NO_CORRESPONDE'} onChange={() => setDecision('NO_CORRESPONDE')} data-testid="anular-no-corresponde" />
                  <span><strong>No le corresponde</strong><br /><span className="text-gray-600">{impacto.comision.map(fraseNoCorresponde).join(' ')}</span></span>
                </label>
              </fieldset>
            )}

            <div className="mt-3"><SaldoFavorAnulacionAviso pedidoId={pedidoId} accion="anular" /></div>

            <div className="mt-3 rounded-lg border border-red-100 bg-red-50 p-3">
              <p className="mb-1 text-xs font-semibold text-red-700">Esto hará:</p>
              <ul className="list-disc space-y-0.5 pl-5 text-xs text-red-800">
                <li>{impacto && impacto.diasCerrados.length > 0 ? 'Se creará una nota de crédito con fecha de hoy' : 'Se creará una nota de crédito'}</li>
                <li>Se anulará la factura asociada</li>
                <li>El saldo se marcará como cero</li>
                <li>Afectará los reportes de ventas</li>
                {decision === 'NO_CORRESPONDE' && sobrepagoTotal > 0 && <li>Quedan {dinero(sobrepagoTotal)} de {nombres.join(' y ')} para revisar en Nómina</li>}
                {impacto && impacto.diasCerrados.map(d => <li key={d}>El cierre del {diaCorto(d)} no cambia</li>)}
              </ul>
            </div>

            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={onCancel} className="min-h-11 flex-1 rounded-lg border border-gray-300 bg-gray-100 px-4 text-sm font-semibold text-gray-900 sm:flex-none">No, mantener</button>
              <button type="button" onClick={confirmar} disabled={!puedeConfirmar} data-testid="anular-confirmar"
                className="min-h-11 flex-1 rounded-lg bg-red-600 px-4 text-sm font-semibold text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:bg-red-300 sm:flex-none">Sí, anular</button>
            </div>
            {conComision && decision === null && (
              <p className="mt-1 text-right text-xs text-gray-500">Elige si la comisión le corresponde.</p>
            )}
            {yaPagada && decision === 'CONSERVA' && (
              <p className="mt-1 text-right text-xs text-gray-500">Sus pagos no cambian.</p>
            )}
          </>
        )}
      </div>
    </div>
  )
}
