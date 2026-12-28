'use client'

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { formatImportePedido as formatCurrency, formatPrecioUnitario, importeLineaEditable } from '@/lib/precio-formato'
import { MAX_UNIT_PRICE } from '@/shared/domain/unit-price'
import { generateUUID } from '@/lib/uuid'
import { getProductoIconConfig } from '@/lib/producto-iconos'
import { esPrecioRaro } from '@/modules/pedidos/domain/services/correccion-precio.service'

interface LineaCorregible {
  producto: string
  cantPedido: number
  precio: number
}

interface Correccion {
  id: string
  producto: string
  precioAnterior: number
  precioNuevo: number
  delta: number
  precioRaro: boolean
  motivo: string
  estado: 'PENDIENTE' | 'APLICADA' | 'RECHAZADA'
  solicitadoAt: string
  solicitadoPor: { nombre: string }
  resueltoPor: { nombre: string } | null
  notaResolucion: string | null
  totalAntes: number | null
  totalDespues: number | null
}

export interface CeldasPrecioInline { producto: ReactNode; cantidad: ReactNode; subtotal: ReactNode }

export interface ComandoCorreccionPrecio {
  producto: string
  precioNuevo: number
  motivo: string
  offlineId: string
}
interface Props {
  pedidoId: string
  lineas: LineaCorregible[]
  userRole?: string | null
  /** Pedido cancelado/anulado: solo se muestra el historial. */
  corregible: boolean
  /** Al editar una línea en cierre, reutilizar el formulario y la confirmación de Pedidos. */
  inline?: {
    producto: string
    celdas?: CeldasPrecioInline
    onCancelar: () => void
    onEnviar: (comando: ComandoCorreccionPrecio) => Promise<void>
  }
}

const BADGE: Record<Correccion['estado'], string> = {
  PENDIENTE: 'bg-amber-100 text-amber-800',
  APLICADA: 'bg-green-100 text-green-800',
  RECHAZADA: 'bg-gray-100 text-gray-700',
}
const TEXTO: Record<Correccion['estado'], string> = { PENDIENTE: 'Pendiente', APLICADA: 'Aplicada', RECHAZADA: 'Rechazada' }

/**
 * Corrección de precio de una línea (ADR-MONETARIO-002 §1, ADR-CIERRE-004).
 * Solo el ADMIN corrige (#616), con motivo obligatorio, una confirmación y rastro; el ASISTENTE ve el historial y un aviso.
 * Las solicitudes PENDIENTE anteriores las resuelve un ADMIN. Detrás de `NEXT_PUBLIC_CIERRE_V2`: quien la monta decide si la muestra.
 */
