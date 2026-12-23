'use client'

// Refs #630 (maqueta aprobada el 19-dic) — «Cómo repartir». En «el sellador reparte» la oficina le hace un solo pago al
// sellador por todo el equipo; esto solo le muestra cuánto le toca a cada ayudante según el monto por paca escrito en
// Producción. No cambia lo que se paga ni la caja: el redondeo del efectivo queda en el saldo del sellador.

import type { RepartoSelladorDia } from '@/lib/comision-pagada'
import { formatCurrency } from '@/lib/utils'

/** Lo que le queda al sellador del efectivo entregado después de darles su parte a los ayudantes (puede ser negativo). */
export function quedaDelEfectivo(entregado: number, reparto: RepartoSelladorDia): number {
  const suma = reparto.partes.reduce((s, p) => s + Math.round((p.monto ?? 0) * 100), 0)
  return (Math.round(entregado * 100) - suma) / 100
}

function Partes({ reparto, selladorNombre }: { reparto: RepartoSelladorDia; selladorNombre: string }) {
  return (
    <>
      {reparto.partes.map((p) => (
        <li key={p.trabajadorId} className="flex items-baseline justify-between gap-2">
          <span className="min-w-0">{p.nombre}</span>
          {p.monto === null
            ? <span className="shrink-0 text-xs text-slate-500">lo decide {selladorNombre}</span>
            : <b className="shrink-0 text-right">{formatCurrency(p.monto)}{p.incompleto && <span className="block text-[11px] font-normal text-slate-500"> y lo que decida {selladorNombre}</span>}</b>}
        </li>
      ))}
    </>
  )
}

export function RepartoSellador({ reparto, selladorNombre, entregado, efectivo = true }: {
  reparto: RepartoSelladorDia
  selladorNombre: string
  /** En el diálogo de pago: lo que se le entrega al sellador (ya redondeado si es efectivo). */
  entregado?: number
  /** Si se paga en efectivo (el texto dice «efectivo») o por otro medio («pago»). */
  efectivo?: boolean
}) {
  if (entregado !== undefined) {
    const queda = quedaDelEfectivo(entregado, reparto)
    return (
      <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-3 text-sm" data-testid="reparto-sellador-pago">
        <p className="font-bold text-blue-900">De este {efectivo ? 'efectivo' : 'pago'}, {selladorNombre} le da a:</p>
        <ul className="mt-1 space-y-1"><Partes reparto={reparto} selladorNombre={selladorNombre} /></ul>
        {queda >= 0 ? (
          <p className="mt-1 flex items-baseline justify-between gap-2 border-t border-blue-100 pt-1">
            <span>{selladorNombre} se queda con</span><b>{formatCurrency(queda)}</b>
          </p>
        ) : (
          <p role="alert" className="mt-1 text-xs font-semibold text-red-700">
            Lo que se le entrega no alcanza para el reparto: faltan {formatCurrency(-queda)}.
          </p>
        )}
        <p className="mt-1 text-[11px] text-slate-600">
          Los ayudantes reciben exacto{efectivo ? `; el redondeo es de ${selladorNombre}` : ''}.{reparto.incompleto ? ' A los que no tienen monto les da lo que él decida.' : ''}
        </p>
      </div>
    )
  }
  return (
    <div className="mt-2 rounded-xl border border-dashed border-blue-200 bg-blue-50/40 p-2 text-sm" data-testid="reparto-sellador">
      <p className="text-xs font-bold text-blue-900">Cómo repartir</p>
      <ul className="mt-1 space-y-1">
        <Partes reparto={reparto} selladorNombre={selladorNombre} />
        <li className="flex items-baseline justify-between gap-2 border-t border-blue-100 pt-1">
          <span className="min-w-0">{selladorNombre} · lo que queda{reparto.incompleto ? ' (menos lo que les dé a los que no tienen monto)' : ''}</span>
          <b className="shrink-0">{formatCurrency(reparto.queda)}</b>
        </li>
      </ul>
      <p className="mt-1 text-[11px] text-slate-500">La oficina no les paga a los ayudantes. Es lo que {selladorNombre} les debe dar, con lo que se escribió en Producción.</p>
    </div>
  )
}
