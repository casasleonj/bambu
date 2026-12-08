'use client'

import { formatCurrency } from '@/lib/utils'
import type { DeudaItem, DeudasTrabajador } from '@/lib/deuda-trabajador-resumen'
import type { EstadoCarga } from './use-deudas'

function fechaCorta(iso: string): string {
  return new Date(iso).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Bogota' })
}

function PedidoCelda({ item }: { item: DeudaItem }) {
  if (!item.pedido) return <span className="text-gray-400">— <span className="text-xs">(no viene de un pedido)</span></span>
  return (
    <span>
      Pedido #{item.pedido.numero}
      <span className="block text-xs text-gray-500">{item.pedido.cliente}</span>
    </span>
  )
}

function BotonAbonar({ id, onAbonar, bloque = false }: { id: string; onAbonar: (id: string) => void; bloque?: boolean }) {
  return (
    <button type="button" onClick={() => onAbonar(id)} data-testid="deuda-abonar"
      className={`min-h-[40px] rounded-lg border border-green-600 bg-green-50 px-3 text-sm font-semibold text-green-800 hover:bg-green-100 ${bloque ? 'mt-2 w-full' : ''}`}>
      Abonar
    </button>
  )
}

/** #865 F3c: de dónde viene la deuda. Solo si el servidor mandó el origen (roles administrativos). */
function OrigenTraslado({ item }: { item: DeudaItem }) {
  if (item.traslado === undefined) return null
  if (item.traslado) {
    const t = item.traslado
    return (
      <span className="mt-1 block text-xs text-gray-600" data-testid="deuda-origen">
        Trasladada de fiado el {fechaCorta(t.fecha)} · la registró {t.registradoPor}, la autorizó {t.autorizadoPor}.
        <span className="block">Motivo: {t.motivo}</span>
      </span>
    )
  }
  if (item.concepto !== 'Fiado no cobrado') return null
  return <span className="mt-1 block text-xs text-gray-400" data-testid="deuda-origen">Sin origen registrado</span>
}

/**
 * Lista de deudas pendientes, solo lectura: tabla en pantallas anchas, tarjetas en móvil.
 * Los estados de carga y error viven aquí para que el detalle y Mi perfil se vean igual.
 */
export function DeudaLista({
  estado,
  datos,
  onReintentar,
  onAbonar,
}: {
  estado: EstadoCarga
  datos: DeudasTrabajador | null
  onReintentar: () => void
  /** #570: si viene (ADMIN/ASISTENTE), cada deuda con saldo muestra «Abonar». Sin esto la lista es solo lectura. */
  onAbonar?: (deudaId: string) => void
}) {
  if (estado === 'cargando') {
    return (
      <div className="p-4 space-y-2" aria-label="Cargando deuda" data-testid="deuda-cargando">
        {[0, 1, 2].map((i) => <div key={i} className="h-5 rounded bg-gray-200 animate-pulse" />)}
      </div>
    )
  }
  if (estado === 'error' || !datos) {
    return (
      <div role="alert" className="p-4 space-y-2 text-sm text-gray-600" data-testid="deuda-error">
        <p>No se pudo cargar la deuda. Revisa tu conexión e inténtalo de nuevo.</p>
        <button
          type="button"
          onClick={onReintentar}
          className="px-3 py-2 rounded-lg border border-blue-600 bg-blue-50 text-blue-700 font-semibold min-h-[40px]"
        >
          Reintentar
        </button>
      </div>
    )
  }

  return (
    <div data-testid="deuda-lista">
      <div className="px-4 py-3 bg-orange-50 text-orange-800 flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm">Total pendiente · {datos.cantidad} {datos.cantidad === 1 ? 'deuda' : 'deudas'}</span>
        <b className="text-xl tabular-nums" data-testid="deuda-total">{formatCurrency(datos.totalPendiente)}</b>
      </div>

      <div className="hidden md:block overflow-x-auto" data-testid="deuda-tabla">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wide text-gray-500">
              <th className="px-4 pt-3 pb-1 font-medium">Fecha</th>
              <th className="px-4 pt-3 pb-1 font-medium">Concepto</th>
              <th className="px-4 pt-3 pb-1 font-medium">Pedido</th>
              <th className="px-4 pt-3 pb-1 font-medium text-right">Total</th>
              <th className="px-4 pt-3 pb-1 font-medium text-right">Falta pagar</th>
              {onAbonar && <th className="px-4 pt-3 pb-1 font-medium"><span className="sr-only">Acciones</span></th>}
            </tr>
          </thead>
          <tbody>
            {datos.items.map((i) => (
              <tr key={`${i.origen}-${i.id}`} className="border-t align-top" data-testid="deuda-fila">
                <td className="px-4 py-2.5 whitespace-nowrap">{fechaCorta(i.fecha)}</td>
                <td className="px-4 py-2.5">
                  {i.concepto}
                  {i.detalle && <span className="block text-xs text-gray-500">{i.detalle}</span>}
                  <OrigenTraslado item={i} />
                </td>
                <td className="px-4 py-2.5"><PedidoCelda item={i} /></td>
                <td className="px-4 py-2.5 text-right tabular-nums whitespace-nowrap">{formatCurrency(i.total)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums whitespace-nowrap font-semibold">{formatCurrency(i.pendiente)}</td>
                {onAbonar && <td className="px-4 py-2.5 text-right">{i.origen === 'DEUDA' && i.pendiente > 0 && <BotonAbonar id={i.id} onAbonar={onAbonar} />}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="md:hidden divide-y" data-testid="deuda-tarjetas">
        {datos.items.map((i) => (
          <li key={`${i.origen}-${i.id}`} className="px-4 py-3 space-y-1">
            <div className="flex justify-between gap-3">
              <b>{i.concepto}</b>
              <b className="tabular-nums">{formatCurrency(i.pendiente)}</b>
            </div>
            {i.detalle && <p className="text-xs text-gray-500">{i.detalle}</p>}
            <div className="text-sm"><PedidoCelda item={i} /></div>
            <OrigenTraslado item={i} />
            <p className="text-xs text-gray-500">
              {fechaCorta(i.fecha)} · Total {formatCurrency(i.total)}
              {i.pendiente < i.total ? ` · Falta ${formatCurrency(i.pendiente)}` : ''}
            </p>
            {onAbonar && i.origen === 'DEUDA' && i.pendiente > 0 && <BotonAbonar id={i.id} onAbonar={onAbonar} bloque />}
          </li>
        ))}
      </ul>
    </div>
  )
}
