// @tests #1029 HU-03-B — el bloque de stock muestra el inventario calculado (maquetas aprobadas 22-dic, secciones 2, 3,
// 3b, 4, 7 y 8f): «Calculado», de dónde sale, conteos de cada turno, el aviso de negativo y la columna de ajustes.
import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import CierreStockBlock from '../cierre-stock-block'

const calculo = (o: Partial<Parameters<typeof CierreStockBlock>[0]['calculo'] & object> = {}) => ({
  conteo: 100, salidas: 10, entradas: 0, calculado: 90, valor: 90, negativoPor: 0, esCalculado: true,
  sellador: 'Pedro', turno: 'TARDE', conteoAt: '2026-12-22T19:00:00.000Z', conteoAtAproximada: false,
  conteosDelDia: [{ produccionId: 'p1', sellador: 'Pedro', turno: 'TARDE', conteo: 100, conteoAt: '2026-12-22T19:00:00.000Z', diferenciaAcumulada: 0, diferenciaPropia: 0 }],
  ...o,
})
// Había 50, producido 400, vendido 360 → debería haber 90.
const props = { label: 'Agua', icon: <span />, ini: 50, prod: 400, vend: 360, perdidas: 0, fin: 90, hayProduccion: true }

describe('#1029 HU-03-B bloque de stock con inventario calculado', () => {
  it('cuadra: «Calculado» junto al campo y de dónde sale (100 − 10 = 90)', () => {
    render(<CierreStockBlock {...props} calculo={calculo()} />)
    expect(screen.getByText('Cuadrado')).toBeInTheDocument()
    expect(screen.getByTestId('stock-calculado')).toHaveTextContent('Calculado')
    const por = screen.getByTestId('stock-calculo-detalle')
    expect(por).toHaveTextContent('Conteo del sellador (Pedro, turno tarde)')
    expect(por).toHaveTextContent('100')
    expect(por).toHaveTextContent('− Salieron después de ese conteo')
    expect(por).toHaveTextContent('Quedan (calculado)')
    expect(within(por).getAllByText('90').length).toBeGreaterThan(0)
  })

  it('evidencia contradictoria: no declara cuadre ni faltante del sellador', () => {
    render(<CierreStockBlock {...props} calculo={calculo({ incierta: true })} />)
    expect(screen.getByTestId('stock-sin-evidencia')).toHaveTextContent('Sin verificar')
    expect(screen.queryByText('Cuadrado')).toBeNull()
    expect(screen.queryByText('No cuadra')).toBeNull()
    expect(screen.queryByTestId('stock-diferencia')).toBeNull()
    expect(screen.queryByTestId('stock-calculo-detalle')).toBeNull()
  })

  it('sin salidas después del conteo se ve como hoy: sin «Calculado» ni detalle', () => {
    render(<CierreStockBlock {...props} calculo={calculo({ salidas: 0, calculado: 100, valor: 100, esCalculado: false })} fin={100} />)
    expect(screen.queryByTestId('stock-calculado')).toBeNull()
    expect(screen.queryByTestId('stock-calculo-detalle')).toBeNull()
  })

  it('con devueltas de embarques muestra la línea de lo que volvió', () => {
    render(<CierreStockBlock {...props} calculo={calculo({ salidas: 20, entradas: 10 })} />)
    expect(screen.getByTestId('stock-calculo-detalle')).toHaveTextContent('+ Volvieron a la fábrica después del conteo')
  })

  it('negativo: dice que el cálculo dio −3 y que queda en 0', () => {
    render(<CierreStockBlock {...props} fin={0} calculo={calculo({ conteo: 5, salidas: 8, calculado: -3, valor: 0, negativoPor: 3 })} />)
    expect(screen.getByTestId('stock-negativo')).toHaveTextContent('El cálculo da −3')
    expect(screen.getByTestId('stock-negativo')).toHaveTextContent('queda en 0')
    // QA PR #1316 obs. 4: «Debería haber» negativo también con el signo menos tipográfico.
  })

  it('debería haber negativo se escribe con «−»', () => {
    render(<CierreStockBlock {...props} vend={453} fin={0} calculo={calculo({ conteo: 5, salidas: 8, calculado: -3, valor: 0, negativoPor: 3 })} />)
    expect(screen.getByTestId('stock-esperado')).toHaveTextContent('−3')
    expect(screen.getByTestId('stock-esperado')).not.toHaveTextContent('-3')
  })

  it('varios turnos: cada conteo anterior con lo que pasó en su propio turno', () => {
    render(<CierreStockBlock {...props} calculo={calculo({
      conteo: 97, calculado: 87, valor: 87,
      conteosDelDia: [
        { produccionId: 'p1', sellador: 'Juan', turno: 'MANANA', conteo: 150, conteoAt: '2026-12-22T15:00:00.000Z', diferenciaAcumulada: 3, diferenciaPropia: 3 },
        { produccionId: 'p2', sellador: 'Pedro', turno: 'TARDE', conteo: 97, conteoAt: '2026-12-22T19:00:00.000Z', diferenciaAcumulada: 3, diferenciaPropia: 0 },
      ],
    })} fin={87} />)
    const turnos = screen.getByTestId('stock-conteos-turnos')
    expect(turnos).toHaveTextContent('Juan, turno mañana: contó 150 · faltaban 3 en su turno')
    expect(turnos).toHaveTextContent('Pedro, turno tarde: contó 97 · cuadró en su turno')
  })

  it('turnos conciliados no atribuyen la diferencia antigua ni un faltante no verificable', () => {
    render(<CierreStockBlock {...props} calculo={calculo({conteosDelDia:[
      { produccionId:'p1',sellador:'Juan',turno:'MANANA',conteo:93,conteoAt:'2026-12-22T15:00:00.000Z',diferenciaAcumulada:0,diferenciaPropia:0,diferenciaRegistrada:2 },
      { produccionId:'p2',sellador:'Pedro',turno:'TARDE',conteo:90,conteoAt:'2026-12-22T19:00:00.000Z',diferenciaAcumulada:3,diferenciaPropia:3,diferenciaSinEvidencia:true },
    ]})}/>)
    const turnos=screen.getByTestId('stock-conteos-turnos')
    expect(turnos).toHaveTextContent('Juan, turno mañana: contó 93 · cuadró en su turno · revisado con evidencia de carga')
    expect(turnos).toHaveTextContent('Pedro, turno tarde: contó 90 · diferencia histórica sin verificar')
    expect(turnos).not.toHaveTextContent('faltaban')
  })

  it('ajustes de revisión: columna «Ajustes» y cuentan en lo que debería haber', () => {
    render(<CierreStockBlock {...props} ajustes={2} fin={92} calculo={calculo({ valor: 92, calculado: 92, conteo: 102 })} />)
    expect(screen.getByTestId('stock-ajustes')).toHaveTextContent('+2')
    expect(within(screen.getByTestId('stock-esperado')).getByText('92')).toBeInTheDocument()
    expect(screen.getByText('Cuadrado')).toBeInTheDocument()
  })
})
