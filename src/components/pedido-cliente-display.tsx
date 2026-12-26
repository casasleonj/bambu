import Link from 'next/link'
import { getPedidoClienteDisplay, type PedidoClienteInput } from '@/lib/pedido-display'

export type PedidoClienteDisplayVariant = 'row' | 'card' | 'heading' | 'chip'

interface PedidoClienteDisplayProps extends PedidoClienteInput {
  variant?: PedidoClienteDisplayVariant
  showBadge?: boolean
  className?: string
  linkToClient?: boolean
  /** Keep an active closure draft and scroll position when opening a client. */
  openClientNewTab?: boolean
}

export function PedidoClienteDisplay({
  variant = 'row',
  showBadge = false,
  className,
  linkToClient = false,
  openClientNewTab = false,
  ...pedido
}: PedidoClienteDisplayProps) {
  const display = getPedidoClienteDisplay(pedido)

  const params = new URLSearchParams({ openCliente: pedido.clienteId })
  if (display.esNegocio && pedido.negocioId) params.set('openNegocio', pedido.negocioId)
  const href = linkToClient && pedido.clienteId && !pedido.clienteId.startsWith('offline-') && !display.anonymousVariant
    ? `/clientes?${params.toString()}`
    : null
  const nuevaPestana = openClientNewTab ? {target:'_blank', rel:'noopener noreferrer', 'aria-label':display.nombrePrincipal+' (abre otra pestaña)'} : {}
  if (variant === 'heading') {
    return (
      <h2 className={`text-lg font-bold text-gray-800 ${className || ''}`}>
        {href ? (
          <Link href={href} prefetch={false} {...nuevaPestana} className="text-blue-700 underline underline-offset-2 hover:text-blue-900" data-testid="pedido-ficha-cliente">
            {display.nombrePrincipal}
          </Link>
        ) : display.nombrePrincipal}
        {display.subtextoPersona && (
          <span className="text-sm font-normal text-gray-500 ml-2">
            {display.subtextoPersona}
          </span>
        )}
        {showBadge && display.esNegocio && <NegocioBadge />}
      </h2>
    )
  }

  if (variant === 'card') {
    return (
      <div className={className}>
        <h3 className="font-medium text-gray-800 text-sm">
          {display.nombrePrincipal}
          {showBadge && display.esNegocio && <NegocioBadge />}
        </h3>
        {display.subtextoPersona && (
          <p className="text-xs text-gray-500">{display.subtextoPersona}</p>
        )}
      </div>
    )
  }

  if (variant === 'chip') {
    return (
      <span className={className}>
        {display.nombrePrincipal}
        {display.subtextoPersona && (
          <span className="text-xs text-gray-500 ml-1">
            — {display.nombrePersona}
          </span>
        )}
      </span>
    )
  }

  // variant === 'row' (default)
  return (
    <div className={`flex items-center gap-1.5 flex-wrap ${className || ''}`}>
      {href ? <Link href={href} prefetch={false} {...nuevaPestana} className="font-medium text-blue-700 underline underline-offset-2" data-testid="pedido-ficha-cliente">{display.nombrePrincipal}</Link> : <span className="font-medium text-gray-800">{display.nombrePrincipal}</span>}
      {display.subtextoPersona && (
        <span className="text-xs text-gray-500">{display.subtextoPersona}</span>
      )}
      {showBadge && display.esNegocio && <NegocioBadge />}
    </div>
  )
}

function NegocioBadge() {
  return (
    <span className="text-[10px] text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded font-medium">
      🏪 Negocio
    </span>
  )
}
