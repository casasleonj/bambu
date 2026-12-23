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

import { cargarTiersYProductos } from '@/lib/pricing'
import { precioUnitarioMasAlto } from '@/modules/pedidos/domain/services/pricing-algorithm.service'
import { importeLinea } from '@/shared/domain/unit-price'
import { PRODUCT_LABELS } from '@/shared/domain/value-objects'
import type { PrismaClient } from '@prisma/client'
import type { ProductCode } from '../../domain/value-objects/Carga'
import { validarContextoResponsibilityCase } from './responsibility.service'

type TxOrPrisma = {
  $queryRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<unknown[]>
  [model: string]: unknown
}

/** Pesos con punto de miles, sin depender de los datos de idioma del runtime: 3200 → «3.200». */
function miles(n: number): string {
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}

export class CrearDescuentoDiscrepanciaService {
  /**
   * Detecta una discrepancia de inventario y crea un ResponsibilityCase
   * pendiente de resolución. Retorna { id, monto } del caso creado (id = caseId),
   * o undefined si no había discrepancias.
   *
   * #444 (decisión del dueño, 21 dic): un SOBRANTE (sale más de lo cargado) no frena
   * el cierre pero siempre deja el caso ABIERTO, aunque venga justificado, y guarda la
   * justificación en el caso.
   *
   * #1315 (decisión del dueño, 22 dic: «Lista de revisión»): un FALTANTE justificado tampoco
   * desaparece. Deja el caso ABIERTO con la justificación, quién la escribió y el monto
   * estimado, para revisarlo o descontarlo en Casos por revisar. Nada se descuenta solo.
   *
   * #1315 (regla del dueño, 22 dic): cada unidad faltante se cobra al precio por unidad más
   * caro del producto en la lista vigente, nunca al de volumen (antifraude). La descripción
   * guarda el cálculo con el precio del día: «3 PACA_AGUA × $3.000 = $9.000».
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
    const faltantes = discrepancias.filter((d) => d.discrepancia > 0)
    if (sobrantes.length === 0 && faltantes.length === 0) return undefined
    const tx = client as unknown as {
      responsibilityCase: { create: (args: { data: Record<string, unknown> }) => Promise<{ id: string; montoEstimado: unknown }> }
      user: { findUnique: (args: { where: { id: string }; select: { nombre: true; username: true } }) => Promise<{ nombre: string | null; username: string } | null> }
    }
    const autor = justificada && cerradoPorId
      ? await tx.user.findUnique({ where: { id: cerradoPorId }, select: { nombre: true, username: true } })
      : null

    const { tiersByCode, productosByCode } = faltantes.length
      ? await cargarTiersYProductos(faltantes.map((d) => d.producto as ProductCode), client as unknown as PrismaClient)
      : { tiersByCode: {}, productosByCode: {} }

    let montoTotal = 0
    const motivos: string[] = []
    for (const disc of faltantes) {
      const precio = precioUnitarioMasAlto(disc.producto as ProductCode, tiersByCode[disc.producto] ?? [], productosByCode[disc.producto])
      const subtotal = importeLinea(precio, disc.discrepancia)
      montoTotal += subtotal
      motivos.push(`${disc.discrepancia} ${disc.producto} × $${miles(precio)} = $${miles(subtotal)}`)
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
