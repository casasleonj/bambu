import type { DesgloseCobros, FiadoDelDia, GastoDelDia, PagoPorConfirmarDetalle } from '@/lib/cierre-desglose-cobros'
import type { AbonoDelDia, CorreccionDelDia } from '@/lib/cobro-cartera'
import type { FiadoAlCorteDelDia } from '@/lib/fiado-al-corte-dia'
import type { ReporteJefes } from '@/lib/reporte-jefes'
export interface VentaPorOrigen {
  origen: string
  total: number
  count: number
}

export interface FacturaResumen {
  numero: string
  cliente?: string
  total: number
  saldo: number
  estado: string
}

export interface GastoCategoria {
  categoria: string
  total: number
  cantidad: number
}

export interface EmbarqueResumen {
  numero: number
  repartidor?: string
  ruta?: string
  pacasAgua: number
  pacasHielo: number
  devueltasAgua: number
  devueltasHielo: number
  rotasAgua: number
  rotasHielo: number
  estado: string
}

export interface ArqueoDenominacion {
  valor: number
  cantidad: number
  subtotal: number
}

export interface CierreData {
  huellaEfectivo?: string
  baseArqueo?: { valor: number; actualizadaAt: string } | null
  correccionesGastos?: { total: number; filas: Array<{
    id: string; gastoId: string; revision: number; tipo: string; montoAnterior: string | number; montoNuevo: string | number;
    metodoAnterior: string | null; metodoNuevo: string | null; motivo: string; createdAt: string;
    gasto: { descripcion: string; fecha: string };
  }> }
  // Financiero
  numPedidos: number
  totalVentas: number
  cobrado: number
  cobroVentasHoy: number
  cobroCartera: number
  /** #601: parte de `cobroCartera` recibida en efectivo (abonos independientes menos ajustes). */
  cobroCarteraEfectivo?: number
  /** #570: abonos de deudas de trabajadores recibidos hoy en efectivo (entran a la caja física). */
  abonosDeudaEfectivo?: number
  /** #570: abonos de deudas de trabajadores por transferencia/Nequi/Daviplata (informativo, no suma a la caja). */
  abonosDeudaOtrosMedios?: number
  abonosDeuda?: Array<{ id: string; monto: number; metodo: string; fecha: string; trabajador: string; registradoPor: string | null }>
  /** #601: efectivo que entró en la caja hoy (pagos + abonos en efectivo). */
  cobroEfectivoHoy?: number
  /** #601: dinero que llegó por Nequi, transferencia, Daviplata o bono (no está en la caja). */
  cobroDigitalHoy?: number
  /**
   * #1142: parte de `cobroVentasHoy` que está `CONFIRMADO` — dinero que el
   * sistema puede afirmar que entró. Es la única cifra que se muestra como
   * «cobrado». Ausente en cierres guardados antes de este cambio.
   */
  cobroConfirmadoHoy?: number
  /**
   * #1142: parte de `cobroVentasHoy` que sigue `REPORTADO`/`DISCREPANTE` — se
   * informa aparte y nunca se suma al confirmado.
   */
  cobroPorConfirmarHoy?: number
  /** #601: guardado al cerrar (cierres nuevos). Los cierres anteriores no lo tienen. */
  efectivoEsperado?: number
  abonosIndependientes?: number
  ajustesDeCobros?: number
  fiado: number
  totalNotasCredito: number
  ventasDePedidosDelDia?: number
  /** #656: original comercial antes de distinguir entrega; los cierres anteriores no lo traen. */
  valorComercialPedidosDelDia?: number
  parcialesPorConciliar?: { pedidoId: string; numero: number }[]
  notasCreditoVentasAnteriores?: number
  notasCreditoSinAjusteVentas?: number
  /**
   * #885 / #1029 HU-01: presente cuando `totalVentas` es «Entregado hoy» (lo que salió ese día,
   * aunque el pedido se haya creado otro día). Ausente en cierres guardados con la regla anterior
   * (por fecha del pedido): esos se muestran como «Ventas del día» con su definición original.
   */
  reglaVentas?: 'ENTREGA'
  /** #885: salió hoy de pedidos creados hoy. */
  entregadoPedidosDelDia?: number
  /** #885: salió hoy de pedidos creados otros días. */
  entregadoPedidosAnteriores?: number
  /** #885: notas de crédito que corrigen entregas de días anteriores (se restan hoy). */
  notasCreditoEntregasAnteriores?: number
  /** #885: valor de los pedidos creados hoy que aún no salen (no suma). */
  pendientePedidosDelDia?: number
  /** #885: entregas de hoy sin un precio claro (no se sumaron a «Entregado hoy»). */
  entregadoSinPrecio?: { pedidoId: string; numero: number; unidades: number }[]
  // ADR-PAGO-REPORTADO-CONFIRMADO-001 §6 — informativo, no altera netoCaja.
  porConfirmar?: {
    total: number
    count: number
    porMetodo: Partial<Record<'EFECTIVO' | 'TRANSFERENCIA' | 'NEQUI' | 'DAVIPLATA' | 'BONO', number>>
    diasPreviosCount: number
    diasPreviosTotal: number
    /** #631: detalle de los pagos por confirmar (cierres anteriores a este cambio no lo traen). */
    detalleHoy?: PagoPorConfirmarDetalle[]
    detalleDiasPrevios?: PagoPorConfirmarDetalle[]
  }
  /** #631: de dónde viene lo cobrado y a quién se fió (cierres anteriores no lo traen). */
  desgloseCobros?: DesgloseCobros
  fiadosDelDia?: FiadoDelDia[]
  /** #796 fase 2: solo al consultar un día anterior a hoy. Fiado al corte (fin del día de Bogotá) y lo que sigue pendiente hoy. */
  fiadoAlCorte?: FiadoAlCorteDelDia
  /** #646: cada gasto del día (descripción, categoría, hora, quién registró, importe). */
  gastosDelDia?: GastoDelDia[]
  /** #646: cuáles son los abonos (suman) y las correcciones (restan) de cobros del día. */
  abonosDelDia?: { abonos: AbonoDelDia[]; correcciones: CorreccionDelDia[] }
  /** #631: ¿quien consulta puede confirmar pagos digitales? Si no, quién los confirma. */
  confirmaPagos?: { puede: boolean; nombre: string | null }
  /** #1264: notas internas, unidas por ID al pago canónico de esta caja (abierta o cerrada).
   *  Solo ADMIN/CONTADOR; nunca son parte de la proyección imprimible. */
  observacionesComision?: import('@/lib/observacion-pago').ObservacionPagoCierre[]
  /** #1264: observaciones internas de nóminas pagadas del día (solo efectivo dentro de caja). Solo ADMIN/CONTADOR. */
  observacionesNomina?: { nominaId: string; observacion: string }[]
  /** #1264: observación general del cierre (solo al consultar esa fecha; solo ADMIN/CONTADOR). */
  observacion?: string | null

