import { render,screen } from '@testing-library/react'
import { describe,expect,it } from 'vitest'
import { ResumenComercial } from '../resumen-comercial'
import type { ResumenComercialEmbarque } from '@/modules/embarques/domain/services/leer-resumen-comercial-mision.service'
const r:ResumenComercialEmbarque={
  pendientes:{valor:100000,pagadoFueraRuta:30000,cobroRutaEfectivo:0,cobroRutaDigital:0,
    digitalPrevioPorVerificar:10000,pagadoSinDesglose:0,saldoFavorRegistrado:0,saldoFavorSinVerificar:0,porCobrar:70000},
  ventas:null,cobroOtrasEntregas:null,
  ruta:{pagosPorMetodo:[],base:0,gastosEfectivo:0,gastosDigitales:0,gastosSinMedio:0,saldoFavorRecibido:0,saldoFavorRecibidoEfectivo:0,saldoFavorRecibidoDigital:0,efectivoRegistrado:0,efectivoEsperadoSegunRegistros:0}
}
describe('Tarjeta comercial de Embarques',()=>{
  it('muestra saldo por cobrar y anticipos, sin pedir de nuevo el dinero ya registrado',()=>{
    render(<ResumenComercial resumen={r}/>)
    expect(screen.getByText('Valor de pedidos pendientes')).toBeVisible()
    expect(screen.getByText(/Anticipos registrados.*30\.000/)).toBeVisible()
    expect(screen.getByText('Por cobrar al entregar').parentElement).toHaveTextContent('70.000')
    expect(screen.getByText('Digital previo sin confirmar').parentElement).toHaveTextContent('10.000')
    expect(screen.queryByText('Efectivo registrado en ruta')).toBeNull()
  })
  it('importe desconocido no aparece como cero ni crédito inferido',()=>{
    render(<ResumenComercial resumen={{...r,pendientes:{...r.pendientes!,pagadoFueraRuta:null,porCobrar:null,saldoFavorRegistrado:null,pagadoSinDesglose:30000}}}/>)
    expect(screen.getByText('Por cobrar al entregar').parentElement).toHaveTextContent('No verificado')
    expect(screen.getByText('Pago registrado sin desglose').parentElement).toHaveTextContent('30.000')
  })
  it('saldo a favor recibido digital no se identifica como efectivo',()=>{
    render(<ResumenComercial resumen={{...r, ruta:{...r.ruta,pagosPorMetodo:[{metodo:'NEQUI',total:5000,confirmado:0,reportado:0,discrepante:0,sinEstado:5000}],saldoFavorRecibido:5000,saldoFavorRecibidoEfectivo:0,saldoFavorRecibidoDigital:5000}}}/>)
    expect(screen.getByText(/Saldo a favor recibido: efectivo.*0.*digital.*5\.000/)).toBeVisible()
    expect(screen.getByText('Efectivo registrado en ruta').parentElement).toHaveTextContent('0')
  })

})
