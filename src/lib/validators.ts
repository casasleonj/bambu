import { NotificationEventType } from '@prisma/client'
import { errorDeclaracionFechaVentaLibre } from '@/lib/declaracion-fecha-venta-libre-630'
import { categoriaGastoValida, normalizarCategoriaGasto } from '@/lib/gastos-categorias'
import { UnitPrice, MAX_UNIT_PRICE } from '@/shared/domain/unit-price'
import { cantidadesRegaloValidas } from '@/shared/domain/cantidades-regalo'
import { z } from "zod";
import { MEDIOS_GASTO } from '@/lib/gastos-medios'
import { fechaGastoValida } from '@/lib/fecha-gasto'
import { validarPlanPago } from '@/lib/sueldos-fijos'
import { importeFiadoSchema, metodoFiadoSchema, sumarCobroFiado } from './fiados-cobro'
import { normalizarTelefono } from "./telefono";

const TelefonoRequeridoSchema = z.preprocess(
  (v) => normalizarTelefono(String(v ?? "")),
  z.string().min(7, "Teléfono inválido").max(20)
)

const TelefonoOpcionalSchema = z.preprocess(
  (v) => (v === undefined || v === "" ? undefined : normalizarTelefono(String(v))),
  z.string().min(7, "Teléfono inválido").max(20).optional()
)

const TelefonoOpcionalSinMinSchema = z.preprocess(
  (v) => (v === undefined || v === "" ? undefined : normalizarTelefono(String(v))),
  z.string().max(20).optional()
)

// FIX M2-XSS: solo permitir URLs http/https. Zod .url() acepta javascript:,
// data:, etc., que son vectores XSS si se renderizan en href.
export const SafeUrlSchema = z.string().refine(
  (val) => {
    if (!val) return true
    try {
      const url = new URL(val)
      return url.protocol === 'http:' || url.protocol === 'https:'
    } catch {
      return false
    }
  },
  { message: 'El link debe ser una URL http o https válida' }
)

// ====================
// NUEVOS ENUMS
// ====================

export const OrigenPedidoSchema = z.enum(['PEDIDO', 'VENTA_RAPIDA', 'VENTA_LIBRE'])
export const EstadoEntregaSchema = z.enum(['PENDIENTE', 'EN_RUTA', 'ENTREGADO', 'NO_ENTREGADO', 'CANCELADO', 'ANULADO'])
export const EstadoPagoSchema = z.enum(['PENDIENTE', 'PARCIAL', 'PAGADO', 'ANTICIPADO', 'VENCIDO', 'ANULADO'])

// ====================
// PEDIDO ITEM (nuevo)
// ====================

/** Una línea por producto: las cantidades legacy, la entrega y N2 identifican la línea por producto. */
export const itemsSinProductosDuplicados = (items: Array<{ producto: string }>, ctx: z.RefinementCtx) => {
  const vistos = new Set<string>()
  for (const [idx, it] of items.entries()) {
    if (vistos.has(it.producto)) {
      ctx.addIssue({ code: 'custom', path: [idx, 'producto'], message: `Producto duplicado: ${it.producto}. Use una sola línea por producto.` })
    }
    vistos.add(it.producto)
  }
}

export const PrecioUnitarioSchema = z.number().min(0).max(MAX_UNIT_PRICE).refine(value => {
  try { UnitPrice.fromDecimal(value); return true } catch { return false }
}, { message: 'El precio admite hasta 6 decimales.' })

export const PedidoItemSchema = z.object({
  producto: z.enum(['PACA_AGUA', 'PACA_HIELO', 'BOTELLON', 'BOLSA_AGUA', 'BOLSA_HIELO']),
  cantidad: z.coerce.number().int().min(0),
  cantidadRegalo: z.number().int().min(0).max(2147483647).optional(),
  motivoRegalo: z.string().trim().min(1).max(500).optional(),
  precioManual: PrecioUnitarioSchema.optional().refine(
    val => val === undefined || val > 0,
    { message: 'Precio manual debe ser mayor a 0' }
  ),
}).refine(i => cantidadesRegaloValidas(i.cantidad, i.cantidadRegalo ?? 0), {
  path: ['cantidadRegalo'], message: 'El regalo requiere unidades con precio y una cantidad física válida.',
})

// ====================
// CREAR PEDIDO (actualizado)
// ====================

export const PedidoCreateSchema = z.object({
  // FIX H1-3: trim() antes de min(1) para rechazar IDs con solo espacios.
  // Antes z.string().min(1) aceptaba "   " (length 3, no vacío).
  // trim() corre en Zod antes de validar constraints, por lo que
  // "   " → "" → rechazado por min(1).
  clienteId: z.string().trim().min(1),
  negocioId: z.string().trim().min(1).optional(),
  canal: z.enum(['PUNTO', 'DOMICILIO']).optional().default('DOMICILIO'),
  origen: OrigenPedidoSchema.optional().default('PEDIDO'),
  items: z.array(PedidoItemSchema).min(1, 'Agrega al menos un producto').superRefine(itemsSinProductosDuplicados),
  preciosManuales: z.record(z.string(), PrecioUnitarioSchema).optional(),
  // #925: importe visible al confirmar; el commit detecta cambios sin cobrar a otro precio.
  precioEsperado: z.number().finite().min(0).optional(),
  // #925: impedir diferencias por SKU que se compensen en el total.
  preciosEsperados: z.array(z.object({
    producto: z.enum(['PACA_AGUA', 'PACA_HIELO', 'BOTELLON', 'BOLSA_AGUA', 'BOLSA_HIELO']),
    precio: PrecioUnitarioSchema,
    origen: z.enum(['manual', 'cliente', 'volumen', 'base', 'recogida']),
  })).min(1).optional(),
  pagos: z.array(
    z.object({
      metodo: z.enum(['EFECTIVO', 'TRANSFERENCIA', 'NEQUI', 'DAVIPLATA', 'BONO']),
      monto: z.coerce.number().min(0),
    })
  ).optional(),
  obs: z.string().max(500).optional(),
  fechaEntrega: z.string().optional(),
  /** #836 F2b: hora acordada HH:MM (Bogotá). Solo ordena/agrupa; requiere `fechaEntrega`. */
  entregaNoAntesDe: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'La hora debe tener formato HH:MM').optional(),
  /** #353: recoger el botellón donde el cliente; solo domicilio con botellón (lo valida el caso de uso). */
  recogerBotellon: z.boolean().optional(),
  // Snapshot de dirección puntual del pedido (no toca Cliente/Negocio) —
  // ver CrearPedidoUseCase.
  direccionEntrega: z.string().max(200).optional(),
  barrioEntrega: z.string().max(100).optional(),
  // Ubicación del DESTINO del pedido (≠ GPS de comprobación de entrega). Juntas
  // o ninguna: el use case rechaza un par a medias/inválido (422).
  entregaLat: z.number().min(-90).max(90).optional().nullable(),
  entregaLng: z.number().min(-180).max(180).optional().nullable(),
  // Offline-first: id generado por el cliente para dedup si se encola
  offlineId: z.string().optional(),
  // #408: el usuario confirmó que esta venta NO es una repetida de la anterior. Solo deja rastro; no cambia el cálculo.
  ventaRepetidaConfirmada: z.boolean().optional(),
  // #426: guardar la ubicación del pedido (entregaLat/entregaLng) como ubicación de la tienda o del cliente.
  // `reemplazar` solo si el usuario eligió pisar la que ya tenía. Sin este campo no se guarda nada.
  guardarUbicacion: z.object({ reemplazar: z.boolean().optional() }).optional(),
  // TEMPORAL-SIN-EMBARQUE(#535): «venta en ruta» — el ADMIN registra la venta que un
  // repartidor hizo en la calle. `vendidoPorId` queda como `Pedido.entregadoPorId`;
  // solo vale en una venta rápida a domicilio y solo con la gestión directa encendida.
  vendidoPorId: z.string().trim().min(1).optional(),
  promesaPagoFecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha de promesa inválida').optional(),
  // G6/ventaRapida→origen (decisión PO 2026-09-06): `ventaRapida: boolean`
  // salió del contrato — el cliente manda `origen` explícito (arriba).
  // ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001: solo aplica a venta rápida.
  // `false` → "entregar después" (queda PENDIENTE + ANTICIPADO si va prepago).
  // Gated por NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR en el route.
  entregado: z.boolean().optional(),
  // `tipo` removido (G6, ADR-PEDIDO-ORIGEN-CANAL-001 — sale del contrato,
  // 100% derivado de `canal`, ningún caller vivo lo enviaba ni CrearPedidoUseCase lo leía).
  // G11 (decisión PO 2026-09-06, "B. Nueva demanda"): referencia opcional al
  // Pedido que originó esta nueva demanda, para trazabilidad.
  pedidoOrigenId: z.string().optional(),
  productos: z.object({
    pacaAgua: z.coerce.number().int().min(0).optional(),
    pacaHielo: z.coerce.number().int().min(0).optional(),
    botellon: z.coerce.number().int().min(0).optional(),
    bolsaAgua: z.coerce.number().int().min(0).optional(),
    bolsaHielo: z.coerce.number().int().min(0).optional(),
  }).optional(),
  clienteNuevo: z.object({
    nombre: z.string().min(1),
    apellido: z.string().optional(),
    telefono: TelefonoRequeridoSchema,
    direccion: z.string().optional(),
    barrio: z.string().optional(),
    fuente: z.string().optional(),
  }).optional(),
  actualizarCliente: z.object({
    direccion: z.string().min(1),
    barrio: z.string().min(1),
  }).optional(),
  // F2 (Excepciones de Crédito): ver VentaLibreSchema.excepcionId.
  excepcionId: z.string().optional(),
});

// ====================
// PREVIEW DE PEDIDO (Fase 4 — prerequisito del blueprint, BRECHA §9.1)
// ====================

/**
 * Subconjunto de PedidoCreateSchema para POST /api/pedidos/preview.
 * SIN campos de persistencia. origen ∈ {PEDIDO, VENTA_RAPIDA} — VENTA_LIBRE
 * queda fuera de esta brecha (docs/pedidos/02-api-contract-pedidos.md).
 * z.object() descarta claves desconocidas por defecto — eso cubre el test
 * "descarta campos de persistencia".
 */
