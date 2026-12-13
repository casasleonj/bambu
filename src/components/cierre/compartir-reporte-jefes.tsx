'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'

// #1183: «Compartir PDF por WhatsApp» comparte el ARCHIVO con el selector del teléfono (Web Share con archivos), como
// en el Resumen de facturas (#877). No usa `wa.me` ni envía nada solo: la persona elige la app y el chat.
// Si el dispositivo no deja adjuntar archivos, se descarga el PDF para enviarlo a mano y se avisa.
// El PDF se prepara al mostrar el reporte para que el toque de «Compartir» abra el selector sin esperar
// (el navegador solo deja abrirlo justo después del toque).

type Estado = 'preparando' | 'listo' | 'error'
type Aviso = { tono: 'info' | 'ok' | 'error'; texto: string } | null

function puedeCompartirArchivo(file: File): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false
  try {
    return navigator.canShare({ files: [file] })
  } catch {
    return false
  }
}

function descargar(file: File) {
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = file.name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

async function mensajeDeError(res: Response): Promise<string> {
  const err: unknown = await res.json().catch(() => null)
  if (typeof err === 'object' && err !== null && 'error' in err) {
    const m = (err as { error?: { message?: unknown } }).error?.message
    if (typeof m === 'string') return m
  }
  return `Error ${res.status}`
}

export function CompartirReporteJefes({ fecha, archivo, onVolverACaja }: { fecha: string; archivo: string; onVolverACaja: () => void }) {
  const [estado, setEstado] = useState<Estado>('preparando')
  const [file, setFile] = useState<File | null>(null)
  const [aviso, setAviso] = useState<Aviso>(null)
  const [intento, setIntento] = useState(0)
  const compartiendo = useRef(false)

  useEffect(() => {
    const ctrl = new AbortController()
    fetch(`/api/cierre/reporte-jefes/pdf?fecha=${encodeURIComponent(fecha)}`, { signal: ctrl.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(await mensajeDeError(res))
        const blob = await res.blob()
        setFile(new File([blob], archivo, { type: 'application/pdf' }))
        setEstado('listo')
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return
        setEstado('error')
        setAviso({ tono: 'error', texto: `No se pudo preparar el PDF. No se envió nada. ${err instanceof Error ? err.message : ''}`.trim() })
      })
    return () => ctrl.abort()
  }, [fecha, archivo, intento])

  const reintentar = useCallback(() => { setAviso(null); setEstado('preparando'); setFile(null); setIntento((n) => n + 1) }, [])

  const compartir = async () => {
    if (!file || compartiendo.current) return
    if (!puedeCompartirArchivo(file)) {
      descargar(file)
      setAviso({ tono: 'info', texto: `Este teléfono o navegador no deja adjuntar archivos al compartir. Se descargó ${file.name}: ábrelo en WhatsApp y adjúntalo con el clip.` })
      return
    }
    compartiendo.current = true
    try {
      await navigator.share({ files: [file], title: `Reporte Jefes ${fecha}` })
      setAviso({ tono: 'ok', texto: 'Se abrió el selector del teléfono con el PDF. El sistema no envía nada por su cuenta.' })
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setAviso({ tono: 'info', texto: 'No se compartió nada. El reporte sigue aquí cuando lo necesites.' })
      } else {
        descargar(file)
        setAviso({ tono: 'error', texto: `No se pudo abrir el selector para compartir. Se descargó ${file.name}: adjúntalo en WhatsApp con el clip.` })
      }
    } finally {
      compartiendo.current = false
    }
  }

  const bajar = () => {
    if (!file) return
    descargar(file)
    setAviso({ tono: 'ok', texto: `Se descargó ${file.name}.` })
  }

  return (
    <div className="space-y-2" data-testid="reporte-jefes-acciones">
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button
          type="button"
          onClick={compartir}
          disabled={estado !== 'listo'}
          data-testid="reporte-compartir"
          className="min-h-11 flex-1 bg-[#0b7a4b] text-white hover:bg-[#09663e]"
        >
          {estado === 'preparando' ? 'Preparando PDF…' : 'Compartir PDF por WhatsApp'}
        </Button>
        <Button type="button" variant="outline" onClick={bajar} disabled={estado !== 'listo'} data-testid="reporte-descargar" className="min-h-11 flex-1">
          Descargar PDF
        </Button>
        <Button type="button" variant="outline" onClick={onVolverACaja} data-testid="reporte-volver-caja" className="min-h-11 flex-1">
          Volver a Caja
        </Button>
      </div>
      {aviso && (
        <div
          role={aviso.tono === 'error' ? 'alert' : 'status'}
          data-testid="reporte-compartir-aviso"
          className={`flex flex-wrap items-center gap-2 rounded-lg p-3 text-sm ${aviso.tono === 'error' ? 'bg-red-50 text-red-800' : aviso.tono === 'ok' ? 'bg-green-50 text-green-800' : 'bg-blue-50 text-blue-900'}`}
        >
          <span className="flex-1">{aviso.texto}</span>
          {estado === 'error' && <Button type="button" size="sm" variant="outline" onClick={reintentar} data-testid="reporte-reintentar">Reintentar</Button>}
        </div>
      )}
    </div>
  )
}
