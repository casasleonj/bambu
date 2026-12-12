// @tests #1207 — con producción pero sin conteo final, el bloque dice «Falta el conteo final», el campo sigue siendo
// consulta (#1029) y un botón lleva a Producción. Nunca muestra 0 en lugar del conteo que falta.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import CierreStockBlock from '../cierre-stock-block'

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}))

const base = { label: 'Stock Agua', icon: <span />, ini: 40, prod: 60, vend: 25, perdidas: 2 }

describe('CierreStockBlock sin conteo final (#1207)', () => {
  it('con producción, sin conteo y con enlace: «Falta el conteo final» y botón a Producción', () => {
    render(<CierreStockBlock {...base} fin={null} hayProduccion hrefConteoFinal="/produccion?fecha=2026-12-11" />)
    expect(screen.getByTestId('stock-falta-conteo-final')).toHaveTextContent('Falta el conteo final')
    expect(screen.getByRole('link', { name: 'Agregar el conteo final en Producción' })).toHaveAttribute('href', '/produccion?fecha=2026-12-11')
    expect(screen.getByRole('spinbutton')).toHaveValue(null)
    expect(screen.queryByText('Cuadrado')).toBeNull()
    expect(screen.queryByText('No cuadra')).toBeNull()
  })

  it('el campo sigue siendo consulta: escribir no cambia el conteo oficial', () => {
    const onFin = vi.fn()
    render(<CierreStockBlock {...base} fin={null} hayProduccion onFinChange={onFin} hrefConteoFinal="/produccion?fecha=2026-12-11" />)
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '70' } })
    expect(onFin).not.toHaveBeenCalled()
    expect(screen.getByText('Consulta')).toBeInTheDocument()
    expect(screen.getByTestId('stock-falta-conteo-final')).toBeInTheDocument()
  })

  it('sin enlace (día cerrado o fuera de la ventana) queda el aviso neutro y no hay botón', () => {
    render(<CierreStockBlock {...base} fin={null} hayProduccion />)
    expect(screen.queryByTestId('stock-falta-conteo-final')).toBeNull()
    expect(screen.getByText('Sin conteo final')).toBeInTheDocument()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('con conteo final (incluido 0) no pide nada', () => {
    render(<CierreStockBlock {...base} ini={0} prod={0} vend={0} perdidas={0} fin={0} hayProduccion hrefConteoFinal="/produccion" />)
    expect(screen.queryByTestId('stock-falta-conteo-final')).toBeNull()
    expect(screen.getByText('Cuadrado')).toBeInTheDocument()
  })
})
