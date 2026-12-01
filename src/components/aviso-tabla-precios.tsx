'use client'

interface AvisoTablaPreciosProps {
  /** Vuelve a pedir la tabla de precios. */
  onReintentar: () => void
  /** `true` mientras un reintento está en curso. */
  reintentando?: boolean
  /** `true` si ya se reintentó y sigue sin cargar (#1075, estado E de la maqueta). */
  sigueSinCargar?: boolean
}

/**
 * Aviso ámbar cuando la tabla de precios no se pudo cargar (#1075). Mismo estilo que el aviso de «Sin conexión»
 * del espacio de pedido: no introduce un estilo nuevo. El formulario no muestra importes de respaldo.
 */
export function AvisoTablaPrecios({ onReintentar, reintentando = false, sigueSinCargar = false }: AvisoTablaPreciosProps) {
  return (
    <div
      role="status"
      data-testid="aviso-tabla-precios"
      className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800"
    >
      <span>
        <b>{sigueSinCargar ? 'Sigue sin cargar.' : 'No pudimos cargar los precios.'}</b>{' '}
        {sigueSinCargar ? 'Puedes seguir y el total se calcula al guardar.' : 'El total se calcula al guardar.'}
      </span>
      <button
        type="button"
        data-testid="aviso-tabla-precios-reintentar"
        onClick={onReintentar}
        disabled={reintentando}
        className="shrink-0 rounded-md border border-amber-300 bg-white px-2 py-1 font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
      >
        {reintentando ? 'Cargando…' : 'Reintentar'}
      </button>
    </div>
  )
}
