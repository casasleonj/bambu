import { formatCurrency } from '@/lib/utils'

/** #1029 HU-06: lo que se entrega con el saldo de redondeo aplicado (lo calcula el servidor). Saldo positivo: a favor del trabajador. */
export interface VistaRedondeo {
  redondea: boolean
  saldoAnterior: number
  objetivo: number
  entregado: number
  ajuste: number
  saldoQueda: number
}

/** Valida la forma de `redondeo` en una respuesta del servidor; `null` si falta o viene incompleta. */
export function leerVistaRedondeo(valor: unknown): VistaRedondeo | null {
  if (!valor || typeof valor !== 'object') return null
  const v = valor as Record<string, unknown>
  const num = (k: string) => typeof v[k] === 'number' && Number.isFinite(v[k])
  if (typeof v.redondea !== 'boolean' || !['saldoAnterior', 'objetivo', 'entregado', 'ajuste', 'saldoQueda'].every(num)) return null
  return {
    redondea: v.redondea, saldoAnterior: v.saldoAnterior as number, objetivo: v.objetivo as number,
    entregado: v.entregado as number, ajuste: v.ajuste as number, saldoQueda: v.saldoQueda as number,
  }
}

/** Leyenda de lo que pasa con la diferencia del redondeo (fila, ventana y mensaje de confirmación dicen lo mismo). */
export function leyendaSaldoQueda(saldoQueda: number): string | null {
  const c = Math.round(saldoQueda * 100)
  if (c < 0) return `Se pagaron ${formatCurrency(-saldoQueda)} de más; se descuentan de su próximo pago`
  if (c > 0) return `Faltaron ${formatCurrency(saldoQueda)}; se suman a su próximo pago`
  return null
}

/** Texto corto del saldo que trae el trabajador (chip de la fila); `null` si es cero. */
export function etiquetaSaldoAnterior(saldo: number): string | null {
  const c = Math.round(saldo * 100)
  if (c > 0) return `+${formatCurrency(saldo)} a su favor del pago anterior`
  if (c < 0) return `Debe ${formatCurrency(-saldo)} del pago anterior`
  return null
}

/**
 * #1029 HU-06: la cuenta del redondeo antes de pagar (comisión, sueldo o nómina). `etiquetaNeto` nombra la base («Comisión del
 * día», «Sueldo», «Total de la nómina»); `registro` es lo que queda registrado exacto («La comisión», «La nómina»).
 */
export function BloqueRedondeo({ r, neto, etiquetaNeto, medio, registro, fueraDeCaja = false }: {
  r: VistaRedondeo; neto: number; etiquetaNeto: string; medio: string; registro: string; fueraDeCaja?: boolean
}) {
  const conSaldo = Math.round(r.saldoAnterior * 100) !== 0
  const leyenda = leyendaSaldoQueda(r.saldoQueda)
  return (
    <div className="space-y-1 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-950" data-testid="redondeo-cuenta">
      <div className="flex justify-between gap-3"><span>{etiquetaNeto}</span><b>{formatCurrency(neto)}</b></div>
      {conSaldo && <>
        <div className="flex justify-between gap-3" data-testid="redondeo-saldo-anterior">
          <span>{r.saldoAnterior > 0 ? 'A su favor del pago anterior' : 'Debe del pago anterior'}</span>
          <b>{r.saldoAnterior > 0 ? '+' : '−'} {formatCurrency(Math.abs(r.saldoAnterior))}</b>
        </div>
        <div className="flex justify-between gap-3"><span>Le toca exacto</span><b>{formatCurrency(r.objetivo)}</b></div>
      </>}
      <div className="flex justify-between gap-3 border-t border-blue-200 pt-1 text-base">
        <b>{r.redondea ? 'Se entrega en efectivo' : `Se paga exacto por ${medio}`}</b><b data-testid="redondeo-entregado">{formatCurrency(r.entregado)}</b>
      </div>
      {leyenda
        ? <p className="pt-1"><span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900" data-testid="redondeo-leyenda">{leyenda}</span></p>
        : conSaldo && <p className="pt-1"><span className="rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-bold text-green-800" data-testid="redondeo-cero">Saldo de redondeo en cero</span></p>}
      {r.redondea
        ? <p className="text-xs text-blue-900">
            No hay monedas de $50: se entrega en múltiplos de $100. {registro} queda registrada exacta.
            {fueraDeCaja ? ' No resta de la caja del cierre; el saldo de redondeo se ajusta igual.' : ''}
          </p>
        : conSaldo && <p className="text-xs text-blue-900">Por {medio} se paga exacto con el saldo aplicado.</p>}
    </div>
  )
}
