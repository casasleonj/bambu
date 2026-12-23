'use client'

import { formatImportePedido as formatCurrency } from '@/lib/precio-formato'
import type { RepartoFiadosPreviewDTO } from '@/modules/pedidos/application/dto'
import { fechaCortaFiado } from './cobro-aviso'

export interface CobroFiadosRepartoProps {
  reparto: RepartoFiadosPreviewDTO
  /** Nombre del cliente para el resumen «Deuda de … antes». */
  clienteNombre: string
  /** Texto entre paréntesis del pedido nuevo cuando se entrega después (p. ej. «entrega mañana»), o null. */
  entregaDespues: string | null
  /** Venta en ruta: nombre del repartidor que recibió el dinero (y aviso de promesa), o null. */
  repartidorNombre: string | null
}

/**
 * #1243 (maqueta aprobada el 14-dic-2026): a dónde va el dinero cuando el cliente ya debía otros pedidos. El servidor
 * hace el mismo reparto al guardar (primero el fiado más antiguo). Solo se monta si el preview trae `repartoFiados`,
 * es decir, si el cliente debe y hay pago: sin fiados la pantalla queda como siempre.
 */
export function CobroFiadosReparto({ reparto, clienteNombre, entregaDespues, repartidorNombre }: CobroFiadosRepartoProps) {
  const sube = Math.round((reparto.deudaDespues - reparto.deudaAntes) * 100) / 100
  const nombre = clienteNombre || 'el cliente'
  return (
    <div className="flex flex-col gap-2" data-testid="cobro-fiados-reparto">
      <div className="flex flex-col gap-2 rounded-xl border-l-4 border-teal-700 bg-teal-50 p-3">
        <b className="text-sm text-teal-700">Este pago abona primero lo más antiguo</b>
        <ul className="flex flex-col gap-1.5 text-sm">
          {reparto.anteriores.map((a) => (
            <li key={a.pedidoId} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 border-t border-dashed border-gray-200 pt-1.5 first:border-t-0 first:pt-0"
              data-testid="reparto-fiado">
              <span>#{a.numero}{a.fecha ? ` · ${fechaCortaFiado(a.fecha)}` : ''}</span>
              <b className="tabular-nums">{formatCurrency(a.montoAplicado)}</b>
              <span className="col-span-2 text-xs text-gray-500">
                {a.saldoRestante > 0 ? `Sigue debiendo ${formatCurrency(a.saldoRestante)}` : 'Queda pagado'}
              </span>
            </li>
          ))}
          <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 border-t border-dashed border-gray-200 pt-1.5" data-testid="reparto-pedido-nuevo">
            <span>Este pedido{entregaDespues ? ` (${entregaDespues})` : ''}</span>
            <b className="tabular-nums">{formatCurrency(reparto.alPedido)}</b>
            <span className="col-span-2 text-xs text-gray-500">
              {reparto.saldoPedido > 0
                ? `${entregaDespues ? 'Sale a ruta por cobrar' : 'Queda por cobrar'} ${formatCurrency(reparto.saldoPedido)}`
                : 'Queda pagado'}
            </span>
          </li>
          {reparto.sobrante > 0 && (
            <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 border-t border-dashed border-gray-200 pt-1.5" data-testid="reparto-saldo-favor">
              <span>Saldo a favor</span>
              <b className="tabular-nums text-teal-700">{formatCurrency(reparto.sobrante)}</b>
            </li>
          )}
        </ul>
        {repartidorNombre && (
          <p className="text-xs font-bold text-teal-700">Recibió el dinero: {repartidorNombre} (repartidor).</p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2">
          <small className="block text-xs font-bold text-gray-500">Deuda de {nombre} antes</small>
          <b className="tabular-nums" data-testid="reparto-deuda-antes">{formatCurrency(reparto.deudaAntes)}</b>
        </div>
        <div className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2">
          <small className="block text-xs font-bold text-gray-500">Después de guardar</small>
          <b className="tabular-nums" data-testid="reparto-deuda-despues">{formatCurrency(reparto.deudaDespues)}</b>
        </div>
      </div>

      {repartidorNombre && (sube > 0 ? (
        <p role="status" className="rounded-xl border-l-4 border-amber-500 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          La deuda de {nombre} sube {formatCurrency(sube)}. Como hoy: hace falta fecha de promesa de pago y se aplica el límite de fiados.
        </p>
      ) : (
        <p role="status" className="rounded-xl border-l-4 border-emerald-500 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          Recibió el valor completo de la venta: la deuda total de {nombre} no crece. No se pide promesa de pago.
        </p>
      ))}
      {entregaDespues && reparto.saldoPedido > 0 && (
        <p role="status" className="rounded-xl border-l-4 border-amber-500 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          El repartidor verá este pedido «por cobrar», no «pagado por adelantado».
        </p>
      )}
    </div>
  )
}

/** #1243: aviso cuando el reparto cambió entre dos vistas previas porque otro usuario cobró a este cliente. */
export function CobroFiadosConflicto({ clienteNombre, onVer }: { clienteNombre: string; onVer: () => void }) {
  return (
    <div role="alert" className="rounded-xl border-l-4 border-red-500 bg-red-50 px-3 py-2 text-sm text-red-800" data-testid="cobro-fiados-conflicto">
      <b>Otro usuario registró un cobro de {clienteNombre || 'este cliente'} mientras creabas el pedido.</b>{' '}
      Revisa el reparto actualizado antes de guardar.
      <button type="button" onClick={onVer}
        className="mt-2 block min-h-[44px] rounded-xl border border-gray-200 bg-white px-4 text-sm font-extrabold text-blue-700">
        Ver reparto nuevo
      </button>
    </div>
  )
}
