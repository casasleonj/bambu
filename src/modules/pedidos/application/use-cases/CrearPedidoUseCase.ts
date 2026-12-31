import { acquireAdvisoryLockTx } from '@/lib/locks'
import { validarBonoManualCreacion } from '@/lib/bono-saldo-favor'
import { trabajadorAptoReparto } from '@/lib/trabajador-reparto'
import { validarIdentidadNuevaDemanda, PEDIDO_ORIGEN_IDENTIDAD_INVALIDA } from '../services/nueva-demanda-identidad'
import { TelefonoClienteOcupadoError } from '@/lib/clientes-telefono'
/**
 * CrearPedidoUseCase.
 *
 * Orchestrates the creation of a Pedido including:
 * - Client resolution/creation
 * - Credit limit validation
 * - Price resolution
 * - Transactional persistence (Pedido + Items + Pagos + Factura)
 */

import { Money, UnitPrice } from '@/shared/domain'
import { getNextNumero } from '@/lib/sequence'
import { logAudit } from '@/lib/audit'
import { logger } from '@/lib/logger'
import { Pedido } from '../../domain/entities/Pedido'
import { PedidoItem } from '../../domain/entities/PedidoItem'
import { PedidoId } from '../../domain/value-objects/PedidoId'
import { CanalVO } from '../../domain/value-objects/Canal'
import { OrigenPedidoVO } from '../../domain/value-objects/OrigenPedido'
import { EstadoEntregaVO } from '../../domain/value-objects/EstadoEntrega'
import { EstadoPagoVO } from '../../domain/value-objects/EstadoPago'
import type { IPedidoRepository } from '../../domain/repositories/IPedidoRepository'
import type { IFacturaRepository } from '../../domain/repositories/IFacturaRepository'
import type { IPagoRepository } from '../../domain/repositories/IPagoRepository'
import type { IClienteRepository } from '../../domain/repositories/IClienteRepository'
import type { IPricingPort } from '../../domain/repositories/IPricingPort'
import { normalizarPagos } from '../../domain/services/pagos-calculator.service'
import { GetFiadoStatusUseCase } from './GetFiadoStatusUseCase'
import { leerMetodosRequierenConfirmacion } from '@/lib/pago-confirmacion'
import type { ITransactionManager, TransactionClient } from '../../infrastructure/transactions/PrismaTransactionManager'
import type { CrearPedidoInput, CrearPedidoResult } from '../dto'
import { PedidoDTOMapper } from '../dto/PedidoDTOMapper'
import { pickDireccionTexto } from '@/lib/geo/pedido-direccion'
import type { ResolverCoordsDeLink } from '@/lib/geo/resolver-coords-de-link'
import { resolverEntrega } from '../../domain/services/entrega-suficiencia.service'
import { EntregaInsuficienteError } from '../../domain/services/entrega-suficiencia.errors'
import { PrecioBajoMinimoError, encontrarViolacionesPrecioMinimo } from '../../domain/services/precio-minimo.service'
import { exigirPreciosResueltos } from '../../domain/services/precio-no-resuelto.service'
import { UbicacionEntregaInvalidaError, UbicacionSoloDomicilioError } from '../../domain/services/pedido-edicion.errors'
import { validarRecogidaBotellon } from '../../domain/services/recogida-botellon'
import { PRODUCTO_CON_RECOGIDA } from '../../domain/services/pricing-algorithm.service'
import {
  estadoEntregaAlCrear,
  requiereEntregaSuficiente,
  ubicacionEntregaValida,
} from '../../domain/services/entrega-politica.service'
import { ensureConsumidorFinalCanonical, isConsumidorFinalCanonical } from '@/lib/cliente-canonical'
import { getFacturaEmpresaSnapshot } from '@/lib/factura-empresa'
import { registrarReceivableEntry } from '@/lib/receivable-entry'
import { nominaQueCubre } from '@/lib/nomina-cobertura'
import { diaBogota } from '@/lib/gestion-admin-fecha'
import { todayStringBogota } from '@/lib/dates'
import { EntregaOficinaError } from '../../domain/services/entrega-oficina.errors'
import { resolverRegaloPedido } from '../services/regalo-pedido.service'
import { cerrarCobroCreacionFifo, repartirCobroCreacionFifo, type RepartoCreacionFifo } from '@/lib/cobro-creacion-fifo'
import type { CobroFiadosAnterioresDTO } from '../dto'
import { fijarUsuarioDeCambio } from '@/lib/usuario-transaccion'
import { ORIGEN_EXCEDENTE_PAGO_PEDIDO } from '@/lib/saldo-favor-origen'
import { acreditarSobranteSaldoFavor, type FondoCobro } from '@/lib/cobro-fifo-aplicar'
import type { MetodoPago as PrismaMetodoPago } from '@prisma/client'

export class CrearPedidoUseCase {
  constructor(
    private pedidoRepo: IPedidoRepository,
    private facturaRepo: IFacturaRepository,
    private pagoRepo: IPagoRepository,
    private clienteRepo: IClienteRepository,
    private pricingPort: IPricingPort,
    private txManager: ITransactionManager,
    /** `linkUbicacion → coords` server-only. Se llama FUERA del lock/tx (I/O
     *  con redirects); el resultado se pasa a `resolverEntrega` adentro. */
    private resolverCoordsDeLink: ResolverCoordsDeLink,
    /** F1: Autoridad de Crédito — misma instancia que usa PreviewPedidoUseCase. */
    private getFiadoStatusUseCase: GetFiadoStatusUseCase,
  ) {}

