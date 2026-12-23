'use client'

import { formatPrecioUnitario } from '@/lib/precio-formato'

interface Props {
  marcada: boolean
  /** Precio unitario que hoy tiene la línea del botellón (local o del servidor); null mientras se calcula. */
  precioLinea: number | null
  /** Precio «Domicilio con recogida» configurado en Productos. undefined = aún cargando; null = sin configurar. */
  precioConfigurado: number | null | undefined
  onChange: (recoger: boolean) => void
}

/**
 * #353: la oficina marca si el repartidor recoge el botellón donde el cliente. Marcado → precio
 * «Domicilio con recogida»; sin marcar → el botellón ya está en la planta y solo se entrega.
 */
export function RecogerBotellonCasilla({ marcada, precioLinea, precioConfigurado, onChange }: Props) {
  const sinPrecio = precioConfigurado !== undefined && !(precioConfigurado !== null && precioConfigurado > 0)
  // Mientras carga la configuración no se muestra un precio: la casilla aún no se deja marcar (QA #1313).
  const precio = precioLinea === null || precioConfigurado === undefined ? 'Calculando precio…' : formatPrecioUnitario(precioLinea)
  return (
    <div className="rounded-lg border bg-white p-3" data-testid="workspace-recoger-botellon">
      <label className="flex min-h-11 cursor-pointer items-start gap-3">
        <input
          type="checkbox"
          className="mt-1 h-5 w-5 rounded border-gray-300"
          data-testid="workspace-recoger-botellon-check"
          checked={marcada}
          // Mientras carga el precio no se deja marcar: sin precio configurado la marca no se puede cobrar.
          disabled={(sinPrecio || precioConfigurado === undefined) && !marcada}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="text-sm">
          <span className="font-medium">Recoger el botellón donde el cliente</span>
          <span className="mt-0.5 block text-xs text-gray-600" data-testid="workspace-recoger-botellon-ayuda">
            {marcada
              ? `El repartidor lo recoge vacío donde el cliente y lo devuelve lleno con este mismo pedido · ${precio} por botellón`
              : `Sin marcar: el botellón ya está en la planta (por ejemplo, el cliente lo llevó) y el repartidor solo lo entrega · ${precio}`}
          </span>
        </span>
      </label>
      {sinPrecio && (
        <p className="mt-2 text-xs text-red-700" role="alert" data-testid="workspace-recoger-botellon-sin-precio">
          Falta el precio «Domicilio con recogida» del botellón en Productos. Configúralo para cobrar la recogida.
        </p>
      )}
    </div>
  )
}
