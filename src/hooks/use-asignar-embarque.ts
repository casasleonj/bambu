/**
 * useAsignarEmbarque Hook.
 *
 * Handles assigning a pedido to an embarque.
 * Offline-first: si la red falla, encola y notifica.
 */

import { useState, useCallback } from 'react'
import { generateUUID } from '@/lib/uuid'
import { toast } from 'sonner'
import { fetchResilient } from '@/lib/fetch-resilient'

export interface UseAsignarEmbarqueOptions {
  ownerId?: string
  onSuccess?: () => void
  onError?: (error: string) => void
}

export function useAsignarEmbarque(options?: UseAsignarEmbarqueOptions) {
  const [submitting, setSubmitting] = useState(false)
  const [pendingOffline, setPendingOffline] = useState<string[]>([])

  const asignar = useCallback(async (pedidoId: string, embarqueId: string, parcial?:{reservaOperacionId:string;reservasParciales:Array<{pedidoId:string;items:Array<{itemId:string;cantidad:number;regalo:number}>}>}): Promise<
    { status: 'ok' | 'offline' } | { status: 'error'; error: string; code?: string }
  > => {
    if (!options?.ownerId) return { status: 'error', error: 'No se pudo identificar tu sesión.' }
    setSubmitting(true)
    try {
      const result = await fetchResilient<{ success: boolean; error?: { message?: string } }>(
        parcial?`/api/embarques/${embarqueId}`:`/api/pedidos/${pedidoId}/enviar`,
        {
          method: parcial?'PUT':'POST',
          body: parcial?{pedidoIds:[pedidoId],offlineId:parcial.reservaOperacionId,...parcial}:{ embarqueId, offlineId: generateUUID() },
          localEndpoint: parcial?'asignar-pedidos-embarque':'asignar-embarque',
          ownerId: options.ownerId,
        }
      )

      if (result.status === 'ok') {
        if (!result.data?.success) return { status: 'error', error: 'No se pudo confirmar la asignación. Revisa el estado del pedido.' }
        options?.onSuccess?.()
        toast.success('Pedido asignado al embarque')
        return { status: 'ok' }
      }

      if (result.status === 'offline') {
        setPendingOffline(prev => [...prev, result.localId])
        toast.info('Sin conexión. Asignación guardada, se enviará al recuperar la red.')
        return { status: 'offline' }
      }

      options?.onError?.(result.error)
      toast.error(result.error)
      return { status: 'error', error: result.error, code: result.code }
    } finally {
      setSubmitting(false)
    }
  }, [options])

  return { asignar, submitting, pendingOffline }
}
