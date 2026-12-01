import { Input } from '@/components/ui/input'
import { PRODUCTO_INFO } from '@/lib/prices'
import { formatPrecioUnitario, formatImportePedido, importeLineaEditable } from '@/lib/precio-formato'
import { MAX_UNIT_PRICE } from '@/shared/domain/unit-price'
import { getProductoIconConfig } from '@/lib/producto-iconos'
import type { Tier } from './types'

/** Marcador gris que ocupa el lugar de un importe mientras la tabla de precios carga (#1075). */
function MarcadorPrecio() {
  return <span data-testid="marcador-precio" aria-hidden className="inline-block h-3 w-10 animate-pulse rounded bg-gray-200 align-middle" />
}

export interface PedidoItemEditorItem {
  /** Clave interna del producto (id de `PRODUCTO_INFO`), no el `codigo` canónico. */
  prodId: string
  cantidad: number
  cantidadRegalo?: number
  /** Precio efectivo (manual si existe, si no el resuelto/base) — ya calculado por el padre (`getPrecio`). */
  precio: number
  /** Precio de tabla/base, sin manual — usado como referencia tachada y como placeholder del input de precio manual. */
  precioBase: number
  /**
   * #1075: `false` si no hay un precio verificable (la tabla no cargó y nadie resolvió el precio). Entonces no se muestra
   * ninguna cifra inventada: «—» y «precio al guardar». Por defecto `true`.
   */
  precioDisponible?: boolean
  /** #1075: la tabla todavía está cargando: se muestra un marcador discreto en vez de «—» (dura una fracción de segundo). */
  cargandoPrecio?: boolean
  precioManual?: number
  /** `'cliente' | 'base' | ...` — origen del precio resuelto por `/api/precios/resolver`. */
  precioOrigen?: string
  tiers: Tier[]
  precioBajoConfirmado: boolean
}

export interface PedidoItemEditorProps {
  items: PedidoItemEditorItem[]
  preciosLoading: boolean
  onIncrement: (prodId: string) => void
  onDecrement: (prodId: string) => void
  onCantidadChange: (prodId: string, value: string) => void
  onPrecioManualChange: (codigo: string, valor: number) => void
  onConfirmarPrecioBajo: (codigo: string) => void
  puedeAutorizarRegalos?: boolean
  /** #1057: solo quien tiene el permiso ve el campo de precio a mano; los demás ven el precio de la tabla. */
  puedeModificarPrecios?: boolean
  onCantidadRegaloChange?: (prodId: string, value: string) => void
  /** prefijo de los `data-testid` de cada control (`<prefix>-inc-<codigo>`, etc.). */
  testIdPrefix?: string
}

/**
 * PedidoItemEditor (ALS §5) — grid de productos: cantidad, precio efectivo,
 * override de precio manual (con confirmación si baja más del 50% del
 * precio base) y tiers de volumen visibles.
 *
 * Fase 3c del rediseño (docs/pedidos/00-plan-frontend-rediseno-integral.md):
 * tercera y última extracción planeada del monolito
 * `pedido-form-unified/index.tsx`, después de `PedidoPricingSummary` (3a) y
 * `PedidoContextPanel` (3b). Es la pieza de mayor riesgo del conjunto —
 * cada cambio de cantidad dispara `resolverPrecios` (debounce 400ms +
 * fetch a `/api/precios/resolver`) en el padre — por eso, igual que 3b, se
 * mantiene el patrón "lift state up": el debounce, el fetch y el estado de
 * precios (`cantidades`, `preciosResueltos`, `preciosManuales`,
 * `preciosLoading`, `precioBajoConfirmado`) se quedan enteros en el padre.
 * Este componente solo recibe una lista de items YA resueltos (`getPrecio`/
 * `getPrecioBase` ya evaluados) más callbacks — cero fetch, cero timers,
 * cero riesgo de alterar el timing del debounce existente.
 */