export const PreviewPedidoSchema = z.object({
  clienteId: z.string().trim().min(1).optional(),
  /** B-19 (#346): cliente que se creará en el commit; el preview no lo persiste. */
  // Mismo esquema que el commit (`PedidoCreateSchema.clienteNuevo`): el teléfono
  // se NORMALIZA igual, así el dedup por teléfono del preview coincide con el del commit.
  clienteNuevo: z.object({
    nombre: z.string().min(1),
    apellido: z.string().optional(),
    telefono: TelefonoRequeridoSchema,
    direccion: z.string().optional(),
    barrio: z.string().optional(),
    fuente: z.string().optional(),
  }).optional(),
  negocioId: z.string().trim().min(1).optional(),
  canal: z.enum(['PUNTO', 'DOMICILIO']).optional().default('DOMICILIO'),
  origen: z.enum(['PEDIDO', 'VENTA_RAPIDA']).optional().default('PEDIDO'),
  /** #353: mismo significado que en la creación. */
  recogerBotellon: z.boolean().optional(),
  items: z.array(PedidoItemSchema).min(1, 'Agrega al menos un producto').superRefine(itemsSinProductosDuplicados),
  pagos: z.array(
    z.object({
      metodo: z.enum(['EFECTIVO', 'TRANSFERENCIA', 'NEQUI', 'DAVIPLATA', 'BONO']),
      monto: z.number().min(0),
    }),
  ).optional(),
  entregado: z.boolean().optional(),
  /** snapshot de dirección/barrio del pedido → suficiencia de entrega. */
  direccionEntrega: z.string().max(500).optional().nullable(),
  barrioEntrega: z.string().max(200).optional().nullable(),
  entregaLat: z.number().min(-90).max(90).optional().nullable(),
  entregaLng: z.number().min(-180).max(180).optional().nullable(),
  pedidoOrigenId: z.string().optional(),
  /** #542: «venta en ruta» (la vendió un repartidor en la calle): la dirección de entrega es opcional. */
  ventaEnRuta: z.boolean().optional(),
  /** #408: clave del borrador (la misma que luego viaja como offlineId al guardar): el reintento del mismo borrador no es una venta repetida. El preview sigue siendo de solo lectura. */
  borradorId: z.string().min(8).max(100).optional(),
  /** modo edición: preview de un PUT declarativo sobre un pedido existente. */
  pedidoId: z.string().trim().min(1).optional(),
  // F2 (Excepciones de Crédito): ver VentaLibreSchema.excepcionId.
  excepcionId: z.string().optional(),
}).refine((d) => Boolean(d.clienteId) || Boolean(d.clienteNuevo), {
  message: 'Indica el cliente o los datos del cliente nuevo',
  path: ['clienteId'],
});

// ====================
// ENTREGA (nuevo)
// ====================

/**
 * TEMPORAL-SIN-EMBARQUE(#472): cuerpo de `POST /api/pedidos/[id]/gestion-admin/entrega`.
 * Esquema propio: la entrega normal exige `embarqueId` para todo cobro (ADR de
 * captura de pago) y la oficina registra el dinero sin embarque.
 */
export const EntregaOficinaSchema = z.object({
  // Obligatorio: es la clave de idempotencia de un comando de administrador.
  offlineId: z.string().min(8, 'Falta la clave de idempotencia').max(100),
  itemsEntregados: z.array(z.object({
    producto: z.string().min(1),
    cantidad: z.number().int().min(0),
    cantidadRegalo: z.number().int().min(0).max(2147483647).optional(),
  })).min(1, 'Indica qué se entregó'),
  repartidorId: z.string().min(1).optional(),
  recibioDinero: z.enum(['REPARTIDOR', 'OFICINA']).optional(),
  pagos: z.array(z.object({
    metodo: z.enum(['EFECTIVO', 'TRANSFERENCIA', 'NEQUI', 'DAVIPLATA', 'BONO']),
    monto: z.number().positive('El monto debe ser mayor que cero'),
  })).optional(),
  fechaEntrega: z.string().datetime().optional(),
  // #516: una fecha elegida sin hora no acredita el mediodía convencional.
  precisionFecha: z.enum(['DIA','INSTANTE']).optional(),
  nota: z.string().max(500, 'La nota es muy larga').optional(),
  // YYYY-MM-DD (fecha de calendario de Bogotá).
  promesaPagoFecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha de promesa inválida').optional(),
})

// TEMPORAL-SIN-EMBARQUE(#472): corrección de canal de un pedido abierto por el ADMIN.
export const CorregirCanalSchema = z.object({
  offlineId: z.string().min(8, 'Falta la clave de idempotencia').max(100),
  canal: z.enum(['PUNTO', 'DOMICILIO']),
  precios: z.enum(['CONSERVAR', 'RECALCULAR']).default('CONSERVAR'),
  motivo: z.string().trim().min(3, 'Escribe el motivo de la corrección').max(500, 'El motivo es muy largo'),
  /** `true` = solo calcula el impacto, sin escribir nada. */
  vistaPrevia: z.boolean().optional(),
})

export const EntregaSchema = z.object({
  // pedidoId is intentionally NOT required here — the route uses params.id from
  // the URL path (/api/pedidos/[id]/entrega). Kept as optional for clients
  // that still send it (backward compat) but ignored by the server.
  pedidoId: z.string().optional(),
  itemsEntregados: z.array(z.object({
    producto: z.string(),
    cantidad: z.number().int().min(0),
    cantidadRegalo: z.number().int().min(0).max(2147483647).optional(),
  })).optional(),
  // #429: la hoja nueva exige la misma versión de cantidades que vio el repartidor.
  cantidadesEsperadas: z.array(z.object({
    producto: z.string(), cantPedido: z.number().int().nonnegative(),
    cantEntrega: z.number().int().nonnegative(),
    cantRegaloPedido: z.number().int().nonnegative(),
    cantRegaloEntrega: z.number().int().nonnegative(),
    precio: z.number().nonnegative().optional(),
  })).optional(),
  saldoEsperado: z.number().nonnegative().optional(),
  clienteEsperado: z.string().min(1).optional(),
  // #429/#451: consentimiento observado en la calle. No autoriza la reducción.
  reduccionSolicitada: z.object({
    aceptadoPor: z.string().trim().min(2).max(120),
    motivo: z.string().trim().min(3).max(500),
  }).optional(),
  pagos: z.array(z.object({
    metodo: z.string(),
    monto: z.number().min(0),
  })).optional(),
  // ADR-PAGO-EMBARQUE-CAPTURA-001: embarque en el que el repartidor capturó
  // físicamente el pago. OBLIGATORIO si `pagos` trae montos > 0 (ver
  // superRefine). `null`/ausente solo válido cuando no hay cobro.
  embarqueId: z.string().optional(),
  // PR-1B (Adenda v1.2 §3.2): contexto FÍSICO de la entrega — la misión cuyo
  // vehículo sacó el producto. Distinto de `embarqueId` (misión que capturó
  // DINERO). Ausente = entrega en punto/oficina sin custodia de vehículo: no
  // genera `EmbarqueMovimiento.ENTREGA`. Exige `offlineId` (idempotencia).
  embarqueEntregaId: z.string().min(1).optional(),
  // El cliente retiró el pedido: entregado + suelto del embarque, sin salida física.
  clienteRetiro: z.boolean().optional(),
  // fotoEntrega size cap: 15MB covers a 10MB file with ~33% base64 overhead + buffer.
  // DoS protection: prevents a malicious client from sending 100MB+ payloads that
  // would crash JSON parsing or bloat the Postgres TEXT column.
  fotoEntrega: z.string().max(15 * 1024 * 1024, 'Foto demasiado grande (máx 15MB)').optional(),
  gpsLat: z.number().optional(),
  gpsLng: z.number().optional(),
  gpsAccuracy: z.number().optional(),
  gpsJustificacion: z.string().max(500, 'La justificación es muy larga').optional(),
  entregadoConGps: z.boolean().optional(),
  entregadoAt: z.string().datetime().optional(),
  codigoVisita: z.string().optional(),
  // Offline-first: dedup si la request se encola y se reintenta
  offlineId: z.string().optional(),
}).superRefine((data, ctx) => {
  if (data.itemsEntregados?.some(i => i.cantidadRegalo !== undefined) && !data.offlineId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['offlineId'], message: 'Falta la clave de reintento de la entrega con regalos.' })
  }
  // ADR-PAGO-EMBARQUE-CAPTURA-001 §4.1: un pago de misión DEBE declarar el
  // embarque de captura. Nunca `null` silencioso.
  const tieneCobro = (data.pagos ?? []).some((p) => p.monto > 0)
  if (tieneCobro && !data.embarqueId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'PAGO_MISION_SIN_EMBARQUE: un cobro en la entrega debe declarar el embarque de captura',
      path: ['embarqueId'],
    })
  }
  if (data.clienteRetiro && data.embarqueEntregaId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'ENTREGA_CONTRADICTORIA: un pedido retirado por el cliente no puede declararse entregado por el vehículo',
      path: ['clienteRetiro'],
    })
  }
  // PR-1B: el evento físico se deduplica por clave estable de comando; sin
  // `offlineId` cada reintento inventaría una clave nueva y duplicaría la salida.
  if (data.embarqueEntregaId && !data.offlineId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'ENTREGA_FISICA_SIN_OFFLINE_ID: una entrega con contexto físico debe traer offlineId',
      path: ['offlineId'],
    })
  }
})

// ====================
// VENTA LIBRE (nuevo)
// ====================

