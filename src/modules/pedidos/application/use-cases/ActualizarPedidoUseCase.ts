/**
 * ActualizarPedidoUseCase.
 *
 * Edición de un Pedido. Tres clases de modificación, con reglas distintas:
 *
 *  - INFORMACIÓN (obs, dirección/barrio de entrega, dirección del cliente):
 *    no toca dinero. La dirección no se reescribe en pedidos cerrados.
 *  - ECONÓMICA (items): recalcula total/factura. Solo líneas NUEVAS o con
 *    cantidad/precio manual cambiados se (re)precifican; una línea idéntica
 *    conserva precio y origen históricos. Nunca deja `total < totalPagado`
 *    (eso sería devolver/absorber dinero cobrado: decisión comercial, no de
 *    este endpoint).
 *  - ESTADO (transición de entrega).
 *
 * Ajustar cantidades de un pedido con entrega o cerrado NO es una edición:
 * pasa por `AjustarPedidoCantidadUseCase`.
 *
 * Contrato: devuelve `aplicado.campos` (lo que realmente cambió) y
 * `aplicado.sinCambios`. Una auditoría por llamada, con antes/después,
 * dentro de la transacción del lock `PEDIDO:{id}`.
 */

import { acquireAdvisoryLockTx } from '@/lib/locks'
import { exigirSinReservaParcialActiva, exigirCompromisoFisico, prepararAumentoCompromiso } from '@/modules/embarques/domain/services/compromiso-fisico.service'
import { Money, UnitPrice } from '@/shared/domain'
import { logAudit } from '@/lib/audit'
import { evidenciaDemanda, type LineaDemanda } from '@/lib/pedidos-cambios-demanda'
import { PedidoId } from '../../domain/value-objects/PedidoId'
import { EstadoEntregaVO } from '../../domain/value-objects/EstadoEntrega'
import { EstadoPagoVO } from '../../domain/value-objects/EstadoPago'
import type { IPedidoRepository } from '../../domain/repositories/IPedidoRepository'
import type { IFacturaRepository } from '../../domain/repositories/IFacturaRepository'
import type { IClienteRepository } from '../../domain/repositories/IClienteRepository'
import type { IPricingPort } from '../../domain/repositories/IPricingPort'
import type { ITransactionManager } from '../../infrastructure/transactions/PrismaTransactionManager'
import { PedidoItem } from '../../domain/entities/PedidoItem'
import { Pedido } from '../../domain/entities/Pedido'
import type { ActualizarPedidoInput, PedidoItemInput } from '../dto'
import { RegaloPedidoError, resolverRegaloPedido } from '../services/regalo-pedido.service'
import { PedidoDTOMapper } from '../dto/PedidoDTOMapper'
import { pickDireccionTexto } from '@/lib/geo/pedido-direccion'
import { lineaSinCambio as lineaSinCambioPlana } from '@/lib/pedido-edicion-items'
import type { ResolverCoordsDeLink } from '@/lib/geo/resolver-coords-de-link'
import { resolverEntrega } from '../../domain/services/entrega-suficiencia.service'
import { EntregaInsuficienteError } from '../../domain/services/entrega-suficiencia.errors'
import { PrecioBajoMinimoError, encontrarViolacionesPrecioMinimo } from '../../domain/services/precio-minimo.service'
import { exigirPreciosResueltos } from '../../domain/services/precio-no-resuelto.service'
import { RecogidaBotellonError, validarRecogidaBotellon } from '../../domain/services/recogida-botellon'
import { PRODUCTO_CON_RECOGIDA } from '../../domain/services/pricing-algorithm.service'
import {
  EdicionEconomicaN2Error,
  EdicionNoPersistidaError,
  LineasDuplicadasError,
  OperacionEspecializadaError,
  PedidoCerradoError,
  TotalMenorAPagadoError,
  UbicacionEntregaInvalidaError,
  UbicacionSoloDomicilioError,
  VIA_OPERACION_ESPECIALIZADA,
} from '../../domain/services/pedido-edicion.errors'
import {
  destinoEfectivoCambia,
  requiereEntregaSuficiente,
  ubicacionEntregaValida,
} from '../../domain/services/entrega-politica.service'