  async execute(input: CrearPedidoInput): Promise<CrearPedidoResult> {
    // Validar antes de cualquier escritura. El route no acepta evidencia del cliente.
    const regalos = new Map(input.items.map(i => [i.producto,
      resolverRegaloPedido(i, { id: input.createdById, rol: input.createdByRole }),
    ]))
    // Snapshot de empresa fuera del lock: lectura simple de Config,
    // no genera contención y no cambia durante la tx.
    const empresaSnapshot = await getFacturaEmpresaSnapshot()

    // F-ENTREGA (docs/pedidos/entrega-suficiencia-plan.md §16): la resolución
    // `linkUbicacion → coords` (I/O, sigue redirects) ocurre ACÁ, fuera del
    // lock/tx — mismo patrón que PreviewPedidoUseCase. El commit vuelve a
    // validar con `resolverEntrega` adentro (autoridad única); el preview es
    // orientativo.
    const coordsDeLink = await this.resolverCoordsDeLinkParaEntrega(input)

    // FASE 0 (ADR-CONCURRENCIA-001): lock `SECUENCIA:pedido` — la creación
    // de pedido usa getNextNumero(model:'pedido') con fallback MAX+1 (no
    // secuencia atómica), por lo que el número de pedido exige serialización
    // global de todas las creaciones de pedido (incluye hijos de entrega y
    // ventas libres). En FASE 8, cuando Pedido.numero migre a secuencia
    // atómica, este lock se refina a `CARTERA:{clienteId}` (saldoFavor/límite
    // de fiados) según §6.
    return this.txManager.executeWithLock('SECUENCIA', 'pedido', async (tx) => {
      // FIX F-N10: dedup por offlineId DENTRO del lock.
      // Antes: la route hacía findUnique FUERA del lock (línea 151-153
      // de pedidos/route.ts antes del fix). Dos requests idénticos
      // (mismo offlineId) llegaban casi simultáneos, ambos pasaban
      // el check (findUnique retorna null porque el primero no ha
      // commiteado), ambos entraban al use case, el segundo chocaba
      // con la unique constraint de Pedido.offlineId → P2002 → 500.
      // Ahora: el check corre dentro del lock. El segundo request
      // ve el pedido ya creado y retorna deduped: true.
      if (input.offlineId) {
        const existente = await this.pedidoRepo.findByOfflineId(input.offlineId, tx)
        if (existente) {
          return {
            pedido: PedidoDTOMapper.toResumen(existente),
            clienteId: existente.clienteId,
            deduped: true,
          }
        }
      }

      validarBonoManualCreacion(input.pagos)

      // G11 (decisión PO 2026-09-06, "B. Nueva demanda"): si viene
      // `pedidoOrigenId`, debe referenciar un Pedido real — falla con un
      // mensaje claro en vez de dejar que la FK de Postgres tire un error
      // genérico más adelante.
      if (input.pedidoOrigenId) {
        const origenPedido = await this.pedidoRepo.findById(PedidoId.from(input.pedidoOrigenId), tx)
        if (!origenPedido) {
          throw new Error('PEDIDO_ORIGEN_NOT_FOUND')
        }
        validarIdentidadNuevaDemanda(origenPedido, input)
        if (input.negocioId && !await this.clienteRepo.findNegocioById(input.negocioId, tx)) {
          throw new Error(PEDIDO_ORIGEN_IDENTIDAD_INVALIDA)
        }
      }

      // 1. Resolve/create cliente
      let clienteId = input.clienteId

      if (input.clienteNuevo) {
        const existente = await this.clienteRepo.findByTelefono(input.clienteNuevo.telefono, tx)
        if (existente) throw new TelefonoClienteOcupadoError()
        {
          const nuevo = await this.clienteRepo.create({
            nombre: input.clienteNuevo.nombre,
            apellido: input.clienteNuevo.apellido,
            telefono: input.clienteNuevo.telefono,
            direccion: input.clienteNuevo.direccion,
            barrio: input.clienteNuevo.barrio,
            fuente: input.clienteNuevo.fuente,
            creadoPorRol: input.createdByRole || 'ASISTENTE',
          }, tx)
          clienteId = nuevo.id
        }
      }

      // 2. Validate cliente exists
      // FIX consumidor-final-duplicado: el cliente canónico usa el id literal
      // CANONICAL_CONSUMIDOR_FINAL_ID. Si no existe (entorno sin seed/migración),
      // lo aseguramos atómicamente con el helper para evitar generar un CUID
      // nuevo y duplicar el registro en futuras ventas anónimas.
      if (isConsumidorFinalCanonical(clienteId)) {
        await ensureConsumidorFinalCanonical(tx)
      }

      const cliente = await this.clienteRepo.findById(clienteId, tx)
      if (!cliente) {
        throw new Error('CLIENTE_NOT_FOUND')
      }

      // 3. Update cliente address if needed
      // NUNCA aplicar si el destino del pedido es un negocio/sucursal: en ese
      // caso actualizarCliente traería la dirección del negocio, no una
      // edición real de la dirección propia del cliente (ver bug silencioso
      // donde la dirección del cliente quedaba pisada por la del negocio).
      if (input.actualizarCliente && !input.negocioId && !isConsumidorFinalCanonical(clienteId) && cliente) {
        // CARTERA antes de escribir la fila Cliente, mismo orden que los cobros.
        await acquireAdvisoryLockTx(tx, 'CARTERA', clienteId)
        await this.clienteRepo.updateDireccion(
          clienteId,
          input.actualizarCliente.direccion || '',
          input.actualizarCliente.barrio,
          tx,
          { usuarioId: input.createdById },
        )
        // Reflejar el update en el objeto en memoria: el snapshot de abajo
        // compara contra la dirección resuelta, y si no se actualiza acá
        // seguiría viendo el valor viejo de `cliente` y guardaría un
        // snapshot redundante (dirección puntual == dirección ya persistida).
        cliente.direccion = input.actualizarCliente.direccion || ''
        cliente.barrio = input.actualizarCliente.barrio
      }

      // 3b. Snapshot de dirección puntual del pedido (Pedido.direccionEntrega/
      // barrioEntrega). Nunca toca Cliente/Negocio — es un dato propio del
      // pedido. Se persiste SOLO si el texto tipeado difiere de la dirección
      // resuelta en vivo (negocio gana, fallback cliente vía
      // pickDireccionTexto), para no duplicar en cada pedido un dato que ya
      // coincide con lo guardado. Aplica independientemente del checkbox
      // "solo para este pedido" — ese checkbox solo decide si además se
      // actualiza Cliente.direccion.
      let direccionEntregaSnapshot: string | undefined
      let barrioEntregaSnapshot: string | undefined
      if (input.direccionEntrega || input.barrioEntrega) {
        const negocioParaDireccion = input.negocioId
          ? await this.clienteRepo.findNegocioById(input.negocioId, tx)
          : null
        const resuelta = pickDireccionTexto({
          cliente: { direccion: cliente.direccion, barrio: cliente.barrio },
          negocio: negocioParaDireccion,
        })
        if (
          (input.direccionEntrega || '') !== resuelta.direccion ||
          (input.barrioEntrega || '') !== resuelta.barrio
        ) {
          direccionEntregaSnapshot = input.direccionEntrega
          barrioEntregaSnapshot = input.barrioEntrega
        }
      }

      // 3c. Suficiencia de la información de entrega — MISMA autoridad que el
      // preview (docs/pedidos/entrega-suficiencia-plan.md §16). El commit
      // re-resuelve y valida; no confía en un preview que puede estar obsoleto.
      // `coordsDeLink` viene de `resolverCoordsDeLink` ejecutado FUERA del lock
      // (arriba) — así un cliente con solo `linkUbicacion` resoluble llega a la
      // misma suficiencia que en el preview.
      //
      // D3 (fase 2): el carácter anónimo del cliente NO es una excepción. Lo que
      // decide si se exige es que la operación deje mercancía PENDIENTE — la
      // misma función (`requiereEntregaSuficiente`) que usa el preview.
      const origenCreacion = input.origen || 'PEDIDO'
      const estadoEntregaCreacion = estadoEntregaAlCrear({ origen: origenCreacion, canal: input.canal, entregado: input.entregado })
      // Ubicación propia del destino: juntas y utilizables, y solo DOMICILIO. Un
      // par a medias/inválido o sobre un PUNTO se rechaza (no se ignora en
      // silencio) — misma regla que el preview y ActualizarPedidoUseCase.
      const trajoUbicacion = input.entregaLat != null || input.entregaLng != null
      const ubicacionPropia = trajoUbicacion
        ? ubicacionEntregaValida(input.entregaLat, input.entregaLng)
        : null
      if (trajoUbicacion) {
        if (!ubicacionPropia) throw new UbicacionEntregaInvalidaError()
        if (input.canal !== 'DOMICILIO') throw new UbicacionSoloDomicilioError()
      }
      // #542: la venta en ruta (`vendidoPorId`) ya se entregó en la calle: la dirección es opcional.
      // `validarVentaEnRuta` (más abajo) sigue exigiendo ADMIN, interruptor, venta rápida a domicilio, etc.
      if (!input.vendidoPorId && requiereEntregaSuficiente({ canal: input.canal, estadoEntrega: estadoEntregaCreacion, origen: origenCreacion })) {
        const negocioEntrega = input.negocioId
          ? await this.clienteRepo.findNegocioById(input.negocioId, tx)
          : null
        const entrega = resolverEntrega({
          canal: 'DOMICILIO',
          overrideDireccion: input.direccionEntrega,
          overrideBarrio: input.barrioEntrega,
          cliente: {
            direccion: cliente.direccion, barrio: cliente.barrio, referencia: cliente.referencia,
            linkUbicacion: cliente.linkUbicacion, lat: cliente.lat, lng: cliente.lng, geocodeOrigen: cliente.geocodeOrigen,
          },
          negocio: negocioEntrega
            ? { direccion: negocioEntrega.direccion, barrio: negocioEntrega.barrio, referencia: negocioEntrega.referencia, linkUbicacion: negocioEntrega.linkUbicacion, lat: negocioEntrega.lat, lng: negocioEntrega.lng }
            : null,
          coordsDeLink,
          pedidoCoords: ubicacionPropia,
        })
        if (entrega.estado === 'INSUFICIENTE') {
          throw new EntregaInsuficienteError()
        }
      }

      // 4. Resolve prices
      const activeCodes = input.items.filter(i => i.cantidad > 0).map(i => i.producto)
      const pricingData = await this.pricingPort.loadPricingContext(clienteId, input.negocioId, activeCodes, tx)
      // #353: la recogida del botellón solo aplica a domicilio con botellón y precio configurado.
      validarRecogidaBotellon({
        recogerBotellon: input.recogerBotellon,
        canal: input.canal,
        items: input.items,
        precioRecogida: pricingData.productosByCode[PRODUCTO_CON_RECOGIDA]?.precioRecogidaDomicilio,
      })
      const preciosResueltos = await this.pricingPort.resolverPrecios(
        input.items.filter(i => i.cantidad > 0).map(i => ({
          codigo: i.producto,
          cantidad: i.cantidad,
          precioManual: i.precioManual,
        })),
        input.canal,
        pricingData,
        { recogerBotellon: input.recogerBotellon === true },
      )

      // #1245: una unidad cobrada nunca se guarda a $0 porque su producto no tiene precio.
      // Va después del dedup por offlineId: un reenvío de algo ya guardado no se rechaza.
      exigirPreciosResueltos(preciosResueltos.map(pr => ({ codigo: pr.producto, cantidad: pr.cantidad, precio: pr.precio })))

      // D5 (#1060): el servidor permite la excepción manual solo al administrador autorizado.
      const violaciones = encontrarViolacionesPrecioMinimo(
        preciosResueltos.map(pr => ({ codigo: pr.producto, cantidad: pr.cantidad, precio: pr.precio, origen: pr.origen })),
        input.canal,
        pricingData.tiersByCode,
        input.createdByRole === 'ADMIN' && input.puedeAutorizarPrecioBajoMinimo === true,
      )
      if (violaciones.length > 0) {
        throw new PrecioBajoMinimoError(violaciones)
      }

      // 5. Build domain entities
      const canal = CanalVO.create(input.canal)
      // G6/ventaRapida→origen (decisión PO 2026-09-06): `origen` es explícito
      // desde el caller, nunca inferido de otro campo. `ventaRapida: boolean`
      // salió del contrato — el frontend manda `origen` directamente.
      const origen = OrigenPedidoVO.create(origenCreacion)
      // ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001: la venta rápida deja de forzar
      // ENTREGADO. `entregado === false` → entrega posterior (queda PENDIENTE +
      // ANTICIPADO si va prepago). Solo aplica a venta rápida; el resto de
      // orígenes ya nacen PENDIENTE.
      //
      // Nota de canal: una venta rápida `PUNTO` + entrega posterior es un
      // "para recoger" — queda PENDIENTE pero el planificador solo toma
      // `canal = DOMICILIO`, así que se cierra marcándola entregada a mano
      // cuando el cliente pasa. Para que entre a ruta, el cliente de la API
      // debe mandar `canal = DOMICILIO` (compra en punto con envío).
      // (La decisión vive en `estadoEntregaAlCrear`, compartida con el preview.)
      const estadoEntrega = EstadoEntregaVO.create(estadoEntregaCreacion)
      const total = preciosResueltos.reduce((sum, pr) => sum + Math.round(pr.subtotal * 100), 0) / 100
      // #925: la comparación ocurre DENTRO del lock/tx, ANTES de consumir
      // saldo a favor, registrar pagos, factura, inventario o comisiones.
      // El offlineId conserva su dedup anterior: los reintentos ya creados
      // retornan antes de este punto sin generar efectos duplicados.
      if (input.precioEsperado !== undefined &&
          Math.round(input.precioEsperado * 100) !== Math.round(total * 100)) {
        throw new Error('PRECIO_CAMBIO_CONFIRMACION')
      }
      if (input.preciosEsperados) {
        const cotizadas = new Map(input.preciosEsperados.map((i) => [i.producto, i]))
        // Aunque los cambios de precio de dos SKUs se compensen y el TOTAL
        // coincida, no persistir precios/orígenes diferentes a los mostrados.
        if (cotizadas.size !== input.preciosEsperados.length ||
            cotizadas.size !== preciosResueltos.length ||
            preciosResueltos.some((resuelto) => {
              const cotizado = cotizadas.get(resuelto.producto)
              return !cotizado || cotizado.origen !== resuelto.origen ||
                Math.round(cotizado.precio * 1_000_000) !== Math.round(resuelto.precio * 1_000_000)
            })) {
          throw new Error('PRECIO_CAMBIO_CONFIRMACION')
        }
      }

      // P0 (docs/pedidos/HUB_REVISION_INTEGRAL_v1.0.md §11): CONSUMIDOR_FINAL
      // es ausencia de cliente real — no tiene a quién devolverle ni de quién
      // cobrarle un saldo a favor. Antes, el excedente de una venta anónima
      // (el cambio del billete) se acreditaba al canónico y la venta siguiente
      // lo consumía como crédito: su `Pago` quedaba por `total − cambio`
      // aunque se cobró completo. Para el canónico ni se aplica ni se acredita
      // saldo a favor; el excedente es cambio entregado y no se persiste.
      const esConsumidorFinal = isConsumidorFinalCanonical(clienteId)

      // FIX Fase 2 §3.4: aplicar saldo a favor disponible del cliente
      // antes de calcular lo que falta pagar. Si saldoFavor cubre
      // parcialmente el pedido, se acredita esa parte.
      const saldoFavorDisponible = esConsumidorFinal ? 0 : await this.clienteRepo.getSaldoFavor(clienteId, tx)
      // La primera lectura puede quedar obsoleta (#561). Tomar CARTERA antes
      // del débito y de cualquier posterior bloqueo PEDIDO, y aplicarSaldoFavor
      // relee y descuenta únicamente el saldo real que quede disponible.
      if (!esConsumidorFinal) await acquireAdvisoryLockTx(tx, 'CARTERA', clienteId)
      const creditoSolicitado = Math.min(saldoFavorDisponible, total)
      // El saldo puede cambiar por una devolución entre lectura y débito.
      // Solo el débito efectivo cuenta como crédito de este pedido.
      const montoCredito = creditoSolicitado > 0
        ? await this.clienteRepo.aplicarSaldoFavor(clienteId, creditoSolicitado, tx)
        : 0
      const totalDespuesCredito = total - montoCredito

      // FIX Fase 2 §3.4: el normalizarPagos ahora devuelve { pagosAplicados, excedente }
      // #1243: el reparto por antigüedad (más abajo) puede reemplazar estos cuatro valores.
      let { pagosAplicados: pagosNormalizados, excedente, excedentePorMetodo } = normalizarPagos(input.pagos || [], totalDespuesCredito)
      let totalPagado = pagosNormalizados.reduce((sum, p) => sum + p.monto, 0) + montoCredito
      // G5.1: un pedido pagado completo pero aún no entregado → ANTICIPADO.
      // Cubre venta rápida con entrega posterior (estadoEntrega = PENDIENTE).
      let estadoPago = EstadoPagoVO.proyectar(total, totalPagado, estadoEntrega.get())

      // P0 (HUB_REVISION_INTEGRAL §1/§5): una operación que deja saldo
      // pendiente necesita un deudor identificado. El legacy lo impedía solo
      // en la UI (`requiereCliente`); el Hub no lo replicó y nada lo sostenía
      // en el servidor (ALS A6: UI guidance ≠ security). `CONSUMIDOR_FINAL`
      // queda fuera del límite de fiados (F1) — esto no lo cambia: no es un
      // límite, es que la deuda no puede quedar a cargo de nadie.
      if (esConsumidorFinal && totalPagado < total) {
        throw new Error('DEUDOR_REQUERIDO')
      }

      // TEMPORAL-SIN-EMBARQUE(#535): venta en ruta. Todas las reglas se validan ANTES de
      // persistir; si alguna falla, el rollback no deja nada.
      const vendidoPorId = input.vendidoPorId
      if (vendidoPorId) {
        await this.validarVentaEnRuta(tx, {
          vendidoPorId,
          origen: origenCreacion,
          canal: input.canal,
          estadoEntrega: estadoEntregaCreacion,
          saldo: total - totalPagado,
          esConsumidorFinal,
          promesaPagoFecha: input.promesaPagoFecha,
        })
      }

      // 6. F1 (Autoridad de Crédito, docs/AGUA_BAMBU_F1_DISENO_TECNICO_AUTORIDAD_CREDITO_v1.0.md):
      // consulta de pendientes + decisión consolidadas en GetFiadoStatusUseCase
      // — MISMA autoridad que usan PreviewPedidoUseCase y venta-libre. El
      // guard "solo bloquea si el pedido va a quedar con saldo pendiente"
      // vive ahora DENTRO de la autoridad, no acá. Se evalúa en este punto
      // (no antes) porque recién acá se conoce `totalPagado`.
      const fiadoStatus = await this.getFiadoStatusUseCase.execute({
        clienteId,
        operacion: { total, totalPagado },
        excepcionId: input.excepcionId,
        tx,
      })
      if (fiadoStatus.errorDeuda) {
        throw new Error(`CLIENTE_DEBE: ${fiadoStatus.errorDeuda}`)
      }

      // #1243 (decisión PO 14-dic-2026): con fiados anteriores, el dinero recibido paga primero el más antiguo
      // (mismo reparto que #1203/#1224) y al pedido nuevo solo le llega lo que queda, hasta su saldo. Las reglas de
      // arriba (F1, venta en ruta, deudor requerido) ya se evaluaron con lo recibido frente al total del pedido nuevo:
      // la deuda total del cliente no crece por pagar antes lo más viejo. Sin fiados, `null`: camino de siempre.
      let cobroCreacion: RepartoCreacionFifo | null = null
      if (!esConsumidorFinal) {
        cobroCreacion = await repartirCobroCreacionFifo(tx, {
          clienteId,
          pagos: input.pagos || [],
          cupoPedidoCentavos: Math.round(totalDespuesCredito * 100),
          offlineId: input.offlineId ?? null,
          usuarioId: input.createdById,
          // #1039: solo fiados del mismo negocio que el pedido nuevo (o sin negocio).
          negocioId: input.negocioId ?? null,
        })
      }
      if (cobroCreacion) {
        pagosNormalizados = cobroCreacion.pagosPedido
        excedente = 0 // el sobrante lo acredita `cerrarCobroCreacionFifo`, con su ingreso y auditoría
        excedentePorMetodo = {}
        totalPagado = (cobroCreacion.alPedidoCentavos + Math.round(montoCredito * 100)) / 100
        estadoPago = EstadoPagoVO.proyectar(total, totalPagado, estadoEntrega.get())
      }

      // FIX Fase 2 §3.4: si hay excedente sobre el saldo restante, se acredita al cliente
      // (CONSUMIDOR_FINAL: el excedente es cambio entregado — ver arriba.)
      // #561: es dinero nuevo en la caja, en el medio que lo sobrepasó. Se registra UNA vez por medio
      // en IngresoSaldoFavor con origen propio (no `PAGAR_FIADO`) usando el MISMO mecanismo que el
      // sobrante de «Cobrar fiado» (#524): `acreditarSobranteSaldoFavor` acredita saldo + ingreso.
      if (excedente > 0 && !esConsumidorFinal) {
        const fondos: FondoCobro[] = Object.entries(excedentePorMetodo)
          .map(([metodo, monto]) => ({ metodo: metodo as PrismaMetodoPago, monto: Number(monto ?? 0) }))
          .filter((f) => Math.round(f.monto * 100) > 0)
          .map((f) => ({ ...f, restante: Math.round(f.monto * 100), aplicado: 0 }))
        await acreditarSobranteSaldoFavor(tx, {
          clienteId,
          fondos,
          offlineId: input.offlineId ?? null,
          auditoriaId: null,
          usuarioId: input.createdById ?? null,
          esConsumidorFinal,
          origen: ORIGEN_EXCEDENTE_PAGO_PEDIDO,
        })
      }

      const items = preciosResueltos.map(pr => {
        const regalo = regalos.get(pr.producto)
        return new PedidoItem(
          pr.producto,
          pr.cantidad,
          UnitPrice.fromDecimal(pr.precio),
          pr.origen,
          // entrega posterior → nada entregado todavía (cantEntrega = 0).
          estadoEntregaCreacion === 'ENTREGADO' ? pr.cantidad : 0,
          regalo
            ? { ...regalo, entregada: estadoEntregaCreacion === 'ENTREGADO' ? regalo.cantidad : 0 }
            : undefined,
        )
      })

      const numero = await getNextNumero(tx, { model: 'pedido', field: 'numero' })

      // #602/#854: una instancia única para `fecha` y, si nace entregado, `entregadoAt`.
      const fechaPedido = new Date()
      const pedido = Pedido.create({
        id: PedidoId.from(''), // Will be assigned by Prisma
        numero,
        clienteId,
        negocioId: input.negocioId,
        canal,
        origen,
        estadoEntrega,
        estadoPago,
        items,
        total: Money.fromDecimal(total),
        totalPagado: Money.fromDecimal(totalPagado),
        pagos: pagosNormalizados,
        fecha: fechaPedido,
        fechaEntrega: input.fechaEntrega,
        entregaNoAntesDe: input.entregaNoAntesDe,
        recogerBotellon: input.recogerBotellon === true,
        obs: input.obs,
        direccionEntrega: direccionEntregaSnapshot,
        barrioEntrega: barrioEntregaSnapshot,
        // Destino propio del pedido (≠ GPS de comprobación de entrega).
        entregaLat: ubicacionPropia?.lat,
        entregaLng: ubicacionPropia?.lng,
        createdById: input.createdById,
        // Venta en ruta: quién la vendió y cuándo (la comisión sin embarque exige ambos).
        ...(vendidoPorId
          ? { entregadoPorId: vendidoPorId, entregadoAt: fechaPedido } // #989: mismo instante que `fecha`
          // #602/#854: venta de mostrador que nace entregada (venta rápida o Punto entregado al
          // crear). La entrega ocurre al vender: sin esta fecha, el pedido quedaba «Entregado»
          // sin día de entrega y salía de las consultas por entrega. No se asigna entregador:
          // se desconoce y asignarlo movería comisiones.
          : estadoEntregaCreacion === 'ENTREGADO' ? { entregadoAt: fechaPedido } : {}),
      })

      // 7. Persist
      const saved = await this.pedidoRepo.save(pedido, tx, { offlineId: input.offlineId, pedidoOrigenId: input.pedidoOrigenId })
      // Venta en ruta fiada: la promesa de pago queda en el pedido (misma columna que usa el
      // antifraude #318 y el cron de vencimientos).
      if (vendidoPorId && input.promesaPagoFecha && total - totalPagado > 0) {
        await tx.pedido.update({ where: { id: saved.id.get() }, data: { promesaPagoFecha: input.promesaPagoFecha } })
      }
      logger.info(
        { pedidoId: saved.id.get(), numero: saved.numero, clienteId, total, offlineId: input.offlineId ?? null },
        'Pedido created'
      )

      // 7b. F2 (Excepciones de Crédito): consumo atómico, una sola vez. El
      // WHERE incluye `pedidoId: null` — si otra tx ya la consumió entre la
      // validación (arriba, solo lectura) y este punto, el UPDATE afecta 0
      // filas y esta creación de Pedido se aborta (misma tx, todo revierte).
      // No puede reutilizarse: Pedido A y Pedido B nunca pueden consumir la
      // misma excepción.
      let excepcionCreditoConsumida: string | undefined
      if (fiadoStatus.excepcionAplicada) {
        const consumo = await tx.pedidoExcepcionCredito.updateMany({
          where: { id: fiadoStatus.excepcionAplicada.id, pedidoId: null },
          data: { pedidoId: saved.id.get() },
        })
        if (consumo.count === 0) {
          throw new Error('EXCEPCION_CREDITO_YA_CONSUMIDA')
        }
        excepcionCreditoConsumida = fiadoStatus.excepcionAplicada.id
      }

      // 8. Persist pagos
      if (pagosNormalizados.length > 0) {
        // ADR-PAGO-REPORTADO-CONFIRMADO-001 §2: una lectura de Config por pedido
        // (helper vía tx — `unstable_cache` no corre fuera de un request).
        const metodosConfirmacion = await leerMetodosRequierenConfirmacion(
          tx as unknown as Parameters<typeof leerMetodosRequierenConfirmacion>[0],
        )
        // #1222 fase 2: la base registra en cada Pago quién creó el pedido con el cobro.
        await fijarUsuarioDeCambio(tx, input.createdById)
        await this.pagoRepo.createMany(saved.id.get(), pagosNormalizados, tx, metodosConfirmacion)
      }

      // 9. Create factura
      const facturaNum = await getNextNumero(tx, { model: 'factura', field: 'numero' })
      await this.facturaRepo.create({
        numero: `FAC-${facturaNum.toString().padStart(5, '0')}`,
        subtotal: total,
        total,
        saldo: total - totalPagado,
        estado: totalPagado >= total ? 'PAGADA' : (totalPagado > 0 ? 'PARCIAL' : 'EMITIDA'),
        montoPagado: totalPagado,
        empresaNombre: empresaSnapshot.empresaNombre,
        empresaNit: empresaSnapshot.empresaNit,
        empresaDireccion: empresaSnapshot.empresaDireccion,
        empresaTelefono: empresaSnapshot.empresaTelefono,
        empresaEmail: empresaSnapshot.empresaEmail,
      }, saved.id.get(), clienteId, tx)

      // 10. Audit
      await logAudit({
        entidad: 'Pedido',
        registroId: saved.id.get(),
        accion: 'CREATE',
        datos: { numero: saved.numero, origen: origen.get(), canal: canal.get(), total, clienteId,
          ...(saved.items.some(i => i.cantRegaloPedido > 0) ? {
            regalos: saved.items.filter(i => i.regalo).map(i => ({ producto: i.producto, ...i.regalo })),
          } : {}),
        },
        usuarioId: input.createdById,
      }, tx)

      // #795: la venta que nace entregada conserva su hecho físico explícito.
      // Reutiliza la captura de entregas; no inventa una misión ni otro cobro.
      if (estadoEntregaCreacion === 'ENTREGADO' && ((origen.get() === 'VENTA_RAPIDA' || (canal.get() === 'PUNTO' && origen.get() === 'PEDIDO')) || saved.items.some(i => i.cantRegaloPedido > 0))) {
        await logAudit({ entidad: 'Pedido', registroId: saved.id.get(), accion: 'UPDATE', usuarioId: input.createdById,
          datos: { accion: 'ENTREGA', consultaEntrega: {
            version: 1, ...(saved.items.some(i => i.cantRegaloPedido > 0) ? { regalosPedido: true } : {}), eventoEntregaId: null,
            origenGestion: 'PEDIDOS', sinEmbarqueAlRegistrar: true,
            precisionFecha: 'INSTANTE',
            fecha: (saved.entregadoAt ?? fechaPedido).toISOString(), repartidorId: vendidoPorId ?? null,
            cantidades: saved.items.map(i => ({ producto: i.producto,
              cantidad: i.cantEntrega + i.cantRegaloEntrega,
              cantidadConPrecio: i.cantEntrega, cantidadRegalo: i.cantRegaloEntrega,
            })),
          } },
        }, tx)
      }

      // FASE 5 (ADR-MONETARIO-001, §12): proyección de auditoría de los pagos
      // iniciales, en la MISMA transacción del Pago.
      if (totalPagado > 0) {
        await registrarReceivableEntry(tx, {
          pedidoId: saved.id.get(),
          clienteId,
          tipo: 'PAGO',
          monto: totalPagado,
          saldoResultante: total - totalPagado,
          totalPagadoResultante: totalPagado,
          offlineId: input.offlineId ?? null,
        })
      }

      let cobroFiadosAnteriores: CobroFiadosAnterioresDTO | undefined
      if (cobroCreacion) {
        const reparto = cobroCreacion
        const saldoPedidoNuevo = Math.round((total - totalPagado) * 100) / 100
        const { saldoFavorAcreditado } = await cerrarCobroCreacionFifo(tx, reparto, {
          clienteId,
          pedidoId: saved.id.get(),
          pedidoNumero: saved.numero,
          saldoPedidoTras: saldoPedidoNuevo,
          offlineId: input.offlineId ?? null,
          usuarioId: input.createdById,
          vendidoPorId: vendidoPorId ?? null,
        })
        cobroFiadosAnteriores = {
          pagados: reparto.pagosOtros.map((p) => ({
            pedidoId: p.pedidoId, numero: p.numero, fecha: reparto.fechas.get(p.pedidoId) ?? '',
            montoAplicado: p.montoAplicado, saldoRestante: p.saldoRestante,
          })),
          montoRecibido: reparto.montoRecibidoCentavos / 100,
          alPedidoNuevo: reparto.alPedidoCentavos / 100,
          saldoPedidoNuevo,
          saldoFavorAcreditado,
        }
      }

      return {
        pedido: PedidoDTOMapper.toResumen(saved),
        clienteId,
        excepcionCreditoConsumida,
        ...(cobroFiadosAnteriores ? { cobroFiadosAnteriores } : {}),
      }
    })
  }

