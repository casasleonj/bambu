'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { leerArqueoDeclarado } from '@/lib/cierre-arqueo'
import type { ArqueoData } from '@/components/arqueo-caja'

type Consulta = 'pendiente' | 'abierto' | 'cerrado'
type ErrorBorrador = 'invalido' | 'almacenamiento' | null
interface Confirmacion {
  huella: string
  esperado: number
  totalContado: number
  at: string
}
interface Conteo {
  contexto: string
  arqueo: ArqueoData
  confirmado: boolean
  confirmacion: Confirmacion | null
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
  const valido = validar(campos.arqueo)
  const c = campos.confirmacion as Partial<Confirmacion> | undefined
  const confirmacion = c && typeof c.huella === 'string' && typeof c.esperado === 'number'
    && Number.isFinite(c.esperado) && typeof c.totalContado === 'number' && Number.isFinite(c.totalContado)
    && typeof c.at === 'string' && Number.isFinite(Date.parse(c.at))
    ? c as Confirmacion : null
  // Un borrador de una versión anterior conserva sus cantidades; no prueba
  // contra qué movimientos fue confirmado.
  return { ...valido, confirmado: campos.confirmado && (!confirmacion || confirmacion.totalContado === valido.totalContado), confirmacion }

}

/** Borrador de esta pestaña, separado por operador/fecha; nunca es un cierre. */
export function useArqueoBorrador({ usuarioId, fecha, efectivoEsperado, huella, consulta }: {
  usuarioId: string | undefined; fecha: string; efectivoEsperado: number; huella: string | null; consulta: Consulta
}) {
  const contexto = JSON.stringify([usuarioId ?? null, fecha])
  const clave = usuarioId ? `bambu:arqueo-borrador:v1:${usuarioId}:${fecha}` : null
  const [conteo, setConteo] = useState<Conteo | null>(null)
  const vigente = useRef<Conteo | null>(null)
  const revision = useRef<string | null>(null)
  const abiertoAntes = useRef(false)
  // Los callbacks antiguos (por ejemplo, confirmar en un diálogo abierto
  // mientras llega otro cobro) nunca autorizan contra un snapshot anterior.
  const fuente = useRef({ contexto, huella, efectivoEsperado, consulta })
  useLayoutEffect(() => { fuente.current = { contexto, huella, efectivoEsperado, consulta } }, [contexto, huella, efectivoEsperado, consulta])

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
    revision.current = null
    abiertoAntes.current = false
    void Promise.resolve().then(() => {
      if (cancelado) return
      const nuevo: Conteo = { contexto, arqueo: {}, confirmado: false, confirmacion: null, cerrado: false, error: null }
      if (clave) {
        let raw: string | null = null
        try { raw = sessionStorage.getItem(clave) } catch { nuevo.error = 'almacenamiento' }
        if (raw !== null) {
          try {
            const guardado = restaurar(raw)
            nuevo.arqueo = guardado.arqueo
            nuevo.confirmado = guardado.confirmado
            nuevo.confirmacion = guardado.confirmacion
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
      abiertoAntes.current = false
      try { sessionStorage.removeItem(clave) } catch { /* No altera el cierre guardado. */ }
      return
    }
    // No escribir A con la clave de B, ni antes de saber si la fecha está abierta.
    if (consulta === 'abierto' && conteo?.contexto === contexto) abiertoAntes.current = true
    if (!abiertoAntes.current || conteo?.contexto !== contexto || conteo.cerrado) return
    try {
      validar(conteo.arqueo)
      sessionStorage.setItem(clave, JSON.stringify({ arqueo: conteo.arqueo, confirmado: conteo.confirmado, ...(conteo.confirmacion ? { confirmacion: conteo.confirmacion } : {}) }))
      if (conteo.error === 'almacenamiento') ajustarError(conteo, null)
    } catch {
      if (conteo.error !== 'almacenamiento') {
        ajustarError(conteo, 'almacenamiento')
      }
    }
  }, [clave, consulta, conteo, contexto, ajustarError])

  const actualizar = useCallback((arqueo: ArqueoData) => {
    const actual = vigente.current
    if (actual?.contexto !== contexto || actual.cerrado || consulta === 'cerrado') return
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

  const iniciarRevision = useCallback(() => {
    revision.current = fuente.current.huella
  }, [])

  const obtener = useCallback((exigirConfirmacion: boolean) => {
    const actual = vigente.current
    const f = fuente.current
    if (actual?.contexto !== contexto || f.contexto !== contexto || actual.cerrado
      || f.consulta !== 'abierto' || !f.huella || actual.error === 'invalido') return null
    const vigenteConfirmacion = actual.confirmado && actual.confirmacion?.huella === f.huella
      && actual.confirmacion.esperado === f.efectivoEsperado
    if (exigirConfirmacion && !vigenteConfirmacion) return null
    const valido = validar(actual.arqueo)
    return { ...valido, huella: f.huella, diferencia: Math.round((valido.totalContado - f.efectivoEsperado) * 100) / 100 }
  }, [contexto])

  const confirmar = useCallback((reconfirmado = false) => {
    const resultado = obtener(false)
    const actual = vigente.current
    const f = fuente.current
    if (!resultado || !actual) return null
    // Si llega un movimiento durante la revisión, conservar el borrador y
    // hacer que el siguiente gesto vuelva a partir del estado actual.
    if (revision.current !== f.huella) {
      revision.current = f.huella
      return null
    }
    const anterior = actual.confirmacion
    if (!anterior && actual.confirmado && !reconfirmado) return null
    if (anterior && (anterior.huella !== f.huella || anterior.esperado !== f.efectivoEsperado)
      && anterior.totalContado === resultado.totalContado && !reconfirmado) return null
    const nuevo: Conteo = { ...actual, confirmado: true, confirmacion: {
      huella: resultado.huella, esperado: f.efectivoEsperado, totalContado: resultado.totalContado, at: new Date().toISOString(),
    } }
    vigente.current = nuevo
    setConteo(nuevo)
    return resultado
  }, [obtener])

  const obtenerConfirmado = useCallback(() => obtener(true), [obtener])
  const descartarAlCerrar = useCallback(() => {
    const actual = vigente.current
    if (actual?.contexto === contexto) {
      const nuevo = { ...actual, cerrado: true, confirmado: false, confirmacion: null }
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
  const ultima = actual?.confirmacion ?? null
  const desactualizado = Boolean(actual && ((ultima && huella && (ultima.huella !== huella || ultima.esperado !== efectivoEsperado))
    || (actual.confirmado && !ultima)))
  return {
    arqueo, totalContado, ultima, desactualizado, ultimoConteoParaRevisar: ultima?.totalContado ?? (actual?.confirmado ? totalContado : null),
    puedeConfirmar: consulta === 'abierto' && Boolean(huella),
    diferencia: Math.round((totalContado - efectivoEsperado) * 100) / 100,
    confirmado: Boolean(actual?.confirmado && !actual.cerrado && consulta === 'abierto' && huella && !desactualizado),
    restaurado, error: actual?.error ?? null,
    actualizar, editar, iniciarRevision, confirmar, obtenerConfirmado, descartarAlCerrar,
  }
}
