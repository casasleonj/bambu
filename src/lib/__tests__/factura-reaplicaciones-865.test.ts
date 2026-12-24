import { describe, expect, it } from 'vitest'
import { armarHistorialPagos, type PagoParaHistorial } from '../factura-historial-pagos'
import { proyectarReaplicaciones865, type ReaplicacionPersistida865 } from '../factura-reaplicaciones-865'
const fecha1 = '2026-12-01T15:00:00.000Z', fecha2 = '2026-12-10T15:00:00.000Z'
const pago = (id:string,monto:number,fecha:string): PagoParaHistorial => ({
  id,monto,metodo:'EFECTIVO',createdAt:new Date(fecha),ocurridoAt:null,confirmacion:'CONFIRMADO',
})
const evento: ReaplicacionPersistida865 = {
  id:'acto',facturaOrigenId:'A',facturaDestinoId:'B',pagoR1Id:'r1',pagoR2Id:'r2',
  montoCentavos:2300000,fechaRecepcionR2:fecha2,metodoR2:'EFECTIVO',fechaActo:'2026-12-23T15:00:00.000Z',
}
describe('#865 historial neutral', () => {
  it('A reconoce 23 mil, transfiere 23 mil; B muestra 23 mil aplicados sin nuevo recibo', () => {
    const h = armarHistorialPagos([pago('r1',23000,fecha1),pago('r2',23000,fecha2)],[])
    const a = proyectarReaplicaciones865('A',h,[evento],2300000)
    const b = proyectarReaplicaciones865('B',armarHistorialPagos([],[]),[evento],2300000)
    expect(a).toMatchObject({ estado:'CONCILIADO',totalNeto:23000,recibos:[{clave:'r1',corregir:null},{clave:'r2',corregir:null}],
      movimientos:[{sentido:'SALIDA',monto:23000}],filasCliente:[{tipo:'RECONOCIDO',fecha:fecha1,monto:23000}] })
    expect(b).toMatchObject({ estado:'CONCILIADO',totalNeto:23000,recibos:[],movimientos:[{sentido:'ENTRADA',monto:23000}],
      filasCliente:[{tipo:'APLICADO',fecha:fecha2,monto:23000}] })
    expect(h.totalNeto).toBe(46000)
    expect(h.pagos.every(p=>p.corregir!==null)).toBe(true)
  })
  it('conserva resto R2, otro recibo y desactiva solo las dos correcciones consumidas',()=>{
    const h=armarHistorialPagos([pago('r1',23000,fecha1),pago('r2',30000,fecha2),pago('r3',100.25,fecha2)],[])
    const r=proyectarReaplicaciones865('A',h,[evento],3010025)
    expect(r).toMatchObject({estado:'CONCILIADO',totalNeto:30100.25,filasCliente:[{monto:23000},{monto:7000},{monto:100.25}],
      recibos:[{corregir:null},{corregir:null},{corregir:{disponible:100.25}}]})
  })
  it.each([
    { ...evento, montoCentavos:2300001 },
    { ...evento, pagoR2Id:'ajeno' },
    { ...evento, metodoR2:'NEQUI' },
    { ...evento, fechaRecepcionR2:fecha1 },
    { ...evento, facturaDestinoId:'A' },
    { ...evento, pagoR2Id:'r1' },
  ])('rechaza evidencia inconsistentemente ligada: %j', (e)=>{
    const h=armarHistorialPagos([pago('r1',23000,fecha1),pago('r2',23000,fecha2)],[])
    expect(proyectarReaplicaciones865('A',h,[e],2300000)).toEqual({estado:'REVISAR',motivo:'EVIDENCIA_INCONSISTENTE'})
  })
  it('rechaza evento duplicado, mismo recibo reutilizado y destino con recibo duplicado',()=>{
    const h=armarHistorialPagos([pago('r1',23000,fecha1),pago('r2',23000,fecha2)],[])
    expect(proyectarReaplicaciones865('A',h,[evento,evento],2300000).estado).toBe('REVISAR')
    expect(proyectarReaplicaciones865('B',armarHistorialPagos([],[]),[evento,{...evento,id:'otro'}],4600000).estado).toBe('REVISAR')
    expect(proyectarReaplicaciones865('B',h,[evento],6900000).estado).toBe('REVISAR')
  })
  it('rechaza reporte no confirmado o corrección ordinaria de un recibo consumido',()=>{
    const reporte = armarHistorialPagos([pago('r1',23000,fecha1),{...pago('r2',23000,fecha2),confirmacion:'REPORTADO'}],[])
    expect(proyectarReaplicaciones865('A',reporte,[evento],2300000).estado).toBe('REVISAR')
    const corregido = armarHistorialPagos([pago('r1',23000,fecha1),{...pago('r2',23000,fecha2),correcciones:[{id:'c',numero:'C-1',tipo:'MONTO',montoRevertido:100,createdAt:new Date(fecha2),motivo:'test',autorizadoPor:null}]}],[])
    expect(proyectarReaplicaciones865('A',corregido,[evento],2290000).estado).toBe('REVISAR')
  })
  it('mantiene correcciones ordinarias de otros recibos y centavos exactos',()=>{
    const extra = {...pago('otro',1.35,fecha1),correcciones:[{id:'c',numero:'C-2',tipo:'MONTO',montoRevertido:0.15,createdAt:new Date(fecha2),motivo:'test',autorizadoPor:null}]}
    const h=armarHistorialPagos([extra],[])
    expect(proyectarReaplicaciones865('B',h,[evento],2300120)).toMatchObject({estado:'CONCILIADO',totalCorrecciones:0.15,totalNeto:23001.2,recibos:[{corregir:{disponible:1.2}}]})
  })
  it('si el saldo canónico no cuadra, no publica una lista incorrecta',()=>{
    expect(proyectarReaplicaciones865('B',armarHistorialPagos([],[]),[evento],0)).toEqual({estado:'REVISAR',motivo:'TOTAL_NO_CUADRA'})
  })
})