export const VentaLibreSchema = z.object({
  clienteId: z.string().min(1),
  // #452: extra venta vinculada; el servidor deriva la cuenta del pedido original.
  pedidoOrigenId: z.string().min(1).optional(),
  negocioOrigenEsperado: z.string().min(1).nullable().optional(),
  totalEsperado: z.number().nonnegative().optional(),
  fechaExtra: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  horaExtra: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/).optional(),
  reasignacionEscasez: z.object({ candidatoId: z.string().min(1), recargaNoViable: z.literal(true), otraFechaNoAceptada: z.literal(true) }).optional(),
  items: z.array(PedidoItemSchema.refine(i => !i.cantidadRegalo, {
    message: 'Registra los regalos autorizados desde Pedidos; este flujo no concede regalos.', path: ['cantidadRegalo'],
  })).min(1),
  pagos: z.array(z.object({
    metodo: z.enum(['EFECTIVO', 'TRANSFERENCIA', 'NEQUI', 'DAVIPLATA', 'BONO']),
    monto: z.coerce.number().min(0),
  })).optional(),
  embarqueId: z.string().min(1),
  obs: z.string().optional(),
  // ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001: `true` (o ausente) = "entregar ahora"
  // (histórico); `false` = "entregar después" → el pedido queda PENDIENTE +
  // ANTICIPADO (si va prepago) y `embarqueId=null` (entra al planificador). El
  // gate real es el flag NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR en el route.
  entregado: z.boolean().optional(),
  // fotoEntrega: obligatoria SOLO si se entrega ahora (size cap anti-DoS).
  fotoEntrega: z.string()
    .max(15 * 1024 * 1024, 'Foto demasiado grande (máx 15MB)')
    .optional(),
  // GPS de COMPROBACIÓN (dónde estaba el repartidor al vender). NUNCA es el
  // destino de una entrega posterior: ese va en `entregaLat/entregaLng` o en
  // `direccionEntrega`.
  gpsLat: z.number(),
  gpsLng: z.number(),
  // DESTINO de la entrega posterior (`entregado:false`). Se exige dirección
  // escrita O ubicación utilizable; barrio solo no basta. Ignorado si la
  // mercancía ya se entregó en el acto.
  direccionEntrega: z.string().max(200).optional(),
  barrioEntrega: z.string().max(100).optional(),
  entregaLat: z.number().min(-90).max(90).optional().nullable(),
  entregaLng: z.number().min(-180).max(180).optional().nullable(),
  offlineId: z.string(),
  // FASE 7 (ADR-OFFLINE-001, §11): timestamps opcionales de la venta.
  occurredAt: z.string().datetime().optional(),
  capturedAt: z.string().datetime().optional(),
  // FIX CRITICAL (C-INT-1): Accept additional fields that VentaRapidaForm
  // sends. The form is currently an orphan (no page in production uses it),
  // but extending the schema ensures the form is "API-compatible" if
  // wired in the future. The server uses the values from the original
  // `items`/`pagos` fields; `canal`/`origen` are stored in the obs if
  // needed but otherwise ignored server-side. `tipo` removed (G6,
  // ADR-PEDIDO-ORIGEN-CANAL-001 — sale del contrato, 100% derivado de canal).
  // `ventaRapida: boolean` removido (G6/ventaRapida→origen, decisión PO
  // 2026-09-06) — reemplazado por `origen` explícito.
  canal: z.enum(['PUNTO', 'DOMICILIO']).optional(),
  origen: z.enum(['PEDIDO', 'VENTA_RAPIDA']).optional(),
  preciosManuales: z.record(z.string(), PrecioUnitarioSchema).optional(),
  total: z.number().optional(),
  clienteNuevo: z.object({
    nombre: z.string().min(1).max(100).optional(),
    telefono: TelefonoOpcionalSchema,
    direccion: z.string().max(200).optional(),
    barrio: z.string().max(100).optional(),
  }).optional(),
  // F2 (Excepciones de Crédito): id de una PedidoExcepcionCredito AUTORIZADA
  // que el caller afirma tener para esta operación puntual. Se valida (y se
  // consume, una sola vez) del lado del servidor — ver GetFiadoStatusUseCase.
  excepcionId: z.string().optional(),
}).superRefine((data, ctx) => {
  // "Entregar ahora" exige foto (contrato histórico); "entregar después" no.
  if (data.entregado !== false && (!data.fotoEntrega || data.fotoEntrega.length === 0)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Foto de entrega obligatoria', path: ['fotoEntrega'] })
  }
})

// ====================
// ANULAR (nuevo)
// ====================

export const AnularSchema = z.object({
  motivo: z.string().min(1, 'El motivo es obligatorio'),
  devolverStock: z.boolean().default(false),
  // Offline-first: dedup si la request se encola y se reintenta
  offlineId: z.string().optional(),
  // #1029 HU-05: decisión del ADMIN sobre la comisión y huella del impacto que revisó.
  decisionComision: z.enum(['CONSERVA', 'NO_CORRESPONDE']).optional(),
  impactoToken: z.string().max(64).optional(),
})

// ====================
// CANCELAR (nuevo)
// ====================

export const CancelarSchema = z.object({
  motivo: z.string().optional(),
  // Offline-first: dedup si la request se encola y se reintenta
  offlineId: z.string().optional(),
})

// ====================
// CONFIRMACIÓN DE PAGO (ADR-PAGO-REPORTADO-CONFIRMADO-001)
// ====================

export const ConfirmarPagoSchema = z
  .object({
    resultado: z.enum(['CONFIRMADO', 'DISCREPANTE']),
    // Nota de investigación — vive en el ResponsibilityCase, no en Pago.
    nota: z.string().trim().max(1000).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.resultado === 'DISCREPANTE' && (!data.nota || data.nota.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'La nota es obligatoria cuando el resultado es DISCREPANTE',
        path: ['nota'],
      })
    }
  })

// ====================
// CORRECCIÓN DE ABONO (ADR-CORRECCION-MONETARIA-001)
// ====================

export const CorreccionAbonoSchema = z.object({
  tipo: z.enum(['MONTO', 'CLIENTE', 'FACTURA', 'NO_RECIBIDO']),
  // Solo relevante para tipo=MONTO (reversión parcial). Para el resto, el
  // servidor revierte el monto completo del abono. `> 0` y `<= abono.monto`
  // se validan en el route contra la fila real.
  montoRevertido: z.coerce.number().positive().optional(),
  motivo: z.string().trim().min(1, 'El motivo es obligatorio').max(1000),
  // Idempotencia offline-first (dedup real por DB vía correccionOfflineId @unique).
  correccionOfflineId: z.string().optional(),
})

// ====================
// ACTUALIZAR PEDIDO (actualizado)
// ====================

export const PedidoUpdateSchema = z.object({
  // LEGACY
  estado: z.enum(['PENDIENTE', 'EN_RUTA', 'ENTREGADO', 'NO_ENTREGADO', 'CANCELADO', 'ANULADO']).optional(),
  embarqueId: z.string().optional().nullable(),
  cPacaAguaEnt: z.coerce.number().int().min(0).optional(),
  cPacaHieloEnt: z.coerce.number().int().min(0).optional(),
  cBotellonFabEnt: z.coerce.number().int().min(0).optional(),
  cBotellonDomEnt: z.coerce.number().int().min(0).optional(),
  cBolsaAguaEnt: z.coerce.number().int().min(0).optional(),
  cBolsaHieloEnt: z.coerce.number().int().min(0).optional(),
  // NUEVOS
  estadoEntrega: EstadoEntregaSchema.optional(),
  estadoPago: EstadoPagoSchema.optional(),
  promesaPagoFecha: z.string().optional(),
  obs: z.string().max(500).optional().nullable(),
  actualizarCliente: z.object({
    direccion: z.string().min(1),
    barrio: z.string().min(1),
  }).optional(),
  // Snapshot de dirección puntual del pedido — ver PedidoCreateSchema.
  direccionEntrega: z.string().max(200).optional(),
  barrioEntrega: z.string().max(100).optional(),
  // Ubicación del destino: undefined = no se toca; ambas null = quitarla.
  entregaLat: z.number().min(-90).max(90).optional().nullable(),
  entregaLng: z.number().min(-180).max(180).optional().nullable(),
  items: z.array(PedidoItemSchema).superRefine(itemsSinProductosDuplicados).optional(),
  /** #353: marcar o quitar la recogida del botellón (solo oficina; el servidor revisa que no se haya recogido). */
  recogerBotellon: z.boolean().optional(),
  // Offline-first: dedup si la request se encola y se reintenta
  offlineId: z.string().optional(),
})

// ====================
// CLIENTE
// ====================

export const ClienteQuickCreateSchema = z.object({
  nombre: z.string().min(2, 'Nombre requerido'),
  apellido: z.string().optional(),
  telefono: TelefonoRequeridoSchema,
  direccion: z.string().min(3, 'Dirección requerida'),
  barrio: z.string().optional(),
  // Offline-first dedup (F-N5): si la request llega con un offlineId ya
  // existente, el server devuelve el cliente existente en vez de duplicar.
  offlineId: z.string().optional(),
})

export const ContactoAlternativoSchema = z.object({
  nombre: z.string().min(1, 'Nombre requerido'),
  telefono: TelefonoRequeridoSchema,
  relacion: z.string().optional(),
})

/**
 * Schema para PATCH /api/clientes/[id]/contactos/[contactoId].
 * Todos los campos son opcionales (PATCH parcial), pero al menos uno
 * debe estar presente. El cliente puede querer renombrar, cambiar la
 * relación, o corregir el teléfono.
 */
export const ContactoAlternativoUpdateSchema = z.object({
  nombre: z.string().min(1, "Nombre requerido").optional(),
  telefono: TelefonoOpcionalSchema,
  relacion: z.string().nullable().optional(),
}).refine(
  (data) => data.nombre !== undefined || data.telefono !== undefined || data.relacion !== undefined,
  { message: 'Debe enviar al menos un campo a actualizar' },
)

