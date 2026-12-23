// @tests Refs #630 — «Cómo repartir» en el Cierre: la oficina le paga todo al sellador y le muestra cuánto darle a cada uno.
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { RepartoSellador, quedaDelEfectivo } from '../reparto-sellador'

const REPARTO = {
  partes: [
    { trabajadorId: 'jho', nombre: 'Jhonatan', monto: 42_300, incompleto: false },
    { trabajadorId: 'ser', nombre: 'Sergio', monto: 42_300, incompleto: false },
    { trabajadorId: 'moi', nombre: 'Moisés', monto: 28_200, incompleto: false },
  ],
  queda: 54_050,
  incompleto: false,
}

describe('RepartoSellador en la fila del cierre', () => {
  it('lista cuánto le toca a cada uno y lo que le queda al sellador', () => {
    render(<RepartoSellador reparto={REPARTO} selladorNombre="Jose" />)
    const caja = screen.getByTestId('reparto-sellador')
    expect(caja).toHaveTextContent('Cómo repartir')
    expect(caja).toHaveTextContent(/Jhonatan\s*\$\s?42\.300/)
    expect(caja).toHaveTextContent(/Moisés\s*\$\s?28\.200/)
    expect(caja).toHaveTextContent(/Jose · lo que queda\s*\$\s?54\.050/)
    expect(caja).toHaveTextContent('La oficina no les paga a los ayudantes')
  })

  it('un ayudante sin monto sale como «lo decide» y una parte incompleta lo avisa', () => {
    render(<RepartoSellador selladorNombre="Jose" reparto={{
      partes: [{ trabajadorId: 'jho', nombre: 'Jhonatan', monto: 18_000, incompleto: false }, { trabajadorId: 'ser', nombre: 'Sergio', monto: 9_000, incompleto: true }, { trabajadorId: 'moi', nombre: 'Moisés', monto: null, incompleto: true }],
      queda: 44_000, incompleto: true,
    }} />)
    const caja = screen.getByTestId('reparto-sellador')
    expect(caja).toHaveTextContent('Moisés')
    expect(caja).toHaveTextContent('lo decide Jose')
    expect(caja).toHaveTextContent(/Sergio\s*\$\s?9\.000 y lo que decida Jose/)
    expect(caja).toHaveTextContent('menos lo que les dé a los que no tienen monto')
  })
})

describe('RepartoSellador en el diálogo de pago', () => {
  it('con el efectivo redondeado: los ayudantes exacto, el redondeo queda en el sellador', () => {
    render(<RepartoSellador reparto={REPARTO} selladorNombre="Jose" entregado={166_900} />)
    const caja = screen.getByTestId('reparto-sellador-pago')
    expect(caja).toHaveTextContent('De este efectivo, Jose le da a')
    expect(caja).toHaveTextContent(/Jose se queda con\s*\$\s?54\.100/)
    expect(caja).toHaveTextContent('Los ayudantes reciben exacto')
  })
  it('quedaDelEfectivo resta lo de los ayudantes de lo entregado', () => {
    expect(quedaDelEfectivo(166_900, REPARTO)).toBe(54_100)
    expect(quedaDelEfectivo(100_000, REPARTO)).toBe(-12_800)
  })
  it('si lo entregado no alcanza para el reparto, lo avisa', () => {
    render(<RepartoSellador reparto={REPARTO} selladorNombre="Jose" entregado={100_000} />)
    expect(screen.getByTestId('reparto-sellador-pago')).toHaveTextContent('no alcanza')
  })
})
