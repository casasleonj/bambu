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

type Tabla = Record<string, Tier[]>

export interface TablaPrecios {
  tabla: Tabla
  estado: EstadoTablaPrecios
  /** Vuelve a pedir la tabla (botón «Reintentar»). */
  reintentar: () => void
  /** Reemplaza la tabla con una más reciente (p. ej. cuando cambia la versión de precios). */
  actualizar: (nueva: Tabla) => void
}

function tieneFilas(tabla: unknown): tabla is Tabla {
  return typeof tabla === 'object' && tabla !== null && Object.keys(tabla).length > 0
}

/**
 * Solo se guarda lo que el formulario usa para mostrar el precio. El umbral antifraude (`precioMinimo`) NO se
 * conserva en memoria: así una tabla cargada por una persona no queda disponible para otra en la misma pestaña.
 */
function soloTramos(tabla: Tabla): Tabla {
  return Object.fromEntries(
    Object.entries(tabla).map(([codigo, filas]) => [
      codigo,
      filas.map((f) => ({ cantMin: f.cantMin, cantMax: f.cantMax, precio: f.precio, ...(f.canal ? { canal: f.canal } : {}) })),
    ]),
  )
}

// Última tabla cargada con éxito en esta pestaña. Permite abrir el formulario con los precios ya listos (sin esperar
// la red) y se vuelve a pedir en segundo plano cada vez, así que un cambio de tarifa se ve en cuanto llega.
let tablaEnMemoria: Tabla | null = null
let cargaEnCurso: Promise<Tabla | null> | null = null

/**
 * Pide la tabla de precios (una sola petición a la vez) y la deja en memoria. Se llama al entrar a Pedidos para que,
 * al abrir el formulario, los precios ya estén listos. Nunca lanza: devuelve `null` si no se pudo cargar.
 */
export function precargarTablaPrecios(): Promise<Tabla | null> {
  if (cargaEnCurso) return cargaEnCurso
  cargaEnCurso = fetch('/api/precios/tabla')
    .then((r) => r.json())
    .then((d: { tabla?: unknown }) => {
      if (!tieneFilas(d?.tabla)) return null
      tablaEnMemoria = soloTramos(d.tabla)
      return tablaEnMemoria
    })
    .catch(() => null)
    .finally(() => { cargaEnCurso = null })
  return cargaEnCurso
}

/** Solo para pruebas: vacía la tabla en memoria. */
export function reiniciarTablaPreciosEnMemoria(): void {
  tablaEnMemoria = null
  cargaEnCurso = null
}

/** Carga la tabla de precios y distingue cargando / lista / fallo. Nunca inventa precios. */
export function useTablaPrecios(): TablaPrecios {
  const [tabla, setTabla] = useState<Tabla>(() => tablaEnMemoria ?? {})
  const [estado, setEstado] = useState<EstadoTablaPrecios>(() => (tablaEnMemoria ? 'lista' : 'cargando'))
  const [intento, setIntento] = useState(0)
  const hayTablaRef = useRef(tablaEnMemoria !== null)

  useEffect(() => {
    let vivo = true
    precargarTablaPrecios().then((nueva) => {
      if (!vivo) return
      if (nueva) {
        hayTablaRef.current = true
        setTabla(nueva)
        setEstado('lista')
      } else if (!hayTablaRef.current) {
        setEstado('fallo')
      }
    })
    return () => { vivo = false }
  }, [intento])

  const reintentar = useCallback(() => {
    setEstado('cargando')
    setIntento((n) => n + 1)
  }, [])

  const actualizar = useCallback((nueva: Tabla) => {
    hayTablaRef.current = true
    tablaEnMemoria = soloTramos(nueva)
    setTabla(nueva)
    setEstado('lista')
  }, [])

  return { tabla, estado, reintentar, actualizar }
}
