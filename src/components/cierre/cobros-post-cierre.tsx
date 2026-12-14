// #1222 (primera fase de #1182): lista de cobros registrados después del cierre de un día ya cerrado.
// Solo muestra lo que devuelve `postCierre.cobros` (cada cobro una vez, misma regla de la caja).
// No suma nada al cierre guardado ni a la caja de mañana.
import { formatCurrency } from '@/lib/utils'
import type { CobroPostCierre, CobrosPostCierre, TipoCobroPostCierre } from '@/lib/cobros-post-cierre'

const ETIQUETA_TIPO: Record<TipoCobroPostCierre, string> = {
  COBRO_ANTERIOR: 'Cobro de pedido anterior al cierre',
  VENTA_NUEVA: 'Venta después del cierre',
  ABONO_CARTERA: 'Abono a factura',
}

const ETIQUETA_METODO: Record<string, string> = {
  EFECTIVO: 'Efectivo', NEQUI: 'Nequi', TRANSFERENCIA: 'Transferencia', DAVIPLATA: 'Daviplata', BONO: 'Bono',
}

export const etiquetaTipoCobro = (t: TipoCobroPostCierre) => ETIQUETA_TIPO[t]
export const etiquetaMetodoCobro = (m: string) => ETIQUETA_METODO[m] ?? m
export const horaCobro = (iso: string) =>
  new Date(iso).toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit' })
/** `null` = la oficina (#472). */
export const quienRecibio = (c: CobroPostCierre) => c.recibidoPor ?? 'Oficina'
export const descripcionCobro = (c: CobroPostCierre) =>
  `${etiquetaTipoCobro(c.tipo)}${c.pedidoNumero != null ? ` · #${c.pedidoNumero}` : ''} · ${c.cliente}`

export function CobrosPostCierreLista({ cobros }: { cobros: CobrosPostCierre }) {
  if (cobros.filas.length === 0) return null
  const { totales } = cobros
  return (
    <div className="mb-4" data-testid="cierre-cobros-post-cierre">
      <h4 className="mb-2 text-sm font-semibold text-amber-800">Cobros registrados después del cierre</h4>
      <div className="mb-2 grid grid-cols-2 gap-3">
        <div className="rounded-lg border border-amber-200 bg-white p-3">
          <div className="text-xs text-amber-700">Efectivo</div>
          <div className="text-lg font-bold tabular-nums text-amber-900" data-testid="cobros-post-cierre-efectivo">{formatCurrency(totales.efectivo)}</div>
        </div>
        <div className="rounded-lg border border-amber-200 bg-white p-3">
          <div className="text-xs text-amber-700">Digital (no se entrega en efectivo)</div>
          <div className="text-lg font-bold tabular-nums text-amber-900">{formatCurrency(totales.digital)}</div>
        </div>
      </div>
      <ul className="space-y-1">
        {cobros.filas.map(c => (
          <li key={c.pagoId ?? c.abonoId} className="rounded border border-amber-200 bg-white p-2 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <span className="min-w-0">{descripcionCobro(c)}</span>
              <span className="font-medium tabular-nums">{formatCurrency(c.monto)} · {etiquetaMetodoCobro(c.metodo)}</span>
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground">
              {horaCobro(c.registradoAt)} · lo recibió {quienRecibio(c)}
              {c.corregido > 0 && <> · corregido {formatCurrency(c.corregido)}</>}
            </div>
          </li>
        ))}
      </ul>
      {totales.credito > 0 && (
        <p className="mt-2 text-xs text-amber-800">Bono aplicado: {formatCurrency(totales.credito)}. Es crédito, no dinero.</p>
      )}
    </div>
  )
}
