import { Input } from '@/components/ui/input'
import { PRODUCTO_INFO } from '@/lib/prices'
import { formatPrecioUnitario, formatImportePedido, importeLineaEditable } from '@/lib/precio-formato'
import { MAX_UNIT_PRICE } from '@/shared/domain/unit-price'
import { getProductoIconConfig } from '@/lib/producto-iconos'
import type { Tier } from './types'

export interface PedidoItemEditorItem {
  /** Clave interna del producto (id de `PRODUCTO_INFO`), no el `codigo` canónico. */
  prodId: string
  cantidad: number
  cantidadRegalo?: number
  /** Precio efectivo (manual si existe, si no el resuelto/base) — ya calculado por el padre (`getPrecio`). */
  /** `null` = todavía no hay precio (tabla sin cargar): se muestra «—», nunca «$0» (#1075). */
  precio: number | null
  /** Precio de tabla/base, sin manual — usado como referencia tachada y como placeholder del input de precio manual. */
  precioBase: number
  precioManual?: number
  /** `'cliente' | 'base' | ...` — origen del precio resuelto por `/api/precios/resolver`. */
  precioOrigen?: string
  tiers: Tier[]
  precioBajoConfirmado: boolean
  /**
   * #1252 · al editar: la línea no cambió y se cobra con el precio que ya tiene guardado el pedido.
   * `hoy`: precio de hoy si se conoce (`0` = hoy no tiene precio; `undefined` = aún no se sabe).
   */
  precioGuardado?: { hoy?: number }
  /** #1252 · al editar: línea vieja con otra cantidad; se cobra al precio de hoy. Precio guardado c/u. */
  precioAntes?: number
  /** #353 · por qué la línea vieja va al precio de hoy: otra cantidad (por defecto) o la recogida cambió. */
  motivoCambio?: 'cantidad' | 'recogida'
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
  /** #1057: canal del pedido, solo para decir «Precio de la tabla (Punto, 4–9 u.)» a quien no puede cambiar precios. */
  canal?: 'PUNTO' | 'DOMICILIO'
  onCantidadRegaloChange?: (prodId: string, value: string) => void
  /** prefijo de los `data-testid` de cada control (`<prefix>-inc-<codigo>`, etc.). */
  testIdPrefix?: string
  /** #1180: aviso de precio bajo el mínimo del tramo, por `prodId`. Solo se muestra cuando existe. */
  alertasPrecioMinimo?: Record<string, string>
  /**
   * #1205: nota que no bloquea, por `prodId`. `historica`: línea guardada antes del mínimo que no se
   * toca (gris). `autorizada`: precio bajo el mínimo que el admin autorizado puede guardar (azul).
   */
  notasPrecioMinimo?: Record<string, NotaPrecioMinimo>
}

