'use client'

import { useEffect, useState } from 'react'

/**
 * #1057 (F3 de #1060): ¿la persona actual puede poner precios a mano? Se pregunta al perfil (que lo
 * lee de la base) en cada montaje, sin caché entre pantallas: si se cambia de usuario o se revoca
 * el permiso, el siguiente montaje lo refleja. Mientras carga, o si falla, es `false` (campo oculto).
 * Solo es cosmético: el servidor es quien exige el permiso.
 */
export function usePuedeModificarPrecios(): boolean {
  const [puede, setPuede] = useState(false)
  useEffect(() => {
    let vivo = true
    fetch('/api/auth/profile', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { user?: { puedeModificarPrecios?: boolean } } | null) => {
        if (vivo) setPuede(j?.user?.puedeModificarPrecios === true)
      })
      .catch(() => { if (vivo) setPuede(false) })
    return () => { vivo = false }
  }, [])
  return puede
}
