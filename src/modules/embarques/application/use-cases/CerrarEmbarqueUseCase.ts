/**
 * CerrarEmbarqueUseCase.
 *
 * Closes an embarque: processes pedidos, creates child pedidos for partials,
 * creates ventas libres, reconciles products, calculates discrepancies,
 * creates descuentos, creates gastos, and updates facturas.
 *
 * Architecture notes (F4.10 refactor):
 * - ProcesarPedidoService handles per-pedido delivery logic.
 * - CrearVentasLibresService handles free-sale pedido creation.
 * - CierreEmbarqueService holds pure domain logic for reconciliation and cash.
 * - CrearDescuentoDiscrepanciaService creates worker discounts.
 * - CerrarEmbarqueSideEffectsService creates gastos and updates returned products.
 * - Cash-collection helpers live in cerrar-embarque-caja.helper.ts.
 *
 * This keeps the use case as an orchestrator rather than a 500-line god method.
 * It formerly was a 582-line route handler, then a 398-line use case, and is now
 * kept intentionally compact by delegating responsibilities to domain services.
 */

import { comisionDeEmbarque } from '@/lib/comision-repartidor'
import { prisma } from '@/lib/prisma'
import { logAudit } from '@/lib/audit'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import { sinConsumirSecuencias } from '@/lib/sequence'
import { leerMetodosRequierenConfirmacion } from '@/lib/pago-confirmacion'

import type { IEmbarqueRepository } from '../../domain/repositories/IEmbarqueRepository'
import type { IGastoEmbarqueRepository } from '../../domain/repositories/IGastoEmbarqueRepository'
import type { IEmbarqueProductoRepository } from '../../domain/repositories/IEmbarqueProductoRepository'
import { EmbarqueTransitionsService } from '../../domain/services/embarque-transitions.service'
import { CierreEmbarqueService } from '../../domain/services/cierre-embarque.service'
import { ProcesarPedidoService } from '../../domain/services/procesar-pedido.service'
import { CrearVentasLibresService } from '../../domain/services/crear-ventas-libres.service'
import { CrearDescuentoDiscrepanciaService } from '../../domain/services/crear-descuento-discrepancia.service'
import { CrearDeudaFaltanteCajaService } from '../../domain/services/crear-deuda-faltante-caja.service'
import { CerrarEmbarqueSideEffectsService } from '../../domain/services/cerrar-embarque-side-effects.service'
import { CierreDedupService } from '../../domain/services/cierre-dedup.service'
import { prepararAumentoCompromiso, exigirCompromisoFisico } from '../../domain/services/compromiso-fisico.service'
import { validarCoberturaPedidos } from '../../domain/services/cobertura-pedidos.service'
import { resolverCambiosDelCierre, type CambiosAgregados } from '../../domain/services/cambios-sustituciones.service'
import { validarRetornosContraCarga } from '../../domain/services/retornos-carga.service'
import { leerCorreccionesALaBaja, type CorreccionesReader } from '../../domain/services/correcciones-a-la-baja.service'
import { calcularSenales, preciosIgnoradosDelCierre, type VentaLibreResumen } from '../../domain/services/senales-cierre.service'
import { UMBRAL_MINIMO_FALTANTE_CAJA } from '@/lib/constants'
import { RegistrarMovimientosCierre } from '../../domain/services/registrar-movimientos-cierre.service'
import type { PedidoRawInput } from '../../domain/services/procesar-pedido.service'
import type { EntregaDelCierre } from '../../domain/services/procesar-pedido.service'
import { SalidasMisionService } from '../../domain/services/salidas-mision.service'
import { Carga, type ProductCode } from '../../domain/value-objects/Carga'
import { EstadoEmbarque as EstadoEmbarqueVO } from '../../domain/value-objects/EstadoEmbarque'
import type { CerrarEmbarqueInput, CierreResultadoDTO } from '../dto'
import type { ITransactionManager } from '../../infrastructure/transactions/PrismaTransactionManager'
import { coleccionarPagosDeMision, calcularCajaFinal, prepararCobroCierre } from './cerrar-embarque-caja.helper'

