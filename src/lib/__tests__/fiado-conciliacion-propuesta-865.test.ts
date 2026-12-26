import { describe, expect, it } from 'vitest'
import { proponerConciliacion865, type EntradaPropuestaConciliacion865 } from '../fiado-conciliacion-propuesta-865'

const MONTO = 2_300_000 // $23.000
function entrada(): EntradaPropuestaConciliacion865 {
  return {
    facturaA: { facturaId: 'fa', pedidoId: 'pa', clienteId: 'cliente', negocioId: 'tienda',
      totalCentavos: MONTO, pagadoCentavos: MONTO, saldoCentavos: 0, exigibleCentavos: 0, trasladadoCentavos: 0, vigente: true },
    facturaDestino: { facturaId: 'fb', pedidoId: 'pb', clienteId: 'cliente', negocioId: 'tienda',
      totalCentavos: MONTO, pagadoCentavos: 0, saldoCentavos: MONTO, exigibleCentavos: MONTO, trasladadoCentavos: 0, vigente: true },
    reciboR1: { reciboId: 'r1', evidenciaRef: 'prueba-r1', facturaId: 'fa', receptorId: 'a', metodo: 'EFECTIVO',
      montoCentavos: MONTO, estado: 'ACREDITADO_NO_REGISTRADO_NO_ENTREGADO' },
    reciboR2: { reciboId: 'r2', pagoId: 'pago-r2', facturaAplicadaId: 'fa', pedidoAplicadoId: 'pa', receptorId: 'b', metodo: 'EFECTIVO',
      montoAplicadoCentavos: MONTO, disponibleCentavos: MONTO, confirmacionCaja: 'CONFIRMADA', evidenciaCajaRef: 'caja-r2',
      vinculoTraza: { estado: 'ACREDITADO', auditoriaId: 'traza-r2', pagoId: 'pago-r2', evidenciaRef: 'vinculo-persistido-r2' },
      intencion: { estado: 'ACREDITADA', facturaId: 'fb', evidenciaRef: 'prueba-intencion' } },
    traza: { estado: 'TRAZA_REGISTRADA', auditoriaId: 'traza-r2', registradoAt: '2026-12-02T15:00:00Z',
      origen: 'ENTREGA_RUTA', pedidoOrigen: { id: 'pb', numero: 2, negocioId: 'tienda' }, recibidoPorId: 'b',
      montoRecibidoCentavos: MONTO,
      aplicaciones: [{ pedido: { id: 'pa', numero: 1, negocioId: 'tienda' }, montoCentavos: MONTO, esOtroPedido: true }] },
  }
}
describe('#865 propuesta R1/R2 de solo cálculo', () => {
  it('facturas distintas comprobadas: A sigue pagada, B queda pagada, faltante A, cero ingreso y cero cargo', () => {
    const e = entrada()
    const antes = structuredClone(e)
    expect(proponerConciliacion865(e)).toEqual({
      estado: 'PROPUESTA_DISTINTA', parcial: false, montoCentavos: MONTO, pendienteRevisionR1Centavos: 0, pendienteRevisionR2Centavos: 0,
      facturaA: { facturaId: 'fa', saldoAntesCentavos: 0, saldoPropuestoCentavos: 0 },
      facturaDestino: { facturaId: 'fb', saldoAntesCentavos: MONTO, saldoPropuestoCentavos: 0 },
      faltantePropuesto: { trabajadorId: 'a', montoCentavos: MONTO }, creditoPropuestoCentavos: 0,
      ingresoNuevoCentavos: 0, cargoAutorizadoCentavos: 0, recuperacionCentavos: 0,
    })
    expect(e).toEqual(antes)
  })
  it('recibo duplicado de A se propone como crédito, no como pago de B', () => {
    const e = entrada()
    e.facturaDestino = { ...e.facturaA }
    e.reciboR2.intencion = { estado: 'ACREDITADA', facturaId: 'fa', evidenciaRef: 'prueba-duplicado' }
    expect(proponerConciliacion865(e)).toMatchObject({
      estado: 'PROPUESTA_DUPLICADO', creditoPropuestoCentavos: MONTO, ingresoNuevoCentavos: 0,
      facturaDestino: { facturaId: 'fa', saldoPropuestoCentavos: 0 },
      faltantePropuesto: { trabajadorId: 'a', montoCentavos: MONTO }, cargoAutorizadoCentavos: 0,
    })
  })
  it('prueba parcial limita monto, nunca salda el resto de B', () => {
    const e = entrada()
    e.reciboR1.montoCentavos = 1_000_000
    expect(proponerConciliacion865(e)).toMatchObject({
      estado: 'PROPUESTA_DISTINTA', parcial: true, montoCentavos: 1_000_000, pendienteRevisionR2Centavos: 1_300_000,
      facturaDestino: { saldoPropuestoCentavos: 1_300_000 }, creditoPropuestoCentavos: 0,
      faltantePropuesto: { trabajadorId: 'a', montoCentavos: 1_000_000 },
    })
  })
  it('el saldo exigible de B, no el pedido completo, limita una propuesta parcial', () => {
    const e = entrada()
    e.facturaDestino.exigibleCentavos = 45_000
    expect(proponerConciliacion865(e)).toMatchObject({ montoCentavos: 45_000, parcial: true,
      pendienteRevisionR1Centavos: MONTO - 45_000, pendienteRevisionR2Centavos: MONTO - 45_000,
      facturaDestino: { saldoPropuestoCentavos: MONTO - 45_000 } })
  })
  it('el monto de otro pago del batch no autoriza sustituir el recibo exacto', () => {
    const e = entrada()
    e.reciboR2.montoAplicadoCentavos = 30_000
    e.reciboR2.disponibleCentavos = 20_000
    expect(proponerConciliacion865(e)).toMatchObject({ montoCentavos: 20_000, parcial: true,
      pendienteRevisionR1Centavos: MONTO - 20_000 })
  })
  const adversos: [string, (e: EntradaPropuestaConciliacion865) => void, string][] = [
    ['mismo monto y entrega B, sin intención', e => { e.reciboR2.intencion = { estado: 'INCIERTA' } }, 'DESTINO_INCIERTO'],
    ['intención apunta a otra factura', e => { e.reciboR2.intencion = { estado: 'ACREDITADA', facturaId: 'fc', evidenciaRef: 'otra' } }, 'DESTINO_INCIERTO'],
    ['intención sin evidencia', e => { e.reciboR2.intencion = { estado: 'ACREDITADA', facturaId: 'fb', evidenciaRef: ' ' } }, 'DESTINO_INCIERTO'],
    ['recibo repetido', e => { e.reciboR1.reciboId = e.reciboR2.reciboId }, 'RECIBO_REUTILIZADO'],
    ['R1 usado', e => { e.reciboR1.estado = 'CONSUMIDO' }, 'RECIBO_REUTILIZADO'],
    ['R2 agotado', e => { e.reciboR2.disponibleCentavos = 0 }, 'RECIBO_REUTILIZADO'],
    ['R1 sin prueba', e => { e.reciboR1.estado = 'PENDIENTE' }, 'EVIDENCIA_INSUFICIENTE'],
    ['R2 no confirmado por Caja', e => { e.reciboR2.confirmacionCaja = 'PENDIENTE' }, 'EVIDENCIA_INSUFICIENTE'],
    ['crédito no es otro efectivo recibido', e => { e.reciboR2.metodo = 'BONO' }, 'EVIDENCIA_INSUFICIENTE'],
    ['R1 sin receptor acreditado', e => { e.reciboR1.receptorId = '' }, 'EVIDENCIA_INSUFICIENTE'],
    ['R2 y traza sin receptor', e => { e.reciboR2.receptorId = null; if (e.traza.estado === 'TRAZA_REGISTRADA') e.traza.recibidoPorId = null }, 'EVIDENCIA_INSUFICIENTE'],
    ['R2 sin nexo acreditado con auditoría', e => { e.reciboR2.vinculoTraza = { estado: 'NO_ACREDITADO' } }, 'TRAZA_INCONSISTENTE'],
    ['R2 ligado a otra auditoría aunque receptor y monto coincidan', e => { e.reciboR2.vinculoTraza = { estado: 'ACREDITADO', auditoriaId: 'otra', pagoId: e.reciboR2.pagoId, evidenciaRef: 'otra' } }, 'TRAZA_INCONSISTENTE'],
    ['R2 nexo corresponde a otro Pago del batch', e => { e.reciboR2.vinculoTraza = { estado: 'ACREDITADO', auditoriaId: 'traza-r2', pagoId: 'otro-pago', evidenciaRef: 'otra' } }, 'TRAZA_INCONSISTENTE'],
    ['R2 nexo sin evidencia', e => { e.reciboR2.vinculoTraza = { estado: 'ACREDITADO', auditoriaId: 'traza-r2', pagoId: 'pago-r2', evidenciaRef: ' ' } }, 'TRAZA_INCONSISTENTE'],
    ['caso distinto pero origen fue A', e => { if (e.traza.estado === 'TRAZA_REGISTRADA') { e.traza.pedidoOrigen = { id: 'pa', numero: 1, negocioId: 'tienda' }; e.traza.aplicaciones[0].esOtroPedido = false } }, 'TRAZA_INCONSISTENTE'],
    ['caso distinto pero origen fue C', e => { if (e.traza.estado === 'TRAZA_REGISTRADA') e.traza.pedidoOrigen = { id: 'pc', numero: 3, negocioId: 'tienda' } }, 'TRAZA_INCONSISTENTE'],
    ['la propia auditoría no acredita aplicación cruzada', e => { if (e.traza.estado === 'TRAZA_REGISTRADA') e.traza.aplicaciones[0].esOtroPedido = false }, 'TRAZA_INCONSISTENTE'],
    ['R2 receptor distinto de la traza', e => { e.reciboR2.receptorId = 'c' }, 'TRAZA_INCONSISTENTE'],
    ['cliente ajeno', e => { e.facturaDestino.clienteId = 'ajeno' }, 'IDENTIDAD_INCONSISTENTE'],
    ['otro negocio mismo cliente', e => { e.facturaDestino.negocioId = 'otra-tienda' }, 'IDENTIDAD_INCONSISTENTE'],
    ['factura y pedido identidad incompatible', e => { e.facturaDestino.facturaId = 'fa' }, 'IDENTIDAD_INCONSISTENTE'],
    ['recibo aplicado a otra factura', e => { e.reciboR2.facturaAplicadaId = 'otro' }, 'IDENTIDAD_INCONSISTENTE'],
    ['factura ya trasladada', e => { e.facturaA.trasladadoCentavos = 1 }, 'FACTURA_INCONSISTENTE'],
    ['factura anulada', e => { e.facturaDestino.vigente = false }, 'FACTURA_INCONSISTENTE'],
    ['total incompatible', e => { e.facturaDestino.pagadoCentavos = 1 }, 'FACTURA_INCONSISTENTE'],
    ['exigible superior al saldo', e => { e.facturaDestino.exigibleCentavos = MONTO + 1 }, 'FACTURA_INCONSISTENTE'],
    ['B sin exigible', e => { e.facturaDestino.exigibleCentavos = 0 }, 'MONTO_SIN_SOLAPE'],
    ['subcentavo', e => { e.reciboR1.montoCentavos = 0.5 }, 'TRAZA_INCONSISTENTE'],
    ['importe fuera del rango monetario', e => { e.reciboR1.montoCentavos = 10_000_000_000 }, 'TRAZA_INCONSISTENTE'],
    ['traza sin identidad', e => { if (e.traza.estado === 'TRAZA_REGISTRADA') e.traza.auditoriaId = '' }, 'TRAZA_INCONSISTENTE'],
    ['importe no finito', e => { e.reciboR2.disponibleCentavos = Infinity }, 'TRAZA_INCONSISTENTE'],
    ['disponible mayor al recibo', e => { e.reciboR2.disponibleCentavos = MONTO + 1 }, 'TRAZA_INCONSISTENTE'],
    ['importe de Pago supera la traza', e => { e.reciboR2.montoAplicadoCentavos = MONTO + 1 }, 'TRAZA_INCONSISTENTE'],
    ['A ya no tiene aplicación neta suficiente', e => { e.facturaA.pagadoCentavos = 1; e.facturaA.saldoCentavos = MONTO - 1 }, 'TRAZA_INCONSISTENTE'],
    ['traza ilegible', e => { e.traza = { estado: 'POR_CONCILIAR', auditoriaId: 'x', registradoAt: '2026-12-02', motivo: 'REGISTRO_INCONSISTENTE' } }, 'TRAZA_INCONSISTENTE'],
    ['traza sin A', e => { if (e.traza.estado === 'TRAZA_REGISTRADA') e.traza.aplicaciones = [] }, 'TRAZA_INCONSISTENTE'],
    ['dos aplicaciones de A', e => { if (e.traza.estado === 'TRAZA_REGISTRADA') e.traza.aplicaciones.push({ ...e.traza.aplicaciones[0] }) }, 'TRAZA_INCONSISTENTE'],
  ]
  it.each(adversos)('%s', (_nombre, mutar, motivo) => {
    const e = entrada()
    mutar(e)
    expect(proponerConciliacion865(e)).toEqual({ estado: 'REQUIERE_REVISION', motivo })
  })
  it('invariantes para todos los solapes de montos pequeños', () => {
    for (let r1 = 1; r1 <= 12; r1++) for (let r2 = 1; r2 <= 12; r2++) for (let exigible = 1; exigible <= 12; exigible++) {
      const e = entrada()
      e.reciboR1.montoCentavos = r1
      e.reciboR2.disponibleCentavos = r2
      e.facturaDestino.exigibleCentavos = exigible
      const p = proponerConciliacion865(e)
      expect(p.estado).toBe('PROPUESTA_DISTINTA')
      if (p.estado === 'REQUIERE_REVISION') throw new Error('Modelo inesperado')
      expect(p.montoCentavos).toBe(Math.min(r1, r2, exigible))
      expect(p.montoCentavos + p.pendienteRevisionR1Centavos).toBe(r1)
      expect(p.montoCentavos + p.pendienteRevisionR2Centavos).toBe(r2)
      expect(p.facturaDestino.saldoAntesCentavos - p.facturaDestino.saldoPropuestoCentavos).toBe(p.faltantePropuesto.montoCentavos)
      expect(p.ingresoNuevoCentavos + p.cargoAutorizadoCentavos + p.recuperacionCentavos).toBe(0)
    }
  })
})
