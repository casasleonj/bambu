// @tests #1029 HU-03 — consulta de producción en Cierre → Inventario (maqueta aprobada por el PO, 2026-12-11).
// La consulta es un conteo de prueba: nunca cambia el conteo oficial, ni la producción, ni lo que se envía al cerrar.
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import CierreStockBlock from '../cierre-stock-block'

// Caso de la maqueta: había 50, producido reportado 400, vendido 330, pérdidas 10 → esperado 110; conteo oficial 110.
const conProduccion = { label: 'Agua', icon: <span />, ini: 50, prod: 400, vend: 330, perdidas: 10, fin: 110, hayProduccion: true }
const campo = () => screen.getByRole('spinbutton')
const escribir = (v: string) => fireEvent.change(campo(), { target: { value: v } })
const valorDe = (etiqueta: string) => screen.getByTestId(`stock-${etiqueta}`)

describe('#1029 consulta con producción reportada', () => {
  it('muestra el conteo oficial en el campo, que se puede editar', () => {
    render(<CierreStockBlock {...conProduccion} />)
    expect(campo()).toHaveValue(110)
    expect(screen.getByText('Cuadrado')).toBeInTheDocument()
    expect(screen.queryByText('Consulta')).toBeNull()
  })

  it('140 → Producido 430 en gris con la insignia 400, Debería haber 140 con la insignia 110, «Consulta» y +30', () => {
    const onFinChange = vi.fn()
    render(<CierreStockBlock {...conProduccion} onFinChange={onFinChange} />)
    escribir('140')
    expect(within(valorDe('producido')).getByText('430')).toBeInTheDocument()
    expect(screen.getByRole('note', { name: 'Producción reportada hasta ahora: 400' })).toHaveTextContent('400')
    expect(within(valorDe('esperado')).getByText('140')).toBeInTheDocument()
    expect(screen.getByRole('note', { name: 'Esperado según lo reportado: 110' })).toHaveTextContent('110')
    expect(screen.getByText('Consulta')).toBeInTheDocument()
    const dif = screen.getByTestId('stock-diferencia')
    expect(dif).toHaveTextContent('Diferencia: +30')
    expect(dif).toHaveAttribute('title', 'Sobran 30')
    expect(dif).toHaveAccessibleName('Diferencia: sobran 30')
    expect(dif.className).toContain('text-orange-700')
    expect(screen.getByText('Oficial: cuadrado')).toBeInTheDocument()
    // Nunca toca el conteo oficial
    expect(onFinChange).not.toHaveBeenCalled()
  })

  it('un conteo de prueba por debajo baja el Producido (100 → 390) y la diferencia sale en rojo', () => {
    render(<CierreStockBlock {...conProduccion} />)
    escribir('100')
    expect(within(valorDe('producido')).getByText('390')).toBeInTheDocument()
    const dif = screen.getByTestId('stock-diferencia')
    expect(dif).toHaveTextContent('Diferencia: −10')
    expect(dif).toHaveAttribute('title', 'Faltan 10')
    expect(dif.className).toContain('text-red-700')
  })

  it('borrar el campo y salir de él vuelve al conteo oficial', () => {
    render(<CierreStockBlock {...conProduccion} />)
    escribir('140')
    escribir('')
    expect(campo()).toHaveValue(null)
    fireEvent.blur(campo())
    expect(campo()).toHaveValue(110)
    expect(screen.queryByText('Consulta')).toBeNull()
    expect(screen.getByText('Cuadrado')).toBeInTheDocument()
  })

  it('sin consulta, la diferencia oficial se mide contra lo reportado (105 → −5)', () => {
    render(<CierreStockBlock {...conProduccion} fin={105} />)
    expect(screen.getByText('No cuadra')).toBeInTheDocument()
    expect(screen.getByTestId('stock-diferencia')).toHaveTextContent('Diferencia: −5')
    expect(screen.queryByText('Consulta')).toBeNull()
  })

  it('una consulta con el mismo valor oficial no es consulta', () => {
    render(<CierreStockBlock {...conProduccion} />)
    escribir('110')
    expect(screen.queryByText('Consulta')).toBeNull()
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('el bloque de botellones también permite la consulta y dice «Llenados»', () => {
    render(<CierreStockBlock label="Botellones" icon={<span />} ini={20} prod={8} vend={5} perdidas={0} fin={23} hayProduccion esBotellon />)
    escribir('25')
    expect(screen.getByText('Llenados')).toBeInTheDocument()
    expect(within(valorDe('producido')).getByText('10')).toBeInTheDocument()
    expect(screen.getByRole('note', { name: 'Producción reportada hasta ahora: 8' })).toBeInTheDocument()
  })
})

describe('#1029 sin producción reportada y sin «Ese día no se produjo»', () => {
  const sinReporte = { label: 'Agua', icon: <span />, ini: 50, prod: 0, vend: 330, perdidas: 10, fin: 0, hayProduccion: false }

  // La pantalla no pasa onFinChange cuando el cierre exige la producción: el campo es solo consulta.
  it('el campo arranca vacío y solo es consulta: avisa que falta producción', () => {
    render(<CierreStockBlock {...sinReporte} />)
    expect(campo()).toHaveValue(null)
    expect(screen.getByTestId('stock-falta-produccion')).toHaveTextContent('Falta producción')
    expect(within(valorDe('producido')).getByText('—')).toBeInTheDocument()
    expect(within(valorDe('esperado')).getByText('—')).toBeInTheDocument()
  })

  it('140 estima la producción (140 − (50 − 330 − 10) = 430), sin insignias ni diferencia', () => {
    render(<CierreStockBlock {...sinReporte} />)
    escribir('140')
    expect(within(valorDe('producido')).getByText('430')).toBeInTheDocument()
    expect(within(valorDe('esperado')).getByText('140')).toBeInTheDocument()
    expect(screen.queryByRole('note')).toBeNull()
    expect(screen.queryByTestId('stock-diferencia')).toBeNull()
    expect(screen.getByText('Consulta')).toBeInTheDocument()
    expect(screen.getByTestId('stock-falta-produccion')).toHaveTextContent('Oficial: falta producción')
  })
})

describe('#1029 con «Ese día no se produjo» marcado', () => {
  it('el campo es el conteo oficial, se guarda y muestra la diferencia en color', () => {
    const onFinChange = vi.fn()
    const { rerender } = render(<CierreStockBlock label="Agua" icon={<span />} ini={50} prod={0} vend={30} perdidas={0} fin={20} hayProduccion={false} sinProduccion onFinChange={onFinChange} />)
    expect(screen.getByText('Cuadrado')).toBeInTheDocument()
    escribir('15')
    expect(onFinChange).toHaveBeenCalledWith(15)
    rerender(<CierreStockBlock label="Agua" icon={<span />} ini={50} prod={0} vend={30} perdidas={0} fin={15} hayProduccion={false} sinProduccion onFinChange={onFinChange} />)
    expect(screen.getByTestId('stock-diferencia')).toHaveTextContent('Diferencia: −5')
    expect(screen.queryByText('Consulta')).toBeNull()
  })
})

// #1029 HU-03-B (pedido del dueño 22-dic): la consulta acepta números menores y negativos (el teclado numérico de
// Android trae «-») y la etiqueta cambia en vivo a «Cuadraría (consulta)» / «No cuadraría (consulta)», con el
// estado oficial al lado. Nada de esto toca el conteo oficial.
describe('#1029 HU-03-B consulta con negativos y «Cuadraría»', () => {
  it('«-10» entra al cálculo: Producido 280, Debería haber −10, diferencia −120 y «No cuadraría (consulta)»', () => {
    const onFinChange = vi.fn()
    render(<CierreStockBlock {...conProduccion} onFinChange={onFinChange} />)
    escribir('-10')
    expect(screen.getByText('Consulta')).toBeInTheDocument()
    expect(within(valorDe('producido')).getByText('280')).toBeInTheDocument()
    expect(within(valorDe('esperado')).getByText('−10')).toBeInTheDocument()
    expect(screen.getByTestId('stock-diferencia')).toHaveTextContent('Diferencia: −120')
    expect(screen.getByText('No cuadraría')).toBeInTheDocument()
    expect(screen.getByText('Oficial: cuadrado')).toBeInTheDocument()
    expect(onFinChange).not.toHaveBeenCalled()
  })

  it('«-50» sin producción estima lo producido (−50 − (50 − 330 − 10) = 240)', () => {
    render(<CierreStockBlock {...conProduccion} hayProduccion={false} fin={null} />)
    escribir('-50')
    expect(within(valorDe('producido')).getByText('240')).toBeInTheDocument()
  })

  it('el campo de consulta no limita a 0 ni a positivos', () => {
    render(<CierreStockBlock {...conProduccion} />)
    expect(campo()).not.toHaveAttribute('min')
  })

  it('oficial no cuadra (105) y la consulta 110 dice «Cuadraría (consulta)» con «Oficial: no cuadra» al lado', () => {
    render(<CierreStockBlock {...conProduccion} fin={105} />)
    escribir('110')
    expect(screen.getByText('Cuadraría')).toBeInTheDocument()
    expect(screen.getByText('Oficial: no cuadra')).toBeInTheDocument()
    // El producido estimado queda igual al reportado (400), que también sale en la insignia gris.
    expect(within(valorDe('producido')).getAllByText('400')).toHaveLength(2)
    expect(screen.queryByTestId('stock-diferencia')).toBeNull()
  })

  it('cambia en vivo: 115 «No cuadraría», 110 «Cuadraría», 100 «No cuadraría»', () => {
    render(<CierreStockBlock {...conProduccion} fin={105} />)
    escribir('115')
    expect(screen.getByText('No cuadraría')).toBeInTheDocument()
    escribir('110')
    expect(screen.getByText('Cuadraría')).toBeInTheDocument()
    escribir('100')
    expect(screen.getByText('No cuadraría')).toBeInTheDocument()
  })

  it('el conteo oficial sin producción (lo guarda el cierre) sigue sin aceptar negativos', () => {
    const onFinChange = vi.fn()
    render(<CierreStockBlock {...conProduccion} hayProduccion={false} sinProduccion fin={110} onFinChange={onFinChange} />)
    expect(campo()).toHaveAttribute('min', '0')
  })
})

describe('#1029 HU-03-B tinte suave de la tarjeta cuando no cuadra', () => {
  const tarjeta = () => screen.getByTestId('stock-tarjeta')

  it('cuadra: fondo normal; consulta que no cuadraría: tinte; volver a cuadrar: fondo normal', () => {
    render(<CierreStockBlock {...conProduccion} />)
    expect(tarjeta()).toHaveAttribute('data-cuadre', 'normal')
    expect(tarjeta().className).toContain('bg-gray-50')
    escribir('-10')
    expect(tarjeta()).toHaveAttribute('data-cuadre', 'no')
    expect(tarjeta().className).toContain('bg-red-50/60')
    escribir('110')
    expect(tarjeta()).toHaveAttribute('data-cuadre', 'normal')
  })

  it('oficial no cuadra (105): tinte; una consulta que cuadraría (110) lo quita', () => {
    render(<CierreStockBlock {...conProduccion} fin={105} />)
    expect(tarjeta()).toHaveAttribute('data-cuadre', 'no')
    escribir('110')
    expect(tarjeta()).toHaveAttribute('data-cuadre', 'normal')
  })

  it('la etiqueta no repite sobran ni faltan: eso queda junto al campo', () => {
    render(<CierreStockBlock {...conProduccion} />)
    escribir('115')
    expect(screen.getByTestId('stock-cuadraria')).toHaveTextContent(/^\s*No cuadraría\s*$/)
    expect(screen.getByTestId('stock-diferencia')).toHaveTextContent('Diferencia: +5')
  })

  it('falta producción: sin tinte (no hay cuadre que mostrar)', () => {
    render(<CierreStockBlock {...conProduccion} hayProduccion={false} fin={null} />)
    escribir('-50')
    expect(tarjeta()).toHaveAttribute('data-cuadre', 'normal')
  })
})
