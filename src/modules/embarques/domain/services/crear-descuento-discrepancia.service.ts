/**
 * CrearDescuentoDiscrepanciaService.
 *
 * FASE 6 (ADR-RESPONSABILIDAD-001, contrato §13): la detección de una
 * discrepancia de inventario es AUTOMÁTICA, pero la transferencia económica al
 * trabajador NUNCA es automática. Este servicio ya NO crea un
 * `DescuentoRepartidor` directamente; crea un `ResponsibilityCase` de tipo
 * DISCREPANCIA_INVENTARIO que queda pendiente de resolución autorizada. El
 * cargo económico (DescuentoRepartidor) solo se materializa en
 * `ResolverResponsibilityCaseUseCase` cuando la resolución es RESUELTA_CON_CARGO
 * con `autorizadoPorId` + `resueltoPorId`.
 *
 * FIX F4.10-c (histórico): extrae la lógica de cálculo del monto por
 * discrepancia (~35 líneas) del CerrarEmbarqueUseCase.
 */

import { resolverPrecio } from '@/lib/pricing'
import { PRODUCT_LABELS } from '@/shared/domain/value-objects'
import type { PrismaClient } from '@prisma/client'
import type { ProductCode } from '../../domain/value-objects/Carga'
import { validarContextoResponsibilityCase } from './responsibility.service'

type TxOrPrisma = {
  $queryRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<unknown[]>
  [model: string]: unknown
}

export class CrearDescuentoDiscrepanciaService {
  /**
   * Detecta una discrepancia de inventario y crea un ResponsibilityCase
   * pendiente de resolución. Retorna { id, monto } del caso creado (id = caseId),
   * o undefined si no había discrepancias.
   *
   * #444 (decisión del dueño, 21 dic): un SOBRANTE (sale más de lo cargado) no frena
   * el cierre pero siempre deja el caso ABIERTO, aunque venga justificado, y guarda la
   * justificación en el caso. Un faltante justificado sigue sin caso, como antes.
   */
  async execute(
    client: TxOrPrisma,
    trabajadorId: string,
    embarqueId: string,
    discrepancias: Array<{ producto: string; discrepancia: number }>,
    justificacion?: string,
    /** Quien cerró el embarque y escribió la justificación (#444). */
    cerradoPorId?: string,
  ): Promise<{ id: string; monto: number } | undefined> {
    const justificada = !!justificacion?.trim()
    const sobrantes = discrepancias.filter((d) => d.discrepancia < 0)
    if (justificada && sobrantes.length === 0) return undefined
    // Justificado: el caso es solo por el sobrante; el faltante quedó explicado.
    const faltantes = justificada ? [] : discrepancias.filter((d) => d.discrepancia > 0)
    const tx = client as unknown as {
      responsibilityCase: { create: (args: { data: Record<string, unknown> }) => Promise<{ id: string; montoEstimado: unknown }> }
      user: { findUnique: (args: { where: { id: string }; select: { nombre: true; username: true } }) => Promise<{ nombre: string | null; username: string } | null> }
    }
    const autor = justificada && cerradoPorId
      ? await tx.user.findUnique({ where: { id: cerradoPorId }, select: { nombre: true, username: true } })
      : null

    const precioMap: Record<string, number> = {}
    for (const disc of faltantes) {
      const precioResult = await resolverPrecio(disc.producto as ProductCode, 1, 'DOMICILIO', null, null, client as unknown as PrismaClient)
      precioMap[disc.producto] = precioResult.precio
    }

    let montoTotal = 0
    const motivos: string[] = []
    for (const disc of faltantes) {
      const precio = precioMap[disc.producto] ?? precioMap['PACA_AGUA'] ?? 0
      montoTotal += disc.discrepancia * precio
      motivos.push(`${disc.discrepancia} ${disc.producto}`)
    }

    // Contrato §13: exige al menos una referencia de contexto (embarqueId
    // aquí, siempre presente en este flujo).
    const errores = validarContextoResponsibilityCase({ embarqueId, trabajadorId })
    if (errores.length > 0) {
      throw new Error(errores.join('; '))
    }

    // FASE 6 (§13): detectar y crear el caso, NO el cargo económico.
    const caso = await tx.responsibilityCase.create({
      data: {
        embarqueId,
        trabajadorId,
        tipo: 'DISCREPANCIA_INVENTARIO',
        descripcion: [
          ...(faltantes.length ? [`Discrepancia conciliacion: ${motivos.join(', ')}`] : []),
          ...sobrantes.map((d) => `Sobrante sin explicar: ${-d.discrepancia} ${PRODUCT_LABELS[d.producto as ProductCode] ?? d.producto}`),
          ...(justificada ? [`Justificación: «${justificacion!.trim()}»${autor ? `, escrita por ${autor.nombre || autor.username}` : ''}`] : []),
        ].join('. '),
        montoEstimado: montoTotal,
      },
    })

    return { id: caso.id, monto: Number(caso.montoEstimado ?? montoTotal) }
  }
}
