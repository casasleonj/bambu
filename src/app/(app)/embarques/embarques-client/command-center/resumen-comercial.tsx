import type { ResumenComercialEmbarque } from '@/modules/embarques/domain/services/leer-resumen-comercial-mision.service'
import { formatMontoConciliacion } from '@/lib/embarque-caja-diferencia'

const monto = (v:number|null) => v === null ? 'No verificado' : formatMontoConciliacion(v)
const sumar = (...v:(number|null)[]) => v.some(x=>x===null) ? null : v.reduce<number>((s,x)=>s+Math.round((x??0)*100),0)/100
const fila = (etiqueta:string,valor:number|null) => <div className="flex justify-between gap-2"><span>{etiqueta}</span><b className="shrink-0 tabular-nums">{monto(valor)}</b></div>

export function ResumenComercial({ resumen:r }: { resumen:ResumenComercialEmbarque }) {
  const p=r.pendientes,v=r.ventas
  const dig=r.ruta.pagosPorMetodo.filter(g=>['NEQUI','DAVIPLATA','TRANSFERENCIA'].includes(g.metodo))
  const digitalReportado=sumar(...dig.map(g=>g.reportado))??0
  const digitalConfirmado=sumar(...dig.map(g=>g.confirmado))??0
  const digitalOtros=sumar(...dig.map(g=>g.discrepante+g.sinEstado))??0
  const hayPendientes=p&&(p.valor===null||p.valor>0)
  const hayVentas=v&&(v.valor===null||v.valor>0)
  const hayRuta=r.ruta.pagosPorMetodo.some(g=>g.metodo!=='BONO')||r.ruta.base>0||r.ruta.gastosEfectivo>0||r.ruta.gastosDigitales>0||r.ruta.gastosSinMedio>0
  return <div data-testid="resumen-comercial" className="mt-3 border-t pt-2 text-xs text-gray-700 space-y-2">
    {hayPendientes&&<div className="space-y-1">
      {fila('Valor de pedidos pendientes',p.valor)}
      <p>Anticipos registrados {monto(sumar(p.pagadoFueraRuta,p.cobroRutaEfectivo,p.cobroRutaDigital))} · Saldo a favor registrado {monto(p.saldoFavorRegistrado)}</p>
      {!!p.pagadoSinDesglose&&fila('Pago registrado sin desglose',p.pagadoSinDesglose)}
      {!!p.digitalPrevioPorVerificar&&fila('Digital previo sin confirmar',p.digitalPrevioPorVerificar)}
      {!!p.saldoFavorSinVerificar&&<p className="text-amber-700">Saldo a favor por verificar: {monto(p.saldoFavorSinVerificar)}</p>}
      {fila('Por cobrar al entregar',p.porCobrar)}
    </div>}
    {hayVentas&&<div className="space-y-1">
      {fila('Valor vigente de entregas',v.valor)}
      {fila('Cobros de estas ventas en ruta',sumar(v.cobroRutaEfectivo,v.cobroRutaDigital))}
      <p>Efectivo {monto(v.cobroRutaEfectivo)} · Digital {monto(v.cobroRutaDigital)}</p>
      {(v.pagadoFueraRuta===null||v.pagadoFueraRuta>0)&&fila('Ya pagado fuera de la ruta',v.pagadoFueraRuta)}
      {(v.saldoFavorRegistrado===null||v.saldoFavorRegistrado>0)&&fila('Saldo a favor registrado',v.saldoFavorRegistrado)}
      {!!v.pagadoSinDesglose&&fila('Pago registrado sin desglose',v.pagadoSinDesglose)}
      {!!v.digitalPrevioPorVerificar&&fila('Digital previo sin confirmar',v.digitalPrevioPorVerificar)}
      {!!v.saldoFavorSinVerificar&&<p className="text-amber-700">Saldo a favor por verificar: {monto(v.saldoFavorSinVerificar)}</p>}
      {(v.porCobrar===null||v.porCobrar>0)&&fila('Venta aún por cobrar',v.porCobrar)}
    </div>}
    {r.cobroOtrasEntregas===null&&hayRuta&&<p>Otros cobros de ruta: atribución no verificada</p>}
    {r.cobroOtrasEntregas&&(r.cobroOtrasEntregas.efectivo>0||r.cobroOtrasEntregas.digital>0)&&<div>
      {fila('Cobros de entregas anteriores',sumar(r.cobroOtrasEntregas.efectivo,r.cobroOtrasEntregas.digital))}
      <p>Efectivo {monto(r.cobroOtrasEntregas.efectivo)} · Digital {monto(r.cobroOtrasEntregas.digital)}</p>
    </div>}
    {hayRuta&&<div className="border-t pt-1 space-y-1">
      {fila('Efectivo registrado en ruta',r.ruta.efectivoRegistrado)}
      {dig.length>0&&<p>Digital confirmado {monto(digitalConfirmado)} · Por verificar {monto(digitalReportado)}{digitalOtros>0&&` · Sin verificar/discrepante ${monto(digitalOtros)}`}</p>}
      {r.ruta.saldoFavorRecibido>0&&<p>Saldo a favor recibido: efectivo {monto(r.ruta.saldoFavorRecibidoEfectivo)} · digital {monto(r.ruta.saldoFavorRecibidoDigital)}</p>}
      {r.ruta.base>0&&fila('Base',r.ruta.base)}
      {r.ruta.gastosEfectivo>0&&fila('Gastos en efectivo',r.ruta.gastosEfectivo)}
      {r.ruta.gastosDigitales>0&&fila('Gastos digitales',r.ruta.gastosDigitales)}
      {r.ruta.gastosSinMedio>0&&fila('Gastos sin medio registrado',r.ruta.gastosSinMedio)}
    </div>}
    {!hayPendientes&&!hayVentas&&!hayRuta&&<p>Sin ventas ni cobros registrados</p>}
  </div>
}