  /**
   * Resuelve `linkUbicacion → coords` ANTES de tomar el lock (I/O con
   * redirects — nunca dentro de la tx). Solo se intenta si el canal es
   * DOMICILIO, no hay coords almacenadas (negocio gana → cliente) y existe un
   * link. Mismo criterio que `PreviewPedidoUseCase`. Es best-effort: `null`
   * si el link está vacío/roto/no resoluble — `resolverEntrega` decide.
   * NO escribe: no persiste las coords en Cliente/Negocio.
   */
  private async resolverCoordsDeLinkParaEntrega(
    input: CrearPedidoInput,
  ): Promise<{ lat: number; lng: number } | null> {
    if (input.canal !== 'DOMICILIO') return null

    // Solo una ficha seleccionada explícitamente aporta una ubicación.
    // Un teléfono coincidente no autoriza reutilizar la dirección ajena.
    let clienteIdEfectivo: string | undefined
    if (input.clienteId && !isConsumidorFinalCanonical(input.clienteId)) {
      clienteIdEfectivo = input.clienteId
    }

    const [clientePre, negocioPre] = await Promise.all([
      clienteIdEfectivo ? this.clienteRepo.findById(clienteIdEfectivo) : Promise.resolve(null),
      input.negocioId ? this.clienteRepo.findNegocioById(input.negocioId) : Promise.resolve(null),
    ])

    const hayCoords =
      (negocioPre?.lat != null && negocioPre?.lng != null) ||
      (clientePre?.lat != null && clientePre?.lng != null)
    if (hayCoords) return null

    const efectivoLink = (negocioPre?.linkUbicacion ?? clientePre?.linkUbicacion) || null
    if (!efectivoLink) return null

    return this.resolverCoordsDeLink(efectivoLink)
  }

