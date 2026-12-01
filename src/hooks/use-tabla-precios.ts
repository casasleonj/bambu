'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { Tier } from '@/components/pedido-form-unified/types'

/**
 * Estado de la tabla de precios en el formulario de pedido (#1075).
 * - `cargando`: la primera carga (o un reintento) está en curso.
 * - `lista`: hay una tabla cargada en esta sesión; se usa sin avisos, aunque una actualización posterior falle.
 * - `fallo`: no se pudo cargar y no hay tabla previa. El formulario NO muestra cifras inventadas.
 */
export type EstadoTablaPrecios = 'cargando' | 'lista' | 'fallo'

export interface TablaPrecios {
  tabla: Record<string, Tier[]>
  estado: EstadoTablaPrecios
  /** Vuelve a pedir la tabla (botón «Reintentar»). */
  reintentar: () => void
  /** Reemplaza la tabla con una más reciente (p. ej. cuando cambia la versión de precios). */
  actualizar: (nueva: Record<string, Tier[]>) => void
}

function tieneFilas(tabla: unknown): tabla is Record<string, Tier[]> {
  return typeof tabla === 'object' && tabla !== null && Object.keys(tabla).length > 0
}

/** Carga `/api/precios/tabla` y distingue cargando / lista / fallo. Nunca inventa precios. */
export function useTablaPrecios(): TablaPrecios {
  const [tabla, setTabla] = useState<Record<string, Tier[]>>({})
  const [estado, setEstado] = useState<EstadoTablaPrecios>('cargando')
  const [intento, setIntento] = useState(0)
  const hayTablaRef = useRef(false)

  useEffect(() => {
    let vivo = true
    fetch('/api/precios/tabla')
      .then((r) => r.json())
      .then((d: { tabla?: unknown }) => {
        if (!vivo) return
        if (tieneFilas(d?.tabla)) {
          hayTablaRef.current = true
          setTabla(d.tabla)
          setEstado('lista')
        } else if (!hayTablaRef.current) {
          setEstado('fallo')
        }
      })
      .catch(() => {
        if (vivo && !hayTablaRef.current) setEstado('fallo')
      })
    return () => { vivo = false }
  }, [intento])

  const reintentar = useCallback(() => {
    setEstado('cargando')
    setIntento((n) => n + 1)
  }, [])

  const actualizar = useCallback((nueva: Record<string, Tier[]>) => {
    hayTablaRef.current = true
    setTabla(nueva)
    setEstado('lista')
  }, [])

  return { tabla, estado, reintentar, actualizar }
}
