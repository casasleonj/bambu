'use client'

// #740 — el stock inicial de una jornada abierta cambió mientras la persona revisaba (un cierre atrasado del día
// anterior movió el ancla). El servidor no guarda: devuelve 409 STOCK_INICIAL_CAMBIO con antes/ahora por producto y
// esta pieza pide revisar. Mismo patrón que el aviso de base de caja de #688: adoptar el valor nuevo, conservar lo
// digitado y no reenviar en automático.

import { Button } from '@/components/ui/button'

export interface CambioStockInicial {
  agua?: { antes: number; ahora: number }
  hielo?: { antes: number; ahora: number }
  botellon?: { antes: number; ahora: number }
}

const ETIQUETA: Record<keyof CambioStockInicial, string> = {
  agua: 'Pacas de agua',
  hielo: 'Pacas de hielo',
  botellon: 'Botellones llenos',
}

/**
 * Arma el estado del aviso desde el `impacto` del error. Tolera que el servidor no mande un producto:
 * solo se muestran los que realmente cambiaron.
 */
export function leerCambioStockInicial(impacto: unknown): CambioStockInicial | null {
  const i = impacto as { antes?: Record<string, number | null>; ahora?: Record<string, number | null> } | undefined
  if (!i?.antes || !i?.ahora) return null
  const pares: Array<[keyof CambioStockInicial, string]> = [
    ['agua', 'stockIniAgua'], ['hielo', 'stockIniHielo'], ['botellon', 'stockIniBotellon'],
  ]
  const out: CambioStockInicial = {}
  for (const [clave, campo] of pares) {
    const antes = i.antes[campo]
    const ahora = i.ahora[campo]
    if (antes === null || ahora === null || antes === undefined || ahora === undefined) continue
    if (Number(antes) !== Number(ahora)) out[clave] = { antes: Number(antes), ahora: Number(ahora) }
  }
  return Object.keys(out).length > 0 ? out : null
}

/** ¿El aviso afecta a este producto? Sirve para resaltar solo el campo que cambió. */
export const cambioEn = (c: CambioStockInicial | null, clave: keyof CambioStockInicial) => c?.[clave] ?? null

export function DialogoStockInicialCambio({ cambio, onRevisar }: {
  cambio: CambioStockInicial; onRevisar: () => void
}) {
  const filas = (Object.keys(cambio) as Array<keyof CambioStockInicial>).filter(k => cambio[k])
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="stock-ini-cambio-titulo"
        data-testid="stock-inicial-cambio"
        className="w-full max-w-sm rounded-2xl bg-white p-4 shadow-2xl"
      >
        <h2 id="stock-ini-cambio-titulo" className="text-base font-bold text-slate-900">Cambió el stock inicial de este día</h2>
        <p className="mt-1 text-sm text-slate-700">
          Mientras revisabas, se cerró un día anterior y el inicial de esta jornada quedó distinto. No se guardó nada.
        </p>
        <dl className="mt-2 space-y-1 text-sm">
          {filas.map((k) => (
            <div key={k} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-1.5">
              <dt>{ETIQUETA[k]}</dt>
              <dd className="font-bold tabular-nums">
                <span className="text-slate-500 line-through">{cambio[k]!.antes}</span>
                {' → '}
                <span className="text-blue-700">{cambio[k]!.ahora}</span>
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-2 text-sm text-slate-700">
          Tu conteo físico y tus observaciones se conservan. Revisa el valor nuevo y vuelve a confirmar.
        </p>
        <Button type="button" className="mt-3 w-full" data-testid="stock-inicial-revisar" onClick={onRevisar}>
          Revisar y confirmar de nuevo
        </Button>
      </div>
    </div>
  )
}