export const ClienteCreateSchema = z.object({
  nombre: z.string().min(1).max(100),
  apellido: z.string().max(100).optional(),
  telefono: TelefonoRequeridoSchema,
  fuente: z.preprocess(
    (val) => (val === '' ? undefined : val),
    z.string().max(100).optional()
  ),
  barrio: z.string().max(100).optional(),
  // F1-BARRIO-CANONICO: si se envía, el server resuelve el Barrio y
  // sincroniza `barrio` (texto legacy) con su nombre canónico — ver
  // src/lib/barrios/barrio-service.ts. `barrio` arriba sigue aceptándose
  // solo para compatibilidad con clientes que aún no migraron al selector.
  barrioId: z.string().min(1).optional(),
  direccion: z.string().max(200).optional(),
  referencia: z.string().max(200).optional(),
  linkUbicacion: SafeUrlSchema.optional().nullable(),
  // FASE 3 CONTRACT: el campo `contactos` ya no vive en el schema de Cliente.
  // Los contactos se gestionan exclusivamente via
  // POST /api/clientes/[id]/contactos y
  // PATCH/DELETE /api/clientes/[id]/contactos/[contactoId].
  preciosEspeciales: z.string().optional(),
  notas: z.string().max(500).optional(),
  limitePedidosFiados: z.coerce.number().int().min(1).max(20).optional(),
  verificado: z.boolean().optional(),
  bloqueado: z.boolean().optional(),
  // Offline-first: dedup key. Si el mismo offlineId llega de nuevo, el server
  // devuelve el cliente creado en lugar de duplicar.
  offlineId: z.string().optional(),
});

// FIX M3-VAL: no permitir mass assignment de campos internos / controlados
// por otros endpoints (verificado/bloqueado via PATCH, offlineId inmutable).
// strict() rechaza campos no declarados en lugar de strippearlos silenciosamente.
export const ClienteUpdateSchema = ClienteCreateSchema.omit({
  verificado: true,
  bloqueado: true,
  offlineId: true,
}).partial().extend({
  activo: z.boolean().optional(),
  updatedAt: z.string().datetime().optional(),
}).strict();

// ====================
// BARRIO CANÓNICO (F1 — ALS Barrio/Zona, ajuste aprobado)
// ====================

export const BarrioCreateSchema = z.object({
  nombre: z.string().trim().min(1, 'Nombre requerido').max(100),
});

/**
 * PATCH /api/barrios/[id] — cubre rename, archivado y reactivación.
 * Todos los campos opcionales pero al menos uno debe estar presente.
 */
export const BarrioUpdateSchema = z.object({
  nombre: z.string().trim().min(1, 'Nombre requerido').max(100).optional(),
  activo: z.boolean().optional(),
}).refine(
  (data) => data.nombre !== undefined || data.activo !== undefined,
  { message: 'Debe enviar al menos un campo a actualizar' },
);

// ====================
// ZONA TERRITORIAL (F3 — ALS/Plan Técnico Barrio/Zona/Distribución)
// ====================

export const ZonaCreateSchema = z.object({
  nombre: z.string().trim().min(1, 'Nombre requerido').max(100),
});

/**
 * PATCH /api/zonas/[id] — cubre rename, archivado y reactivación. Mismo
 * patrón que BarrioUpdateSchema.
 */
export const ZonaUpdateSchema = z.object({
  nombre: z.string().trim().min(1, 'Nombre requerido').max(100).optional(),
  activo: z.boolean().optional(),
}).refine(
  (data) => data.nombre !== undefined || data.activo !== undefined,
  { message: 'Debe enviar al menos un campo a actualizar' },
);

/**
 * POST /api/zonas/[id]/barrios — agrega un Barrio a una Zona.
 * Deliberadamente NO acepta `source` ni `createdBy`: `source` lo fija el
 * servidor ("USER" para esta ruta de administración) y `createdBy` sale de
 * la sesión autenticada — ninguno de los dos es un input de cliente
 * (instrucción explícita: el cliente no puede hacerse pasar por
 * SYSTEM/MIGRATION ni por otro usuario).
 */
export const ZonaBarrioAddSchema = z.object({
  barrioId: z.string().trim().min(1, 'barrioId requerido'),
  confirmOverlap: z.boolean().optional(),
});

// ====================
// BARRIO: ALIAS Y REFERENCIAS TERRITORIALES (F4 — fase separada de F1/F3)
// ====================

/**
 * POST /api/barrios/[id]/alias — bloqueo duro (409) si el texto ya
 * identifica a OTRO Barrio (nombre canónico, otro alias, o una referencia
 * de otro Barrio). Sub-recurso separado de `referencias` (no hay campo
 * `tipo` en ningún payload — el split de tabla BarrioAlias/BarrioReferencia
 * ya resuelve la distinción, la URL la hace explícita sin enum).
 */
export const BarrioAliasCreateSchema = z.object({
  texto: z.string().trim().min(1, 'Texto requerido').max(100),
});

/**
 * POST /api/barrios/[id]/referencias — compartible entre Barrios (nunca
 * bloquea contra otro Barrio), solo rechaza redundancia dentro del mismo.
 */
export const BarrioReferenciaCreateSchema = z.object({
  texto: z.string().trim().min(1, 'Texto requerido').max(100),
});

// ====================
// ABONO / GASTO / INSUMO / COMPRA / PRODUCCION / NOMINA / CIERRE
// ====================

export const AbonoCreateSchema = z.object({
  facturaId: z.string().min(1),
  clienteId: z.string().min(1),
  pedidoId: z.string().min(1).optional(),
  monto: z.coerce.number().positive(),
  metodoPago: z.enum(["EFECTIVO", "TRANSFERENCIA", "NEQUI", "DAVIPLATA", "BONO"]),
  // G1: dedup key. Un retry / doble-submit con el mismo offlineId retorna el
  // abono ya creado (deduped) sin re-aplicar dinero.
  offlineId: z.string().optional(),
});

export const MetodoPagoGastoSchema = z.enum(MEDIOS_GASTO, { message: 'Selecciona el método de pago del gasto' })

export const GastoCreateSchema = z.object({
  metodoPago: MetodoPagoGastoSchema,
  altaId: z.string().uuid().optional(),
  // #973: clave canónica de categorías operativas; NÓMINA conserva rechazo 422 en la API.
  categoria: z.string().refine(categoriaGastoValida, 'Categoría inválida').transform(normalizarCategoriaGasto),
  descripcion: z.string().min(1).max(200),
  monto: z.coerce.number().positive().max(99_999_999.99).refine(
    value => Math.abs(value * 100 - Math.round(value * 100)) < 0.000001,
    'El monto acepta máximo dos decimales.',
  ),
  responsable: z.string().max(100).optional(),
  notas: z.string().max(500).optional(),
  fecha: z.string().refine(fechaGastoValida, 'Fecha inválida: use YYYY-MM-DD o ISO con zona horaria').optional(),
  embarqueId: z.string().optional(),
});

export const InsumoCreateSchema = z.object({
  nombre: z.string().min(1).max(100),
  unidad: z.enum(['UNIDAD', 'LITRO', 'KG', 'PACA', 'BOLSA', 'CAJA', 'MTS', 'GALON']).optional(),
  stock: z.coerce.number().min(0).optional(),
  stockMin: z.coerce.number().min(0).optional(),
  precioUnit: z.coerce.number().min(0).optional(),
  proveedorId: z.string().min(1).nullish(),
});

export const InsumoUpdateSchema = InsumoCreateSchema.partial();

export const CompraCreateSchema = z.object({
  proveedorId: z.string().min(1),
  insumoId: z.string().min(1),
  cantidad: z.coerce.number().positive(),
  montoTotal: z.coerce.number().positive(),
  notas: z.string().optional(),
});

// #630 F4A: UN solo conteo de unidades buenas por producto (`producido`). `conteoA`/`conteoB` quedan solo para clientes
// anteriores y colas offline ya encoladas: se aceptan y se promedian como hasta hoy. El stock final físico es OPCIONAL:
// omitido = «sin dato» (undefined), nunca 0.
const conteoUnico = {
  producido: z.coerce.number().int().min(0).optional(),
  conteoA: z.coerce.number().int().min(0).optional(),
  conteoB: z.coerce.number().int().min(0).optional(),
}
// #630 F4A: hasta cuándo cuenta el conteo final físico. Opcional; ausente = no se declara (nunca se infiere).
export const ALCANCES_CONTEO_FINAL = ['TURNO', 'DIA'] as const
const CONTEO_CONTRADICTORIO = 'producido no coincide con conteoA/conteoB'

export const ProduccionItemCreateSchema = z.object({
  producto: z.enum(['PACA_AGUA', 'PACA_HIELO']),
  stockIni: z.coerce.number().int().min(0).default(0),
  ...conteoUnico,
  stockFinFisico: z.coerce.number().int().min(0).optional(),
  filtradas: z.coerce.number().int().min(0).default(0),
  rotas: z.coerce.number().int().min(0).default(0),
  consumoInterno: z.coerce.number().int().min(0).default(0),
}).strict().superRefine((i, ctx) => {
  if (i.producido !== undefined) {
    if ((i.conteoA !== undefined && i.conteoA !== i.producido) || (i.conteoB !== undefined && i.conteoB !== i.producido)) {
      ctx.addIssue({ code: 'custom', message: CONTEO_CONTRADICTORIO, path: ['producido'] })
    }
  } else if (i.conteoA === undefined || i.conteoB === undefined) {
    ctx.addIssue({ code: 'custom', message: 'Falta el conteo (producido)', path: ['producido'] })
  }
}).transform((i) => {
  const producido = i.producido ?? Math.round(((i.conteoA ?? 0) + (i.conteoB ?? 0)) / 2)
  return { ...i, producido, conteoA: i.conteoA ?? producido, conteoB: i.conteoB ?? producido }
});

// #630 F4B-2: quién acompañó al sellador y cuánto le paga la oficina por paca (pesos enteros). El sellador decide los montos
// en cada turno; el servidor solo exige que la suma no pase del total. Sin `montoPorPacaHielo`/`extraPorPacaHielo` el hielo
// usa los mismos valores que el agua.
const pesosPorPaca = z.coerce.number().int('El monto por paca va en pesos enteros').min(0).max(100_000)
export const EquipoParticipanteSchema = z.object({
  trabajadorId: z.string().min(1),
  empaco: z.boolean(),
  entubo: z.boolean(),
  montoPorPaca: pesosPorPaca.default(0),
  extraPorPaca: pesosPorPaca.default(0),
  montoPorPacaHielo: pesosPorPaca.optional(),
  extraPorPacaHielo: pesosPorPaca.optional(),
}).strict().refine((p) => p.empaco || p.entubo, { message: 'Marca qué hizo: empacó, entubó o las dos', path: ['empaco'] })