type TxOrPrisma = Parameters<Parameters<typeof prisma.$transaction>[0]>[0]

/**
 * A.3.4: señal interna para abortar el commit de un cierre en modo
 * `dryRun`. Se lanza DESPUÉS de calcular el resultado completo (mismos
 * side effects, misma lógica que un cierre real) pero ANTES de que
 * `execute()` retorne — Prisma hace rollback automático de la tx al
 * ver un throw dentro del callback de `$transaction`, y re-lanza el
 * mismo error sin envolverlo. `execute()` la captura y devuelve
 * `result` como si fuera un retorno normal. Ningún dato del dry-run
 * llega a persistirse.
 */
class DryRunSignal extends Error {
  constructor(public readonly result: CierreResultadoDTO) {
    super('DRY_RUN_ROLLBACK')
  }
}

export class CerrarEmbarqueUseCase {
  private readonly transitions = new EmbarqueTransitionsService()

  constructor(
    private readonly embarqueRepo: IEmbarqueRepository,
    private readonly gastoRepo: IGastoEmbarqueRepository,
    private readonly productoRepo: IEmbarqueProductoRepository,
    private readonly txManager: ITransactionManager,
    private readonly userId?: string,
    private readonly userRole?: string,
    // FIX F4.10-c: inyectar CierreEmbarqueService para delegar la
    // conciliación de productos en vez de duplicar la lógica.
    // Default: nueva instancia (backward compatible con callers existentes).
    private readonly cierreService: CierreEmbarqueService = new CierreEmbarqueService(),
    // FIX F4.10-a: inyectar ProcesarPedidoService para delegar el
    // procesamiento de pedidos individuales (entregado/parcial/no entregado)
    // en vez de tener ~119 líneas inline en este use case.
    // Default: nueva instancia (backward compatible con callers existentes).
    private readonly procesarPedidoService: ProcesarPedidoService = new ProcesarPedidoService(),
    // FIX F4.10-b: inyectar CrearVentasLibresService para delegar
    // la creación de ventas libres (~104 líneas inline).
    // Default: nueva instancia (backward compatible con callers existentes).
    private readonly crearVentasLibresService: CrearVentasLibresService = new CrearVentasLibresService(),
    // FIX F4.10-c: inyectar CrearDescuentoDiscrepanciaService para
    // delegar la creación de descuentos por discrepancia (~35 líneas).
    // Default: nueva instancia (backward compatible con callers existentes).
    private readonly crearDescuentoService: CrearDescuentoDiscrepanciaService = new CrearDescuentoDiscrepanciaService(),
    // PR3: inyectar CrearDeudaFaltanteCajaService para crear deudas
    // automáticas por faltante de caja al cerrar embarque.
    // Default: nueva instancia (backward compatible con callers existentes).
    private readonly crearDeudaFaltanteService: CrearDeudaFaltanteCajaService = new CrearDeudaFaltanteCajaService(),
    // FIX F4.10-d: inyectar CerrarEmbarqueSideEffectsService para
    // delegar los side effects finales: crearGastos y actualizarProductosRetorno.
    // Default: nueva instancia (backward compatible con callers existentes).
    private readonly sideEffectsService: CerrarEmbarqueSideEffectsService = new CerrarEmbarqueSideEffectsService(),
    // FASE FINAL (dual-write §23): escribe el ledger físico del cierre.
    private readonly registrarMovimientosService: RegistrarMovimientosCierre = new RegistrarMovimientosCierre(),
    private readonly dedupService: CierreDedupService = new CierreDedupService(), // BAMBU-LOG-006
    // PR-1C: salidas de la misión desde el ledger (modo entrega viva).
    private readonly salidasMision: SalidasMisionService = new SalidasMisionService(),
  ) {}