  // Métodos
  efectivo: number
  /** #1145: parte de `efectivo` que el repartidor recibió en la calle; puede no estar en el
   *  cajón. Ausente en cierres guardados antes del cambio — no se asume 0. */
  efectivoEnReparto?: number
  transferencia: number
  nequi: number
  daviplata: number
  bono: number

  // Origen
  ventasPorOrigen: VentaPorOrigen[]
  /**
   * #1029 HU-04: presente cuando `ventasPorOrigen` es lo entregado ese día por tipo de venta y
   * suma igual a `totalVentas` (menos las correcciones de entregas anteriores). Ausente en cierres
   * guardados antes: allí `ventasPorOrigen` son los pedidos creados ese día y se muestran como se guardaron.
   */
  reglaVentasPorOrigen?: 'ENTREGA'

  // Facturas
  facturasEmitidas: number
  facturasPagadasCount: number
  facturasPagadasTotal: number
  facturasPorCobrarCount: number
  facturasPorCobrarTotal: number
  facturasParcialCount: number
  facturasParcialTotal: number
  facturasAnuladasCount: number
  facturas: FacturaResumen[]

  // Gastos
  totalGastos: number
  gastosCajaCalculados?: number
  gastosEfectivo?: number
  gastosDigitales?: number
  gastosFueraDeCaja?: number
  gastosSinMedio?: number
  gastosSinMedioOperativos?: number
  gastosPorCategoria: GastoCategoria[]

  // Embarques
  embarques: EmbarqueResumen[]

  // Pedidos perdidos
  pedidosCanceladosCount: number
  pedidosCanceladosTotal: number
  pedidosNoEntregadosCount: number
  pedidosNoEntregadosTotal: number
  pedidosAnuladosCount: number
  pedidosAnuladosTotal: number

  // Clientes
  clientesNuevos: number

  // Descuentos
  descuentosRepartidorTotal: number
  descuentosRepartidorCount: number
  descuentos: { monto: number; motivo: string; repartidor?: string }[]