export const EquipoTurnoSchema = z.object({
  formaPago: z.enum(['SELLADOR', 'OFICINA']),
  participantes: z.array(EquipoParticipanteSchema).max(10),
}).strict().refine(
  (e) => new Set(e.participantes.map((p) => p.trabajadorId)).size === e.participantes.length,
  { message: 'Hay un ayudante repetido', path: ['participantes'] },
)

export const ProduccionCreateSchema = z.object({
  // NOTA: la fecha la determina el servidor (medianoche Bogotá del día actual).
  // No se acepta fecha del cliente para evitar inconsistencias con la TZ.
  turno: z.enum(["MANANA", "TARDE", "NOCHE", "JORNADA"]),
  trabajadorId: z.string().min(1),
  // #645: el cierre puede atrasarse; la producción del día que se está cerrando se registra en SU fecha (hasta 7 días
  // atrás, nunca futura, y solo si ese día no está cerrado). Sin `fecha`, es la de hoy. Se valida en el handler.
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida (YYYY-MM-DD)').optional(),
  // #645: botellones llenados (se digitan; llenados ≠ vendidos). La comisión del sellador usa los llenados.
  botellonesLlenados: z.coerce.number().int().min(0).default(0),
  // #618: conteo final de botellones llenos (sin él se asume que cuadra, para clientes anteriores).
  stockFinBotellones: z.coerce.number().int().min(0).optional(),
  conteoFinalAlcance: z.enum(ALCANCES_CONTEO_FINAL).optional(),
  // Items: exactamente 2 (PACA_AGUA, PACA_HIELO). El server completa el
  // resto (producido, stockIni, ventas, stockFinEsperado, diferencia).
  items: z.array(ProduccionItemCreateSchema).length(2),
  obs: z.string().max(500).optional(),
  // Offline-first: si la request se encola offline y se reintenta, el server
  // detecta el duplicado via offlineId y devuelve la Produccion existente.
  offlineId: z.string().min(1).max(64).optional(),
  // #630: precondición por producto (opcional para clientes anteriores).
  huellaBodegaEsperada: z.object({ agua: z.string().max(128), hielo: z.string().max(128), botellon: z.string().max(128) }).strict().optional(),
  // #630 F4B-2: equipo del turno. Omitido = como antes (el sellador solo, cobra todo).
  equipo: EquipoTurnoSchema.optional(),
}).strict().refine(
  (data) => {
    const productos = data.items.map(i => i.producto).sort()
    return JSON.stringify(productos) === JSON.stringify(['PACA_AGUA', 'PACA_HIELO'])
  },
  { message: 'items debe contener exactamente PACA_AGUA y PACA_HIELO' },
);

/**
 * Schema para PUT /api/produccion/[id] — correcciones del mismo día.
 * Todos los campos opcionales; el handler valida que al menos uno esté presente.
 * trabajadorId NO se puede cambiar (la Produccion ya está asociada).
 * Los items[] siguen siendo exactamente 2 (PACA_AGUA + PACA_HIELO).
 */
export const ProduccionItemUpdateSchema = z.object({
  producto: z.enum(['PACA_AGUA', 'PACA_HIELO']),
  ...conteoUnico,
  // null = borrar el conteo físico (vuelve a «sin dato»); omitido = no tocar.
  stockFinFisico: z.coerce.number().int().min(0).nullable().optional(),
  filtradas: z.coerce.number().int().min(0).optional(),
  rotas: z.coerce.number().int().min(0).optional(),
  consumoInterno: z.coerce.number().int().min(0).optional(),
}).strict().superRefine((i, ctx) => {
  if (i.producido !== undefined && ((i.conteoA !== undefined && i.conteoA !== i.producido) || (i.conteoB !== undefined && i.conteoB !== i.producido))) {
    ctx.addIssue({ code: 'custom', message: CONTEO_CONTRADICTORIO, path: ['producido'] })
  }
});

export const ProduccionUpdateSchema = z.object({
  // #630 F4A: versión (`updatedAt`) del registro que la pantalla tiene abierta. Si otra persona lo cambió después,
  // el servidor responde 409 PRODUCCION_CONCURRENTE en lugar de pisar el cambio. Opcional: un cliente anterior no
  // lo envía y se mantiene el comportamiento previo (último en guardar gana).
  expectedUpdatedAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'expectedUpdatedAt inválido').optional(),
  // null = borrar el alcance; omitido = no tocar.
  conteoFinalAlcance: z.enum(ALCANCES_CONTEO_FINAL).nullable().optional(),
  items: z.array(ProduccionItemUpdateSchema).length(2).optional(),
  // #740: inicial del día que la pantalla cree vigente. El servidor lo contrasta y pide revisión si cambió.
  // Opcional: un cliente anterior no lo envía y se mantiene el comportamiento previo.
  huellaBodegaEsperada: z.object({ agua: z.string().max(128), hielo: z.string().max(128), botellon: z.string().max(128) }).strict().optional(),
  stockInicialEsperado: z.object({
    stockIniAgua: z.coerce.number().int().min(0).optional(),
    stockIniHielo: z.coerce.number().int().min(0).optional(),
    stockIniBotellon: z.coerce.number().int().min(0).optional(),
  }).optional(),
  // #645: corrige los botellones llenados.
  botellonesLlenados: z.coerce.number().int().min(0).optional(),
  stockFinBotellones: z.coerce.number().int().min(0).optional(),
  obs: z.string().max(500).optional(),
  // El cliente puede pasar obs='' explícitamente para "borrar" la observación.
  // Si no se envía obs, no se modifica.
  // #630 F4B-2: reemplaza el equipo del turno (lista vacía = el sellador solo). Omitido = no tocar.
  equipo: EquipoTurnoSchema.optional(),
}).strict().refine(
  (data) => data.items !== undefined || data.obs !== undefined || data.botellonesLlenados !== undefined || data.stockFinBotellones !== undefined || data.conteoFinalAlcance !== undefined || data.equipo !== undefined,
  { message: 'Debe enviar al menos un campo (items, obs, botellonesLlenados, stockFinBotellones, conteoFinalAlcance o equipo)' },
).refine(
  (data) => {
    if (!data.items) return true
    const productos = data.items.map(i => i.producto).sort()
    return JSON.stringify(productos) === JSON.stringify(['PACA_AGUA', 'PACA_HIELO'])
  },
  { message: 'items debe contener exactamente PACA_AGUA y PACA_HIELO' },
);

export const NominaCreateSchema = z.object({
  trabajadorId: z.string().min(1),
  fechaInicio: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato inválido, use YYYY-MM-DD'),
  fechaFin: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato inválido, use YYYY-MM-DD'),
  tipoCalculo: z.enum(['AUTO', 'MANUAL']).optional(),
  comEntregasAgua: z.coerce.number().min(0).optional(),
  comEntregasHielo: z.coerce.number().min(0).optional(),
  comEntregasBotellon: z.coerce.number().min(0).optional(),
  totalComisiones: z.coerce.number().min(0).optional(),
  salario: z.coerce.number().min(0).optional(),
  total: z.coerce.number().positive().optional(),
}).refine((data) => data.fechaFin >= data.fechaInicio, {
  message: 'La fecha fin debe ser posterior o igual a la fecha inicio',
  path: ['fechaFin'],
});

export const CierreCreateSchema = z.object({
  // FIX H1-4: la regex validaba el formato YYYY-MM-DD pero no que la fecha
  // exista. "2025-02-30" pasaba el schema y JS new Date() hacía rollover
  // silencioso a "2 de marzo". Ahora: regex + refine con Date.parse y
  // round-trip para detectar rollovers.
  fecha: z.string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(
      (s) => {
        // Truco: el round-trip YYYY-MM-DD → Date → YYYY-MM-DD debe
        // devolver el mismo string. Si no, fue rollover (mes 13, día 32, etc).
        const d = new Date(s + 'T00:00:00Z')
        if (isNaN(d.getTime())) return false
        return d.toISOString().split('T')[0] === s
      },
      { message: 'Fecha inválida (ej: 2025-02-30 no existe)' }
    )
    .optional(),
  // Client only sends data the server CANNOT calculate:
  baseDia: z.coerce.number().min(0),
  // #755: expectativa del arqueo confirmado; el servidor sigue calculando el valor real.
  efectivoEsperadoConfirmado: z.number().finite().optional(),
  huellaEfectivoConfirmada: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  // #740: el inicial del día que la pantalla cree vigente. El servidor lo contrasta con el que
  // recalcula dentro de la transacción y, si difiere, pide revisión (409) en vez de guardarlo.
  // Opcional a propósito: un cliente anterior no lo envía y conserva el comportamiento previo.
  stockInicialEsperado: z.object({
    stockIniAgua: z.coerce.number().int().min(0).optional(),
    stockIniHielo: z.coerce.number().int().min(0).optional(),
    stockIniBotellon: z.coerce.number().int().min(0).optional(),
  }).optional(),
  // #1029 HU-03: la pantalla declara si marcó «Ese día no se produjo». Sin producción y con `false` no se cierra.
  // Opcional a propósito (como #740): un cliente anterior no lo envía y conserva el comportamiento previo.
  sinProduccion: z.boolean().optional(),
  // #1183: tubulares de agua, tubulares de hielo y reempaques de agua (obligatorios, 0 explícito válido) y unidades
  // sueltas de reempaque (opcional). Se validan con `validarConteosReporte`, que nombra cada campo que falta.
  conteosReporte: z.unknown().optional(),
  stockIniAgua: z.coerce.number().int().min(0),
  prodAgua: z.coerce.number().int().min(0),
  stockFinAgua: z.coerce.number().int().min(0),
  stockIniHielo: z.coerce.number().int().min(0),
  prodHielo: z.coerce.number().int().min(0),
  stockFinHielo: z.coerce.number().int().min(0),
  // #618: inventario de botellones llenos (opcional: clientes anteriores no lo envían y quedan en NULL).
  stockIniBotellon: z.coerce.number().int().min(0).optional(),
  prodBotellon: z.coerce.number().int().min(0).optional(),
  stockFinBotellon: z.coerce.number().int().min(0).optional(),
  // #499: el servidor calcula las comisiones; si llega, se ignora (compat. con clientes viejos).
  comisiones: z.coerce.number().min(0).optional(),
  // #644: el campo manual «Salarios» se retiró del cierre; los sueldos se pagan con «Pagar» (Nómina) y salen como gasto
  // de nómina. Se acepta por compatibilidad con clientes antiguos, pero el servidor lo ignora.
  salarios: z.coerce.number().min(0).default(0),
  // #305: de los salarios, cuánto se pagó en EFECTIVO de la caja. Sin indicarlo se asume todo (clientes
  // anteriores). Lo pagado por otro medio no resta de la caja del cierre.
  salariosEfectivo: z.coerce.number().min(0).optional(),
  reporte: z.string().optional(),
  // #1029 HU-03-B: por qué no cuadra el inventario («cerrar y marcar»). Se exige solo si no cuadra o dio negativo.
  justificacionInventario: z.string().max(500).optional(),
  // #1264: observación general opcional del cierre del día. Texto plano <=500; `trim`, vacío/espacios = sin nota.
  // Opcional a propósito: un cliente anterior no lo envía y cierra igual (null). `.strict()` se mantiene.
  observacion: z.string().optional().transform(v => {
    if (typeof v !== 'string') return null
    const t = v.trim()
    return t.length === 0 ? null : t
  }).refine(v => v === null || v.length <= 500, { message: 'La observación no puede superar 500 caracteres' }),
}).strict().refine( // Reject extra fields like netoCaja, totalVentas, etc.
  (d) => d.salariosEfectivo === undefined || d.salariosEfectivo <= d.salarios,
  { message: 'Los salarios pagados en efectivo no pueden superar el total de salarios', path: ['salariosEfectivo'] },
)

