'use client'

import { useEffect, useRef, useState } from 'react'
import type { Tier } from '@/components/pedido-form-unified/types'
import { tramosDelCanal } from '@/lib/precios-rangos'

export interface ProductoConfig {
  codigo: string
  aplicaDomicilio: boolean
  sobreCostoDomicilio: number
  /** Precio base del producto (solo se usa cuando no hay tramo en la tabla cargada). */
  precioBase?: number | string
}

export interface ItemPricingData {
  /** tiers de volumen por código canónico. */
  tabla: Record<string, Tier[]>
  configs: ProductoConfig[]
  loading: boolean
  /**
   * Precio de tabla/base (sin precio manual) para un producto y canal —
   * misma regla que `getPrecioBase` de pedido-form-unified: primer tier; sin tramo y con la
   * tabla cargada, el precio base del producto (+ recargo de domicilio si aplica); y 0 si no hay
   * un precio verificable — nunca un precio de respaldo inventado (#1075). Solo para MOSTRAR la referencia tachada
   * y el placeholder del input de precio manual en `PedidoItemEditor`.
   * El precio efectivo y el total autoritativos vienen del preview del backend.
   */
  precioBaseFor: (codigo: string, canal: 'PUNTO' | 'DOMICILIO') => number
}

/**
 * Carga de datos de pricing NO autoritativos para la UI del `PedidoItemEditor`
 * (tiers de volumen, precio base tachado). `/api/precios/tabla` y
 * `/api/productos/configs` son estáticos (cambian rara vez) → un fetch al montar.
 * El cálculo autoritativo (precio efectivo, total) viene de `usePreview`.
 */
export function useItemPricing(): ItemPricingData {
  const [tabla, setTabla] = useState<Record<string, Tier[]>>({})
  const [configs, setConfigs] = useState<ProductoConfig[]>([])
  const [loading, setLoading] = useState(true)
  const doneRef = useRef(false)

  useEffect(() => {
    if (doneRef.current) return
    doneRef.current = true
    let alive = true
    Promise.all([
      fetch('/api/precios/tabla').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/productos/configs').then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]).then(([tablaRes, configsRes]) => {
      if (!alive) return
      if (tablaRes?.tabla) setTabla(tablaRes.tabla)
      if (configsRes?.success && configsRes.productos) setConfigs(configsRes.productos)
      setLoading(false)
    })
    return () => { alive = false }
  }, [])

  const precioBaseFor = (codigo: string, canal: 'PUNTO' | 'DOMICILIO'): number => {
    const tiers = tramosDelCanal(tabla[codigo], canal)
    if (tiers.length > 0) return tiers[0].precio
    // Sin tramo: solo con la tabla cargada se usa el precio base del producto. El precio por volumen es final y solo
    // el precio base lleva recargo de domicilio (#493).
    if (Object.keys(tabla).length === 0) return 0
    const cfg = configs.find((c) => c.codigo === codigo)
    const base = Number(cfg?.precioBase)
    if (!Number.isFinite(base) || base <= 0) return 0
    return canal === 'DOMICILIO' && cfg?.aplicaDomicilio ? base + Number(cfg.sobreCostoDomicilio) : base
  }

  return { tabla, configs, loading, precioBaseFor }
}
