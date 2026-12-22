import { MoneyDisplay } from '@/components/money-display'

interface TotalPedidoRepartidorProps {
  total: number
  saldo: number
  userRole?: string
  /** BLOQUEAR_PRECIOS_REPARTIDOR: el servidor manda los montos en 0. */
  preciosOcultos?: boolean
}

/** #1300: un monto oculto por el servidor llega en 0; se muestra como oculto («$**»), nunca como «$ 0». */
export function TotalPedidoRepartidor({ total, saldo, userRole, preciosOcultos = false }: TotalPedidoRepartidorProps) {
  return (
    <div className="text-right">
      <span className="text-sm font-bold text-gray-800" data-testid="repartidor-total-pedido">
        {preciosOcultos ? '$**' : <MoneyDisplay value={total} userRole={userRole} />}
      </span>
      {!preciosOcultos && saldo > 0 && (
        <p className="text-xs text-red-500 font-medium" data-testid="repartidor-debe-pedido">Debe: <MoneyDisplay value={saldo} userRole={userRole} /></p>
      )}
    </div>
  )
}