const ESTADOS_CERRADOS = ['ENTREGADO', 'CANCELADO', 'ANULADO']

export interface ActualizarPedidoResult {
  pedido: ReturnType<typeof PedidoDTOMapper.toResumen>
  aplicado: { campos: string[]; sinCambios: boolean }
}

interface LineaSnapshot { producto: string; cantidad: number; precio: number; precioOrigen: string; regalo?: ReturnType<typeof resolverRegaloPedido> }

const snapshotLineas = (items: readonly PedidoItem[]): LineaSnapshot[] =>
  items
    .map((i) => ({ producto: i.producto as string, cantidad: i.cantPedido, precio: i.precio.toDecimal(), precioOrigen: i.precioOrigen,
      ...(i.regalo ? { regalo: i.regalo } : {}),
    }))
    .sort((a, b) => a.producto.localeCompare(b.producto))

type LineaSolicitada = PedidoItemInput

/** Adaptador al dominio de la regla compartida (`lib/pedido-edicion-items`, misma que usa el formulario). */
function lineaSinCambio(previo: PedidoItem | undefined, i: LineaSolicitada): boolean {
  return lineaSinCambioPlana(
    previo ? { cantidad: previo.cantPedido, precio: previo.precio.toDecimal(), precioOrigen: previo.precioOrigen } : undefined,
    i,
  )
}

export class ActualizarPedidoUseCase {
  constructor(
    private pedidoRepo: IPedidoRepository,
    private facturaRepo: IFacturaRepository,
    private clienteRepo: IClienteRepository,
    private pricingPort: IPricingPort,
    private txManager: ITransactionManager,
    /** `linkUbicacion → coords` server-only. Se llama FUERA del lock/tx; el
     *  resultado alimenta `resolverEntrega` adentro (misma autoridad que
     *  Crear/Preview). */
    private resolverCoordsDeLink: ResolverCoordsDeLink,
  ) {}

