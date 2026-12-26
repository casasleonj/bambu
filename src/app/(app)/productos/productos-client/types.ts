export interface PrecioVolumen {
  id: string
  productoId: string
  /** #1056: canal del rango. `AMBOS` = Punto y Domicilio. */
  canal: 'AMBOS' | 'PUNTO' | 'DOMICILIO'
  cantMin: number
  cantMax: number | null
  precio: string | number
  /** commit 1.1 plan antifraude: umbral minimo para alerta PRECIO_POR_DEBAJO_TABLA. null = sin restriccion. */
  precioMinimo: number | null
  activo: boolean
}

export interface Producto {
  id: string
  codigo: string
  nombre: string
  descripcion: string | null
  unidad: string
  contenido: string | null
  aplicaDomicilio: boolean
  sobreCostoDomicilio: string | number
  precioBase: string | number
  /** #353: precio final «Domicilio con recogida» (solo botellón). */
  precioRecogidaDomicilio?: string | number | null
  precios: PrecioVolumen[]
  /** #1060 F2: rangos desactivados (no se borran; se pueden reactivar desde «Inactivos»). */
  preciosInactivos?: PrecioVolumen[]
}

export type HistorialEntryType = 'price_change' | 'tier_create' | 'tier_update' | 'tier_delete' | 'tier_restore'

export interface HistorialEntry {
  id: string
  fecha: string
  tipo: HistorialEntryType
  mensaje: string
  usuario: string
  tierId?: string
  tierExiste?: boolean
  precioAnterior?: number
  precioNuevo?: number
}

export interface PreciosClientProps {
  productos: Producto[]
  isAdmin?: boolean
}

export function formatCOP(value: number): string {
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(value)
}

export function tierLabel(cantMin: number, cantMax: number | null): string {
  if (cantMax === null) return `${cantMin}+`
  if (cantMin === cantMax) return `${cantMin}`
  return `${cantMin}-${cantMax}`
}

export function hasVolumeTiers(precios: PrecioVolumen[]): boolean {
  return precios.length > 1
}