  // Stock
  aguaVendida: number
  hieloVendido: number
  botellonVendido: number
  bolsaAguaVendida: number
  bolsaHieloVendida: number
  /** #650 (2b): pedidos cuyas unidades no se pudieron repartir por día (se cuentan en el día de creación). */
  unidadesAproximadas?: { pedidoId: string; numero: number | null; fechaCreacion: string; unidades: { agua: number; hielo: number; botellon: number; bolsaAgua: number; bolsaHielo: number } }[]
  /** true si falló el reparto por día y se muestran las cifras por fecha de creación. */
  unidadesError?: boolean
  produccion: {
    stockIniAgua: number
    stockIniHielo: number
    prodAgua: number
    prodHielo: number
    /** #1207: `null` = la última producción del día no trae conteo final («Aún no se cuenta»). */
    stockFinAgua: number | null
    stockFinHielo: number | null
    comSelladorAgua: number
    comSelladorHielo: number
    comSelladorBotellon?: number
    comSellTotal: number
    /** #645: pérdidas del día (filtradas, merma = rotas, consumo interno) y botellones llenados */
    filtradasAgua?: number
    rotasAgua?: number
    consumoInternoAgua?: number
    filtradasHielo?: number
    rotasHielo?: number
    consumoInternoHielo?: number
    botellonesLlenados?: number
    /** #618: inventario de botellones llenos */
    stockIniBotellon?: number
    stockFinBotellon?: number
    comRepartidorAgua: number
    comRepartidorHielo: number
    comRepartTotal: number
  } | null
  /** #1029 HU-03-B: de dónde sale el inventario final de cada producto (último conteo − salidas + entradas). */
  inventario?: import('@/lib/inventario-cierre').InventarioCierre
  inventarioUbicaciones?: import('@/lib/cierre-inventario-ubicaciones').InventarioUbicaciones
  /** #1029 HU-03-B: ajustes de revisión de casos que entraron este día. */
  ajustesInventario?: { agua: number; hielo: number; botellon: number }
  /** #645: una fila por producción registrada ese día */
  producciones?: { id: string; turno: string; trabajadorId: string; trabajador: string; prodAgua: number; prodHielo: number; botellonesLlenados: number }[]
  /** #545: stock inicial (último cierre o Config) para días sin producción registrada */
  stockInicialSugerido?: { stockIniAgua: number; stockIniHielo: number; stockIniBotellon?: number; incertidumbreProduccion?: Partial<Record<'PACA_AGUA'|'PACA_HIELO'|'BOTELLON',string>> }

  // #499: comisiones del día calculadas por el servidor (repartidores con lo pagado y lo pendiente + sellador)
  comisionesAuto?: {
    pagosCaja?: import('@/lib/comision-pagada').PagoComisionCaja[]
    pagosSinFechaVerificada?: number
    sellador: number
    /** #645: comisión de cada sellador del día con lo pagado y lo pendiente */
    selladores?: { trabajadorId: string; nombre: string; total: number; pagado: number; pendiente: number; detalle: { producto: string; unidades: number; comision: number }[]; equipo?: import('@/lib/comision-pagada').ComisionSelladorDia['equipo']; redondeo?: import('@/lib/redondeo-pago').RedondeoTrabajadorDia }[]
    pagadoRepartidores: number
    total: number
    repartidores: ({ trabajadorId: string; nombre: string; total: number; pagado: number; pendiente: number; redondeo?: import('@/lib/redondeo-pago').RedondeoTrabajadorDia } & Partial<import('@/lib/comision-repartidor-calculo').ComisionRepartidor>)[]
  }

  // #644: sueldos fijos con fecha de pago cumplida y sin pagar
  sueldosQueTocan?: { trabajadorId: string; nombre: string; rol: string; fecha: string; monto: number; fueraDeCaja: boolean; /** #1029: saldo de redondeo (positivo: a su favor). Ausente en respuestas antiguas. */ saldoRedondeo?: number }[]

  // Cierre
  netoCaja: number
  baseDia?: number
  comisiones?: number
  /** Consulta actual separada: las cifras originales del cierre guardado se conservan. */
  conciliacionComisiones?: {
    original: number
    actual: number
    diferencia: number
    pagosCaja: import('@/lib/comision-pagada').PagoComisionCaja[]
    sinFechaVerificada: number
    /** #834: correcciones de día real hechas después de cerrar este día; explican la diferencia. */
    correccionesPosteriores?: import('@/lib/comision-pagada').CorreccionPosteriorAlCierre[]
  }
  salarios?: number

  // Fecha
  fecha: string

  // Arqueo (si el día ya fue cerrado)
  arqueo?: Record<string, number> | null
  totalContado?: number | null
  diferenciaArqueo?: number | null

  // Cierre metadata
  horaCierre?: string | null
  /** #1183: Reporte Jefes del corte guardado (solo en un día cerrado); mismo modelo que el PDF. */
  reporteJefes?: ReporteJefes

  // Post-cierre transactions
  postCierre?: {
    pedidos: {
      id: string
      numero: number
      cliente?: string
      total: number
      totalPagado: number
      saldo: number
      estadoEntrega: string
      origen: string
      pagos: { metodo: string; monto: number }[]
    }[]
    embarques: {
      numero: number
      repartidor?: string
      ruta?: string
      pacasAgua: number
      pacasHielo: number
      estado: string
    }[]
    gastos: {
      categoria: string
      descripcion: string
      monto: number
    }[]
    /** Anotados tras el cierre, con fecha efectiva anterior. Informativo, nunca efectivo adicional. */
    gastosRetroactivos?: import('@/lib/cierre-gastos-retroactivos').GastoRetroactivoDelCierre[]
    /** #1222: cobros registrados después del cierre, cada uno una vez (misma regla de la caja). */
    cobros?: import('@/lib/cobros-post-cierre').CobrosPostCierre
  } | null
}
