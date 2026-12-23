'use client'

import { useState } from 'react'
import { Input } from '@/components/ui/input'
import { resolverPrecioUnitario } from '@/modules/pedidos/domain/services/pricing-algorithm.service'
import type { Producto } from './types'
import { formatCOP } from './types'

/** Precio que hoy se cobra por 1 botellón en un canal, con los rangos activos y la configuración guardada. */
function precioDeUno(producto: Producto, canal: 'PUNTO' | 'DOMICILIO'): number | null {
  try {
    return resolverPrecioUnitario('BOTELLON', 1, canal, null, undefined,
      producto.precios.map((t) => ({ cantMin: t.cantMin, cantMax: t.cantMax, precio: Number(t.precio), canal: t.canal ?? 'AMBOS' })),
      { aplicaDomicilio: producto.aplicaDomicilio, sobreCostoDomicilio: Number(producto.sobreCostoDomicilio), precioBase: Number(producto.precioBase) },
    ).precio
  } catch {
    return null
  }
}

interface Props {
  producto: Producto
  isAdmin: boolean
  onGuardarRecogida: (precio: number | null) => Promise<boolean>
}

/**
 * #353: los tres precios finales del botellón. «En punto» y «Domicilio desde la planta» salen de los rangos
 * por cantidad (se cambian en la tabla de abajo); «Domicilio con recogida» es un precio propio.
 */
export function PreciosBotellon({ producto, isAdmin, onGuardarRecogida }: Props) {
  const enPunto = precioDeUno(producto, 'PUNTO')
  const planta = producto.aplicaDomicilio ? precioDeUno(producto, 'DOMICILIO') : null
  const guardado = producto.precioRecogidaDomicilio == null ? null : Number(producto.precioRecogidaDomicilio)
  const [valor, setValor] = useState(guardado === null ? '' : String(guardado))
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function guardar() {
    const texto = valor.trim()
    const nuevo = texto === '' ? null : Number(texto)
    if (nuevo !== null && (!Number.isFinite(nuevo) || nuevo <= 0)) { setError('Escribe un precio mayor que cero o deja el campo vacío.'); return }
    if (nuevo === guardado) { setError(null); return }
    if (nuevo !== null && planta !== null && nuevo < planta) {
      setError('«Domicilio con recogida» no puede ser menor que «Domicilio desde la planta». No se guardó.')
      return
    }
    setError(null)
    setGuardando(true)
    const ok = await onGuardarRecogida(nuevo)
    setGuardando(false)
    if (!ok) setValor(guardado === null ? '' : String(guardado))
  }

  const fila = (titulo: string, ayuda: string, precio: React.ReactNode, testId: string) => (
    <div className="flex flex-col gap-1 border-b py-2 last:border-b-0 sm:flex-row sm:items-center sm:justify-between" data-testid={testId}>
      <div>
        <p className="text-sm font-medium">{titulo}</p>
        <p className="text-xs text-muted-foreground">{ayuda}</p>
      </div>
      <div className="text-sm font-semibold sm:text-right">{precio}</div>
    </div>
  )

  return (
    <section className="mt-3 rounded-lg border bg-muted/30 p-3" data-testid="precios-botellon">
      <h3 className="text-sm font-semibold">Precios del botellón</h3>
      {fila('En punto', 'El cliente lo trae, se llena y se lo lleva', enPunto === null ? 'Sin precio' : formatCOP(enPunto), 'precio-botellon-punto')}
      {fila('Domicilio desde la planta', 'El botellón ya está en la empresa; solo se lleva a domicilio',
        planta === null ? 'No aplica para domicilio' : formatCOP(planta), 'precio-botellon-planta')}
      {fila('Domicilio con recogida', 'Se recoge donde el cliente, se llena y se devuelve',
        isAdmin ? (
          <span className="relative inline-block">
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
            <Input
              type="number"
              min="1"
              inputMode="numeric"
              aria-label="Precio Domicilio con recogida"
              data-testid="precio-botellon-recogida-input"
              value={valor}
              disabled={guardando}
              onChange={(e) => setValor(e.target.value)}
              onBlur={() => void guardar()}
              className="h-9 w-32 pl-6 text-right text-sm"
            />
          </span>
        ) : (guardado === null ? 'Sin configurar' : formatCOP(guardado)),
        'precio-botellon-recogida')}
      <p className="mt-2 text-xs text-muted-foreground">
        «En punto» y «Domicilio desde la planta» se cambian en los rangos por cantidad de abajo.
      </p>
      {guardando && <p className="mt-1 text-xs text-muted-foreground" role="status">Guardando…</p>}
      {error && <p className="mt-1 text-xs text-red-700" role="alert" data-testid="precio-botellon-recogida-error">{error}</p>}
      {guardado === null && !error && (
        <p className="mt-1 text-xs text-amber-700" data-testid="precio-botellon-recogida-falta">
          Sin este precio, la oficina no puede marcar la recogida del botellón en un pedido.
        </p>
      )}
    </section>
  )
}
