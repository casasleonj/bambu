import { describe,expect,it } from 'vitest'
import { proyectarReversionRecuperacion865,proyectarNetoRecuperaciones865,type ReversionRecuperacion865 } from '../fiado-reversion-recuperacion-contract-865'
const ahora=new Date('2026-12-30T18:00:00Z')
const base:ReversionRecuperacion865={originalTipo:'DEDUCCION_PAGADA',originalId:'qa-retencion',cargoId:'qa-cargo',principalCentavos:2300000,
 recuperadoNetoCentavos:1000000,pendienteCentavos:1300000,originalCentavos:1000000,reversionPreviaCentavos:0,montoCentavos:400000,
 actorId:'qa-admin',autorizadoPorId:'qa-autorizante',autorizacionAcreditada:true,motivo:'QA comprobante de restitución externa',
 evidenciaOriginalSha256:'a'.repeat(64),evidenciaCorreccionSha256:'b'.repeat(64),fuenteCorreccionId:'QA865:reverso',
 fuenteCorreccionAcreditada:true,fuenteCorreccionYaAplicada:false,tipoCorreccion:'RESTITUCION_EFECTIVA',
 efectoContableAcreditado:true,ocurridoAt:ahora,confirmadoAt:ahora,jornadaAbierta:true}
describe('Reversión de una recuperación #865, no de un traslado consumado',()=>{
 it('resta solo la recuperación y conserva principal, cliente y Caja',()=>{
  expect(proyectarReversionRecuperacion865(base)).toMatchObject({saldoAntes:1300000,saldoDespues:1700000,recuperacionNeta:600000,ingresoCajaCentavos:0,egresoCajaCentavos:0,carteraClienteCentavos:0})
 })
 it('puede rectificar sin movimiento solo con evidencia del efecto contable correcto',()=>{
  expect(proyectarReversionRecuperacion865({...base,originalTipo:'ABONO_CONFIRMADO',tipoCorreccion:'RECTIFICACION_SIN_MOVIMIENTO'}).saldoDespues).toBe(1700000)
  expect(()=>proyectarReversionRecuperacion865({...base,tipoCorreccion:'RECTIFICACION_SIN_MOVIMIENTO',efectoContableAcreditado:false})).toThrow('REVERSION_865_EVIDENCIA_POR_REVISAR')
 })
 it.each([{fuenteCorreccionAcreditada:false},{autorizacionAcreditada:false},{efectoContableAcreditado:false},{fuenteCorreccionYaAplicada:true},{evidenciaCorreccionSha256:'a'.repeat(64)}])('solicitud sin evidencia independiente no cambia saldo',delta=>{
  expect(()=>proyectarReversionRecuperacion865({...base,...delta})).toThrow('REVERSION_865_EVIDENCIA_POR_REVISAR')
 })
 it('impide exceder la recuperación neta o revertir el original dos veces',()=>{
  expect(()=>proyectarReversionRecuperacion865({...base,reversionPreviaCentavos:700000})).toThrow('REVERSION_865_MONTO_INSUFICIENTE')
  expect(()=>proyectarReversionRecuperacion865({...base,recuperadoNetoCentavos:300000,pendienteCentavos:2000000})).toThrow('REVERSION_865_MONTO_INSUFICIENTE')
 })
 it('deja cierres anteriores y hechos futuros en revisión',()=>{
  expect(()=>proyectarReversionRecuperacion865({...base,jornadaAbierta:false})).toThrow('REVERSION_865_FECHA_POR_REVISAR')
  expect(()=>proyectarReversionRecuperacion865({...base,ocurridoAt:new Date('2026-12-29T18:00:00Z')})).toThrow('REVERSION_865_FECHA_POR_REVISAR')
 })
 it('independiente de receptor, método o monto: un mismo comprobante tiene una única fuente',()=>{
  const a=proyectarReversionRecuperacion865(base)
  expect(proyectarReversionRecuperacion865({...base,cargoId:'otro',originalId:'otro',montoCentavos:300000,fuenteCorreccionId:'qa865:REVERSO'}).fuenteKey).toBe(a.fuenteKey)
 })
})

describe('Neto canónico de recuperaciones y reversos acreditados',()=>{
 const abono={tipo:'ABONO_CONFIRMADO' as const,id:'abono-1',montoCentavos:1000000}
 const reverso={id:'rev-1',originalTipo:'ABONO_CONFIRMADO' as const,originalId:abono.id,montoCentavos:1000000}
 it('23.000 → 13.000 → 23.000 y después admite recuperación nueva sin duplicar',()=>{
  expect(proyectarNetoRecuperaciones865(2300000,[abono],[]).pendienteCentavos).toBe(1300000)
  expect(proyectarNetoRecuperaciones865(2300000,[abono],[reverso]).pendienteCentavos).toBe(2300000)
  expect(proyectarNetoRecuperaciones865(2300000,[abono,{...abono,id:'abono-2',montoCentavos:2300000}],[reverso])).toMatchObject({brutoCentavos:3300000,revertidoCentavos:1000000,recuperadoNetoCentavos:2300000,pendienteCentavos:0})
 })
 it('preserva abono y deducción como originales distintos y rechaza sobrepasar uno',()=>{
  const ret={tipo:'DEDUCCION_PAGADA' as const,id:abono.id,montoCentavos:500000}
  expect(proyectarNetoRecuperaciones865(2300000,[abono,ret],[{...reverso,montoCentavos:500000}]).pendienteCentavos).toBe(1300000)
  expect(()=>proyectarNetoRecuperaciones865(2300000,[abono,ret],[{...reverso,originalTipo:'DEDUCCION_PAGADA',montoCentavos:500001}])).toThrow('MONTO_INSUFICIENTE')
 })
 it('rechaza original ajeno, repetido o reverso duplicado',()=>{
  expect(()=>proyectarNetoRecuperaciones865(2300000,[abono],[{...reverso,originalId:'ajeno'}])).toThrow('INCONSISTENTE')
  expect(()=>proyectarNetoRecuperaciones865(2300000,[abono,abono],[])).toThrow('INCONSISTENTE')
  expect(()=>proyectarNetoRecuperaciones865(2300000,[abono],[{...reverso,montoCentavos:100}, {...reverso,montoCentavos:100}])).toThrow('INCONSISTENTE')
 })
 it('rechaza neto superior al principal o reversión excesiva acumulada',()=>{
  expect(()=>proyectarNetoRecuperaciones865(999999,[abono],[])).toThrow('INCONSISTENTE')
  expect(()=>proyectarNetoRecuperaciones865(2300000,[abono],[{...reverso,montoCentavos:500001},{...reverso,id:'rev-2',montoCentavos:500000}])).toThrow('MONTO_INSUFICIENTE')
 })
})
