/**
 * #1245 (H-PREC-145): una unidad cobrada nunca se guarda a $0 por falta de precio. Si un producto
 * activo no tiene precio de tabla, tramo, cliente ni precio a mano, el resolutor devuelve 0 con
 * origen `base` y la venta quedaba en $0 sin aviso. Los regalos viajan en campos aparte
 * (`cantRegalo*`), así que una cantidad cobrada con precio ≤ 0 nunca es un regalo legítimo.
 * Función pura: no lee ni escribe la base.
 */

export const CODIGO_PRECIO_NO_RESUELTO = 'PRECIO_NO_RESUELTO' as const

export interface LineaPrecioResuelto {
  codigo: string
  cantidad: number
  precio: number
}

/** Códigos (sin repetir, en orden de aparición) con cantidad cobrada > 0 y precio resuelto ≤ 0. */
export function productosSinPrecio(lineas: ReadonlyArray<LineaPrecioResuelto>): string[] {
  const sinPrecio: string[] = []
  for (const l of lineas) {
    if (l.cantidad > 0 && !(Number(l.precio) > 0) && !sinPrecio.includes(l.codigo)) sinPrecio.push(l.codigo)
  }
  return sinPrecio
}

export class PrecioNoResueltoError extends Error {
  readonly productos: string[]

  constructor(productos: string[]) {
    super(CODIGO_PRECIO_NO_RESUELTO)
    this.name = 'PrecioNoResueltoError'
    this.productos = productos
  }
}

/** Lanza `PrecioNoResueltoError` si alguna línea cobrada quedó sin precio. */
export function exigirPreciosResueltos(lineas: ReadonlyArray<LineaPrecioResuelto>): void {
  const productos = productosSinPrecio(lineas)
  if (productos.length > 0) throw new PrecioNoResueltoError(productos)
}

/**
 * Texto para la persona: «Bolsa de hielo no tiene precio configurado» / «Bolsa de hielo y Paca de
 * hielo no tienen…». `nombres` traduce el código al nombre del producto; sin nombre, usa el código.
 */
export function describirProductosSinPrecio(productos: ReadonlyArray<string>, nombres: Readonly<Record<string, string>> = {}): string {
  const lista = productos.map((c) => nombres[c] || c)
  const unidos = lista.length <= 1 ? (lista[0] ?? '') : `${lista.slice(0, -1).join(', ')} y ${lista[lista.length - 1]}`
  return `${unidos} ${lista.length === 1 ? 'no tiene' : 'no tienen'} precio configurado`
}

/** Dónde se rechazó: un pedido (oficina, se corrige en el formulario) o una venta libre (ruta). */
export type ContextoPrecioNoResuelto = 'pedido' | 'venta'

/** Mensaje completo para la persona, el mismo de las maquetas aprobadas de #1245. */
export function mensajePrecioNoResuelto(
  productos: ReadonlyArray<string>,
  nombres: Readonly<Record<string, string>>,
  contexto: ContextoPrecioNoResuelto,
): string {
  const descripcion = describirProductosSinPrecio(productos, nombres)
  if (contexto === 'venta') {
    return `No se guardó la venta: ${descripcion}. Avisa en la oficina para que le pongan precio y vuelve a guardarla.`
  }
  return `${descripcion}, por eso el pedido no se puede guardar. Configura su precio en Productos o ${productos.length === 1 ? 'quítalo' : 'quítalos'} del pedido.`
}
