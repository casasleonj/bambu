'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { leerArqueoDeclarado } from '@/lib/cierre-arqueo'
import type { ArqueoData } from '@/components/arqueo-caja'

type Consulta = 'pendiente' | 'abierto' | 'cerrado'
type ErrorBorrador = 'invalido' | 'almacenamiento' | null
interface Conteo {
  contexto: string
  arqueo: ArqueoData
  confirmado: boolean
  cerrado: boolean
  error: ErrorBorrador
}

/** Valida el objeto entero con el mismo contrato que usa el servidor. */
function validar(arqueo: unknown) {
  const resultado = leerArqueoDeclarado(JSON.stringify({ arqueo }), 0)
  if (!resultado.arqueo || resultado.totalContado === null) throw new Error('Conteo inválido')
  return { arqueo: resultado.arqueo, totalContado: resultado.totalContado }
}

function restaurar(raw: string) {
  const dato: unknown = JSON.parse(raw)
  if (!dato || typeof dato !== 'object' || Array.isArray(dato)) throw new Error('Borrador inválido')
  const campos = dato as Record<string, unknown>
  if (typeof campos.confirmado !== 'boolean') throw new Error('Confirmación inválida')
  return { ...validar(campos.arqueo), confirmado: campos.confirmado }
}

/** Borrador de esta pestaña, separado por operador/fecha; nunca es un cierre. */
export function useArqueoBorrador({ usuarioId, fecha, efectivoEsperado, consulta }: {
  usuarioId: string | undefined; fecha: string; efectivoEsperado: number; consulta: Consulta
}) {
  const contexto = JSON.stringify([usuarioId ?? null, fecha])
  const clave = usuarioId ? `bambu:arqueo-borrador:v1:${usuarioId}:${fecha}` : null
  const [conteo, setConteo] = useState<Conteo | null>(null)
  const vigente = useRef<Conteo | null>(null)
  const ajustarError = useCallback((anterior: Conteo, error: ErrorBorrador) => {
    void Promise.resolve().then(() => {
      if (vigente.current !== anterior) return
      const nuevo = { ...anterior, error }
      vigente.current = nuevo
      setConteo(actual => actual === anterior ? nuevo : actual)
    })
  }, [])

  useEffect(() => {
    let cancelado = false
    vigente.current = null
    void Promise.resolve().then(() => {
      if (cancelado) return
      const nuevo: Conteo = { contexto, arqueo: {}, confirmado: false, cerrado: false, error: null }
      if (clave) {
        let raw: string | null = null
        try { raw = sessionStorage.getItem(clave) } catch { nuevo.error = 'almacenamiento' }
        if (raw !== null) {
          try {
            const guardado = restaurar(raw)
            nuevo.arqueo = guardado.arqueo
            nuevo.confirmado = guardado.confirmado
          } catch { nuevo.error = 'invalido' }
        }
      }
      vigente.current = nuevo
      setConteo(nuevo)
    })
    return () => { cancelado = true; vigente.current = null }
  }, [contexto, clave])

  useEffect(() => {
    if (!clave) return
    // Una consulta de un cierre ya registrado también invalida el borrador local.
    if (consulta === 'cerrado') {
      vigente.current = null
      try { sessionStorage.removeItem(clave) } catch { /* No altera el cierre guardado. */ }
      return
    }
    // No escribir A con la clave de B, ni antes de saber si la fecha está abierta.
    if (consulta !== 'abierto' || conteo?.contexto !== contexto || conteo.cerrado) return
    try {
      validar(conteo.arqueo)
      sessionStorage.setItem(clave, JSON.stringify({ arqueo: conteo.arqueo, confirmado: conteo.confirmado }))
      if (conteo.error === 'almacenamiento') ajustarError(conteo, null)
    } catch {
      if (conteo.error !== 'almacenamiento') {
        ajustarError(conteo, 'almacenamiento')
      }
    }
  }, [clave, consulta, conteo, contexto, ajustarError])

  const actualizar = useCallback((arqueo: ArqueoData) => {
    const actual = vigente.current
    if (actual?.contexto !== contexto || actual.cerrado || consulta !== 'abierto') return
    try {
      const valido = validar(arqueo)
      if (JSON.stringify(valido.arqueo) === JSON.stringify(actual.arqueo) && actual.error !== 'invalido') return
      const nuevo = { ...actual, arqueo: valido.arqueo, confirmado: false,
        error: actual.error === 'invalido' ? null : actual.error }
      vigente.current = nuevo
      setConteo(nuevo)
    } catch {
      const nuevo = { ...actual, confirmado: false, error: 'invalido' as const }
      vigente.current = nuevo
      setConteo(nuevo)
    }
  }, [contexto, consulta])

  const editar = useCallback(() => {
    const actual = vigente.current
    if (actual?.contexto !== contexto || !actual.confirmado) return
    const nuevo = { ...actual, confirmado: false }
    vigente.current = nuevo
    setConteo(nuevo)
  }, [contexto])

  const obtener = useCallback((exigirConfirmacion: boolean) => {
    const actual = vigente.current
    if (actual?.contexto !== contexto || actual.cerrado || consulta !== 'abierto'
      || actual.error === 'invalido' || (exigirConfirmacion && !actual.confirmado)) return null
    const valido = validar(actual.arqueo)
    return { ...valido, diferencia: Math.round((valido.totalContado - efectivoEsperado) * 100) / 100 }
  }, [contexto, consulta, efectivoEsperado])

  const confirmar = useCallback(() => {
    const resultado = obtener(false)
    const actual = vigente.current
    if (!resultado || !actual) return null
    const nuevo = { ...actual, confirmado: true }
    vigente.current = nuevo
    setConteo(nuevo)
    return resultado
  }, [obtener])

  const obtenerConfirmado = useCallback(() => obtener(true), [obtener])
  const descartarAlCerrar = useCallback(() => {
    const actual = vigente.current
    if (actual?.contexto === contexto) {
      const nuevo = { ...actual, cerrado: true, confirmado: false }
      vigente.current = nuevo
      setConteo(nuevo)
    }
    if (clave) {
      try { sessionStorage.removeItem(clave) } catch { /* El servidor ya confirmó el cierre. */ }
    }
  }, [contexto, clave])

  const restaurado = conteo?.contexto === contexto
  const actual = restaurado ? conteo : null
  const arqueo = actual?.arqueo ?? {}
  const totalContado = validar(arqueo).totalContado
  return {
    arqueo, totalContado,
    diferencia: Math.round((totalContado - efectivoEsperado) * 100) / 100,
    confirmado: Boolean(actual?.confirmado && !actual.cerrado && consulta === 'abierto'),
    restaurado, error: actual?.error ?? null,
    actualizar, editar, confirmar, obtenerConfirmado, descartarAlCerrar,
  }
}
