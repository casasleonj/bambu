'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { fetchResilient } from '@/lib/fetch-resilient'
import { generateUUID } from '@/lib/uuid'
import { MoneyDisplay } from '@/components/money-display'

const ESTADOS_CERRADOS = ['ENTREGADO', 'CANCELADO', 'ANULADO']

const horaBogota = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit', hour12: false })
const diaBogota = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'short' })

export interface RecogidaBotellonProps {
  embarqueId: string
  userId?: string
  /** Solo en ruta se recoge: el botellón se recoge en casa del cliente. */
  enRuta: boolean
  pedido: {
    id: string; numero: number; cliente: string; botellones: number; estadoEntrega: string
    /** #353: la oficina marcó la recogida al crear o editar el pedido. Sin marca, el botellón ya está en la planta. */
    recogerBotellon: boolean
    /** Precio unitario del botellón que fijó la oficina (solo lectura). */
    precioBotellon: number | null
  }
  userRole?: string
  /** La configuración oculta los precios al repartidor. */
  preciosOcultos?: boolean
  /** Recogida ya registrada del botellón de este pedido, en este embarque o en uno anterior. */
  recogida: { recogidoAt: string; enEsteEmbarque: boolean } | null
  /** Recogida guardada sin señal que el servidor aún no confirmó. */
  pendienteEnvio: boolean
  onRegistrada: (r: { pedidoId: string; offline: boolean }) => void
}

/**
 * #353: el botellón es del cliente. El repartidor recoge el vacío sobre el pedido de botellón del cliente; ese mismo
 * pedido se entrega lleno después, en este u otro embarque. No crea pedidos nuevos.
 */
export function RecogidaBotellon({ embarqueId, enRuta, pedido, recogida, pendienteEnvio, onRegistrada, userId, userRole, preciosOcultos = false }: RecogidaBotellonProps) {
  const [confirmando, setConfirmando] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (pedido.botellones <= 0 || ESTADOS_CERRADOS.includes(pedido.estadoEntrega)) return null
  // #353: sin la marca de la oficina no hay nada que recoger (el botellón ya está en la planta).
  if (!pedido.recogerBotellon && !recogida && !pendienteEnvio) return null

  if (pendienteEnvio) {
    return (
      <p className="mt-2 inline-block px-2 py-0.5 rounded-full text-[11px] font-medium bg-violet-100 text-violet-700" data-testid={`botellon-recogida-pendiente-${pedido.id}`}>
        Recogida del botellón pendiente de enviar
      </p>
    )
  }

  if (recogida?.enEsteEmbarque) {
    return (
      <div className="mt-2 rounded-lg bg-sky-50 border border-sky-200 px-3 py-2">
        <p className="text-xs font-semibold text-sky-800" data-testid={`botellon-en-planta-${pedido.id}`}>
          Botellón en la planta · recogido {horaBogota.format(new Date(recogida.recogidoAt))}
        </p>
        <p className="text-[11px] text-sky-700 mt-0.5">Se entrega lleno con este mismo pedido, en este u otro embarque.</p>
      </div>
    )
  }

  if (recogida) {
    return (
      <p className="mt-2 text-[11px] text-sky-700" data-testid={`botellon-lleno-${pedido.id}`}>
        Vacío recogido el {diaBogota.format(new Date(recogida.recogidoAt))}. Ahora se entrega lleno.
      </p>
    )
  }

  const plural = pedido.botellones === 1 ? 'botellón vacío' : 'botellones vacíos'

  const registrar = async () => {
    if (guardando) return
    setGuardando(true)
    setError(null)
    const result = await fetchResilient<{ movimiento: { id: string } }>(`/api/embarques/${embarqueId}/botellones`, {
      method: 'POST',
      body: { accion: 'RECOGIDA', pedidoId: pedido.id, cantidad: pedido.botellones, offlineId: generateUUID() },
      localEndpoint: 'embarque-botellones', ownerId: userId, onlineOnly: !userId,
    })
    setGuardando(false)
    if (result.status === 'error') {
      setError(result.error)
      return
    }
    if (result.status === 'offline') {
      toast.info(`Sin conexión. La recogida de ${pedido.cliente} se guardará al recuperar la red.`)
    } else {
      toast.success('Recogida registrada')
    }
    setConfirmando(false)
    onRegistrada({ pedidoId: pedido.id, offline: result.status === 'offline' })
  }

  return (
    <div className="mt-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2">
      <p className="text-xs font-semibold text-amber-800">Botellón por recoger</p>
      <p className="text-[11px] text-amber-800 mt-0.5" data-testid={`recogida-precio-${pedido.id}`}>
        {!preciosOcultos && pedido.precioBotellon !== null && (
          <>Precio fijado por la oficina: <MoneyDisplay value={pedido.precioBotellon} userRole={userRole} />. </>
        )}
        Registrar la recogida no cambia el precio.
      </p>
      {enRuta && !confirmando && (
        <button
          type="button"
          data-testid={`btn-recoger-${pedido.id}`}
          onClick={() => { setConfirmando(true); setError(null) }}
          className="mt-2 w-full min-h-[44px] py-2.5 rounded-xl bg-white border border-amber-400 text-amber-800 text-sm font-semibold hover:bg-amber-100 transition"
        >
          Registrar recogida
        </button>
      )}
      {enRuta && confirmando && (
        <div className="mt-2 space-y-2">
          <p className="text-xs text-gray-700">
            ¿Recogiste {pedido.botellones} {plural} de {pedido.cliente}? Pedido #{pedido.numero}.
          </p>
          {error && <p className="text-xs text-red-600" role="alert" data-testid={`recogida-error-${pedido.id}`}>{error}</p>}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => { setConfirmando(false); setError(null) }}
              disabled={guardando}
              className="flex-1 min-h-[44px] py-2.5 rounded-xl border border-gray-300 text-sm text-gray-700 disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="button"
              data-testid={`recogida-confirmar-${pedido.id}`}
              onClick={() => { void registrar() }}
              disabled={guardando}
              className="flex-1 min-h-[44px] py-2.5 rounded-xl bg-amber-600 text-white text-sm font-semibold hover:bg-amber-700 disabled:opacity-60"
            >
              {guardando ? 'Guardando…' : 'Confirmar recogida'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
