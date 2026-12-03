// #1145 — El cierre declaraba un efectivo esperado exacto sin saber cuánto de ese
// efectivo seguía en la calle. El modelo SÍ lo sabe (`Pago.recibidoPorId`): `null` =
// lo recibió la oficina, con trabajador = lo recibió un repartidor.
//
// Decisión de este cambio: NO se resta del «debe haber». Restarlo afirmaría que ese
// dinero no llegó, y no lo sabemos. Lo que se hace es declararlo en pantalla, que es
// el criterio 2 del issue: «si la fuente no permite distinguirlo, la pantalla dice qué
// dato falta; no trata lo desconocido como cero ni como confirmado».
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import CierreEfectivoEsperado from '../cierre-efectivo-esperado'

const base = { cobroCarteraEfectivo: 0, totalGastos: 0, comisiones: 0, salarios: 0, pagosDigitales: 0 }

describe('#1145 · el efectivo esperado declara lo que no sabe', () => {
  it('escenario del issue: base $50.000 + $100.000 en oficina − $20.000 gastos = $130.000', () => {
    render(<CierreEfectivoEsperado {...base} baseDia={50000} efectivoPagos={100000} totalGastos={20000} />)
    expect(screen.getByTestId('efectivo-debe-haber')).toHaveTextContent('$ 130.000')
  })

  it('Nequi y efectivo en reparto no alteran el resultado del cajón', () => {
    render(<CierreEfectivoEsperado {...base} baseDia={50000} efectivoPagos={100000} totalGastos={20000}
      pagosDigitales={80000} efectivoEnReparto={30000} />)
    // El digital no está en la caja, y el de reparto sigue contando (no se resta).
    expect(screen.getByTestId('efectivo-debe-haber')).toHaveTextContent('$ 130.000')
  })

  it('con efectivo cobrado en la calle, avisa que la cifra incluye dinero que puede no estar', () => {
    render(<CierreEfectivoEsperado {...base} baseDia={50000} efectivoPagos={100000} totalGastos={20000}
      efectivoEnReparto={30000} />)
    const aviso = screen.getByTestId('cierre-efectivo-en-reparto')
    expect(aviso).toHaveTextContent('$ 30.000 se cobró en la calle')
    expect(aviso).toHaveTextContent('puede no haber llegado todavía al cajón')
    // Y dice qué dato falta, en vez de dar por hecho que no llegó.
    expect(aviso).toHaveTextContent('Falta el dato')
  })

  it('muestra cuánto se registró en oficina, separado del total', () => {
    render(<CierreEfectivoEsperado {...base} baseDia={50000} efectivoPagos={100000} totalGastos={20000}
      efectivoEnReparto={30000} />)
    // 100.000 cobrados − 30.000 en la calle = 70.000 en oficina.
    expect(screen.getByTestId('cierre-efectivo-en-reparto')).toHaveTextContent('$ 70.000')
  })

  it('sin efectivo en reparto no aparece el aviso: no se inventa una duda', () => {
    render(<CierreEfectivoEsperado {...base} baseDia={50000} efectivoPagos={100000} totalGastos={20000} />)
    expect(screen.queryByTestId('cierre-efectivo-en-reparto')).toBeNull()
  })

  it('un cierre guardado antes del cambio (sin el dato) tampoco inventa el aviso', () => {
    render(<CierreEfectivoEsperado {...base} baseDia={50000} efectivoPagos={100000} totalGastos={20000}
      efectivoEnReparto={undefined} />)
    // Ausencia de dato no es cero ni es «hubo reparto»: simplemente no se mide.
    expect(screen.queryByTestId('cierre-efectivo-en-reparto')).toBeNull()
    expect(screen.getByTestId('efectivo-debe-haber')).toHaveTextContent('$ 130.000')
  })

  it('sin base de caja no declara cifra ni aviso de reparto', () => {
    render(<CierreEfectivoEsperado {...base} baseDia={0} sinBase efectivoPagos={100000} efectivoEnReparto={30000} />)
    expect(screen.getByTestId('efectivo-debe-haber')).toHaveTextContent('—')
    expect(screen.queryByTestId('cierre-efectivo-en-reparto')).toBeNull()
  })
})