export function PedidoItemEditor({
  items,
  preciosLoading,
  onIncrement,
  onDecrement,
  onCantidadChange,
  onPrecioManualChange,
  onConfirmarPrecioBajo,
  puedeAutorizarRegalos = false,
  puedeModificarPrecios = false,
  onCantidadRegaloChange,
  testIdPrefix = 'item',
}: PedidoItemEditorProps) {
  return (
    <div className="bg-white border rounded-xl p-4">
      <h3 className="font-semibold text-gray-700 text-sm mb-3">Productos</h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {items.map(({ prodId, cantidad: cant, cantidadRegalo = 0, precio, precioBase, precioDisponible = true, cargandoPrecio = false, precioManual, precioOrigen, tiers, precioBajoConfirmado }) => {
          const info = PRODUCTO_INFO[prodId]
          const sinPrecio = !precioDisponible && !(precioManual !== undefined && precioManual > 0)
          const Icon = getProductoIconConfig(info.codigo).Icon

          return (
            <div key={prodId} className="border rounded-lg p-3 bg-gray-50">
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2">
                  <Icon size={24} />
                  <span className="font-medium text-sm">{info.nombre}</span>
                </div>
                <div className="flex items-center gap-1">
                  {preciosLoading && (
                    <span className="inline-block w-3 h-3 border-2 border-gray-300 border-t-blue-500 rounded-full animate-spin" />
                  )}
                  {precioManual !== undefined && precioManual > 0 ? (
                    <>
                      <span className="text-[9px] text-gray-400 line-through">{formatPrecioUnitario(precioBase)}</span>
                      <span className="text-xs font-bold text-amber-600">{formatPrecioUnitario(precioManual)}</span>
                    </>
                  ) : (
                    <span className="text-xs text-gray-500" data-testid={sinPrecio ? `${testIdPrefix}-sin-precio-${info.codigo}` : undefined}>
                      {sinPrecio ? (cargandoPrecio ? <MarcadorPrecio /> : '—') : formatPrecioUnitario(precio)}
                    </span>
                  )}
                  {precioOrigen === 'cliente' && (
                    <span className="text-[9px] font-medium text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded">Especial</span>
                  )}
                </div>
              </div>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1">
                  <button type="button" data-testid={`${testIdPrefix}-dec-${info.codigo}`} onClick={() => onDecrement(prodId)} className="w-8 h-8 rounded-full bg-white border flex items-center justify-center text-gray-600" disabled={cant === 0}>
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 12H4" /></svg>
                  </button>
                  <Input type="number" min="0" data-testid={`${testIdPrefix}-cant-${info.codigo}`} value={cant || ''} onChange={(e) => onCantidadChange(prodId, e.target.value)} className="w-14 text-center p-1 h-8 text-sm bg-white" placeholder="0" />
                  <button type="button" data-testid={`${testIdPrefix}-inc-${info.codigo}`} onClick={() => onIncrement(prodId)} className="w-8 h-8 rounded-full bg-green-100 flex items-center justify-center text-green-700">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
                  </button>
                </div>
                {cant > 0 && <span className="text-sm font-bold">{sinPrecio ? (cargandoPrecio ? <MarcadorPrecio /> : '—') : formatImportePedido(importeLineaEditable(precio, cant))}</span>}
              </div>
              {cant > 0 && !puedeModificarPrecios && (
                <div className="mt-1.5 text-[10px] text-gray-400" data-testid={`${testIdPrefix}-precio-tabla-${info.codigo}`}>
                  {precioManual !== undefined && precioManual > 0 ? 'Precio a mano (solo lo cambia quien tiene el permiso)' : sinPrecio ? (cargandoPrecio ? 'Cargando precio…' : 'Precio al guardar') : 'Precio de la tabla'}
                </div>
              )}
              {cant > 0 && puedeModificarPrecios && (
                <div className="mt-1.5 flex items-center gap-1">
                  <span className="text-[10px] text-gray-400">Precio:</span>
                  <input
                    type="number"
                    min="0"
                    max={MAX_UNIT_PRICE}
                    step="0.000001"
                    inputMode="decimal"
                    aria-label={`Precio unitario de ${info.nombre}`}
                    data-testid={`${testIdPrefix}-precio-${info.codigo}`}
                    value={precioManual ?? ''}
                    onChange={(e) => onPrecioManualChange(info.codigo, parseFloat(e.target.value) || 0)}
                    placeholder={`${precioBase}`}
                    className="w-28 text-xs border border-gray-300 rounded px-1 py-0.5 text-right focus:ring-1 focus:ring-amber-400 focus:border-amber-400"
                  />
                  {precioManual !== undefined && precioManual > 0 && (
                    <button
                      type="button"
                      onClick={() => onPrecioManualChange(info.codigo, 0)}
                      className="text-[10px] text-gray-400 hover:text-red-500"
                      title="Restaurar precio base"
                    >
                      ↺
                    </button>
                  )}
                </div>
              )}
              {cant > 0 && precioManual !== undefined &&
                precioManual > 0 &&
                precioManual < precioBase * 0.5 &&
                !precioBajoConfirmado && (
                <div className="mt-1.5 bg-amber-50 border border-amber-200 rounded px-2 py-1 text-[10px] text-amber-700 flex items-center justify-between">
                  <span>⚠️ {Math.round((1 - precioManual / precioBase) * 100)}% bajo</span>
                  <button
                    type="button"
                    onClick={() => onConfirmarPrecioBajo(info.codigo)}
                    className="text-amber-800 font-medium underline"
                  >
                    Confirmar
                  </button>
                </div>
              )}
              {(cant > 0 || cantidadRegalo > 0) && puedeAutorizarRegalos && onCantidadRegaloChange && (
                <details className="mt-2 text-xs">
                  <summary className="cursor-pointer text-amber-800 underline underline-offset-2">
                    {cantidadRegalo > 0 ? `${cantidadRegalo} de regalo · editar` : '+ Agregar unidades de regalo'}
                  </summary>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-2">
                      <span>De regalo</span>
                      <Input type="number" min="0" max="2147483647" step="1" inputMode="numeric"
                        aria-label={`Unidades de regalo de ${info.nombre}`}
                        data-testid={`${testIdPrefix}-regalo-${info.codigo}`}
                        value={cantidadRegalo || ''} placeholder="0"
                        onChange={e => onCantidadRegaloChange(prodId, e.target.value)}
                        className="h-8 w-20 bg-white text-center text-sm" />
                    </label>
                    {cantidadRegalo > 0 && <button type="button" onClick={() => onCantidadRegaloChange(prodId, '0')}
                      className="text-gray-600 underline underline-offset-2">Quitar regalo</button>}
                  </div>
                </details>
              )}
              {cantidadRegalo > 0 && (
                <p className="mt-2 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-900"
                  data-testid={`${testIdPrefix}-regalo-resumen-${info.codigo}`}>
                  {cant} con precio + {cantidadRegalo} de regalo = <strong>{cant + cantidadRegalo} para entregar</strong>
                </p>
              )}
              {tiers.length > 0 && cant > 0 && (
                <div className="flex flex-wrap gap-1 mt-2">
                  {tiers.map((t, i) => (
                    <span key={i} className={`text-[10px] px-2 py-0.5 rounded-full ${cant >= t.cantMin && (t.cantMax === null || cant <= t.cantMax) ? 'bg-green-600 text-white' : 'bg-gray-200 text-gray-500'}`}>
                      {t.cantMax ? `${t.cantMin}-${t.cantMax}` : `${t.cantMin}+`}: ${t.precio.toLocaleString()}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