  async execute(input: CerrarEmbarqueInput): Promise<CierreResultadoDTO> {
    // FIX F2.2 + FASE 0 (ADR-CONCURRENCIA-001, §6 "Cierre"):
    // lock `CIERRE:{embarqueId}` (antes CIERRE global id=7). Dos cierres de
    // embarques DISTINTOS ya no se serializan. El cierre además genera pedidos
    // (ventas libres + hijos) con numeración MAX+1 no atómica, por lo que se
    // adquiere `SECUENCIA:pedido` en la MISMA tx (orden CIERRE → SECUENCIA,
    // anti-deadlock); se elimina en FASE 8 con secuencia atómica de pedido.
    try {
      // #438: el preview (dryRun) numera con valores provisionales y NO avanza las
      // secuencias de Postgres (`nextval()` no se revierte con el rollback).
      const ejecutar = <T,>(fn: () => Promise<T>) => (input.dryRun ? sinConsumirSecuencias(fn) : fn())
      return await ejecutar(() => this.txManager.executeWithLock('CIERRE', input.id, async (tx) => {
      const client = this.getTx(tx)

      await acquireAdvisoryLockTx(client, 'SECUENCIA', 'pedido')

      // 1. Verify embarque exists and can be closed
      let embarque = await this.embarqueRepo.findById(input.id, tx)
      if (!embarque) throw new Error('EMBARQUE_NOT_FOUND')

      if (this.dedupService.esReplay(embarque.estado, embarque.offlineId, input.offlineId)) {
        return this.dedupService.buildResult(client, input.id)
      }
      const transitionResult = this.transitions.cerrar(embarque.estado)
      if (!transitionResult.success) throw new Error(transitionResult.error)

      const cobroCierre = await prepararCobroCierre(client, input, embarque.trabajadorId) // #1224: CARTERA antes que PEDIDO
      // #452: ambos modos necesitan la misma foto consistente. El orden
      // CARTERA → PEDIDO(s) ordenados → CARGA coincide con entrega/asignación.
      // No adquirir PEDIDO nuevos tras CARGA: si cambió la cobertura, reintentar.
      const pedidosBloqueados = await this.salidasMision.bloquearPedidos(client, input.id, cobroCierre?.pedidosBloqueados)
      if (cobroCierre) cobroCierre.pedidosBloqueados = pedidosBloqueados
      const destinos = input.pedidos.flatMap(p => p.entregado === 'NO_ENTREGADO' && p.nuevoEmbarqueId ? [p.nuevoEmbarqueId] : [])
      if (destinos.includes(input.id))
        throw new Error('EMBARQUE_DESTINO_NO_DISPONIBLE: No se puede reasignar al embarque que estás cerrando.')
      for (const id of [...new Set([input.id, ...destinos])].sort()) await acquireAdvisoryLockTx(client, 'EMBARQUE_CARGA', id)
      const actual = await this.embarqueRepo.findById(input.id, tx)
      if (!actual) throw new Error('EMBARQUE_NOT_FOUND')
      if (actual.estado.value !== embarque.estado.value || actual.trabajadorId !== embarque.trabajadorId)
        throw new Error('EMBARQUE_CAMBIO_DURANTE_CIERRE: El embarque cambió mientras conciliabas. Actualiza la pantalla.')
      embarque = actual
      const modoVivo = await this.salidasMision.esModoVivo(client, input.id, embarque.createdAt)

      // 2. Fetch pedidos for this embarque bajo los candados.
      const pedidosRaw = await this.fetchPedidosForEmbarque(input.id, client)
      if (pedidosRaw.some(p => !pedidosBloqueados.has(p.id)))
        throw new Error('EMBARQUE_CAMBIO_DURANTE_CIERRE: Cambiaron los pedidos del embarque. Actualiza la pantalla antes de cerrar.')

      // El cliente podía cambiar mientras esperábamos PEDIDO. Validar la
      // identidad de cada cobro antes de ejecutar cualquier efecto del cierre.
      if (cobroCierre && pedidosRaw.some(p => cobroCierre.titularesPorPedido.has(p.id) &&
          cobroCierre.titularesPorPedido.get(p.id) !== p.clienteId))
        throw new Error('COBRO_CAMBIO_CONCURRENTE: Cambió el titular de un pedido. Revisa la conciliación antes de cerrar.')

      // ADR-CIERRE-002 §1-2 (#444, #448, #449): el cierre cubre EXACTAMENTE los
      // pedidos vigentes del embarque. Va ANTES de procesar nada: un rechazo no
      // deja efectos y el embarque sigue en ruta.
      validarCoberturaPedidos(
        pedidosRaw.map((p) => ({ id: p.id, numero: p.numero, estadoEntrega: p.estadoEntrega, estado: p.estado })),
        input.pedidos.map((p) => p.pedidoId),
      )
      const entregasDelCierre: EntregaDelCierre[] = []

      // #446: «cambios» = Σ sustituciones registradas. Un número tecleado que no
      // coincide se rechaza ANTES de procesar nada (no deja efectos).
      let productosRetorno = input.productosRetorno ?? []
      let cambiosAgregados: CambiosAgregados | undefined
      if (input.cambiosDesdeSustituciones) {
        const r = await resolverCambiosDelCierre(client, input.id, productosRetorno)
        productosRetorno = r.productosRetorno
        cambiosAgregados = r.cambios
      }
      // #444: lo que vuelve (devueltas + cambios + rotas) no puede superar lo cargado. Antes de procesar nada.
      validarRetornosContraCarga(embarque.productos, productosRetorno)

      // #712: pedidos corregidos a la baja desde la salida (solo aviso).
      const correccionesALaBaja = await leerCorreccionesALaBaja(client as unknown as CorreccionesReader, input.id, embarque.horaSalida ?? embarque.createdAt)
      const pedidosHijosCreados: Array<{ id: string; numero: number }> = []
      const pedidosActualizados: Array<{ id: string; estado: string }> = []
      let totalVentas = 0

      // ADR-PAGO-REPORTADO-CONFIRMADO-001 §2: UNA lectura de Config para todo el
      // cierre (no una por pedido dentro del lock). Vía tx: `unstable_cache` no
      // corre fuera de un request y rompería los tests del use case.
      const metodosConfirmacion = await leerMetodosRequierenConfirmacion(
        client as unknown as Parameters<typeof leerMetodosRequierenConfirmacion>[0],
      )

      // 3. Process each pedido (delegate to ProcesarPedidoService)
      for (const cuadre of input.pedidos) {
        const pedido = pedidosRaw.find((p) => p.id === cuadre.pedidoId)
        if (!pedido) continue

        const destinoId = cuadre.entregado === 'NO_ENTREGADO' ? cuadre.nuevoEmbarqueId : undefined
        if (destinoId && !await client.embarque.findUnique({ where: { id: destinoId }, select: { id: true } }))
          throw new Error('EMBARQUE_DESTINO_NOT_FOUND: El embarque destino no existe.')
        const destino = destinoId ? await prepararAumentoCompromiso(client, destinoId) : null
        const totalReal = await this.procesarPedidoService.execute(
          client,
          pedido as Parameters<typeof this.procesarPedidoService.execute>[1],
          cuadre,
          this.userRole,
          this.userId,
          pedidosHijosCreados,
          pedidosActualizados,
          metodosConfirmacion, entregasDelCierre, cobroCierre,
        )
        if (destinoId && destino) await exigirCompromisoFisico(client, destinoId, destino.estado, destino.antes)
        totalVentas += totalReal
      }

      const ventasLibresResumen: VentaLibreResumen[] = []
      const ventasLibresCount = await this.crearVentasLibresService.execute(
        client,
        input.ventasLibres ?? [],
        input.id,
        this.userId,
        metodosConfirmacion,
        ventasLibresResumen,
      )

      // PR-1C: en modo vivo lo entregado sale del ledger (se lee ANTES de que el
      // cierre escriba sus propios movimientos), no de `pedidosRaw.cXEnt`.
      const vivo = modoVivo
        ? await this.salidasMision.calcular(client, input.id, embarque, pedidosRaw, entregasDelCierre, input.ventasLibres ?? [])
        : null
      const entregadasLegadas = !modoVivo
        ? await this.salidasMision.entregadasLegadas(client, input.id, pedidosRaw, input.ventasLibres ?? [], entregasDelCierre) : undefined
      // 5. Reconcile products
      const { totalDiscrepancia, discrepanciasPorProducto } = await this.conciliarProductos(
        client, input.id, embarque,
        vivo?.entregadas ?? entregadasLegadas!,
        productosRetorno,
      )

      // 6. Create descuento for unexplained discrepancies
      let descuentoCreado: { id: string; monto: number } | undefined
      if (totalDiscrepancia > 0) {
        descuentoCreado = await this.crearDescuentoService.execute(
          client,
          embarque.trabajadorId,
          input.id,
          discrepanciasPorProducto, input.justificacionDiscrepancia, this.userId, // #444: el sobrante queda marcado aunque se justifique
        )
      }

      // 7. Create gastos (delegate to side effects service)
      const gastosCount = await this.sideEffectsService.crearGastos(
        tx,
        input.gastos ?? [],
        input.id,
        embarque.trabajadorId,
        this.userId,
        this.gastoRepo,
      )

      // 8. Update EmbarqueProducto records (delegate to side effects service)
      await this.sideEffectsService.actualizarProductosRetorno(
        tx,
        input.id,
        productosRetorno,
        this.productoRepo,
      )

      // FASE FINAL (dual-write §23, ADR-FISICO-001): escribir el ledger físico
      // del cierre (ENTREGA/VENTA_RUTA/RETORNO) además de la conciliación legacy.
      await this.registrarMovimientosService.execute(client, {
        embarqueId: input.id,
        pedidosRaw,
        ventasLibres: input.ventasLibres ?? [],
        productosRetorno,
        entregasCierre: vivo?.entregasCierre,
        entregasLegadas: entregadasLegadas && this.salidasMision.entregasLedgerLegado(entregadasLegadas, input.ventasLibres ?? []),
      })

      // 9. Reconcile cash before closing to detect faltante de caja.
      // ADR-PAGO-EMBARQUE-CAPTURA-001 §5: "cobrado en la misión" = efecto neto de
      // los `Pago` CAPTURADOS en este embarque (los creados arriba en los pasos
      // 3-4 + los previos de entregas parciales / ventas libres de esta misión).
      // Se excluyen los `Pago` de pedidos ANULADO/CANCELADO (dinero devuelto →
      // efecto neto $0 — regla A1). `embarqueOrigenId` YA NO participa.
      const pagosColeccionados = await coleccionarPagosDeMision(client, input.id)
      const gastosTotal = (input.gastos ?? []).reduce((sum, g) => sum + (g.monto || 0), 0)
      const caja = calcularCajaFinal(
        this.cierreService,
        embarque.baseDinero ?? 0,
        pagosColeccionados,
        gastosTotal,
        input.dineroEntregado ?? 0,
      )

      // 10. Create worker debt for unexplained cash shortfall (PR3).
      const deudaCreada = await this.crearDeudaFaltanteService.execute(
        client,
        embarque.trabajadorId,
        input.id,
        caja.sobranteFaltante,
        input.justificacionFaltante,
        this.userId,
      )

      // 11. Close embarque
      await this.embarqueRepo.update(
        input.id,
        {
          estado: new EstadoEmbarqueVO('CERRADO'),
          horaLlegada: new Date(),
          dineroEntregado: input.dineroEntregado ?? 0,
          obs: input.obs ?? embarque.obs,
          ...(input.offlineId ? { offlineId: input.offlineId } : {}),
        },
        tx,
      )

      // 12. Log audit
      await logAudit({
        entidad: 'Embarque',
        registroId: input.id,
        accion: 'UPDATE',
        datos: {
          accion: 'CERRAR',
          pedidosProcesados: pedidosActualizados.length,
          hijosCreados: pedidosHijosCreados.length,
          ventasLibres: ventasLibresCount,
          gastos: gastosCount,
          discrepancia: totalDiscrepancia,
          dineroEntregado: input.dineroEntregado ?? 0,
          deudaCreada: deudaCreada ? { id: deudaCreada.id, monto: deudaCreada.monto } : null,
        },
        usuarioId: this.userId,
      }, tx)

      const comisionDetalle = await comisionDeEmbarque(client, input.id)
      const finalResult: CierreResultadoDTO = {
        embarqueId: input.id,
        estado: 'CERRADO',
        pedidosProcesados: pedidosActualizados.length,
        pedidosHijosCreados,
        pedidosActualizados,
        ventasLibresCreadas: ventasLibresCount,
        discrepanciaTotal: totalDiscrepancia,
        // ADR-CIERRE-002 §5: señales para revisar (no bloquean).
        senales: calcularSenales({
          discrepanciasPorProducto,
          ventasLibres: ventasLibresResumen,
          sobranteFaltanteCaja: caja.sobranteFaltante,
          notaCaja: input.justificacionFaltante,
          umbralCaja: UMBRAL_MINIMO_FALTANTE_CAJA,
          cambios: cambiosAgregados,
          correccionesALaBaja, preciosIgnorados: preciosIgnoradosDelCierre(input.pedidos, pedidosRaw),
        }),
        // FASE 6 (§13): el cierre detecta y crea ResponsibilityCase pendientes de
        // resolución autorizada; ya NO crea el cargo económico automáticamente.
        responsibilityCases: [
          ...(descuentoCreado
            ? [{ id: descuentoCreado.id, tipo: 'DISCREPANCIA_INVENTARIO' as const, montoEstimado: descuentoCreado.monto }]
            : []),
          ...(deudaCreada
            ? [{ id: deudaCreada.id, tipo: 'FALTANTE_CAJA' as const, montoEstimado: deudaCreada.monto }]
            : []),
        ],
        gastosCreados: gastosCount,
        totalVentas,
        comision: comisionDetalle.total,
        comisionDetalle,
        // FIX HIGH (C-BIZ-2): Calcular caja con la función de dominio.
        // Reutilizamos el objeto `caja` calculado en el paso 9.
        caja,
      }

      // A.3.4: en dry-run, todo lo de arriba (pedidos hijos, ventas libres,
      // gastos, deuda, audit log, update del embarque) ya se ejecutó dentro
      // de esta tx para que el cálculo sea idéntico al de un cierre real —
      // pero se aborta el commit lanzando la señal en vez de retornar.
      if (input.dryRun) {
        throw new DryRunSignal(finalResult)
      }

      return finalResult
    }))
    } catch (err) {
      if (err instanceof DryRunSignal) return err.result
      throw err
    }
  }