  async execute(input: ActualizarPedidoInput): Promise<ActualizarPedidoResult> {
    const tocaUbicacion = input.entregaLat !== undefined || input.entregaLng !== undefined
    const tocaDireccion =
      input.direccionEntrega !== undefined || input.barrioEntrega !== undefined || tocaUbicacion
    // Ubicación propia: juntas y utilizables, o ambas null (quitarla). Un par
    // a medias o inválido nunca se persiste ni se ignora en silencio.
    let ubicacionNueva: { lat: number; lng: number } | null | undefined // undefined = no se toca
    if (tocaUbicacion) {
      const quitar = input.entregaLat == null && input.entregaLng == null
      ubicacionNueva = quitar ? null : ubicacionEntregaValida(input.entregaLat, input.entregaLng)
      if (!quitar && ubicacionNueva === null) throw new UbicacionEntregaInvalidaError()
    }
    // F-ENTREGA: resolver el link a coords ANTES del lock (I/O), igual que
    // CrearPedidoUseCase / PreviewPedidoUseCase.
    const coordsDeLink = tocaDireccion ? await this.resolverCoordsDeLinkParaEntrega(input.pedidoId) : null

    // F3 (INVENTARIO §F3): toda mutación bajo `PEDIDO:{id}` (ADR-CONCURRENCIA-001 §6).
    return this.txManager.executeWithLock('PEDIDO', input.pedidoId, async (tx) => {
      let pedido = await this.pedidoRepo.findById(PedidoId.from(input.pedidoId), tx)
      if (!pedido) throw new Error('PEDIDO_NOT_FOUND')
      if (pedido.embarqueId && input.items?.length) {
        // El pedido ya está bajo su propio candado. Una cancelación de misión
        // puede soltarlo mientras esperamos CARGA: releer antes de usar datos.
        await acquireAdvisoryLockTx(tx, 'EMBARQUE_CARGA', pedido.embarqueId)
        pedido = await this.pedidoRepo.findById(PedidoId.from(input.pedidoId), tx)
        if (!pedido) throw new Error('PEDIDO_NOT_FOUND')
      }

      const estadoActual = pedido.estadoEntrega.get()
      const cerrado = ESTADOS_CERRADOS.includes(estadoActual)
      const tocaClienteDir = Boolean(input.actualizarCliente)

      // ── ESTADO: este caso de uso NO cambia el estado de entrega ────────────
      // Entregar, cancelar, anular, enviar, no-entregar y volver a pendiente
      // (quitar del embarque) tienen su operación especializada: factura/nota
      // de crédito, pagos, trazabilidad física del embarque, notificación al
      // repartidor y reconexión N2. Aquí solo se edita información y líneas.
      if (input.estadoEntrega && input.estadoEntrega !== estadoActual) {
        const destino = EstadoEntregaVO.from(input.estadoEntrega).get()
        throw new OperacionEspecializadaError(
          destino,
          VIA_OPERACION_ESPECIALIZADA[destino] ?? 'Use la operación especializada.',
        )
      }

      // Pedido cerrado: la información de entrega es historia. (obs sí: se
      // audita con antes/después.)
      if (cerrado && (tocaDireccion || tocaClienteDir)) {
        throw new PedidoCerradoError(estadoActual, [
          ...(input.direccionEntrega !== undefined ? ['direccionEntrega'] : []),
          ...(input.barrioEntrega !== undefined ? ['barrioEntrega'] : []),
          ...(tocaUbicacion ? ['entregaLat', 'entregaLng'] : []),
          ...(tocaClienteDir ? ['actualizarCliente'] : []),
        ])
      }

      const props = pedido.toProps()
      const antes: Record<string, unknown> = {}
      const despues: Record<string, unknown> = {}
      const campos: string[] = []
      const registrar = (campo: string, a: unknown, d: unknown) => {
        campos.push(campo)
        antes[campo] = a
        despues[campo] = d
      }
      const totalAnterior = pedido.total.toDecimal()
      const totalPagado = pedido.totalPagado.toDecimal()
      let totalCambio = false
      // #853: evidencia estructurada del antes/después de la demanda, solo si cambian las líneas.
      let cambioDemanda: ReturnType<typeof evidenciaDemanda> | null = null

      // ── ECONÓMICA: items ───────────────────────────────────────────────────
      if (input.items && input.items.length > 0) {
        const solicitados = input.items.filter((i) => i.cantidad > 0)
        const productos = solicitados.map((i) => i.producto as string)
        const repetidos = productos.filter((p, idx) => productos.indexOf(p) !== idx)
        if (repetidos.length > 0) throw new LineasDuplicadasError([...new Set(repetidos)])

        const previoPorProducto = new Map(pedido.items.map((i) => [i.producto as string, i]))
        // Un cliente antiguo no puede borrar una concesión al omitir la línea.
        // Cero explícito en una línea conservada pasa por la autorización de retiro.
        if (pedido.items.some(i => i.cantRegaloPedido > 0 && !solicitados.some(s => s.producto === i.producto))) {
          throw new RegaloPedidoError('REGALO_DESGLOSE_REQUERIDO')
        }
        const regalos = new Map(input.items.map(i => [i.producto, resolverRegaloPedido(
          i, { id: input.usuarioId, rol: input.usuarioRol }, previoPorProducto.get(i.producto)?.regalo,
        )]))
        const hayCambioDeclarado =
          solicitados.length !== pedido.items.length ||
          solicitados.some((i) => !lineaSinCambio(previoPorProducto.get(i.producto), i) ||
            JSON.stringify(regalos.get(i.producto)) !== JSON.stringify(previoPorProducto.get(i.producto)?.regalo))

        // Las guardas de cantidades/N2 aplican SOLO si de verdad se pide cambiar
        // líneas: reenviar lo mismo (lo que hace el formulario al editar una
        // nota) no puede quedar bloqueado por entregas, cierre o N2.
        if (hayCambioDeclarado) {
          if (cerrado) throw new Error('PEDIDO_CERRADO_USE_AJUSTAR_CANTIDAD')
          if (pedido.items.some((i) => i.cantidadFisicaEntregada > 0)) throw new Error('CANTIDAD_YA_ENTREGADA_USE_AJUSTAR_CANTIDAD')

          const productosActuales = pedido.items.map((i) => i.producto as string)
          const duplicadosActuales = productosActuales.filter((p, idx) => productosActuales.indexOf(p) !== idx)
          if (duplicadosActuales.length > 0) throw new LineasDuplicadasError([...new Set(duplicadosActuales)])

          // Diferencial N2 ya aplicado: Pedido.total = Σ ítems + diferenciales.
          // Recalcular desde los ítems lo borraría (o lo duplicaría al revertirlo).
          const [obligaciones, ajustesConDiferencial] = await Promise.all([
            tx.obligacionPendiente.count({ where: { pedidoId: input.pedidoId } }),
            tx.pedidoCantidadAjuste.count({ where: { pedidoId: input.pedidoId, montoDiferencial: { not: 0 } } }),
          ])
          if (obligaciones > 0 || ajustesConDiferencial > 0) throw new EdicionEconomicaN2Error()

          const aResolver = solicitados.filter((i) => !lineaSinCambio(previoPorProducto.get(i.producto), i))
          const pricingDataEdicion = aResolver.length === 0
            ? null
            : await this.pricingPort.loadPricingContext(
                pedido.clienteId, pedido.negocioId, aResolver.map((i) => i.producto), tx,
              )
          const resueltos = pricingDataEdicion === null
            ? []
            : await this.pricingPort.resolverPrecios(
                aResolver.map((i) => ({ codigo: i.producto, cantidad: i.cantidad, precioManual: i.precioManual })),
                pedido.canal.get(),
                pricingDataEdicion,
                // #353: una línea de botellón que cambia conserva la modalidad (con o sin recogida).
                { recogerBotellon: input.recogerBotellon ?? pedido.recogerBotellon },
              )
          // #1245: solo se revisan las líneas que cambian; una línea vieja intacta conserva su precio.
          exigirPreciosResueltos(resueltos.map((r) => ({ codigo: r.producto, cantidad: r.cantidad, precio: r.precio })))
          // D5 (#1060): la excepción manual es exclusiva del administrador autorizado.
          if (pricingDataEdicion !== null) {
            const violaciones = encontrarViolacionesPrecioMinimo(
              resueltos.map((r) => ({ codigo: r.producto, cantidad: r.cantidad, precio: r.precio, origen: r.origen })),
              pedido.canal.get(),
              pricingDataEdicion.tiersByCode,
              input.usuarioRol === 'ADMIN' && input.puedeAutorizarPrecioBajoMinimo === true,
            )
            if (violaciones.length > 0) throw new PrecioBajoMinimoError(violaciones)
          }
          const resueltoPorProducto = new Map(resueltos.map((r) => [r.producto as string, r]))

          const nuevosItems = solicitados.map((i) => {
            const r = resueltoPorProducto.get(i.producto)
            if (r) return new PedidoItem(r.producto, r.cantidad, UnitPrice.fromDecimal(r.precio), r.origen, 0, regalos.get(i.producto))
            const previo = previoPorProducto.get(i.producto)!
            return new PedidoItem(previo.producto, previo.cantPedido, previo.precio, previo.precioOrigen, 0, regalos.get(i.producto))
          })

          const nuevoTotal = nuevosItems.reduce((sum, i) => sum + i.subtotalPedido.cents, 0) / 100
          const lineasAntes = snapshotLineas(pedido.items)
          const lineasDespues = snapshotLineas(nuevosItems)
          if (JSON.stringify(lineasAntes) !== JSON.stringify(lineasDespues)) {
            // Dinero ya cobrado: no se decide aquí devolverlo ni absorberlo.
            if (nuevoTotal < totalPagado) {
              throw new TotalMenorAPagadoError({
                totalAnterior, totalNuevo: nuevoTotal, totalPagado, diferencia: totalPagado - nuevoTotal,
              })
            }
            props.items = nuevosItems
            props.total = Money.fromDecimal(nuevoTotal)
            totalCambio = nuevoTotal !== totalAnterior
            registrar('items', { items: lineasAntes, total: totalAnterior }, { items: lineasDespues, total: nuevoTotal })
            const demandaFisica = (items: readonly PedidoItem[]): LineaDemanda[] =>
              items.map((i) => ({ producto: i.producto as string, cantidad: i.cantPedido + i.cantRegaloPedido }))
            cambioDemanda = evidenciaDemanda('EDICION', {
              antes: demandaFisica(pedido.items),
              despues: demandaFisica(nuevosItems),
            })
          }
        }
      }

      // ── ECONÓMICA: recogida del botellón (#353) ────────────────────────────
      // La marca la ponen o quitan ventas o administración (la ruta ya exige el rol). Cambia el precio de la
      // línea de botellón entre «Domicilio desde la planta» y «Domicilio con recogida».
      const recogerFinal = input.recogerBotellon ?? pedido.recogerBotellon
      // Solo cuando la edición toca líneas o la marca: una nota o una dirección no se bloquean por esto.
      if ((input.items !== undefined || input.recogerBotellon !== undefined) && recogerFinal &&
        !props.items.some((i) => i.producto === PRODUCTO_CON_RECOGIDA && i.cantPedido > 0)) {
        throw new RecogidaBotellonError('RECOGIDA_SIN_BOTELLON', 'Marca la recogida solo si el pedido lleva botellón.')
      }
      if (input.recogerBotellon !== undefined && input.recogerBotellon !== pedido.recogerBotellon) {
        if (cerrado) throw new PedidoCerradoError(estadoActual, ['recogerBotellon'])
        if (!input.recogerBotellon) {
          const yaRecogido = await tx.embarqueMovimiento.findFirst({
            where: { tipo: 'RETORNO', producto: PRODUCTO_CON_RECOGIDA, metadata: { path: ['pedidoId'], equals: input.pedidoId } },
            select: { id: true },
          })
          if (yaRecogido) {
            throw new RecogidaBotellonError('RECOGIDA_YA_REGISTRADA', 'El botellón de este pedido ya se recogió. La marca de recogida no se puede quitar.')
          }
        }
        const pricingRecogida = await this.pricingPort.loadPricingContext(pedido.clienteId, pedido.negocioId, [PRODUCTO_CON_RECOGIDA], tx)
        validarRecogidaBotellon({
          recogerBotellon: input.recogerBotellon,
          canal: pedido.canal.get(),
          items: props.items.map((i) => ({ producto: i.producto as string, cantidad: i.cantPedido })),
          precioRecogida: pricingRecogida.productosByCode[PRODUCTO_CON_RECOGIDA]?.precioRecogidaDomicilio,
        })
        const linea = props.items.find((i) => i.producto === PRODUCTO_CON_RECOGIDA)
        // Un precio escrito a mano o el especial del cliente no cambian con la modalidad.
        if (linea && linea.precioOrigen !== 'manual' && linea.precioOrigen !== 'cliente') {
          const [obligaciones, ajustesConDiferencial] = await Promise.all([
            tx.obligacionPendiente.count({ where: { pedidoId: input.pedidoId } }),
            tx.pedidoCantidadAjuste.count({ where: { pedidoId: input.pedidoId, montoDiferencial: { not: 0 } } }),
          ])
          if (obligaciones > 0 || ajustesConDiferencial > 0) throw new EdicionEconomicaN2Error()
          if (linea.cantidadFisicaEntregada > 0) throw new Error('CANTIDAD_YA_ENTREGADA_USE_AJUSTAR_CANTIDAD')
          const [r] = await this.pricingPort.resolverPrecios(
            [{ codigo: PRODUCTO_CON_RECOGIDA, cantidad: linea.cantPedido }],
            pedido.canal.get(),
            pricingRecogida,
            { recogerBotellon: input.recogerBotellon },
          )
          exigirPreciosResueltos(r ? [{ codigo: r.producto, cantidad: r.cantidad, precio: r.precio }] : [])
          if (r && (r.precio !== linea.precio.toDecimal() || r.origen !== linea.precioOrigen)) {
            const itemsAntes = props.items
            const nuevosItems = itemsAntes.map((i) => (i === linea
              ? new PedidoItem(i.producto, i.cantPedido, UnitPrice.fromDecimal(r.precio), r.origen, 0, i.regalo)
              : i))
            const nuevoTotal = nuevosItems.reduce((sum, i) => sum + i.subtotalPedido.cents, 0) / 100
            if (nuevoTotal < totalPagado) {
              throw new TotalMenorAPagadoError({
                totalAnterior, totalNuevo: nuevoTotal, totalPagado, diferencia: totalPagado - nuevoTotal,
              })
            }
            props.items = nuevosItems
            props.total = Money.fromDecimal(nuevoTotal)
            totalCambio = nuevoTotal !== totalAnterior
            registrar('items', { items: snapshotLineas(itemsAntes), total: totalAnterior }, { items: snapshotLineas(nuevosItems), total: nuevoTotal })
          }
        }
        registrar('recogerBotellon', pedido.recogerBotellon, input.recogerBotellon)
        props.recogerBotellon = input.recogerBotellon
      }

      // ── INFORMACIÓN: obs ───────────────────────────────────────────────────
      if (input.obs !== undefined && (input.obs || '') !== (pedido.obs || '')) {
        registrar('obs', pedido.obs ?? null, input.obs || null)
        props.obs = input.obs || undefined
      }

      // ── INFORMACIÓN: dirección de entrega / dirección del cliente ──────────
      let clienteActualizar: { direccion: string; barrio?: string } | null = null
      if (tocaDireccion || tocaClienteDir) {
        const clienteActual = await this.clienteRepo.findById(pedido.clienteId, tx)
        const negocioActual = pedido.negocioId ? await this.clienteRepo.findNegocioById(pedido.negocioId, tx) : null
        const esCF = pedido.clienteId === 'CONSUMIDOR_FINAL'
        const aplicaraActualizarCliente = Boolean(input.actualizarCliente && !pedido.negocioId && !esCF)

        if (aplicaraActualizarCliente && clienteActual) {
          const dir = input.actualizarCliente?.direccion || ''
          const barrio = input.actualizarCliente?.barrio
          if (dir !== (clienteActual.direccion || '') || (barrio ?? '') !== (clienteActual.barrio ?? '')) {
            clienteActualizar = { direccion: dir, barrio }
            registrar(
              'actualizarCliente',
              { direccion: clienteActual.direccion || null, barrio: clienteActual.barrio ?? null },
              { direccion: dir || null, barrio: barrio ?? null },
            )
          }
        }

        if (tocaDireccion) {
          const clienteParaResolucion = aplicaraActualizarCliente
            ? { direccion: input.actualizarCliente?.direccion || '', barrio: input.actualizarCliente?.barrio }
            : clienteActual
          const resuelta = pickDireccionTexto({ cliente: clienteParaResolucion, negocio: negocioActual })
          // Edición PARCIAL: lo no enviado conserva el valor efectivo actual
          // (snapshot propio, o la dirección resuelta si no hay snapshot).
          const dirNueva = input.direccionEntrega !== undefined
            ? input.direccionEntrega
            : (pedido.direccionEntrega ?? resuelta.direccion)
          const barrioNuevo = input.barrioEntrega !== undefined
            ? input.barrioEntrega
            : (pedido.barrioEntrega ?? resuelta.barrio)
          const igualAResuelta = dirNueva === resuelta.direccion && barrioNuevo === resuelta.barrio
          const snapshotDir = igualAResuelta ? undefined : (dirNueva || undefined)
          const snapshotBarrio = igualAResuelta ? undefined : (barrioNuevo || undefined)

          // Ubicación propia efectiva tras la edición (undefined = no se toca → la actual).
          if (ubicacionNueva !== undefined && ubicacionNueva !== null && pedido.canal.get() !== 'DOMICILIO') {
            throw new UbicacionSoloDomicilioError()
          }
          const coordsActuales = pedido.entregaLat != null && pedido.entregaLng != null
            ? { lat: pedido.entregaLat, lng: pedido.entregaLng }
            : null
          const coordsNuevas = ubicacionNueva === undefined ? coordsActuales : ubicacionNueva

          // Suficiencia de entrega — MISMA autoridad que el preview (§16), y solo
          // cuando CAMBIA el destino efectivo de un domicilio todavía pendiente
          // (D2): una edición independiente nunca se bloquea por una
          // insuficiencia histórica. El carácter anónimo no es excepción (D3).
          const resueltaActual = pickDireccionTexto({ cliente: clienteActual, negocio: negocioActual })
          const cambiaDestino = destinoEfectivoCambia(
            {
              direccion: pedido.direccionEntrega ?? resueltaActual.direccion,
              barrio: pedido.barrioEntrega ?? resueltaActual.barrio,
              lat: coordsActuales?.lat ?? null,
              lng: coordsActuales?.lng ?? null,
            },
            { direccion: dirNueva ?? '', barrio: barrioNuevo ?? '', lat: coordsNuevas?.lat ?? null, lng: coordsNuevas?.lng ?? null },
          )
          if (cambiaDestino && requiereEntregaSuficiente({ canal: pedido.canal.get(), estadoEntrega: estadoActual, origen: pedido.origen.get() })) {
            const entrega = resolverEntrega({
              canal: 'DOMICILIO',
              pedidoCoords: coordsNuevas,
              overrideDireccion: dirNueva,
              overrideBarrio: barrioNuevo,
              cliente: clienteParaResolucion && clienteActual
                ? { direccion: clienteParaResolucion.direccion, barrio: clienteParaResolucion.barrio, referencia: clienteActual.referencia, linkUbicacion: clienteActual.linkUbicacion, lat: clienteActual.lat, lng: clienteActual.lng, geocodeOrigen: clienteActual.geocodeOrigen }
                : null,
              negocio: negocioActual
                ? { direccion: negocioActual.direccion, barrio: negocioActual.barrio, referencia: negocioActual.referencia, linkUbicacion: negocioActual.linkUbicacion, lat: negocioActual.lat, lng: negocioActual.lng }
                : null,
              coordsDeLink,
            })
            if (entrega.estado === 'INSUFICIENTE') throw new EntregaInsuficienteError()
          }

          if (ubicacionNueva !== undefined) {
            const antesLat = pedido.entregaLat ?? null
            const antesLng = pedido.entregaLng ?? null
            const dLat = ubicacionNueva?.lat ?? null
            const dLng = ubicacionNueva?.lng ?? null
            if (antesLat !== dLat) { registrar('entregaLat', antesLat, dLat); props.entregaLat = dLat ?? undefined }
            if (antesLng !== dLng) { registrar('entregaLng', antesLng, dLng); props.entregaLng = dLng ?? undefined }
          }

          if ((snapshotDir ?? null) !== (pedido.direccionEntrega ?? null)) {
            registrar('direccionEntrega', pedido.direccionEntrega ?? null, snapshotDir ?? null)
            props.direccionEntrega = snapshotDir
          }
          if ((snapshotBarrio ?? null) !== (pedido.barrioEntrega ?? null)) {
            registrar('barrioEntrega', pedido.barrioEntrega ?? null, snapshotBarrio ?? null)
            props.barrioEntrega = snapshotBarrio
          }
        }
      }

      // ── Sin cambios reales: se informa, no se escribe ni se audita ─────────
      if (campos.length === 0) {
        return { pedido: PedidoDTOMapper.toResumen(pedido), aplicado: { campos: [], sinCambios: true } }
      }

      // ── Persistir UNA vez, con TODOS los cambios ya aplicados a `props` ────
      // (La entidad se construye recién ahora: construirla antes de procesar
      // obs/dirección fue la causa del falso éxito reportado en la revisión.)
      if (props.total.toDecimal() !== totalAnterior) {
        // G5.1: proyección de pago desde el estado final y el total vigente.
        props.estadoPago = EstadoPagoVO.proyectar(props.total.toDecimal(), totalPagado, props.estadoEntrega.get())
      }
      const aumentaCompromiso = props.items.some(i => {
        const anterior = pedido.items.find(p => p.producto === i.producto)
        return i.cantPedido + i.cantRegaloPedido > (anterior ? anterior.cantPedido + anterior.cantRegaloPedido : 0)
      })
      const embarqueId = pedido.embarqueId
      const cambiaDemanda = props.items.length !== pedido.items.length || props.items.some(i => {
        const anterior = pedido.items.find(p => p.producto === i.producto)
        return !anterior || i.cantPedido !== anterior.cantPedido || i.cantRegaloPedido !== anterior.cantRegaloPedido
      })
      if (embarqueId && cambiaDemanda) await exigirSinReservaParcialActiva(tx, input.pedidoId)
      const compromiso = embarqueId && aumentaCompromiso ? await prepararAumentoCompromiso(tx, embarqueId) : null
      const saved = await this.pedidoRepo.update(Pedido.create(props), tx)
      if (embarqueId && compromiso) await exigirCompromisoFisico(tx, embarqueId, compromiso.estado, compromiso.antes)

      // Guardia final: nada se declara aplicado si no quedó persistido.
      const noPersistidos: string[] = []
      if (campos.includes('obs') && (saved.obs || '') !== (props.obs || '')) noPersistidos.push('obs')
      if (campos.includes('direccionEntrega') && (saved.direccionEntrega ?? null) !== (props.direccionEntrega ?? null)) noPersistidos.push('direccionEntrega')
      if (campos.includes('barrioEntrega') && (saved.barrioEntrega ?? null) !== (props.barrioEntrega ?? null)) noPersistidos.push('barrioEntrega')
      if (campos.includes('entregaLat') && (saved.entregaLat ?? null) !== (props.entregaLat ?? null)) noPersistidos.push('entregaLat')
      if (campos.includes('entregaLng') && (saved.entregaLng ?? null) !== (props.entregaLng ?? null)) noPersistidos.push('entregaLng')
      if (campos.includes('items') && JSON.stringify(snapshotLineas(saved.items)) !== JSON.stringify(snapshotLineas(props.items))) noPersistidos.push('items')
      if (noPersistidos.length > 0) throw new EdicionNoPersistidaError(noPersistidos)

      // Factura alineada con el pedido si el total cambió.
      if (totalCambio) {
        const factura = await this.facturaRepo.findByPedidoId(saved.id.get(), tx)
        if (factura) {
          const saldo = Math.max(0, saved.total.toDecimal() - totalPagado)
          await this.facturaRepo.update({
            ...factura,
            total: saved.total.toDecimal(),
            saldo,
            estado: saved.total.toDecimal() <= totalPagado ? 'PAGADA' : (totalPagado > 0 ? 'PARCIAL' : 'EMITIDA'),
          }, tx)
        }
      }

      // NUNCA si el destino es un negocio/sucursal: ahí `actualizarCliente`
      // trae la dirección del negocio, no una edición real del cliente.
      if (clienteActualizar) {
        await this.clienteRepo.updateDireccion(
          saved.clienteId,
          clienteActualizar.direccion,
          clienteActualizar.barrio,
          tx,
          { usuarioId: input.usuarioId, pedidoId: saved.id.get() },
        )
      }

      // Auditoría única, dentro del lock, con antes/después (`numero`/`estado`
      // se conservan para los lectores existentes del Historial).
      await logAudit({
        entidad: 'Pedido',
        registroId: saved.id.get(),
        accion: 'UPDATE',
        datos: { numero: saved.numero, estado: saved.estadoEntrega.get(), campos, antes, despues, ...(cambioDemanda ?? {}) },
        usuarioId: input.usuarioId,
        casoId: input.casoId,
      }, tx)

      return { pedido: PedidoDTOMapper.toResumen(saved), aplicado: { campos, sinCambios: false } }
    })
  }