export interface NotaPrecioMinimo {
  tono: 'historica' | 'autorizada'
  texto: string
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
/** «Precio de la tabla (Punto, 4–9 u.)»: canal y rango vigentes; sin canal o sin rango, solo «Precio de la tabla». */
function etiquetaPrecioTabla(canal: PedidoItemEditorProps['canal'], cantidad: number, tiers: PedidoItemEditorItem['tiers']): string {
  if (!canal) return 'Precio de la tabla'
  const rango = tiers.find((t) => cantidad >= t.cantMin && (t.cantMax == null || cantidad <= t.cantMax))
  const nombre = canal === 'PUNTO' ? 'Punto' : 'Domicilio'
  return rango ? `Precio de la tabla (${nombre}, ${rango.cantMax == null ? `${rango.cantMin}+` : rango.cantMin === rango.cantMax ? `${rango.cantMin}` : `${rango.cantMin}–${rango.cantMax}`} u.)` : `Precio de la tabla (${nombre})`
}

/** #1252: nota de una línea vieja que se cobra con su precio guardado (texto de la maqueta aprobada). */
function textoPrecioGuardado(precio: number | null, hoy: number | undefined): string {
  const base = 'Precio guardado en el pedido'
  if (hoy === undefined) return base
  if (hoy <= 0) return `${base} · hoy no tiene precio`
  if (precio !== null && hoy !== precio) return `${base} · hoy está a ${formatPrecioUnitario(hoy)}`
  return base
}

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
  canal,
  onCantidadRegaloChange,
  testIdPrefix = 'item',
  alertasPrecioMinimo = {},
  notasPrecioMinimo = {},
}: PedidoItemEditorProps) {
  return (
    <div className="bg-white border rounded-xl p-4">
      <h3 className="font-semibold text-gray-700 text-sm mb-3">Productos</h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {items.map(({ prodId, cantidad: cant, cantidadRegalo = 0, precio, precioBase, precioManual, precioOrigen, tiers, precioBajoConfirmado, precioGuardado, precioAntes, motivoCambio }) => {
          const info = PRODUCTO_INFO[prodId]
          const Icon = getProductoIconConfig(info.codigo).Icon
          const alertaMinimo = alertasPrecioMinimo[prodId]
          const notaMinimo = alertaMinimo ? undefined : notasPrecioMinimo[prodId]
          const esManual = precioManual !== undefined && precioManual > 0
          const notaGuardado = cant > 0 && !esManual && precioGuardado ? textoPrecioGuardado(precio, precioGuardado.hoy) : null
          const notaCambio = cant > 0 && !esManual && !precioGuardado && precioAntes !== undefined
            ? motivoCambio === 'recogida'
              ? `Cambiaste la recogida: se cobra ${precio === null ? 'al precio de hoy' : `a ${formatPrecioUnitario(precio)}`}. Antes ${formatPrecioUnitario(precioAntes)} c/u`
              : `Cambiaste la cantidad: se cobra al precio de hoy. Antes ${formatPrecioUnitario(precioAntes)} c/u`
            : null

          return (
            <div key={prodId} className={`border rounded-lg p-3 bg-gray-50 ${alertaMinimo ? 'border-red-400 ring-2 ring-red-100' : ''}`}>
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
                      {precioBase > 0 && <span className="text-[9px] text-gray-400 line-through">{formatPrecioUnitario(precioBase)}</span>}
                      <span className="text-xs font-bold text-amber-600">{formatPrecioUnitario(precioManual)}</span>
                    </>
                  ) : (
                    <span className="text-xs text-gray-500" data-testid={`${testIdPrefix}-precio-unitario-${info.codigo}`}>{precio === null ? '—' : formatPrecioUnitario(precio)}</span>
                  )}
                  {precioOrigen === 'cliente' && (
                    <span className="text-[9px] font-medium text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded">Especial</span>
                  )}
                  {precioOrigen === 'recogida' && (
                    <span className="text-[9px] font-medium text-teal-700 bg-teal-50 px-1.5 py-0.5 rounded" data-testid={`${testIdPrefix}-origen-recogida-${info.codigo}`}>Con recogida</span>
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
                {cant > 0 && <span className="text-sm font-bold">{precio === null ? '—' : formatImportePedido(importeLineaEditable(precio, cant))}</span>}
              </div>
              {cant > 0 && !puedeModificarPrecios && !notaGuardado && (
                <div className="mt-1.5 text-[10px] text-gray-400" data-testid={`${testIdPrefix}-precio-tabla-${info.codigo}`}>
                  {precioManual !== undefined && precioManual > 0 ? 'Precio a mano (solo lo cambia quien tiene el permiso)' : precioOrigen === 'recogida' ? 'Precio «Domicilio con recogida»' : etiquetaPrecioTabla(canal, cant, tiers)}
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
                    placeholder={precioBase > 0 ? `${precioBase}` : ''}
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
              {notaGuardado && (
                <div className="mt-1.5 text-[10px] text-gray-500" data-testid={`${testIdPrefix}-precio-guardado-${info.codigo}`}>
                  {notaGuardado}
                </div>
              )}
              {notaCambio && (
                <p className="mt-1.5 rounded px-2 py-1 text-[11px] bg-blue-50 text-blue-800" data-testid={`${testIdPrefix}-precio-cambio-${info.codigo}`}>
                  {notaCambio}
                </p>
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
              {alertaMinimo && (
                <p role="alert" data-testid={`${testIdPrefix}-alerta-minimo-${info.codigo}`} className="mt-1.5 text-[11px] font-medium text-red-700">
                  {alertaMinimo}
                </p>
              )}
              {notaMinimo && (
                <p
                  data-testid={`${testIdPrefix}-nota-minimo-${info.codigo}`}
                  className={`mt-1.5 rounded px-2 py-1 text-[11px] ${notaMinimo.tono === 'autorizada' ? 'bg-blue-50 text-blue-800' : 'bg-gray-100 text-gray-700'}`}
                >
                  {notaMinimo.texto}
                </p>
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
              {/* #353: con recogida rige el precio «Domicilio con recogida», no los tramos de la tabla. */}
              {tiers.length > 0 && cant > 0 && precioOrigen !== 'recogida' && (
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
