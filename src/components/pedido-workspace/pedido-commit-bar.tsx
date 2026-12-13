'use client'

import type { WorkspacePhase } from './types'

export interface PedidoCommitBarProps {
  phase: WorkspacePhase
  /** total del preview del backend, o null si aún no hay. */
  total: number | null
  previewPending: boolean
  canCommit: boolean
  /** si el preview llegó pero el backend no permite crear, el motivo legible. */
  blockedReason: string | null
  /**
   * #1216: precio bajo el mínimo. Apaga el botón en cualquier fase (salvo guardando/guardado) y
   * muestra el motivo en rojo junto al botón, como el formulario clásico.
   */
  avisoMinimo?: string | null
  /** modo edición: "Guardar cambios" en vez de "Crear pedido". */
  modoEdicion?: boolean
  /** B-20: sin red el pedido se guarda en este equipo y se envía al reconectar. */
  sinConexion?: boolean
  /** etiqueta propia del botón de crear (p. ej. «Registrar venta pagada» al entregar después). */
  etiquetaCrear?: string
  /** #425: el pago aplicado cubre el total (según el preview): el botón dice «Cobrar». */
  cobrado?: boolean
  onCommit: () => void
  onCancel?: () => void
}

/**
 * PedidoCommitBar (blueprint §3.2 / §5) — representación **adaptativa** de la
 * acción de commit. La etiqueta y el estado del botón se derivan de la fase
 * de la máquina de UI y del preview del backend (la autoridad). Fricción
 * proporcional: normal = un clic; bloqueado = deshabilitado con el motivo;
 * REVIEW/AUTHORIZATION = el commit no vive acá (lo maneja `PedidoReview`).
 */
export function PedidoCommitBar({
  phase,
  total,
  previewPending,
  canCommit,
  blockedReason,
  avisoMinimo = null,
  modoEdicion = false,
  sinConexion = false,
  etiquetaCrear,
  cobrado = false,
  onCommit,
  onCancel,
}: PedidoCommitBarProps) {
  const totalLabel = total != null ? ` $${total.toLocaleString()}` : ''
  const verboCrear = etiquetaCrear ?? (cobrado ? 'Cobrar' : 'Crear pedido')
  const verbo = modoEdicion ? 'Guardar cambios' : sinConexion ? `Guardar sin conexión${totalLabel}` : `${verboCrear}${totalLabel}`

  let label: string
  let enabled = false
  let hint: string | null = null
  let hintMinimo = false

  if (avisoMinimo && phase !== 'COMMITTING' && phase !== 'COMMITTED') {
    label = modoEdicion ? 'No se puede guardar' : 'No se puede crear'
    hint = avisoMinimo
    hintMinimo = true
  } else switch (phase) {
    case 'COMMITTING':
      label = modoEdicion || sinConexion ? 'Guardando…' : 'Creando…'
      break
    case 'COMMITTED':
      label = modoEdicion ? 'Guardado ✓' : 'Creado ✓'
      break
    case 'REVIEW_REQUIRED':
      label = 'Revisá arriba para continuar'
      hint = 'Esta operación requiere una revisión antes de crearse.'
      break
    case 'AUTHORIZATION_REQUIRED':
      label = 'Falta autorización'
      hint = 'Una persona con permisos debe habilitar esta operación.'
      break
    case 'PREVIEW_READY':
      if (canCommit) {
        label = verbo
        enabled = true
      } else {
        label = modoEdicion ? 'No se puede guardar' : 'No se puede crear'
        hint = blockedReason ?? 'Revisá las señales de arriba.'
      }
      break
    default:
      if (canCommit) {
        // B-20: sin preview del servidor pero con permiso para guardar sin conexión.
        label = verbo
        enabled = true
      } else {
        label = previewPending ? 'Calculando…' : verbo
        // #1088: sin conexión también se explica por qué no se puede guardar.
        if (sinConexion && blockedReason) hint = blockedReason
      }
  }

  return (
    <div className="space-y-1 border-t pt-3" data-testid="workspace-commit-bar">
      <div className="flex items-center justify-between">
        {onCancel ? (
          <button type="button" onClick={onCancel} className="text-sm text-gray-500">Cancelar</button>
        ) : <span />}
        <button
          type="button"
          data-testid="workspace-commit"
          disabled={!enabled}
          onClick={onCommit}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-40"
        >
          {label}
        </button>
      </div>
      {hint && (
        <p
          role={hintMinimo ? 'alert' : undefined}
          className={hintMinimo ? 'text-right text-sm font-medium text-red-700' : 'text-right text-xs text-gray-400'}
          data-testid="workspace-commit-hint"
        >
          {hint}
        </p>
      )}
    </div>
  )
}