export const ConfigCreateSchema = z.object({
  clave: z.string().min(1).max(100),
  valor: z.string(),
});

// ====================
// EMBARQUE
// ====================

export const EmbarqueProductoSchema = z.object({
  producto: z.enum(['PACA_AGUA', 'PACA_HIELO', 'BOTELLON', 'BOLSA_AGUA', 'BOLSA_HIELO']),
  cargadas: z.coerce.number().int().min(0).default(0),
})

export const EmbarqueCreateSchema = z.object({
  trabajadorId: z.string().min(1),
  rutaId: z.string().optional(),
  tipoMoto: z.string().optional(),
  horaSalida: z.string().min(1, 'Hora de salida requerida'),
  baseDinero: z.coerce.number().min(0).default(0),
  obs: z.string().max(500).optional(),
  carga: z.array(EmbarqueProductoSchema).min(1, 'Agrega al menos un producto'),
  overrideMotivo: z.string().max(500).optional(),
  // Offline-first: dedup key (ADR-OFFLINE-001).
  offlineId: z.string().trim().refine(v => !v.startsWith('alta-embarque:'), 'Referencia reservada').optional(),
  versionAlta: z.literal(2).optional(),
}).superRefine((v, ctx) => {
  if (v.versionAlta === 2 && !v.offlineId) ctx.addIssue({ code: 'custom', path: ['offlineId'], message: 'Se requiere una referencia de creación' })
})

export const EmbarqueUpdateSchema = z.object({
  estado: z.enum(['ABIERTO', 'EN_RUTA', 'CERRADO', 'CANCELADO']).nullish(),
  horaLlegada: z.string().nullish(),
  horaSalida: z.string().nullish(),
  obs: z.string().max(500).nullish(),
  pedidoIds: z.array(z.string().min(1)).max(100).nullish(),
  // #1392: selección explícita; las cantidades cero son parte de la decisión.
  reservaOperacionId: z.string().uuid().optional(),
  reservasParciales: z.array(z.object({
    pedidoId: z.string().min(1),
    items: z.array(z.object({
      itemId: z.string().min(1),
      cantidad: z.number().int().min(0).max(100_000),
      regalo: z.number().int().min(0).max(100_000),
    })).min(1).max(100),
  })).min(1).max(100).optional(),
  // Legacy fields
  pacasAgua: z.coerce.number().int().min(0).nullish(),
  pacasHielo: z.coerce.number().int().min(0).nullish(),
  devueltasAgua: z.coerce.number().int().min(0).nullish(),
  devueltasHielo: z.coerce.number().int().min(0).nullish(),
  rotasAgua: z.coerce.number().int().min(0).nullish(),
  rotasHielo: z.coerce.number().int().min(0).nullish(),
  // Editable fields (ABIERTO only)
  trabajadorId: z.string().min(1).nullish(),
  rutaId: z.string().nullish(),
  tipoMoto: z.string().nullish(),
  baseDinero: z.coerce.number().min(0).nullish(),
  // Carga (productos) — replaces existing EmbarqueProducto records
  carga: z.array(EmbarqueProductoSchema).nullish(),
  // Offline-first: dedup key. If same offlineId arrives again, server detects
  // action was already applied and returns current state.
  offlineId: z.string().optional(),
}).superRefine((v, ctx) => {
  if (!v.reservasParciales) {
    if (v.reservaOperacionId) ctx.addIssue({ code: 'custom', path: ['reservaOperacionId'], message: 'La referencia requiere una reserva.' })
    return
  }
  if (!v.reservaOperacionId) ctx.addIssue({ code: 'custom', path: ['reservaOperacionId'], message: 'Se requiere una referencia única de asignación parcial.' })
  const ids = v.reservasParciales.map(r => r.pedidoId)
  if (new Set(ids).size !== ids.length || !v.pedidoIds || new Set(v.pedidoIds).size !== v.pedidoIds.length ||
      ids.some(id => !v.pedidoIds?.includes(id)) ||
      v.reservasParciales.some(r => new Set(r.items.map(i => i.itemId)).size !== r.items.length))
    ctx.addIssue({ code: 'custom', path: ['reservasParciales'], message: 'La reserva debe corresponder a los pedidos seleccionados, sin duplicados.' })
})

export const GastoEmbarqueSchema = z.object({
  categoria: z.string().min(1),
  monto: z.coerce.number().positive().max(99_999_999, 'El monto del gasto es demasiado grande'),
  nota: z.string().max(500).optional(),
})

/**
 * Sustitución de producto defectuoso (ADR-SUSTITUCION-001, contrato §9).
 * Mismo producto: la unidad defectuosa se recibe (RETORNO → inspección) y se
 * entrega una unidad fresca del mismo producto (ENTREGA → cliente). Produce
 * DOS movimientos físicos separados + una fila `Sustitucion` que los vincula.
 */
export const SustitucionEmbarqueSchema = z
  .object({
    producto: z.string().min(1),
    cantidad: z.number().int().positive().max(100_000),
    pedidoId: z.string().min(1).optional(),
    // #446: cambio a un cliente que no tiene pedido en la ruta.
    clienteId: z.string().min(1).optional(),
    motivo: z.string().max(500).optional(),
    offlineId: z.string().optional(),
  })
  .refine((d) => d.pedidoId || !d.clienteId || (d.motivo ?? '').trim().length > 0, {
    message: 'Un cambio a un cliente sin pedido en la ruta necesita motivo',
    path: ['motivo'],
  })

// ====================
// GPS TRACK (Fase 2)
// ====================

export const GpsTrackCreateSchema = z.object({
  embarqueId: z.string().min(1),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracy: z.number().min(0).optional(),
  timestamp: z.string().datetime().optional(),
  offlineId: z.string().optional(),
})

/**
 * Topes del cierre de embarque (ADR-CIERRE-002 §6, #444). Las columnas monetarias son
 * Decimal(10,2) (máx. 99.999.999,99): un monto mayor reventaba en la base con un 500.
 * Ahora se rechaza con 400 y mensaje claro antes de tocar la base.
 */
const MAX_MONTO_CIERRE = 99_999_999
const MAX_CANTIDAD_CIERRE = 100_000
/** #444: un medio que no existe en `MetodoPago` se rechaza con 400 (antes llegaba a Prisma y respondía 500). */
const MetodoPagoCierreSchema = z.enum(['EFECTIVO', 'TRANSFERENCIA', 'NEQUI', 'DAVIPLATA', 'BONO'])