  /**
   * Resuelve `linkUbicacion → coords` para el pedido ANTES del lock (I/O — nunca
   * dentro de la tx). Lee el pedido para conocer cliente/negocio/canal; si es
   * DOMICILIO, no hay coords almacenadas y existe un link → lo resuelve.
   * Best-effort (`null` si no aplica o no resuelve). NO persiste nada.
   */
  private async resolverCoordsDeLinkParaEntrega(
    pedidoId: string,
  ): Promise<{ lat: number; lng: number } | null> {
    const pedido = await this.pedidoRepo.findById(PedidoId.from(pedidoId))
    if (!pedido || pedido.canal.get() !== 'DOMICILIO' || pedido.clienteId === 'CONSUMIDOR_FINAL') {
      return null
    }
    const [clientePre, negocioPre] = await Promise.all([
      this.clienteRepo.findById(pedido.clienteId),
      pedido.negocioId ? this.clienteRepo.findNegocioById(pedido.negocioId) : Promise.resolve(null),
    ])
    const hayCoords =
      (negocioPre?.lat != null && negocioPre?.lng != null) ||
      (clientePre?.lat != null && clientePre?.lng != null)
    if (hayCoords) return null

    const efectivoLink = (negocioPre?.linkUbicacion ?? clientePre?.linkUbicacion) || null
    if (!efectivoLink) return null

    return this.resolverCoordsDeLink(efectivoLink)
  }
}