  /**
   * TEMPORAL-SIN-EMBARQUE(#535): reglas de una «venta en ruta». Solo una venta rápida a
   * domicilio que nace entregada; el repartidor debe ser un trabajador activo con moto cuya
   * nómina del día no esté hecha (su comisión se perdería); un anónimo no puede dejar saldo
   * (ya lo frena `DEUDOR_REQUERIDO`) y un cliente real que queda debiendo necesita promesa de
   * pago de hoy en adelante.
   */
  private async validarVentaEnRuta(
    tx: TransactionClient,
    v: {
      vendidoPorId: string
      origen: string
      canal: string
      estadoEntrega: string
      saldo: number
      esConsumidorFinal: boolean
      promesaPagoFecha?: Date
    },
  ): Promise<void> {
    if (v.origen !== 'VENTA_RAPIDA' || v.canal !== 'DOMICILIO' || v.estadoEntrega !== 'ENTREGADO') {
      throw new EntregaOficinaError(
        'VENTA_EN_RUTA_INVALIDA',
        'La venta en ruta es una venta rápida a domicilio que se entrega en el momento.',
      )
    }
    const t = await tx.trabajador.findUnique({
      where: { id: v.vendidoPorId },
      select: { activo: true, usaMoto: true, capacidadKg: true },
    })
    if (!trabajadorAptoReparto(t)) {
      throw new EntregaOficinaError(
        'REPARTIDOR_INVALIDO',
        'Ese trabajador no aparece en la lista: solo se pueden elegir trabajadores activos con moto y capacidad válida.',
      )
    }
    if (await nominaQueCubre(tx, v.vendidoPorId, new Date())) {
      throw new EntregaOficinaError(
        'NOMINA_EXISTENTE',
        'La nómina de ese repartidor para hoy ya está hecha y su comisión se perdería. Habla con quien liquida la nómina.',
      )
    }
    if (v.saldo > 0 && !v.esConsumidorFinal) {
      if (!v.promesaPagoFecha) {
        throw new EntregaOficinaError('PROMESA_REQUERIDA', 'Si queda debiendo, necesitamos hasta cuándo promete pagar.')
      }
      if (diaBogota(v.promesaPagoFecha) < todayStringBogota()) {
        throw new EntregaOficinaError('PROMESA_PASADA', 'La fecha de promesa de pago no puede estar en el pasado.')
      }
    }
  }
}
