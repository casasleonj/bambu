import type { EvidenciaFifo865 } from './fiado-conciliacion-historica'
import type { MetodoPago } from '@prisma/client'

/** Contrato interno de vista previa, sin persistencia ni autoridad de cobro.
 * Los hechos acreditados deben proceder del adaptador servidor, nunca del body.
 * Las cifras son centavos enteros; una propuesta NO autoriza el cargo al trabajador. */
export interface FacturaConciliacion865 {
  facturaId: string
  pedidoId: string
  clienteId: string
  negocioId: string | null
  totalCentavos: number
  pagadoCentavos: number
  saldoCentavos: number
  exigibleCentavos: number
  trasladadoCentavos: number
  vigente: boolean
}

interface ReciboHistorico865 {
  reciboId: string
  evidenciaRef: string
  facturaId: string
  receptorId: string
  metodo: MetodoPago
  montoCentavos: number
  estado: 'ACREDITADO_NO_REGISTRADO_NO_ENTREGADO' | 'PENDIENTE' | 'CONSUMIDO'
}

interface ReciboRegistrado865 {
  reciboId: string
  pagoId: string
  facturaAplicadaId: string
  pedidoAplicadoId: string
  receptorId: string | null
  metodo: MetodoPago
  montoAplicadoCentavos: number
  disponibleCentavos: number
  confirmacionCaja: 'CONFIRMADA' | 'PENDIENTE'
  evidenciaCajaRef: string
  // Solo un adaptador servidor que verificó el nexo Pago ↔ auditoría puede
  // acreditar este hecho. Un batch completo, el importe o el receptor por
  // sí solos no individualizan un Pago. Si la traza histórica no lo permite,
  // se devuelve NO_ACREDITADO (no se fabrica un identificador).
  vinculoTraza: { estado: 'ACREDITADO'; auditoriaId: string; pagoId: string; evidenciaRef: string } |
    { estado: 'NO_ACREDITADO' }
  intencion: { estado: 'ACREDITADA'; facturaId: string; evidenciaRef: string } | { estado: 'INCIERTA' }
}

export interface EntradaPropuestaConciliacion865 {
  facturaA: FacturaConciliacion865
  facturaDestino: FacturaConciliacion865
  reciboR1: ReciboHistorico865
  reciboR2: ReciboRegistrado865
  traza: EvidenciaFifo865
}

type MotivoRevision = 'EVIDENCIA_INSUFICIENTE' | 'RECIBO_REUTILIZADO' | 'FACTURA_INCONSISTENTE' |
  'DESTINO_INCIERTO' | 'IDENTIDAD_INCONSISTENTE' | 'TRAZA_INCONSISTENTE' | 'MONTO_SIN_SOLAPE'

type PropuestaConciliacion865 =
  | { estado: 'REQUIERE_REVISION'; motivo: MotivoRevision }
  | {
      estado: 'PROPUESTA_DISTINTA' | 'PROPUESTA_DUPLICADO'
      parcial: boolean
      montoCentavos: number
      pendienteRevisionR1Centavos: number
      pendienteRevisionR2Centavos: number
      facturaA: { facturaId: string; saldoAntesCentavos: number; saldoPropuestoCentavos: number }
      facturaDestino: { facturaId: string; saldoAntesCentavos: number; saldoPropuestoCentavos: number }
      faltantePropuesto: { trabajadorId: string; montoCentavos: number }
      creditoPropuestoCentavos: number
      ingresoNuevoCentavos: 0
      cargoAutorizadoCentavos: 0
      recuperacionCentavos: 0
    }

// Decimal(10,2) en Pago, Abono, Factura y Pedido: techo de 10 dígitos en centavos.
const montoValido = (m: number) => Number.isSafeInteger(m) && m >= 0 && m <= 9_999_999_999
const presente = (s: string) => typeof s === 'string' && s.trim().length > 0
const medioReal = (m: MetodoPago) => m === 'EFECTIVO' || m === 'NEQUI' || m === 'DAVIPLATA' || m === 'TRANSFERENCIA'

function facturaValida(f: FacturaConciliacion865) {
  return f.vigente === true && [f.facturaId, f.pedidoId, f.clienteId].every(presente) &&
    [f.totalCentavos, f.pagadoCentavos, f.saldoCentavos, f.exigibleCentavos, f.trasladadoCentavos].every(montoValido) &&
    f.trasladadoCentavos === 0 && f.pagadoCentavos <= f.totalCentavos &&
    f.saldoCentavos === f.totalCentavos - f.pagadoCentavos && f.exigibleCentavos <= f.saldoCentavos
}

