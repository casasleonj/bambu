import { formatCurrency } from '@/lib/utils'
import { isConsumidorFinalCanonical } from '@/lib/cliente-canonical'
import type { RecibidoEnRuta } from '@/lib/cierre-recibido-ruta'
import type { Pedido } from './types'

const fechaBogota = (value?: string | null) => value && Number.isFinite(new Date(value).getTime())
  ? new Date(value).toLocaleString('es-CO', { timeZone: 'America/Bogota' })
  : 'Sin información'
const estadoPago: Record<string, string> = { REPORTADO: 'Por verificar', CONFIRMADO: 'Confirmado', DISCREPANTE: 'En revisión' }
const nombres: Record<string, string> = { PACA_AGUA: 'pacas de agua', PACA_HIELO: 'pacas de hielo', BOTELLON: 'botellones', BOLSA_AGUA: 'bolsas de agua', BOLSA_HIELO: 'bolsas de hielo' }

export function VentasRutaResumen({ pedido, recibido, onGestionar }: { pedido: Pedido; recibido?: RecibidoEnRuta; onGestionar: () => void }) {
  const titulo = isConsumidorFinalCanonical(pedido.clienteId) ? 'Venta libre' : pedido.nombreNegocioCli || pedido.nombreCli
  const autor = pedido.createdBy ? [pedido.createdBy.nombre, pedido.createdBy.apellido].filter(Boolean).join(' ') : null
  return <article className="mb-3 rounded-lg border p-3 text-sm space-y-2" data-testid={`venta-ruta-${pedido.numero}`}>
    <div className="flex flex-wrap justify-between items-baseline gap-2">
      <strong>{titulo} · #{pedido.numero}</strong>
      <span className="text-xs text-gray-500">Ya registrada</span>
    </div>
    <p>{(pedido.items ?? []).filter(i => (i.cantPedido ?? 0) > 0).map(i =>
      `${i.cantEntrega ?? 0}/${i.cantPedido} ${nombres[i.producto] ?? i.producto} entregadas`).join(' · ') || 'Detalle de productos no disponible'}</p>
    <p>Total del pedido: <strong>{formatCurrency(Number(pedido.total))}</strong> · Pagado al pedido: {formatCurrency(Number(pedido.totalPagado))} · Saldo: {formatCurrency(Number(pedido.saldo))}</p>
    <p>Registró: {autor || 'Sin información'} · Venta reportada: {fechaBogota(pedido.occurredAt)} · Captura del dispositivo: {fechaBogota(pedido.capturedAt)}</p>
    {recibido && <p>Reportado en este embarque: {formatCurrency(recibido.total)} · Efectivo: {formatCurrency(recibido.efectivo)}</p>}
    {(pedido.pagos ?? []).length > 0 && <div>
      <p className="font-medium">Pagos del pedido</p>
      <ul>{pedido.pagos?.map(p => <li key={p.id}>{p.metodo}: {formatCurrency(Number(p.monto))}{p.metodo !== 'EFECTIVO' ? ` · ${estadoPago[p.confirmacion] ?? 'Sin información'}` : ''}</li>)}</ul>
    </div>}
    <p className="text-xs text-gray-500">La conciliación usa esta venta existente. No vuelvas a registrarla.</p>
    <button type="button" onClick={onGestionar} className="min-h-11 text-blue-700 underline">Gestionar en Pedidos</button>
  </article>
}
