/**
 * #740 — el stock inicial de una jornada abierta no se da por bueno si el servidor ya sabe que cambió.
 *
 * El inicial de un día sale del último cierre CONFIRMADO estrictamente anterior (`resolverStockInicial`). Un cierre
 * atrasado puede moverse después de que la pantalla cargó, así que lo que la pantalla tiene en memoria puede ser viejo.
 * Estas piezas son la única comparación de esa regla: las usan el POST de Cierre y el PUT de Producción, para no tener
 * dos definiciones distintas de «este inicial ya no vale».
 */
import type { StockInicial } from './stock-inicial'

/** Lo que la pantalla cree que era el inicial del día. Cualquier producto puede faltar (clientes anteriores a #618). */
export type StockInicialDeclarado = Partial<StockInicial>

/**
 * Diferencia por producto entre lo que declaró la pantalla y el inicial vigente.
 * Solo incluye los productos que la pantalla declaró Y que cambiaron: un campo ausente no es una diferencia.
 */
export function diferenciasDeStockInicial(
  declarado: StockInicialDeclarado | undefined,
  vigente: StockInicial,
): Array<{ producto: 'agua' | 'hielo' | 'botellon'; antes: number; ahora: number }> {
  if (!declarado) return []
  const pares: Array<['agua' | 'hielo' | 'botellon', keyof StockInicial, keyof StockInicialDeclarado]> = [
    ['agua', 'stockIniAgua', 'stockIniAgua'],
    ['hielo', 'stockIniHielo', 'stockIniHielo'],
    ['botellon', 'stockIniBotellon', 'stockIniBotellon'],
  ]
  const out: Array<{ producto: 'agua' | 'hielo' | 'botellon'; antes: number; ahora: number }> = []
  for (const [producto, campoVigente, campoDeclarado] of pares) {
    const antes = declarado[campoDeclarado]
    if (antes === undefined) continue
    const ahora = vigente[campoVigente]
    if (Number(antes) !== Number(ahora)) out.push({ producto, antes: Number(antes), ahora: Number(ahora) })
  }
  return out
}

/**
 * El inicial cambió con la pantalla abierta y la persona todavía no lo ha revisado.
 * Mismo patrón que `BaseCambioError` (#688): error recuperable, con antes/ahora para que la
 * interfaz muestre el valor nuevo sin tener que adivinarlo del mensaje.
 */
export class StockInicialCambioError extends Error {
  readonly code = 'STOCK_INICIAL_CAMBIO'
  constructor(
    readonly antes: StockInicialDeclarado,
    readonly ahora: StockInicial,
  ) { super('STOCK_INICIAL_CAMBIO') }

  /** Cuerpo del `impacto` del error: por producto y en el formato anidado que ya usa el resto de la API. */
  get impacto() {
    return {
      antes: { stockIniAgua: this.antes.stockIniAgua ?? null, stockIniHielo: this.antes.stockIniHielo ?? null, stockIniBotellon: this.antes.stockIniBotellon ?? null },
      ahora: { ...this.ahora },
      productos: diferenciasDeStockInicial(this.antes, this.ahora),
    }
  }
}

/**
 * Lanza si la pantalla declaró un inicial que ya no es el vigente. `declarado` ausente (cliente antiguo) no compara:
 * la compatibilidad se resuelve al persistir, no aquí.
 */
export function exigirStockInicialVigente(declarado: StockInicialDeclarado | undefined, vigente: StockInicial): void {
  const diferencias = diferenciasDeStockInicial(declarado, vigente)
  if (diferencias.length > 0) throw new StockInicialCambioError(declarado ?? {}, vigente)
}
