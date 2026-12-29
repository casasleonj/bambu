'use client'

import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { fetchResilient } from '@/lib/fetch-resilient'
import { generateUUID } from '@/lib/uuid'
import { BotellonIcon } from '@/components/icons/productos/botellon-icon'
import type { Movimiento, PedidoBotellonOption } from './types'

interface BotellonesPanelProps {
  embarqueId: string
  userId?: string
  movimientos: Movimiento[]
  pedidos: PedidoBotellonOption[]
  onCreated: (movimiento: Movimiento) => void
  canRegister: boolean
}

const ESTADOS_CERRADOS = ['ENTREGADO', 'CANCELADO', 'ANULADO']

function pedidoDe(m: Movimiento): string | null {
  const id = m.metadata?.pedidoId
  return typeof id === 'string' ? id : null
}

/**
 * #353: los botellones son de los clientes y viajan con su pedido. La recogida (vacío) se registra sobre el pedido
 * de botellón del cliente; la devolución (lleno) es la entrega de ese mismo pedido. No hay entrega suelta.
 */
export function BotellonesPanel({ embarqueId, userId, movimientos, pedidos, onCreated, canRegister }: BotellonesPanelProps) {
  const [eligiendo, setEligiendo] = useState(false)
  const [pedidoId, setPedidoId] = useState('')
  const [cantidad, setCantidad] = useState('')
  const [submitting, setSubmitting] = useState(false)

  // Pedidos cuyo vacío se recogió en un embarque anterior: este embarque los devuelve llenos, no los recoge.
  const [recogidosAntes, setRecogidosAntes] = useState<Set<string>>(new Set())
  useEffect(() => {
    let vigente = true
    fetch(`/api/embarques/${embarqueId}/botellones`, { credentials: 'include' })
      .then(async (res) => {
        if (!res.ok) return
        const data = (await res.json()) as { success?: boolean; recogidas?: Array<{ pedidoId: string; enEsteEmbarque: boolean }> }
        if (!vigente || !data.success || !Array.isArray(data.recogidas)) return
        setRecogidosAntes(new Set(data.recogidas.filter((r) => !r.enEsteEmbarque).map((r) => r.pedidoId)))
      })
      .catch(() => { /* sin la lista, el servidor rechaza una recogida repetida con su mensaje */ })
    return () => { vigente = false }
  }, [embarqueId])

  const pedidoPorId = useMemo(() => new Map(pedidos.map((p) => [p.id, p])), [pedidos])

  const recogidas = useMemo(
    () => movimientos.filter((m) => m.producto === 'BOTELLON' && m.tipo === 'RETORNO' && m.destino === 'ALMACEN'),
    [movimientos],
  )
  const recogidosPorPedido = useMemo(() => new Set(recogidas.map(pedidoDe).filter((id): id is string => id !== null)), [recogidas])
  const devueltos = useMemo(() => pedidos.filter((p) => p.botellonesEntregados > 0), [pedidos])
  const totalRecogidos = recogidas.reduce((s, m) => s + m.cantidad, 0)
  const totalDevueltos = devueltos.reduce((s, p) => s + p.botellonesEntregados, 0)

  const porRecoger = pedidos.filter((p) => p.recogerBotellon && p.botellones > 0 && !ESTADOS_CERRADOS.includes(p.estadoEntrega) && !recogidosPorPedido.has(p.id) && !recogidosAntes.has(p.id))
  const elegido = pedidoPorId.get(pedidoId)
  const cantidadNum = Number(cantidad)
  const cantidadValida = Number.isInteger(cantidadNum) && cantidadNum > 0 && (!elegido || cantidadNum <= elegido.botellones)

  const cerrar = () => { setEligiendo(false); setPedidoId(''); setCantidad('') }

  const elegir = (id: string) => {
    setPedidoId(id)
    const p = pedidoPorId.get(id)
    setCantidad(p ? String(p.botellones) : '')
  }

  const handleSubmit = async () => {
    if (!elegido || !cantidadValida || submitting) return
    setSubmitting(true)
    const result = await fetchResilient<{ movimiento: Movimiento }>(
      `/api/embarques/${embarqueId}/botellones`,
      {
        method: 'POST',
        body: { accion: 'RECOGIDA', pedidoId: elegido.id, cantidad: cantidadNum, offlineId: generateUUID() },
        localEndpoint: 'embarque-botellones', ownerId: userId, onlineOnly: !userId,
      },
    )
    if (result.status === 'offline') {
      toast.info(`Sin conexión. La recogida de ${elegido.cliente} se guardará al recuperar la red.`)
      cerrar()
    } else if (result.status === 'error') {
      toast.error(result.error)
    } else {
      toast.success('Recogida registrada')
      onCreated(result.data.movimiento)
      cerrar()
    }
    setSubmitting(false)
  }

  return (
    <div className="bg-white rounded-xl shadow p-4" data-testid="botellones-panel">
      <div className="flex items-center gap-2 mb-3">
        <BotellonIcon size={18} />
        <h3 className="text-sm font-semibold text-gray-800">Botellones de clientes en este embarque</h3>
      </div>

      <div className="grid grid-cols-2 gap-2 mb-3">
        <div className="text-center p-2 rounded-lg bg-blue-50">
          <p className="text-lg font-bold text-blue-700" data-testid="botellones-recogidos">{totalRecogidos}</p>
          <p className="text-xs text-gray-600">Recogidos vacíos</p>
        </div>
        <div className="text-center p-2 rounded-lg bg-green-50">
          <p className="text-lg font-bold text-green-700" data-testid="botellones-devueltos">{totalDevueltos}</p>
          <p className="text-xs text-gray-600">Devueltos llenos</p>
        </div>
      </div>

      {porRecoger.length > 0 && (
        <ul className="space-y-1.5 mb-3" data-testid="botellones-por-recoger">
          {porRecoger.map((p) => (
            <li key={p.id} className="flex justify-between gap-2 px-2.5 py-2 rounded-lg bg-amber-50 text-sm">
              <span>Por recoger · {p.cliente} · pedido {p.numero}</span>
              <span className="font-semibold">{p.botellones}</span>
            </li>
          ))}
        </ul>
      )}

      {(recogidas.length > 0 || devueltos.length > 0) && (
        <ul className="space-y-1.5 mb-3">
          {recogidas.map((m) => {
            const p = pedidoPorId.get(pedidoDe(m) ?? '')
            return (
              <li key={m.id} className="flex justify-between gap-2 px-2.5 py-2 rounded-lg bg-gray-50 text-sm">
                <span>Recogido · {p ? `${p.cliente} · pedido ${p.numero}` : 'sin pedido (registro anterior)'}</span>
                <span className="font-semibold">{m.cantidad}</span>
              </li>
            )
          })}
          {devueltos.map((p) => (
            <li key={p.id} className="flex justify-between gap-2 px-2.5 py-2 rounded-lg bg-green-50 text-sm">
              <span>Devuelto · {p.cliente} · pedido {p.numero}</span>
              <span className="font-semibold">{p.botellonesEntregados}</span>
            </li>
          ))}
        </ul>
      )}

      <p className="text-sm text-gray-700 mb-3">La recogida se hace sobre el pedido del cliente. La devolución cuenta al entregar ese pedido.</p>

      {!canRegister ? null : !eligiendo ? (
        <button
          data-testid="botellon-recogida-button"
          onClick={() => setEligiendo(true)}
          className="w-full min-h-[44px] px-3 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 text-sm font-medium hover:bg-blue-100 transition"
        >
          + Registrar recogida
        </button>
      ) : porRecoger.length === 0 ? (
        <div className="space-y-2">
          <p className="text-sm text-gray-700" data-testid="botellon-sin-pedidos">No hay pedidos de botellón por recoger en este embarque. Pide a la oficina que marque «Recoger el botellón donde el cliente» en el pedido.</p>
          <button onClick={cerrar} className="min-h-[44px] px-3 border rounded-lg text-sm hover:bg-gray-50">Cerrar</button>
        </div>
      ) : (
        <div className="space-y-2">
          <div>
            <label htmlFor="botellon-pedido-select" className="block text-xs text-gray-600 mb-1">Pedido del cliente</label>
            <select
              id="botellon-pedido-select"
              data-testid="botellon-pedido-select"
              value={pedidoId}
              onChange={(e) => elegir(e.target.value)}
              className="w-full min-h-[44px] px-3 border rounded-lg text-base bg-white"
            >
              <option value="">Elige el pedido…</option>
              {porRecoger.map((p) => (
                <option key={p.id} value={p.id}>{p.cliente} · pedido {p.numero} · {p.botellones} botellón{p.botellones === 1 ? '' : 'es'}</option>
              ))}
            </select>
          </div>
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <label htmlFor="botellon-cantidad-input" className="block text-xs text-gray-600 mb-1">Botellones vacíos recogidos</label>
              <input
                id="botellon-cantidad-input"
                type="number"
                min={1}
                max={elegido?.botellones}
                data-testid="botellon-cantidad-input"
                value={cantidad}
                onChange={(e) => setCantidad(e.target.value)}
                placeholder="0"
                className="w-full min-h-[44px] px-3 border rounded-lg text-base"
              />
            </div>
            <button
              data-testid="botellon-confirmar-button"
              onClick={handleSubmit}
              disabled={!elegido || !cantidadValida || submitting}
              className="min-h-[44px] min-w-[44px] px-4 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-50"
            >
              {submitting ? 'Guardando…' : 'Confirmar'}
            </button>
            <button
              onClick={cerrar}
              disabled={submitting}
              aria-label="Cancelar"
              className="min-h-[44px] min-w-[44px] px-3 border rounded-lg text-sm hover:bg-gray-50 disabled:opacity-50"
            >
              ✕
            </button>
          </div>
          {elegido && cantidad !== '' && !cantidadValida && (
            <p className="text-xs text-red-700">El pedido es de {elegido.botellones} botellón(es).</p>
          )}
        </div>
      )}
    </div>
  )
}
