'use client'
// #1222 fase 2: aviso en «Registrar entrega» y «Cobrar fiado» cuando HOY ya tiene cierre. El pago se fecha al
// registrarse, así que todo lo que se guarde ahora queda «Después del cierre», sea cual sea la fecha elegida.
// Si la consulta falla no se muestra nada: el texto de ayuda fijo ya lo explica.
import { useEffect, useState } from 'react'

export function AvisoDiaCerrado({ className = '' }: { className?: string }) {
  const [hora, setHora] = useState<string | null>(null)
  useEffect(() => {
    const ctrl = new AbortController()
    Promise.resolve()
      .then(() => fetch('/api/cierre/estado-hoy', { signal: ctrl.signal }))
      .then(res => (res?.ok ? res.json() : null))
      .then((json: { cerrado?: boolean; horaCierre?: string | null } | null) => {
        if (json?.cerrado && json.horaCierre) {
          setHora(new Date(json.horaCierre).toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour: 'numeric', minute: '2-digit' }))
        }
      })
      .catch(() => { /* sin aviso: el texto de ayuda fijo sigue */ })
    return () => ctrl.abort()
  }, [])
  if (!hora) return null
  return (
    <p role="status" className={`${className} rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900`} data-testid="aviso-dia-cerrado">
      Hoy ya se cerró a las {hora}: lo que registres ahora queda «Después del cierre».
    </p>
  )
}
