// #1222 (primera fase de #1182): lista de cobros registrados después del cierre de un día ya cerrado.
// Solo muestra lo que devuelve `postCierre.cobros` (cada cobro una vez, misma regla de la caja).
// No suma nada al cierre guardado ni a la caja de mañana.
import type { ReactNode } from 'react'
import { formatCurrency } from '@/lib/utils'
import type { CobroPostCierre, CobrosPostCierre, TipoCobroPostCierre } from '@/lib/cobros-post-cierre'

const ETIQUETA_TIPO: Record<TipoCobroPostCierre, string> = {
  COBRO_ANTERIOR: 'Cobro de pedido anterior al cierre',
  VENTA_NUEVA: 'Venta después del cierre',
  ABONO_CARTERA: 'Abono a factura',
  SALDO_A_FAVOR: 'Sobrante a saldo a favor',
}

const ETIQUETA_METODO: Record<string, string> = {
  EFECTIVO: 'Efectivo', NEQUI: 'Nequi', TRANSFERENCIA: 'Transferencia', DAVIPLATA: 'Daviplata', BONO: 'Bono',
}

export const etiquetaTipoCobro = (t: TipoCobroPostCierre) => ETIQUETA_TIPO[t]
export const etiquetaMetodoCobro = (m: string) => ETIQUETA_METODO[m] ?? m
export const horaCobro = (iso: string) =>
  new Date(iso).toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit' })
/** Quién tiene el dinero (#472, #1222 fase 2): el trabajador de la calle, si no quien lo registró, si no la oficina. */
export const quienRecibio = (c: CobroPostCierre) => c.responsable
/** Id del cobro, sea pago, abono o sobrante a saldo a favor. */
export const idCobroFila = (c: CobroPostCierre) => c.pagoId ?? c.abonoId ?? c.ingresoSaldoFavorId ?? ''

/** Estado de entrega al encargado, en palabras (#1222 fase 2). */
export function estadoEntregaCobro(c: CobroPostCierre): { texto: string; tono: 'pendiente' | 'entregado' | 'neutro' } {
  if (c.entrega) return { texto: `Entregado a ${c.entrega.encargado} · ${horaCobro(c.entrega.at)}`, tono: 'entregado' }
  if (!c.esEfectivo) return { texto: c.metodo === 'BONO' ? 'Bono, no es dinero' : 'Digital, no se entrega', tono: 'neutro' }
  if (c.neto <= 0) return { texto: 'Corregido, nada que entregar', tono: 'neutro' }
  return { texto: 'Por entregar', tono: 'pendiente' }
}

const TONO_CHIP = {
  pendiente: 'border-amber-300 bg-amber-100 text-amber-900',
  entregado: 'border-emerald-300 bg-emerald-50 text-emerald-800',
  neutro: 'border-slate-200 bg-slate-50 text-slate-600',
} as const
export const descripcionCobro = (c: CobroPostCierre) =>
  `${etiquetaTipoCobro(c.tipo)}${c.pedidoNumero != null ? ` · #${c.pedidoNumero}` : ''} · ${c.cliente}`

export function CobrosPostCierreLista({ cobros, accionesEntrega }: {
  cobros: CobrosPostCierre
  /** Bloque «Por entregar, por persona» con los botones de entrega (solo ADMIN). */
  accionesEntrega?: ReactNode
}) {
  if (cobros.filas.length === 0) return null
  const { totales } = cobros
  return (
    <div className="mb-4" data-testid="cierre-cobros-post-cierre">
      <h4 className="mb-2 text-sm font-semibold text-amber-800">Cobros registrados después del cierre</h4>
      <div className="mb-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-amber-200 bg-white p-3">
          <div className="text-xs text-amber-700">Efectivo recibido</div>
          <div className="text-lg font-bold tabular-nums text-amber-900" data-testid="cobros-post-cierre-efectivo">{formatCurrency(totales.efectivo)}</div>
        </div>
        <div className="rounded-lg border border-emerald-200 bg-white p-3">
          <div className="text-xs text-emerald-700">Entregado al encargado</div>
          <div className="text-lg font-bold tabular-nums text-emerald-800" data-testid="cobros-post-cierre-entregado">{formatCurrency(totales.entregado)}</div>
        </div>
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3">
          <div className="text-xs text-amber-800">Por entregar</div>
          <div className="text-lg font-bold tabular-nums text-amber-900" data-testid="cobros-post-cierre-por-entregar">{formatCurrency(totales.porEntregar)}</div>
        </div>
      </div>
      {totales.digital > 0 && (
        <p className="mb-2 text-xs text-amber-800">Digital: {formatCurrency(totales.digital)}. Llega a la cuenta; no se entrega en efectivo.</p>
      )}
      {accionesEntrega}
      <ul className="space-y-1">
        {cobros.filas.map(c => {
          const estado = estadoEntregaCobro(c)
          return (
            <li key={idCobroFila(c)} className="rounded border border-amber-200 bg-white p-2 text-sm" data-testid={`cobro-post-cierre-${idCobroFila(c)}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <span className="min-w-0">{descripcionCobro(c)}</span>
                <span className="font-medium tabular-nums">{formatCurrency(c.monto)} · {etiquetaMetodoCobro(c.metodo)}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <span>{horaCobro(c.registradoAt)} · lo tiene {quienRecibio(c)}{c.registradoPor && c.registradoPor !== c.responsable ? ` · registró ${c.registradoPor}` : ''}</span>
                {c.corregido > 0 && <span>· corregido {formatCurrency(c.corregido)}</span>}
                <span className={`rounded-full border px-2 py-0.5 font-medium ${TONO_CHIP[estado.tono]}`}>{estado.texto}</span>
              </div>
            </li>
          )
        })}
      </ul>
      {totales.credito > 0 && (
        <p className="mt-2 text-xs text-amber-800">Bono aplicado: {formatCurrency(totales.credito)}. Es crédito, no dinero.</p>
      )}
    </div>
  )
}
