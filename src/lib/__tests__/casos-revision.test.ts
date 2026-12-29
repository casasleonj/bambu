// @tests #444 (épica #447) — lista de casos por revisar del cierre.
import { describe, it, expect } from 'vitest'
import { clasificarCaso, resumenPorRepartidor, descripcionConRevision, textoCaso } from '../casos-revision'

describe('clasificarCaso', () => {
  it('#1029 HU-03-B: inventario del cierre que sobra → SOBRANTE; que falta → faltante de inventario', () => {
    expect(clasificarCaso({ tipo: 'DISCREPANCIA_INVENTARIO', descripcion: 'Inventario de agua del 2026-12-22: sobran 3.', montoEstimado: null }).etiqueta).toBe('SOBRANTE')
    expect(clasificarCaso({ tipo: 'DISCREPANCIA_INVENTARIO', descripcion: 'Inventario de agua del 2026-12-22: faltan 2.', montoEstimado: null })).toEqual({ etiqueta: 'FALTANTE_INVENTARIO', puedeDescontar: false })
  })
  it('#1029 diferencia no verificada no se atribuye como faltante ni permite descuento', () => {
    const c = { tipo:'DISCREPANCIA_INVENTARIO',descripcion:'Inventario por verificar',montoEstimado:null,diferenciaNoVerificada:true }
    expect(clasificarCaso(c)).toEqual({etiqueta:'INVENTARIO_POR_VERIFICAR',puedeDescontar:false})
    expect(clasificarCaso({...c,diferenciaNoVerificada:false})).toEqual({etiqueta:'FALTANTE_INVENTARIO',puedeDescontar:false})
    expect(resumenPorRepartidor([{trabajadorId:'s',trabajadorNombre:'Sellador',etiqueta:'INVENTARIO_POR_VERIFICAR'}])).toEqual([{trabajadorId:'s',nombre:'Sellador',total:1,sobrantes:0,faltantes:0,porVerificar:1}])
  })
  it('sobrante sin monto → SOBRANTE, no se descuenta', () => {
    expect(clasificarCaso({ tipo: 'DISCREPANCIA_INVENTARIO', descripcion: 'Sobrante sin explicar: 1 Paca Agua', montoEstimado: 0 }))
      .toEqual({ etiqueta: 'SOBRANTE', puedeDescontar: false })
  })
  it('faltante de inventario con monto → se puede descontar', () => {
    expect(clasificarCaso({ tipo: 'DISCREPANCIA_INVENTARIO', descripcion: 'Discrepancia conciliacion: 1 PACA_AGUA', montoEstimado: 2800 }))
      .toEqual({ etiqueta: 'FALTANTE_INVENTARIO', puedeDescontar: true })
  })
  it('caso mixto (faltante y sobrante) cuenta como faltante y se puede descontar', () => {
    expect(clasificarCaso({ tipo: 'DISCREPANCIA_INVENTARIO', descripcion: 'Discrepancia conciliacion: 1 PACA_AGUA. Sobrante sin explicar: 1 Paca Hielo', montoEstimado: 2800 }))
      .toEqual({ etiqueta: 'FALTANTE_INVENTARIO', puedeDescontar: true })
  })
  it('faltante de caja', () => {
    expect(clasificarCaso({ tipo: 'FALTANTE_CAJA', descripcion: 'Faltante', montoEstimado: 5000 })).toEqual({ etiqueta: 'FALTANTE_CAJA', puedeDescontar: true })
    expect(clasificarCaso({ tipo: 'FALTANTE_CAJA', descripcion: 'Faltante', montoEstimado: null }).puedeDescontar).toBe(false)
  })
})

describe('resumenPorRepartidor', () => {
  it('cuenta por repartidor, de más a menos, e ignora casos sin repartidor', () => {
    const r = resumenPorRepartidor([
      { trabajadorId: 'a', trabajadorNombre: 'Andrés', etiqueta: 'FALTANTE_INVENTARIO' },
      { trabajadorId: 'l', trabajadorNombre: 'Luis', etiqueta: 'SOBRANTE' },
      { trabajadorId: 'l', trabajadorNombre: 'Luis', etiqueta: 'SOBRANTE' },
      { trabajadorId: null, trabajadorNombre: null, etiqueta: 'FALTANTE_CAJA' },
    ])
    expect(r).toEqual([
      { trabajadorId: 'l', nombre: 'Luis', total: 2, sobrantes: 2, faltantes: 0 },
      { trabajadorId: 'a', nombre: 'Andrés', total: 1, sobrantes: 0, faltantes: 1 },
    ])
  })
})

describe('descripcionConRevision', () => {
  it('añade quién revisó y la nota', () => {
    expect(descripcionConRevision('Sobrante sin explicar: 1 Paca Agua', '  Error de conteo ', 'Ana'))
      .toBe('Sobrante sin explicar: 1 Paca Agua. Revisado por Ana: «Error de conteo»')
  })
  it('sin nota, solo quién revisó', () => {
    expect(descripcionConRevision('X', '', 'Ana')).toBe('X. Revisado por Ana')
  })
})

describe('textoCaso', () => {
  it('muestra el faltante con el nombre del producto', () => {
    expect(textoCaso('Discrepancia conciliacion: 1 PACA_AGUA, 2 PACA_HIELO')).toBe('Faltante: 1 Paca Agua, 2 Paca Hielo')
  })
  it('deja igual un texto sin códigos', () => {
    expect(textoCaso('Sobrante sin explicar: 1 Paca Agua')).toBe('Sobrante sin explicar: 1 Paca Agua')
  })
})
