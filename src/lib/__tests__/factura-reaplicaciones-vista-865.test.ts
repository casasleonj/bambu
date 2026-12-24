import { describe, expect, it, vi } from 'vitest'
import { armarHistorialPagos } from '../factura-historial-pagos'
import { leerReaplicacionesFactura865 } from '../factura-reaplicaciones-865-db'
import { proyectarReaplicaciones865, type ReaplicacionPersistida865 } from '../factura-reaplicaciones-865'
import { proyectarVistaConciliada865 } from '../factura-reaplicaciones-vista-865'
const f1 = '2026-12-01T15:00:00.000Z', f2 = '2026-12-10T15:00:00.000Z'
const historial = armarHistorialPagos([
  {id:'recibo-privado-R1',metodo:'EFECTIVO',monto:23000,createdAt:new Date(f1),ocurridoAt:null,confirmacion:'CONFIRMADO'},
  {id:'recibo-privado-R2',metodo:'EFECTIVO',monto:23000,createdAt:new Date(f2),ocurridoAt:null,confirmacion:'CONFIRMADO'},
],[])
const evento: ReaplicacionPersistida865 = { id:'acto-privado',facturaOrigenId:'A',facturaDestinoId:'B',pagoR1Id:'recibo-privado-R1',pagoR2Id:'recibo-privado-R2',montoCentavos:2300000,fechaRecepcionR2:f2,metodoR2:'EFECTIVO',fechaActo:'2026-12-23T15:00:00.000Z' }
const lectura = proyectarReaplicaciones865('A',historial,[evento],2300000)
describe('#865 vista de conciliación por audiencia',()=>{
  it.each(['ADMIN','CONTADOR'] as const)('conserva el rastro para %s con correcciones consumidas bloqueadas',rol=>{
    expect(proyectarVistaConciliada865(lectura,historial,rol)).toMatchObject({ estado:'CONCILIADO',efectivo:{totalNeto:23000},interno:{recibos:[{clave:'recibo-privado-R1',corregir:null},{clave:'recibo-privado-R2',corregir:null}],movimientos:[{id:'acto-privado',sentido:'SALIDA',monto:23000}]}})
  })
  it.each(['ASISTENTE','DOCUMENTO_CLIENTE'] as const)('solo asignación efectiva para %s, sin rastro interno',rol=>{
    const r = proyectarVistaConciliada865(lectura,historial,rol)
    expect(r).toEqual({estado:'CONCILIADO',efectivo:{filas:[{fecha:f1,metodo:'EFECTIVO',monto:23000}],totalCorrecciones:0,totalNeto:23000}})
    expect(JSON.stringify(r)).not.toMatch(/privado|SALIDA|RECONOCIDO|interno|corregir|sobrePago/)
    const b = proyectarReaplicaciones865('B',armarHistorialPagos([],[]),[evento],2300000)
    expect(proyectarVistaConciliada865(b,armarHistorialPagos([],[]),rol)).toEqual({estado:'CONCILIADO',efectivo:{filas:[{fecha:f2,metodo:'EFECTIVO',monto:23000}],totalCorrecciones:0,totalNeto:23000}})
  })
  it('rechaza audiencia fuera de permiso y no publica una proyección divergente',()=>{
    expect(proyectarVistaConciliada865(lectura,historial,'REPARTIDOR' as never)).toEqual({estado:'SIN_ACCESO'})
    expect(proyectarVistaConciliada865({estado:'REVISAR',motivo:'TOTAL_NO_CUADRA'},historial,'ADMIN')).toEqual({estado:'REVISAR'})
    expect(proyectarVistaConciliada865({estado:'REVISAR',motivo:'EVIDENCIA_INCONSISTENTE'},historial,'DOCUMENTO_CLIENTE')).toEqual({estado:'REVISAR'})
  })
  it('sin eventos, no cambia ni etiqueta una factura histórica por #865',async()=>{
    const findMany=vi.fn().mockResolvedValue([])
    const r=await leerReaplicacionesFactura865({fiadoConciliacion:{findMany}} as never,'A',historial,2300000)
    expect(r).toEqual({estado:'NO_APLICA'})
    expect(proyectarVistaConciliada865(r,historial,'ASISTENTE')).toEqual({estado:'NO_APLICA'})
    expect(historial.totalNeto).toBe(46000)
  })
})
