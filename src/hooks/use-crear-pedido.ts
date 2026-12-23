/**
 * useCrearPedido Hook.
 *
 * Handles pedido creation via API.
 * Replaces direct fetch('/api/pedidos', { method: 'POST' }) calls.
 * Offline-first: si la red falla, encola en IndexedDB y avisa al usuario.
 */

import { useState, useCallback } from 'react'
import { generateUUID } from '@/lib/uuid'
import { toast } from 'sonner'
import { fetchResilient } from '@/lib/fetch-resilient'
import type { CobroFiadosAnterioresDTO } from '@/modules/pedidos/application/dto'

export interface CrearPedidoPayload {
  clienteId: string
  /** #353: recoger el botellón donde el cliente (domicilio con botellón; lo marca la oficina). */
  recogerBotellon?: boolean
  negocioId?: string
  canal: 'PUNTO' | 'DOMICILIO'
  items: Array<{
    producto: string
    cantidad: number
    cantidadRegalo?: number
    precioManual?: number
  }>
  pagos?: Array<{ metodo: string; monto: number }>
  /** #925: cotización visible que el servidor compara en la transacción. */
  precioEsperado?: number
  /** Cotización por línea para evitar reemplazos silenciosos de precios. */
  preciosEsperados?: Array<{ producto: string; precio: number; origen: string }>
  obs?: string
  fechaEntrega?: string
  /** #836 F2b: hora acordada HH:MM (Bogotá); requiere `fechaEntrega`. */
  entregaNoAntesDe?: string
  /**
   * G6/ventaRapida→origen (decisión PO 2026-09-06): responde a si hay un
   * cliente real detrás de la operación, independiente de `canal`.
   * `ventaRapida: boolean` salió del contrato — ver
   * `PedidoUnifiedData.origen` en `pedido-form-unified`.
   */
  origen?: 'PEDIDO' | 'VENTA_RAPIDA'
  /**
   * ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001: `false` en una venta rápida =
   * "entregar después" (queda PENDIENTE + ANTICIPADO si va prepago). El route
   * lo respeta solo con `NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR` activo.
   */
  entregado?: boolean
  clienteNuevo?: {
    nombre: string
    apellido?: string
    telefono: string
    direccion?: string
    barrio?: string
    fuente?: string
  }
  actualizarCliente?: {
    direccion?: string
    barrio?: string
  }
  direccionEntrega?: string
  barrioEntrega?: string
  entregaLat?: number | null
  entregaLng?: number | null
  /**
   * G11.B (decisión PO 2026-09-06): trazabilidad "nueva demanda" — este
   * Pedido nace de una operación existente (el cliente pidió más/otra cosa
   * después). El vínculo es la ÚNICA relación persistida; la inversa se
   * obtiene por consulta. Ver `docs/pedidos/fase6-g11-flujo-plan.md` P6.
   */
  pedidoOrigenId?: string
  /**
   * Clave de idempotencia del BORRADOR (plan de integridad v1.2 §5.B). El
   * formulario la genera al abrirse y la reusa en cada reintento: si el primer
   * envío llegó al servidor aunque la respuesta se perdió, el reintento
   * devuelve ese mismo pedido (`deduped`) en vez de crear otro (#285/#286).
   * Sin ella, el hook genera una por llamada (comportamiento anterior).
   */
  offlineId?: string
  /** P0-3 (#357): excepción de crédito AUTORIZADA; el servidor la consume una sola vez. */
  excepcionId?: string
  /** TEMPORAL-SIN-EMBARQUE(#535): repartidor que vendió en la calle (solo «venta en ruta»). */
  vendidoPorId?: string
  /** Fecha (YYYY-MM-DD) hasta la que promete pagar el cliente real que queda debiendo. */
  promesaPagoFecha?: string
  /** #408: el usuario confirmó que esta venta es distinta de la que el aviso de venta repetida mostró. */
  ventaRepetidaConfirmada?: boolean
  /** #426: guardar también la ubicación del pedido en la tienda/cliente. `reemplazar` solo si ya había otra y se eligió cambiarla. */
  guardarUbicacion?: { reemplazar?: boolean }
}

/** #426: respuesta de POST /api/pedidos sobre guardar la ubicación (mismo contrato que el servidor). */
export type ResultadoUbicacionGuardada =
  | { resultado: 'GUARDADA' | 'REEMPLAZADA' | 'IGUAL' | 'CONSERVADA'; destino: 'NEGOCIO' | 'CLIENTE'; anterior: { lat: number; lng: number } | null }
  | { resultado: 'SIN_UBICACION' | 'SIN_DESTINO' | 'ERROR' }

