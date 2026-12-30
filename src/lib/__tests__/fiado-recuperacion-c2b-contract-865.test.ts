import { describe,expect,it } from 'vitest'
import { proyectarDeduccionPagada865,type LiquidacionDeduccion865,type AutorizacionDeduccion865 } from '../fiado-recuperacion-c2b-contract-865'
const ahora = new Date('2026-12-30T17:00:00Z')
const liquidacion: LiquidacionDeduccion865 = {tipo:'NOMINA',pagoId:'qa-pago',trabajadorId:'qa-trabajador',estado:'PAGADA',fechaPago:ahora,brutoCentavos:10000000,otrasDeduccionesCentavos:0,descuentosDeudaOrdinariaCentavos:1000000,deducciones865Centavos:3000000,netoAntesRedondeoCentavos:6000000,recuperacionYaReconocida:false}
const autorizacion: AutorizacionDeduccion865 = {id:'qa-autorizacion',trabajadorId:liquidacion.trabajadorId,porcentaje:40,registradaAt:new Date('2026-12-29T17:00:00Z'),revocadaAt:null}
const deudas = [{cargoId:'qa-cargo',trabajadorId:liquidacion.trabajadorId,pendienteCentavos:5000000,exigibleCentavos:4000000,montoCentavos:3000000}]
const input = {liquidacion,autorizacion,deudas,ahora,jornadaAbierta:true}
describe('C2b #865 — deducción efectivamente pagada, contrato inactivo',()=>{
  it('distingue bruto, neto, descuento conjunto y saldo sin caja ficticia',()=>{
    expect(proyectarDeduccionPagada865(input)).toMatchObject({descuentoCentavos:3000000,ingresoCajaCentavos:0,topeCentavos:4000000,cargos:[{saldoAntes:5000000,saldoDespues:2000000}]})
  })
  it('no reconoce una nómina pendiente ni solo causada',()=>{
    expect(()=>proyectarDeduccionPagada865({...input,liquidacion:{...liquidacion,estado:'PENDIENTE',fechaPago:null}})).toThrow('DEDUCCION_865_PAGO_NO_ACREDITADO')
  })
  it('rechaza una fuente previamente contabilizada',()=>{
    expect(()=>proyectarDeduccionPagada865({...input,liquidacion:{...liquidacion,recuperacionYaReconocida:true}})).toThrow('DEDUCCION_865_FUENTE_REUTILIZADA')
  })
  it('cuenta deuda ordinaria y fiado en un único límite',()=>{
    expect(()=>proyectarDeduccionPagada865({...input,autorizacion:{...autorizacion,porcentaje:30}})).toThrow('DEDUCCION_865_TOPE_CONJUNTO')
  })
  it('la base disponible de nómina descuenta otros conceptos antes del tope conjunto',()=>{
    const l={...liquidacion,otrasDeduccionesCentavos:5000000,descuentosDeudaOrdinariaCentavos:1000000,deducciones865Centavos:1000000,netoAntesRedondeoCentavos:3000000}
    const ds=[{...deudas[0],montoCentavos:1000000}]
    expect(proyectarDeduccionPagada865({...input,liquidacion:l,deudas:ds})).toMatchObject({topeCentavos:2000000})
    expect(()=>proyectarDeduccionPagada865({...input,liquidacion:{...l,deducciones865Centavos:1500000,netoAntesRedondeoCentavos:2500000},deudas:[{...ds[0],montoCentavos:1500000}]})).toThrow('DEDUCCION_865_TOPE_CONJUNTO')
  })
  it.each([null,{...autorizacion,revocadaAt:ahora},{...autorizacion,trabajadorId:'otro'},{...autorizacion,porcentaje:51}])('rechaza autorización no vigente o ajena',a=>{
    expect(()=>proyectarDeduccionPagada865({...input,autorizacion:a})).toThrow('DEDUCCION_865_AUTORIZACION_INVALIDA')
  })
  it('no abre cierres anteriores',()=>{
    expect(()=>proyectarDeduccionPagada865({...input,jornadaAbierta:false})).toThrow('DEDUCCION_865_FECHA_POR_REVISAR')
  })
  it('no descuenta más que lo exigible o pendiente',()=>{
    expect(()=>proyectarDeduccionPagada865({...input,deudas:[{...deudas[0],exigibleCentavos:1000000}]})).toThrow('DEDUCCION_865_SALDO_INSUFICIENTE')
  })
  it('rechaza duplicados de un cargo',()=>{
    expect(()=>proyectarDeduccionPagada865({...input,deudas:[...deudas,...deudas]})).toThrow('DEDUCCION_865_SALDO_INSUFICIENTE')
  })
  it('no trata discrepancia entre neto y bruto como descuento acreditado',()=>{
    expect(()=>proyectarDeduccionPagada865({...input,liquidacion:{...liquidacion,netoAntesRedondeoCentavos:6000001}})).toThrow('DEDUCCION_865_LIQUIDACION_INCONSISTENTE')
  })
  it('misma liquidación conserva su identidad aunque cambie la huella; distinta fuente no colisiona',()=>{
    const original=proyectarDeduccionPagada865(input)
    const distinta=proyectarDeduccionPagada865({...input,deudas:[{...deudas[0],pendienteCentavos:6000000}]})
    expect(distinta.fuenteKey).toBe(original.fuenteKey)
    expect(distinta.fingerprint).not.toBe(original.fingerprint)
    expect(proyectarDeduccionPagada865({...input,liquidacion:{...liquidacion,tipo:'COMISION'}}).fuenteKey).not.toBe(original.fuenteKey)
  })
})