export function proponerConciliacion865(e: EntradaPropuestaConciliacion865): PropuestaConciliacion865 {
  const { facturaA: a, facturaDestino: b, reciboR1: r1, reciboR2: r2, traza } = e
  const revisar = (motivo: MotivoRevision): PropuestaConciliacion865 => ({ estado: 'REQUIERE_REVISION', motivo })
  if (!facturaValida(a) || !facturaValida(b)) return revisar('FACTURA_INCONSISTENTE')
  if (a.clienteId !== b.clienteId || a.negocioId !== b.negocioId ||
      (a.facturaId === b.facturaId) !== (a.pedidoId === b.pedidoId)) return revisar('IDENTIDAD_INCONSISTENTE')
  const duplicado = a.facturaId === b.facturaId
  if (duplicado && (a.totalCentavos !== b.totalCentavos || a.pagadoCentavos !== b.pagadoCentavos ||
      a.saldoCentavos !== b.saldoCentavos || a.exigibleCentavos !== b.exigibleCentavos)) return revisar('FACTURA_INCONSISTENTE')
  if (r1.estado === 'CONSUMIDO' || r1.reciboId === r2.reciboId || r2.disponibleCentavos === 0)
    return revisar('RECIBO_REUTILIZADO')
  if (r1.estado !== 'ACREDITADO_NO_REGISTRADO_NO_ENTREGADO' || r2.confirmacionCaja !== 'CONFIRMADA' ||
      ![r1.reciboId, r1.evidenciaRef, r1.receptorId, r2.reciboId, r2.pagoId, r2.evidenciaCajaRef].every(presente) ||
      !medioReal(r1.metodo) || !medioReal(r2.metodo) ||
      (r2.receptorId === null || !presente(r2.receptorId))) return revisar('EVIDENCIA_INSUFICIENTE')
  if (r1.facturaId !== a.facturaId || r2.facturaAplicadaId !== a.facturaId || r2.pedidoAplicadoId !== a.pedidoId)
    return revisar('IDENTIDAD_INCONSISTENTE')
  if (r2.intencion.estado !== 'ACREDITADA' || !presente(r2.intencion.evidenciaRef) ||
      r2.intencion.facturaId !== b.facturaId) return revisar('DESTINO_INCIERTO')
  if (traza.estado !== 'TRAZA_REGISTRADA' || !presente(traza.auditoriaId) || traza.recibidoPorId !== r2.receptorId ||
      traza.pedidoOrigen.negocioId !== a.negocioId || r2.vinculoTraza?.estado !== 'ACREDITADO' ||
      r2.vinculoTraza.auditoriaId !== traza.auditoriaId || r2.vinculoTraza.pagoId !== r2.pagoId ||
      !presente(r2.vinculoTraza.evidenciaRef)) return revisar('TRAZA_INCONSISTENTE')
  const aplicacionesA = traza.aplicaciones.filter(x => x.pedido.id === a.pedidoId)
  const aplicacionA = aplicacionesA[0]
  // La primera propuesta automática de facturas distintas se limita al
  // patrón acreditado: entrega de B con un cobro aplicado por FIFO a A.
  // La intención de pagar B sigue siendo una prueba independiente, no se
  // infiere de ese origen. Otros patrones requieren revisión humana.
  if (aplicacionesA.length !== 1 || !aplicacionA || aplicacionA.pedido.negocioId !== a.negocioId ||
      aplicacionA.esOtroPedido !== (traza.pedidoOrigen.id !== a.pedidoId) ||
      (!duplicado && (traza.pedidoOrigen.id !== b.pedidoId || !aplicacionA.esOtroPedido)) ||
      ![r1.montoCentavos, r2.montoAplicadoCentavos, r2.disponibleCentavos, aplicacionA.montoCentavos,
        traza.montoRecibidoCentavos].every(montoValido) ||
      r2.montoAplicadoCentavos > aplicacionA.montoCentavos || aplicacionA.montoCentavos > traza.montoRecibidoCentavos ||
      r2.disponibleCentavos > r2.montoAplicadoCentavos || r2.disponibleCentavos > a.pagadoCentavos)
    return revisar('TRAZA_INCONSISTENTE')

  // No ampliar la atribución a dinero que no coincide con la porción
  // comprobada de ambos recibos. El resto queda pendiente de revisión.
  const monto = Math.min(r1.montoCentavos, r2.disponibleCentavos, duplicado ? r2.disponibleCentavos : b.exigibleCentavos)
  if (monto <= 0) return revisar('MONTO_SIN_SOLAPE')
  const pendienteR1 = r1.montoCentavos - monto
  const pendienteR2 = r2.disponibleCentavos - monto
  return {
    estado: duplicado ? 'PROPUESTA_DUPLICADO' : 'PROPUESTA_DISTINTA',
    parcial: pendienteR1 > 0 || pendienteR2 > 0,
    montoCentavos: monto,
    pendienteRevisionR1Centavos: pendienteR1,
    pendienteRevisionR2Centavos: pendienteR2,
    facturaA: { facturaId: a.facturaId, saldoAntesCentavos: a.saldoCentavos, saldoPropuestoCentavos: a.saldoCentavos },
    facturaDestino: { facturaId: b.facturaId, saldoAntesCentavos: b.saldoCentavos,
      saldoPropuestoCentavos: duplicado ? b.saldoCentavos : b.saldoCentavos - monto },
    faltantePropuesto: { trabajadorId: r1.receptorId, montoCentavos: monto },
    creditoPropuestoCentavos: duplicado ? monto : 0,
    ingresoNuevoCentavos: 0,
    cargoAutorizadoCentavos: 0,
    recuperacionCentavos: 0,
  }
}
