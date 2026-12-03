// #1142 — El cierre no puede llamar «cobrado» a un pago que sigue sin verificar.
//
// Caso canónico: auditoría del 2026-12-02 en producción. El cierre mostraba
// $952.700 como «Cobrado hoy», de los cuales $164.000 eran 6 pagos Nequi
// `REPORTADO` que la misma pantalla listaba como pendientes. El efectivo
// ($788.700) sí estaba confirmado.
import { describe, expect, it } from 'vitest'
import { separarPorConfirmacion } from '@/lib/cierre-cobro-confirmado'

const pago = (metodo: string, monto: unknown, confirmacion: 'CONFIRMADO' | 'REPORTADO' | 'DISCREPANTE' | null) =>
  ({ metodo, monto, confirmacion })

describe('#1142 · lo confirmado no se mezcla con lo reportado', () => {
  it('reproduce el caso de la auditoría: $742.700 confirmado y $164.000 por verificar', () => {
    // Se usa el escenario del issue con los importes de la captura real.
    const pagos = [
      ...Array.from({ length: 34 }, () => pago('EFECTIVO', 742700 / 34, 'CONFIRMADO')),
      ...Array.from({ length: 6 }, () => pago('NEQUI', 164000 / 6, 'REPORTADO')),
    ]
    const { confirmado, porConfirmar } = separarPorConfirmacion(pagos)
    expect(confirmado).toBe(742700)
    expect(porConfirmar).toBe(164000)
    // Lo que NUNCA debe volver a mostrarse como recibido:
    expect(confirmado + porConfirmar).toBe(906700)
    expect(confirmado).not.toBe(906700)
  })

  it('un Nequi reportado no entra en el confirmado aunque su método no exija confirmación', () => {
    const { confirmado, porConfirmar } = separarPorConfirmacion([
      pago('EFECTIVO', 50000, 'CONFIRMADO'),
      pago('TRANSFERENCIA', 30000, 'REPORTADO'),
    ])
    expect(confirmado).toBe(50000)
    expect(porConfirmar).toBe(30000)
  })

  it('DISCREPANTE tampoco es dinero recibido', () => {
    const { confirmado, porConfirmar } = separarPorConfirmacion([
      pago('NEQUI', 10000, 'DISCREPANTE'),
      pago('NEQUI', 20000, 'CONFIRMADO'),
    ])
    expect(confirmado).toBe(20000)
    expect(porConfirmar).toBe(10000)
  })

  it('un pago legado sin estado no se asume confirmado: el silencio no es prueba', () => {
    const { confirmado, porConfirmar } = separarPorConfirmacion([pago('EFECTIVO', 15000, null)])
    expect(confirmado).toBe(0)
    expect(porConfirmar).toBe(15000)
  })

  it('todo confirmado deja el pendiente en cero', () => {
    const { confirmado, porConfirmar } = separarPorConfirmacion([
      pago('EFECTIVO', 12300, 'CONFIRMADO'),
      pago('NEQUI', 7700, 'CONFIRMADO'),
    ])
    expect(confirmado).toBe(20000)
    expect(porConfirmar).toBe(0)
  })

  it('no arrastra error de coma flotante: confirmado + pendiente = bruto', () => {
    const pagos = [
      pago('NEQUI', 0.1, 'REPORTADO'),
      pago('NEQUI', 0.2, 'REPORTADO'),
      pago('EFECTIVO', 0.3, 'CONFIRMADO'),
    ]
    const { confirmado, porConfirmar } = separarPorConfirmacion(pagos)
    expect(Math.round((confirmado + porConfirmar) * 100) / 100).toBe(0.6)
  })

  it('acepta Decimal de Prisma como string sin perder centavos', () => {
    const { confirmado, porConfirmar } = separarPorConfirmacion([
      pago('EFECTIVO', '1234.56', 'CONFIRMADO'),
      pago('NEQUI', '765.44', 'REPORTADO'),
    ])
    expect(confirmado).toBe(1234.56)
    expect(porConfirmar).toBe(765.44)
  })

  it('sin pagos devuelve ceros, no NaN', () => {
    expect(separarPorConfirmacion([])).toEqual({ confirmado: 0, porConfirmar: 0 })
  })

  it('un monto ilegible no contamina la suma', () => {
    const { confirmado, porConfirmar } = separarPorConfirmacion([
      pago('EFECTIVO', 5000, 'CONFIRMADO'),
      pago('NEQUI', 'no-es-un-numero', 'REPORTADO'),
    ])
    expect(confirmado).toBe(5000)
    expect(porConfirmar).toBe(0)
  })
})