export const CerrarEmbarqueSchema = z.object({
  pedidos: z.array(z.object({
    pedidoId: z.string().min(1),
    entregado: z.enum(['COMPLETO', 'PARCIAL', 'NO_ENTREGADO']),
    productosEntregados: z.object({
      cPacaAguaEnt: z.number().int().min(0).max(MAX_CANTIDAD_CIERRE).nullish().default(0),
      cPacaHieloEnt: z.number().int().min(0).max(MAX_CANTIDAD_CIERRE).nullish().default(0),
      cBotellonFabEnt: z.number().int().min(0).max(MAX_CANTIDAD_CIERRE).nullish().default(0),
      cBotellonDomEnt: z.number().int().min(0).max(MAX_CANTIDAD_CIERRE).nullish().default(0),
      cBolsaAguaEnt: z.number().int().min(0).max(MAX_CANTIDAD_CIERRE).nullish().default(0),
      cBolsaHieloEnt: z.number().int().min(0).max(MAX_CANTIDAD_CIERRE).nullish().default(0),
    }).nullish(),
    preciosReales: z.object({
      pacaAgua: PrecioUnitarioSchema.max(MAX_MONTO_CIERRE).nullish().default(0),
      pacaHielo: PrecioUnitarioSchema.max(MAX_MONTO_CIERRE).nullish().default(0),
      botellonFab: PrecioUnitarioSchema.max(MAX_MONTO_CIERRE).nullish().default(0),
      botellonDom: PrecioUnitarioSchema.max(MAX_MONTO_CIERRE).nullish().default(0),
      bolsaAgua: PrecioUnitarioSchema.max(MAX_MONTO_CIERRE).nullish().default(0),
      bolsaHielo: PrecioUnitarioSchema.max(MAX_MONTO_CIERRE).nullish().default(0),
    }).nullish(),
    pagado: z.enum(['COMPLETO', 'PARCIAL', 'NO_PAGADO']),
    pagos: z.array(z.object({
      metodo: MetodoPagoCierreSchema,
      monto: z.number().min(0).max(MAX_MONTO_CIERRE).nullish().default(0),
    })).max(10, 'Demasiados pagos en un pedido').default([]),
    nuevoEmbarqueId: z.string().nullish(),
  })).max(200, 'Demasiados pedidos en el cierre'),
  ventasLibres: z.array(z.object({
    clienteId: z.string().min(1),
    cPacaAgua: z.number().int().min(0).max(MAX_CANTIDAD_CIERRE).nullish().default(0),
    cPacaHielo: z.number().int().min(0).max(MAX_CANTIDAD_CIERRE).nullish().default(0),
    cBotellonFab: z.number().int().min(0).max(MAX_CANTIDAD_CIERRE).nullish().default(0),
    cBotellonDom: z.number().int().min(0).max(MAX_CANTIDAD_CIERRE).nullish().default(0),
    cBolsaAgua: z.number().int().min(0).max(MAX_CANTIDAD_CIERRE).nullish().default(0),
    cBolsaHielo: z.number().int().min(0).max(MAX_CANTIDAD_CIERRE).nullish().default(0),
    pagos: z.array(z.object({
      metodo: MetodoPagoCierreSchema,
      monto: z.number().min(0).max(MAX_MONTO_CIERRE).nullish().default(0),
    })).max(10, 'Demasiados pagos en una venta libre').default([]),
    obs: z.string().max(500).optional(),
    // ADR-CIERRE-002 §4: vínculos opcionales de la venta libre del cierre.
    negocioId: z.string().min(1).optional(),
    pedidoOrigenId: z.string().min(1).optional(),
    preciosAdicionalEsperados: z.array(z.object({ producto: z.enum(['PACA_AGUA', 'PACA_HIELO', 'BOTELLON', 'BOLSA_AGUA', 'BOLSA_HIELO']), precio: PrecioUnitarioSchema.positive().max(MAX_MONTO_CIERRE) })).min(1).max(5).optional(),
    preciosVentaEsperados: z.array(z.object({ producto: z.enum(['PACA_AGUA', 'PACA_HIELO', 'BOTELLON', 'BOLSA_AGUA', 'BOLSA_HIELO']), precio: PrecioUnitarioSchema.positive().max(MAX_MONTO_CIERRE) })).min(1).max(5).optional(),
    excepcionId: z.string().min(1).optional(),
    // #630 F1-B1b: declaración opcional; NO se usa como fecha contable ni entrega verificada.
    fechaDeclaradaVenta: z.object({
      precision: z.enum(['DIA', 'INSTANTE']),
      fecha: z.string().max(10),
      hora: z.string().max(5).optional(),
    }).superRefine((v, ctx) => {
      const error = errorDeclaracionFechaVentaLibre(v)
      if (error) ctx.addIssue({ code: z.ZodIssueCode.custom, message: error, path: ['fecha'] })
    }).optional(),
  })).max(100, 'Demasiadas ventas libres en el cierre').optional().default([]),
  productos: z.array(z.object({
    producto: z.enum(['PACA_AGUA', 'PACA_HIELO', 'BOTELLON', 'BOLSA_AGUA', 'BOLSA_HIELO']),
    devueltas: z.coerce.number().int().min(0).default(0),
    cambios: z.coerce.number().int().min(0).default(0),
    rotas: z.coerce.number().int().min(0).default(0),
  })).min(1, 'Agrega al menos un producto en conciliación'),
  // #446: el cierre V2 deriva «cambios» de las sustituciones registradas.
  cambiosDesdeSustituciones: z.boolean().optional(),
  gastos: z.array(GastoEmbarqueSchema).max(60, 'Demasiados gastos en el cierre').optional().default([]),
  dineroEntregado: z.coerce.number().min(0).max(MAX_MONTO_CIERRE).default(0),
  justificacionDiscrepancia: z.string().max(2000).optional(),
  // PR3: permite justificar un faltante de caja para evitar crear
  // una DeudaTrabajador automática al cerrar el embarque.
  justificacionFaltante: z.string().max(2000).optional(),
  obs: z.string().max(2000).optional(),
  // BAMBU-LOG-006: offline-first dedup para el cierre de embarque.
  offlineId: z.string().optional(),
  revisionConciliacion: z.string().regex(/^[a-f0-9]{64}$/).optional(),
})

// ====================
// FACTURA / PROVEEDOR / TRABAJADOR
// ====================

export const FacturaCreateSchema = z.object({
  pedidoId: z.string().min(1),
  clienteId: z.string().min(1),
});

// `desde`/`hasta` son opcionales: sin ninguna se resume el historial completo
// del cliente. No hay período máximo; el rango es el que limita el resumen.
const FechaResumenSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato inválido, use YYYY-MM-DD')

export const ResumenFacturasQuerySchema = z.object({
  clienteId: z.string().min(1),
  desde: FechaResumenSchema.optional(),
  hasta: FechaResumenSchema.optional(),
  // Ausente o TODAS = facturas vigentes del cliente/período; POR_COBRAR = EMITIDA + PARCIAL (#977).
  // EMITIDA y PARCIAL sueltas se aceptan por enlaces anteriores.
  estado: z.enum(['TODAS', 'POR_COBRAR', 'EMITIDA', 'PARCIAL', 'PAGADA', 'ANULADA']).optional(),
  // Obsoleto (#977): las anuladas ya no se mezclan con «Todas»; se acepta por enlaces anteriores y se ignora.
  incluirAnuladas: z.enum(['true', 'false']).optional(),
}).refine((data) => !data.desde || !data.hasta || data.hasta >= data.desde, {
  message: 'La fecha hasta debe ser posterior o igual a la fecha desde',
  path: ['hasta'],
});

export const ProveedorCreateSchema = z.object({
  nombre: z.string().min(1).max(100),
  telefono: TelefonoOpcionalSinMinSchema,
  email: z.string().email().optional(),
  direccion: z.string().max(200).optional(),
  tipoProducto: z.string().max(100).optional(),
  observaciones: z.string().max(500).optional(),
});

export const ProveedorUpdateSchema = ProveedorCreateSchema.partial();

const TrabajadorBaseObject = z.object({
  nombre: z.string().min(1).max(100),
  rol: z.enum(['SELLADOR', 'EMPACADOR', 'ENTUBADOR', 'REPARTIDOR', 'ADMIN', 'CONTADOR']),
  tipoPago: z.enum(['COMISION', 'FIJO', 'MIXTO']).optional(),
  usaMoto: z.boolean().optional(),
  capacidadKg: z.coerce.number().int().min(0).max(5000).optional(),
  comPacaAgua: z.coerce.number().min(0).optional(),
  comPacaHielo: z.coerce.number().min(0).optional(),
  comBotellon: z.coerce.number().min(0).optional(),
  comRepartAgua: z.coerce.number().min(0).optional(),
  comRepartHielo: z.coerce.number().min(0).optional(),
  comRepartBotellon: z.coerce.number().min(0).optional(),
  salarioFijo: z.coerce.number().min(0).optional(),
  // #644: cada cuánto se paga el sueldo fijo (null = una vez por nómina) y en qué días.
  frecuenciaPago: z.enum(['SEMANAL', 'QUINCENAL', 'MENSUAL', 'FECHAS']).nullable().optional(),
  diasPago: z.array(z.number().int().min(0).max(31)).max(31).optional(),
  pagoFueraDeCaja: z.boolean().optional(),
  telefono: TelefonoOpcionalSinMinSchema,
})

type PlanPagoEntrada = { frecuenciaPago?: 'SEMANAL' | 'QUINCENAL' | 'MENSUAL' | 'FECHAS' | null; diasPago?: number[] }
/** #644: el plan de pago del formulario debe ser coherente (días acordes a la frecuencia). */
const planPagoValido = (d: PlanPagoEntrada) =>
  d.frecuenciaPago === undefined && d.diasPago === undefined
    ? true
    : validarPlanPago({ frecuenciaPago: d.frecuenciaPago ?? null, diasPago: d.diasPago ?? [] }) === null
const planPagoError = { message: 'El plan de pago no es válido: elige la frecuencia y los días que corresponden', path: ['diasPago'] }

/**
 * Normaliza los campos de comisión de un trabajador según su rol y uso de moto.
 *
 * Reglas:
 * - REPARTIDOR nunca produce: comPaca* en 0.
 * - ADMIN/CONTADOR: fijo, sin comisiones de reparto (comRepart* en 0).
 * - Sin moto: no comisiona reparto, pero conserva su tipo salarial (PO, #671).
 * - SELLADOR sin moto: no reparte (comRepart* en 0).
 * - SELLADOR con moto: puede tener tanto comPaca* como comRepart*.
 */
export function normalizeTrabajador<T extends { usaMoto?: boolean | null; tipoPago?: string; rol?: string; comPacaAgua?: number; comPacaHielo?: number; comBotellon?: number; comRepartAgua?: number; comRepartHielo?: number; comRepartBotellon?: number; capacidadKg?: number }>(data: T): T {
  const isAdminOrContador = data.rol === 'ADMIN' || data.rol === 'CONTADOR'
  const isRepartidor = data.rol === 'REPARTIDOR'
  const isSellador = data.rol === 'SELLADOR'
  const noMoto = !data.usaMoto || isAdminOrContador

  const base: T = { ...data }

  if (isRepartidor) {
    base.comPacaAgua = 0
    base.comPacaHielo = 0
    base.comBotellon = 0
  }

  if (isSellador && noMoto) {
    base.comRepartAgua = 0
    base.comRepartHielo = 0
    base.comRepartBotellon = 0
  }

  if (noMoto) {
    base.capacidadKg = 0
    base.usaMoto = false
    base.comRepartAgua = 0
    base.comRepartHielo = 0
    base.comRepartBotellon = 0
  }

  if (isAdminOrContador) base.tipoPago = 'FIJO'

  return base
}

export const TrabajadorCreateSchema = TrabajadorBaseObject.refine(
  (data) => !(data.usaMoto && (!data.capacidadKg || data.capacidadKg <= 0)),
  { message: 'Capacidad es requerida cuando usa moto', path: ['capacidadKg'] }
).refine(planPagoValido, planPagoError)