  /**
   * Loads pedidos with related data needed for closing.
   */
  private async fetchPedidosForEmbarque(embarqueId: string, client: TxOrPrisma): Promise<PedidoRawInput[]> {
    const raw = await client.pedido.findMany({
      where: { embarqueId },
      include: { cliente: true, pagos: true, items: true, factura: true },
    })
    return raw as unknown as PedidoRawInput[]
  }



  /**
   * Adapter that builds the Carga value object and delivered-product map,
   * then delegates pure reconciliation math to CierreEmbarqueService.
   * Kept in the use case because it translates Prisma-shaped raw pedidos
   * into the domain value objects the service expects.
   */
  private async conciliarProductos(
    client: TxOrPrisma,
    embarqueId: string,
    embarque: { productos: Array<{ producto: string; cargadas: number }> },
    // Entregadas por producto: del ledger (modo vivo) o del acumulado del pedido
    // (camino anterior). La fuente la decide `SalidasMisionService`.
    entregadas: Record<ProductCode, number>,
    productosRetorno: CerrarEmbarqueInput['productosRetorno'],
  ): Promise<{ totalDiscrepancia: number; discrepanciasPorProducto: Array<{ producto: string; discrepancia: number }> }> {
    // 1. Construir Carga VO desde embarque.productos
    const cargaMap: Record<string, number> = {
      PACA_AGUA: 0, PACA_HIELO: 0, BOTELLON: 0, BOLSA_AGUA: 0, BOLSA_HIELO: 0,
    }
    for (const prod of embarque.productos) {
      if (prod.producto in cargaMap) {
        cargaMap[prod.producto] = prod.cargadas
      }
    }
    const carga = new Carga({
      PACA_AGUA: cargaMap.PACA_AGUA,
      PACA_HIELO: cargaMap.PACA_HIELO,
      BOTELLON: cargaMap.BOTELLON,
      BOLSA_AGUA: cargaMap.BOLSA_AGUA,
      BOLSA_HIELO: cargaMap.BOLSA_HIELO,
    })

    // 2. Entregas por producto (pedidos + ventas libres, según la fuente)
    const productosEntregados: Record<
      ProductCode,
      { entregadas: number; devueltas: number; cambios: number; rotas: number; promociones: number }
    > = {
      PACA_AGUA: { entregadas: entregadas.PACA_AGUA, devueltas: 0, cambios: 0, rotas: 0, promociones: 0 },
      PACA_HIELO: { entregadas: entregadas.PACA_HIELO, devueltas: 0, cambios: 0, rotas: 0, promociones: 0 },
      BOTELLON: { entregadas: entregadas.BOTELLON, devueltas: 0, cambios: 0, rotas: 0, promociones: 0 },
      BOLSA_AGUA: { entregadas: entregadas.BOLSA_AGUA, devueltas: 0, cambios: 0, rotas: 0, promociones: 0 },
      BOLSA_HIELO: { entregadas: entregadas.BOLSA_HIELO, devueltas: 0, cambios: 0, rotas: 0, promociones: 0 },
    }

    // 3. Devueltas y rotas desde productosRetorno
    for (const pr of productosRetorno ?? []) {
      if (pr.producto in productosEntregados) {
        const pe = productosEntregados[pr.producto as ProductCode]
        pe.devueltas += pr.devueltas
        pe.rotas += pr.rotas
        pe.cambios += pr.cambios
      }
    }

    // 3b. F5 (convergencia semántica física, P0 — bug de integridad):
    // PROMOCION sale físicamente del vehículo (EmbarqueMovimiento, ver
    // POST /api/promociones) pero NUNCA fue `entregadas` de un Pedido —
    // sin este término, cada promoción aparecía como faltante y podía
    // disparar un ResponsibilityCase sin causa real. Se lee directo del
    // ledger físico (única fuente de este hecho), nunca de Pedido — no
    // se mezcla con `entregadas` (cumplimiento comercial).
    const promoMovimientos = await client.embarqueMovimiento.findMany({
      where: { embarqueId, tipo: 'PROMOCION' },
      select: { producto: true, cantidad: true },
    })
    for (const mov of promoMovimientos) {
      if (mov.producto in productosEntregados) {
        productosEntregados[mov.producto as ProductCode].promociones += mov.cantidad
      }
    }

    // 4. Delegar al service (lógica de dominio pura, ya testeada)
    const conciliacion = this.cierreService.conciliarProductos(carga, productosEntregados)
    const result = this.cierreService.calcularDiscrepancia(conciliacion)

    // 5. Proyectar al shape esperado por el call site
    return {
      totalDiscrepancia: result.totalDiscrepancia,
      discrepanciasPorProducto: result.discrepanciasPorProducto.map((d) => ({
        producto: d.producto,
        discrepancia: d.discrepancia,
      })),
    }
  }



  private getTx(tx: unknown): TxOrPrisma {
    return (tx as TxOrPrisma) ?? prisma
  }
}