export interface CrearPedidoResult {
  pedido: unknown
  clienteId: string
  /** el servidor ya tenía un pedido con esta clave y devolvió ese. */
  deduped: boolean
  /** #426: qué pasó con «guardar también la ubicación» (efecto aparte: el pedido ya está guardado). */
  ubicacionGuardada?: ResultadoUbicacionGuardada
  /** #1243: el pago abonó primero fiados anteriores del cliente (para el aviso final). */
  cobroFiadosAnteriores?: CobroFiadosAnterioresDTO
}

export interface UseCrearPedidoOptions {
  onSuccess?: (result: CrearPedidoResult) => void
  onError?: (error: string) => void
  /** Se encoló offline (sin señal). El caller puede insertar una fila
   *  optimista en su lista usando `payload` — sin esto, el pedido no deja
   *  ningún rastro visible hasta que sincronice, y el usuario asume que no
   *  se guardó (mismo bug reportado con clientes, ver bug Aponte). */
  onOffline?: (info: { localId: string; payload: CrearPedidoPayload }) => void
  /**
   * #1225: el servidor respondió con error (4xx/5xx) y trajo `code`/`violaciones`. Si la pantalla lo
   * muestra ella misma (p. ej. el 422 `PRECIO_BAJO_MINIMO` en la línea del pedido), devuelve `true` y el
   * hook no muestra el toast ni llama `onError`. Con `false` o sin esta opción, todo sigue como antes.
   */
  onRechazoServidor?: (rechazo: RechazoServidorCrear) => boolean
}

/** #1225: lo que el servidor dijo al rechazar la creación. `violaciones` llega sin validar. */
export interface RechazoServidorCrear {
  statusCode: number
  code?: string
  violaciones?: unknown
  mensaje: string
}

export function useCrearPedido(options?: UseCrearPedidoOptions) {
  const [submitting, setSubmitting] = useState(false)
  const [lastResult, setLastResult] = useState<CrearPedidoResult | null>(null)
  const [pendingOffline, setPendingOffline] = useState<string[]>([])

  const create = useCallback(async (payload: CrearPedidoPayload): Promise<CrearPedidoResult | null> => {
    setSubmitting(true)
    try {
      // Offline-first: generamos offlineId en cliente para que la dedup server-side
      // (Pedido.offlineId @unique en schema) funcione tanto en el envío online
      // como en el replay de la cola offline. Si NO se incluye, dos requests
      // con el mismo payload crean dos pedidos duplicados.
      // Bug original: este hook NO enviaba offlineId (C-2). Test regresión:
      // e2e/offline-first/crear-pedido-hook-dedup.spec.ts
      const offlineId = payload.offlineId ?? generateUUID()
      const result = await fetchResilient<{ success: boolean; pedido: unknown; deduped?: boolean; ubicacionGuardada?: ResultadoUbicacionGuardada; cobroFiadosAnteriores?: CobroFiadosAnterioresDTO; error?: { message?: string } }>(
        '/api/pedidos',
        { method: 'POST', body: { ...payload, offlineId }, localEndpoint: 'crear-pedido' }
      )

      if (result.status === 'ok') {
        const data = result.data
        const ok: CrearPedidoResult = { pedido: data.pedido, clienteId: payload.clienteId, deduped: data.deduped === true, ...(data.ubicacionGuardada ? { ubicacionGuardada: data.ubicacionGuardada } : {}),
          ...(data.cobroFiadosAnteriores ? { cobroFiadosAnteriores: data.cobroFiadosAnteriores } : {}) }
        setLastResult(ok)
        options?.onSuccess?.(ok)
        return ok
      }

      if (result.status === 'offline') {
        // Encolado: la UI muestra el toast.info, el caller debe bloquear
        // navegación hasta que el sync complete. Exponemos el localId.
        setPendingOffline(prev => [...prev, result.localId])
        toast.info('Sin conexión. Pedido guardado, se enviará al recuperar la red.')
        options?.onOffline?.({ localId: result.localId, payload })
        return null
      }

      // status === 'error'
      const manejado = options?.onRechazoServidor?.({
        statusCode: result.statusCode,
        code: result.code,
        violaciones: result.violaciones,
        mensaje: result.error,
      }) === true
      if (manejado) return null
      options?.onError?.(result.error)
      toast.error(result.error)
      return null
    } finally {
      setSubmitting(false)
    }
  }, [options])

  return { create, submitting, lastResult, pendingOffline }
}