// Un fragmento no permite validar un plan completo: PUT lo combina con la fila
// persistida y valida con TrabajadorCreateSchema dentro de su transacción (#671).
export const TrabajadorUpdateSchema = TrabajadorBaseObject.partial().refine(
  d => d.frecuenciaPago === undefined || d.diasPago === undefined || planPagoValido(d),
  planPagoError,
)

// ====================
// PAGAR FIADO
// ====================

const PagarFiadoBaseSchema = z.object({
  clienteId: z.string().min(1),
  // #597: cobro de UN solo pedido del día (desde la lista de Pedidos). Sin él, el cobro
  // sigue siendo el de Fiados: reparte entre toda la deuda entregada del cliente.
  pedidoId: z.string().min(1).optional(),
  // #1039: grupo de deuda que se cobra: un negocio del cliente, o null para lo pedido sin negocio. Ausente (cobros
  // guardados antes del cambio) el reparto sigue siendo entre toda la deuda del titular.
  negocioId: z.string().min(1).max(200).nullable().optional(),
  // Offline-first: dedup por batchId (compartido por todos los Pagos del batch)
  offlineId: z.string().min(1).max(200).optional(),
  versionDeuda: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  // TEMPORAL-SIN-EMBARQUE(#472): quién recibió el dinero y cuándo. Solo los acepta
  // el ADMIN con la gestión temporal encendida; sin estos campos el cobro es el de siempre.
  recibioDinero: z.enum(['OFICINA', 'REPARTIDOR']).optional(),
  repartidorId: z.string().min(1).optional(),
  fechaRecepcion: z.string().datetime().optional(),
})

// #515/#498: un cobro mixto es UNA transacción, no varios POST independientes.
// El cuerpo legacy sigue admitido para clientes offline que ya estaban en cola.
export const PagarFiadoSchema = z.union([
  PagarFiadoBaseSchema.extend({
    monto: importeFiadoSchema, metodo: metodoFiadoSchema, pagos: z.never().optional(),
  }).transform(v => ({ ...v, pagos: [{ monto: v.monto, metodo: v.metodo }] })),
  PagarFiadoBaseSchema.extend({
    pagos: z.array(z.object({ monto: importeFiadoSchema, metodo: metodoFiadoSchema })).min(1).max(10),
    offlineId: z.string().min(1).max(200),
    versionDeuda: z.string().regex(/^[a-f0-9]{64}$/),
    monto: z.never().optional(), metodo: z.never().optional(),
  }).transform(v => ({ ...v, monto: sumarCobroFiado(v.pagos), metodo: undefined, pagos: v.pagos })),
])

// ====================
// USUARIOS / PERFIL
// ====================

export const ProfileUpdateSchema = z.object({
  username: z.string().min(3, 'Usuario debe tener al menos 3 caracteres').max(50).optional(),
  nombre: z.string().min(1, 'Nombre requerido').max(100).optional(),
  apellido: z.string().max(100).optional(),
  currentPassword: z.string().optional(),
  newPassword: z.string().min(6, 'Contraseña debe tener al menos 6 caracteres').optional(),
  confirmNewPassword: z.string().optional(),
}).refine(
  (data) => {
    if (data.newPassword || data.confirmNewPassword) {
      return !!data.currentPassword
    }
    return true
  },
  { message: 'Contraseña actual requerida para cambiar contraseña', path: ['currentPassword'] }
).refine(
  (data) => {
    if (data.newPassword && data.confirmNewPassword) {
      return data.newPassword === data.confirmNewPassword
    }
    return true
  },
  { message: 'Las contraseñas nuevas no coinciden', path: ['confirmNewPassword'] }
).refine(
  (data) => {
    if (data.newPassword && !data.confirmNewPassword) return false
    return true
  },
  { message: 'Confirma la nueva contraseña', path: ['confirmNewPassword'] }
)

export const UserCreateSchema = z.object({
  username: z.string().min(3, 'Usuario debe tener al menos 3 caracteres').max(50),
  password: z.string().min(6, 'Contraseña debe tener al menos 6 caracteres'),
  rol: z.enum(['ADMIN', 'ASISTENTE', 'CONTADOR', 'REPARTIDOR', 'SELLADOR']),
  nombre: z.string().min(1, 'Nombre requerido').max(100),
  apellido: z.string().max(100),
  trabajadorId: z.string().min(1).max(128).optional(),
})

export const UserUpdateSchema = z.object({
  username: z.string().min(3, 'Usuario debe tener al menos 3 caracteres').max(50).optional(),
  rol: z.enum(['ADMIN', 'ASISTENTE', 'CONTADOR', 'REPARTIDOR', 'SELLADOR']).optional(),
  activo: z.boolean().optional(),
  password: z.string().min(6, 'Contraseña debe tener al menos 6 caracteres').optional(),
  nombre: z.string().min(1, 'Nombre requerido').max(100).optional(),
  apellido: z.string().max(100).optional(),
  trabajadorId: z.string().min(1).max(128).optional(),
  puedeAutorizarExcepcionCredito: z.boolean().optional(),
  puedeAutorizarReduccionComercial: z.boolean().optional(),
  puedeConfirmarPagos: z.boolean().optional(),
  puedeModificarPrecios: z.boolean().optional(),
})

// ====================
// DEUDAS TRABAJADOR
// ====================

export const DeudaTipoSchema = z.enum(['PRESTAMO', 'DEFICIT_EFECTIVO', 'ADELANTO_NOMINA', 'OTRO'])

export const DeudaCreateSchema = z.object({
  trabajadorId: z.string().min(1),
  tipo: DeudaTipoSchema,
  monto: z.coerce.number().positive('El monto debe ser mayor a 0'),
  descripcion: z.string().min(1, 'La descripcion es obligatoria').max(500),
  embarqueId: z.string().optional(),
  plazoNominas: z.coerce.number().int().min(1).optional(),
  porcentajePorNomina: z.coerce.number().int().min(1).max(100).optional(),
  // #569: plan en días. Si no se indica ningún plan, la deuda nueva queda a 1 día (lo antes posible dentro del tope autorizado).
  plazoDias: z.coerce.number().int().min(1).max(365).optional(),
}).refine(
  (data) => data.plazoDias === undefined || (data.plazoNominas === undefined && data.porcentajePorNomina === undefined),
  { message: 'Elige el plan en días o el plan por nóminas, no ambos', path: ['plazoDias'] },
).refine(
  (data) => {
    if (data.tipo === 'ADELANTO_NOMINA') {
      if (data.plazoDias !== undefined) return false
      return data.plazoNominas === undefined && data.porcentajePorNomina === undefined
    }
    return true
  },
  {
    message: 'ADELANTO_NOMINA no usa plazo ni porcentaje; se descuenta 100% en la siguiente nomina',
    path: ['tipo'],
  },
)

export const DeudaUpdateSchema = z.object({
  montoPendiente: z.coerce.number().min(0).optional(),
  descripcion: z.string().min(1).max(500).optional(),
  plazoNominas: z.coerce.number().int().min(1).optional(),
  porcentajePorNomina: z.coerce.number().int().min(1).max(100).optional(),
})

/** #569: autorización escrita del trabajador para descontar de sus pagos. */
export const AutorizacionDescuentoSchema = z.object({
  porcentaje: z.union([z.literal(30), z.literal(40), z.literal(50)]),
  referencia: z.string().trim().min(5, 'La referencia es obligatoria (mín. 5 caracteres)').max(300),
}).strict()

export const AbonoDeudaSchema = z.object({
  monto: z.coerce.number().positive('El monto debe ser mayor a 0'),
  // #570: con qué se abona. Obligatorio: sin medio no se sabe si el dinero entró a la caja (un cliente anterior debe actualizarse).
  metodo: z.enum(['EFECTIVO', 'TRANSFERENCIA', 'NEQUI', 'DAVIPLATA'], { message: 'Indica el medio de pago del abono' }),
  nota: z.string().max(500).nullish().transform(v => v ?? undefined),
})

// ====================
// CASOS (Alert Resolution Workflow)
// FIX CRITICAL (C-VAL-1): Added Zod schema — previously no validation
// ====================

// Allowed values for alertaTipo and severidad come from alertas-config.ts in client code.
// We use a permissive z.string() here but cap length and reject control chars.
// Zod 4: z.string({ message: 'X' }) usa 'X' cuando el campo es undefined.
// .min(1, 'Y') solo se usa para too_small (string vacio), no para invalid_type.
export const CasoCreateSchema = z.object({
  alertaTipo: z.string({ message: 'alertaTipo requerido' }).min(1, 'alertaTipo requerido').max(50),
  severidad: z.enum(['ALTA', 'MEDIA', 'BAJA'], { message: 'severidad debe ser ALTA, MEDIA o BAJA' }),
  titulo: z.string({ message: 'titulo requerido' }).min(1, 'titulo requerido').max(200, 'titulo máximo 200 caracteres'),
  descripcion: z.string().max(2000, 'descripcion máximo 2000 caracteres').optional().nullable(),
  clienteId: z.string().min(1).optional().nullable(),
  pedidoId: z.string().min(1).optional().nullable(),
})

export const CasoUpdateSchema = z.object({
  status: z.enum(['ABIERTO', 'EN_PROCESO', 'RESUELTO', 'CERRADO']).optional(),
  asignadoAId: z.string().min(1).nullable().optional(),
  notasResolucion: z.string().max(2000).optional(),
  titulo: z.string().min(1).max(200).optional(),
  descripcion: z.string().max(2000).optional().nullable(),
})

export const CasoEventoCreateSchema = z.object({
  accion: z.string({ message: 'accion requerido' }).min(1, 'accion requerido').max(50),
  valorPre: z.string().max(200).optional().nullable(),
  valorPost: z.string().max(200).optional().nullable(),
  comentario: z.string().max(2000).optional().nullable(),
})

export const NotificationRulesUpdateSchema = z.object({
  rules: z.array(
    z.object({
      // Mismo enum persistente que usa la matriz de notificaciones. No mantener
      // una segunda lista que deje de aceptar eventos incorporados al sistema.
      eventType: z.enum(NotificationEventType),
      enabled: z.boolean(),
      roles: z.array(z.enum(['ADMIN', 'ASISTENTE', 'CONTADOR'])),
      targetUserIds: z.array(z.string().min(1)),
    }),
  ),
})
