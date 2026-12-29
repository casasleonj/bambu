'use client'

import { useState, type ComponentPropsWithoutRef } from 'react'

type Props = Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'value' | 'defaultValue' | 'onChange' | 'inputMode'> & {
  value: number
  onCantidad: (cantidad: number) => void
}

/** Solo cantidades enteras de producto. El dato operativo sigue siendo un
 * número (vacío = 0), pero se permite borrar el texto durante la edición.
 * No usar para arqueo/efectivo: allí vacío y cero tienen distinto significado. */
export function CantidadEditable({ value, onCantidad, onBlur, ...input }: Props) {
  const [vacio, setVacio] = useState(false)
  return <input {...input} type="number" inputMode="numeric"
    value={vacio && value === 0 ? '' : String(value)}
    onChange={e => {
      const texto = e.currentTarget.value
      setVacio(texto === '')
      onCantidad(parseInt(texto, 10) || 0)
    }}
    onBlur={e => { setVacio(false); onBlur?.(e) }}
  />
}