export function CorreccionPrecioPanel({ pedidoId, lineas, userRole, corregible, inline }: Props) {
  const esAdmin = userRole === 'ADMIN'
  const puedePedir = corregible && esAdmin
  const esAsistente = userRole === 'ASISTENTE'
  const [filas, setFilas] = useState<Correccion[]>([])
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState(false)
  const [version, setVersion] = useState(0)
  const [abierto, setAbierto] = useState(!!inline)
  // Paso de confirmación antes de aplicar: el cambio queda en el historial y no se puede borrar.
  const [confirmando, setConfirmando] = useState(false)
  const [producto, setProducto] = useState(inline?.producto ?? lineas[0]?.producto ?? '')
  const [precio, setPrecio] = useState(() => inline?.celdas ? String(lineas.find(l => l.producto === inline.producto)?.precio ?? '') : '')
  const [motivo, setMotivo] = useState('')
  const [enviando, setEnviando] = useState(false)
  // Una clave por borrador: un reintento no duplica la solicitud.
  const [offlineId, setOfflineId] = useState(() => generateUUID())

  useEffect(() => {
    let cancelado = false
    fetch(`/api/pedidos/${pedidoId}/correcciones-precio`, { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { data?: { correcciones?: Correccion[] }; correcciones?: Correccion[] }) => {
        if (cancelado) return
        setFilas(d.data?.correcciones ?? d.correcciones ?? [])
        setError(false)
        setCargando(false)
      })
      .catch(() => {
        if (cancelado) return
        setError(true)
        setCargando(false)
      })
    return () => {
      cancelado = true
    }
  }, [pedidoId, version])

  const linea = useMemo(() => lineas.find((l) => l.producto === producto), [lineas, producto])
  const precioNum = Number(precio)
  const raro = precioNum > 0 && esPrecioRaro(producto, precioNum)
  const nuevoTotalDelta = linea && precioNum > 0
    ? (Math.round(importeLineaEditable(precioNum, linea.cantPedido) * 100) - Math.round(importeLineaEditable(linea.precio, linea.cantPedido) * 100)) / 100
    : 0
  const valido = Boolean(linea) && Number.isFinite(nuevoTotalDelta) && precioNum > 0 && precioNum <= MAX_UNIT_PRICE && precioNum !== linea?.precio && motivo.trim().length >= 3

  const recargar = useCallback(() => {
    setCargando(true)
    setVersion((v) => v + 1)
  }, [])

  async function enviar() {
    if (!valido || enviando) return
    setEnviando(true)
    try {
      if (inline) {
        await inline.onEnviar({ producto, precioNuevo: precioNum, motivo: motivo.trim(), offlineId })
        return
      }
      const res = await fetch(`/api/pedidos/${pedidoId}/corregir-precio`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ producto, precioNuevo: precioNum, motivo: motivo.trim(), offlineId }),
      })
      const data = (await res.json()) as { data?: { estado?: string }; estado?: string; error?: { message?: string } }
      if (!res.ok) {
        toast.error(data.error?.message ?? 'No se pudo corregir el precio')
        return
      }
      const estado = data.data?.estado ?? data.estado
      toast.success(estado === 'APLICADA' ? 'Precio corregido: el total se recalculó' : 'Solicitud enviada: un administrador debe autorizarla')
      setPrecio('')
      setMotivo('')
      setAbierto(false)
      setConfirmando(false)
      setOfflineId(generateUUID())
      recargar()
    } catch {
      toast.error('Sin conexión: la corrección de precio necesita red. Intenta de nuevo.')
    } finally {
      setEnviando(false)
    }
  }

  async function resolver(id: string, resolucion: 'AUTORIZAR' | 'RECHAZAR') {
    try {
      const res = await fetch(`/api/pedidos/correcciones-precio/${id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resolucion }),
      })
      const data = (await res.json()) as { error?: { message?: string } }
      if (!res.ok) {
        toast.error(data.error?.message ?? 'No se pudo resolver la solicitud')
        return
      }
      toast.success(resolucion === 'AUTORIZAR' ? 'Corrección autorizada y aplicada' : 'Solicitud rechazada')
      recargar()
    } catch {
      toast.error('Sin conexión. Intenta de nuevo.')
    }
  }

  if (inline && !puedePedir) return null
  if (!puedePedir && !esAsistente && !cargando && filas.length === 0) return null

  return (
    <div className={inline?.celdas ? "min-w-0 py-1" : "rounded-lg border bg-white p-3"} data-testid="correccion-precio-panel">
      <div className={inline?.celdas ? "sr-only" : "flex items-center justify-between gap-2"}>
        <h3 className="text-sm font-semibold text-gray-800">Corrección de precio</h3>
        {puedePedir && !abierto && (
          <button
            type="button"
            onClick={() => setAbierto(true)}
            className="min-h-11 rounded-lg border px-3 text-sm font-medium text-blue-700"
            data-testid="correccion-abrir"
          >
            Corregir precio
          </button>
        )}
      </div>

      {esAsistente && (
        <p className="mt-2 rounded-lg bg-blue-50 p-2 text-sm text-blue-900" data-testid="correccion-solo-admin">
          <b>Solo un administrador puede corregir el precio.</b> Si hace falta, pídaselo con el motivo. Aquí puedes ver el historial.
        </p>
      )}

      {abierto && (
        <div className={inline?.celdas ? "space-y-2" : "mt-3 space-y-3"} data-testid="correccion-form">
          <div className={inline?.celdas ? "grid grid-cols-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,.8fr)_minmax(0,.85fr)] items-center gap-1 py-2 text-xs sm:text-sm" : "grid grid-cols-2 gap-2"}>
            {inline?.celdas ? <>{inline.celdas.producto}{inline.celdas.cantidad}</> : (
            <label className="text-xs text-gray-600">
              Producto
              <select
                value={producto}
                disabled={!!inline || enviando || confirmando}
                onChange={(e) => setProducto(e.target.value)}
                className="mt-1 h-11 w-full rounded-lg border px-2 text-sm"
                data-testid="correccion-producto"
              >
                {lineas.map((l) => (
                  <option key={l.producto} value={l.producto}>
                    {getProductoIconConfig(l.producto).label} ({formatPrecioUnitario(l.precio)} c/u)
                  </option>
                ))}
              </select>
            </label>)}
            <label className="text-xs text-gray-600 min-w-0">
              <span className={inline?.celdas ? "block sm:sr-only" : undefined}>Precio nuevo (c/u)</span>
              <input
                type="number"
                inputMode="decimal"
                min={1}
                step="0.000001"
                max={MAX_UNIT_PRICE}
                value={precio}
                disabled={enviando || confirmando}
                onChange={(e) => setPrecio(e.target.value)}
                className="mt-1 h-11 w-full min-w-0 rounded-lg border px-1 text-sm"
                autoFocus={!!inline?.celdas}
                onFocus={e => { if (inline?.celdas) e.currentTarget.select() }}
                data-testid="correccion-precio"
              />
            </label>
            {inline?.celdas?.subtotal}
          </div>
          {linea && precioNum > 0 && precioNum !== linea.precio && (
            <p className="text-sm text-gray-700" data-testid="correccion-efecto">
              {nuevoTotalDelta === 0 ? 'El total se mantiene' : `El total ${nuevoTotalDelta < 0 ? 'baja' : 'sube'} ${formatCurrency(Math.abs(nuevoTotalDelta))}`} ({linea.cantPedido} und).
            </p>
          )}
          {raro && (
            <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900" data-testid="correccion-raro">
              Precio muy bajo: solo un administrador puede aplicarlo.
            </p>
          )}
          {(!inline?.celdas || (linea && precioNum > 0 && precioNum !== linea.precio)) && <label className="block text-xs text-gray-600">
            Motivo (obligatorio)
            <textarea
              value={motivo}
              disabled={enviando || confirmando}
              onChange={(e) => setMotivo(e.target.value)}
              rows={2}
              maxLength={500}
              className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
              data-testid="correccion-motivo"
            />
          </label>}
          {confirmando && linea ? (
            <div className="space-y-2 rounded-lg border-[1.5px] border-amber-400 bg-amber-50 p-3" role="alertdialog" aria-label="Confirmar corrección de precio" data-testid="correccion-confirmar-bloque">
              <p className="text-sm font-semibold text-amber-900">¿Aplicar la corrección?</p>
              <p className="text-sm text-amber-900">
                {getProductoIconConfig(producto).label}: {formatPrecioUnitario(linea.precio)} → {formatPrecioUnitario(precioNum)}. {nuevoTotalDelta === 0 ? 'El total se mantiene' : `El total ${nuevoTotalDelta < 0 ? 'baja' : 'sube'} ${formatCurrency(Math.abs(nuevoTotalDelta))}`}.
                {' '}Esto queda en el historial con tu nombre y no se puede borrar. {inline && 'Se guarda ahora, aunque no cierres el embarque.'}
              </p>
              <div className="flex gap-2">
                <button type="button" onClick={() => setConfirmando(false)} disabled={enviando} className="min-h-11 flex-1 rounded-lg border bg-white text-sm disabled:opacity-50" data-testid="correccion-volver">
                  Volver
                </button>
                <button
                  type="button"
                  onClick={() => void enviar()}
                  disabled={!valido || enviando}
                  className="min-h-11 flex-1 rounded-lg bg-blue-600 text-sm font-medium text-white disabled:opacity-50"
                  data-testid="correccion-confirmar"
                >
                  {enviando ? 'Aplicando…' : 'Confirmar cambio'}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex gap-2">
              <button type="button" onClick={() => { if (inline) inline.onCancelar(); else { setAbierto(false); setConfirmando(false) } }} className="min-h-11 flex-1 rounded-lg border text-sm">
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => setConfirmando(true)}
                disabled={!valido}
                className="min-h-11 flex-1 rounded-lg bg-blue-600 text-sm font-medium text-white disabled:opacity-50"
                data-testid="correccion-enviar"
              >
                Aplicar corrección
              </button>
            </div>
          )}
        </div>
      )}

      {cargando && <p className="mt-2 text-sm text-gray-400">Cargando…</p>}
      {error && (
        <p className="mt-2 text-sm text-red-700" role="alert">
          No se pudo cargar el historial.{' '}
          <button type="button" onClick={recargar} className="underline">Reintentar</button>
        </p>
      )}
      {filas.length > 0 && (
        <ul className="mt-3 space-y-2" data-testid="correccion-lista">
          {filas.map((c) => (
            <li key={c.id} className="rounded-lg border p-2 text-sm" data-testid="correccion-item">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">
                  {getProductoIconConfig(c.producto).label}: {formatPrecioUnitario(c.precioAnterior)} → {formatPrecioUnitario(c.precioNuevo)}
                </span>
                <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${BADGE[c.estado]}`}>{TEXTO[c.estado]}</span>
              </div>
              <p className="text-xs text-gray-600">
                {c.motivo} · pidió {c.solicitadoPor.nombre}
                {c.resueltoPor ? ` · resolvió ${c.resueltoPor.nombre}` : ''}
              </p>
              {c.precioRaro && <p className="text-xs font-medium text-amber-800">Precio muy bajo</p>}
              {c.estado === 'APLICADA' && c.totalAntes !== null && c.totalDespues !== null && (
                <p className="text-xs text-gray-600">Total: {formatCurrency(c.totalAntes)} → {formatCurrency(c.totalDespues)}</p>
              )}
              {c.estado === 'PENDIENTE' && esAdmin && !inline && (
                <div className="mt-2 flex gap-2">
                  <button type="button" onClick={() => void resolver(c.id, 'AUTORIZAR')} className="min-h-11 flex-1 rounded-lg bg-green-600 text-sm font-medium text-white" data-testid="correccion-autorizar">
                    Autorizar
                  </button>
                  <button type="button" onClick={() => void resolver(c.id, 'RECHAZAR')} className="min-h-11 flex-1 rounded-lg border text-sm" data-testid="correccion-rechazar">
                    Rechazar
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
