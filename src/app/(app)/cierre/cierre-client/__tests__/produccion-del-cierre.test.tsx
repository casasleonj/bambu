// @tests #1207 — decisión del PO (2026-12-12): el Inventario del cierre muestra solo los totales. Ya no lista las
// producciones ni ofrece «Ver y corregir» o «+ Agregar otra producción»; queda la casilla «Ese día no se produjo» y un
// enlace a Producción con la fecha del cierre. El formulario compartido se prueba en formulario-produccion-cierre-645.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ProduccionDelCierre, hrefProduccionDelDia } from '../produccion-del-cierre'

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}))

const HOY = '2026-11-10'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${HOY}T15:00:00-05:00`))
})
afterEach(() => vi.useRealTimers())

function montar(over: Partial<React.ComponentProps<typeof ProduccionDelCierre>> = {}) {
  const props = { fecha: HOY, diaCerrado: false, hayProduccion: false, sinProduccion: false, onSinProduccionChange: vi.fn(), ...over }
  const r = render(<ProduccionDelCierre {...props} />)
  return { ...props, ...r }
}

describe('ProduccionDelCierre (#1207: solo totales en el cierre)', () => {
  it('sin producción muestra la casilla y el enlace a Producción con la fecha del cierre; no hay formulario', () => {
    montar({ fecha: '2026-11-09' })
    expect(screen.getByTestId('sin-produccion')).toBeInTheDocument()
    expect(screen.getByTestId('registrar-produccion-en-produccion')).toHaveAttribute('href', '/produccion?fecha=2026-11-09')
    expect(screen.queryByTestId('form-produccion-cierre')).toBeNull()
  })

  it('marcar «Ese día no se produjo» avisa al padre y quita el enlace', () => {
    const p = montar()
    fireEvent.click(screen.getByTestId('sin-produccion'))
    expect(p.onSinProduccionChange).toHaveBeenCalledWith(true)
    p.rerender(<ProduccionDelCierre {...p} sinProduccion />)
    expect(screen.getByTestId('sin-produccion')).toBeChecked()
    expect(screen.queryByTestId('registrar-produccion-en-produccion')).toBeNull()
  })

  it('con producción no muestra lista, «Ver y corregir», «+ Agregar otra producción» ni la casilla', () => {
    const { container } = montar({ hayProduccion: true })
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByTestId('producciones-del-dia')).toBeNull()
    expect(screen.queryByText('Ver y corregir')).toBeNull()
    expect(screen.queryByTestId('agregar-produccion')).toBeNull()
  })

  it('con el día cerrado no ofrece nada', () => {
    const { container } = montar({ diaCerrado: true })
    expect(container).toBeEmptyDOMElement()
  })

  it('una fecha de hace 8 días todavía deja marcar o registrar', () => {
    montar({ fecha: '2026-11-02' })
    expect(screen.getByTestId('sin-produccion')).toBeInTheDocument()
    expect(screen.queryByTestId('produccion-fecha-invalida')).toBeNull()
  })

  it('una fecha de hace 31 días explica la ventana de 30 días y no ofrece la casilla', () => {
    montar({ fecha: '2026-10-10' })
    expect(screen.getByTestId('produccion-fecha-invalida')).toHaveTextContent('30 días anteriores')
    expect(screen.queryByTestId('sin-produccion')).toBeNull()
  })

  it('una fecha futura se explica', () => {
    montar({ fecha: '2026-11-12' })
    expect(screen.getByTestId('produccion-fecha-invalida')).toHaveTextContent('aún no llega')
  })

  it('el enlace codifica la fecha', () => {
    expect(hrefProduccionDelDia('2026-11-09')).toBe('/produccion?fecha=2026-11-09')
  })
})
