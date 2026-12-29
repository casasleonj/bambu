# Contrato de API — Pedidos (Fase 2 del rediseño integral)

- **Estado:** Aceptado — entregable de Fase 2 (`00-plan-frontend-rediseno-integral.md`)
- **Fecha:** 2026-09-06
- **Alcance:** formaliza la tabla de endpoints de §1.2 del plan de rediseño + los 3 endpoints nuevos de N2 (D4). Autoridad = el código real (`route.ts`), este documento es su reflejo, no al revés — si diverge, el código gana y este documento se corrige.

## Endpoints existentes

Ver `docs/pedidos/00-plan-frontend-rediseno-integral.md` §1.2 — tabla completa (18 endpoints), no se duplica aquí.

## Endpoints nuevos (Fase 2, D4)

Los 3 casos de uso de N2 (`GestionarPendienteUseCase`, `CambiarModoActividadUseCase`, `LiberarActividadUseCase`) existían probados contra Postgres real desde su implementación original, pero sin ruta HTTP — la gestión de pendiente nunca tuvo forma de invocarse fuera de un test. Estos son sus primeros endpoints.

### `POST /api/pedidos/[id]/gestionar-pendiente`

Crea una `ObligacionPendiente` + `Actividad` a partir del remanente de un `PedidoItem`. Nunca automático — requiere una acción explícita (ALS §2, A2: intent ≠ command ≠ mutation).

- **Rol:** ADMIN, ASISTENTE
- **Lock:** `PEDIDO:{id}` (mismo agregado que `ActualizarPedidoUseCase`/`EntregarPedidoUseCase`)
- **Idempotencia:** `offlineId` (dedup dentro del lock)

```ts
// Request
{
  producto: 'PACA_AGUA' | 'PACA_HIELO' | 'BOTELLON' | 'BOLSA_AGUA' | 'BOLSA_HIELO'
  cantidad: number        // entero positivo, <= remanente (cantPedido - cantEntrega)
  modoInicial: 'PUNTO' | 'DOMICILIO'
  motivo?: string
  offlineId?: string
}

// Response 201 (nuevo) / 200 (deduped)
{
  obligacionId: string
  actividadId: string
  deduped: boolean
  diferencial?: { valorHistorico: number; valorActual: number; diferencial: number }
}
```

| Error del use case | HTTP | Causa |
|---|---|---|
| `PEDIDO_NOT_FOUND` | 404 | El pedido no existe |
| `PEDIDO_ITEM_NOT_FOUND: {producto}` | 404 | El pedido no tiene ese producto |
| `CANTIDAD_EXCEDE_PENDIENTE: ...` | 409 | La cantidad solicitada supera el remanente |
| `OBLIGACION_YA_ACTIVA: ...` | 409 | Ya hay una gestión `ABIERTA` de ese producto para este pedido |

### `POST /api/actividades/[id]/cambiar-modo`

Cambia el modo (`PUNTO`↔`DOMICILIO`) de una `Actividad` ya creada, antes de que se ejecute. Recalcula el diferencial en vivo contra el modo destino — nunca reusa un valor de preview mostrado antes (ALS, hallazgo adversarial #2).

- **Rol:** ADMIN, ASISTENTE
- **Lock:** `OBLIGACION:{obligacion de la actividad}`
- **Idempotencia:** `offlineId` (sufijo `:cambio-modo`); no-op idempotente si `modoDestino` == modo actual.

```ts
// Request
{
  modoDestino: 'PUNTO' | 'DOMICILIO'
  motivo?: string
  offlineId?: string
}

// Response 200
{
  actividadId: string
  modoAnterior: 'PUNTO' | 'DOMICILIO'
  modoNuevo: 'PUNTO' | 'DOMICILIO'
  deduped: boolean
  diferencial?: { valorHistorico: number; valorActual: number; diferencial: number }
}
```

| Error del use case | HTTP | Causa |
|---|---|---|
| `ACTIVIDAD_NOT_FOUND` | 404 | La actividad no existe |
| `PEDIDO_NOT_FOUND` | 404 | El pedido asociado no existe (dato inconsistente) |
| `PEDIDO_ITEM_NOT_FOUND: {producto}` | 404 | El item asociado no existe |
| `ACTIVIDAD_NO_MODIFICABLE: ...` | 409 | La actividad no está `ASIGNADA` ni `EN_PROGRESO` |
| `ACTIVIDAD_SIN_MODO` | 409 | La actividad no tiene un modo inicial asignado |

**Límite conocido (documentado en el use case, no en el endpoint):** un diferencial negativo previo ya acreditado a `Cliente.saldoFavor` no se revierte automáticamente al volver a cambiar de modo — solo se revierte lo reflejado en `Pedido.total`.

### `POST /api/actividades/[id]/liberar`

Cancela una gestión de pendiente antes de que se ejecute. Revierte lo aplicado a `Pedido.total` (nunca lo acreditado a `saldoFavor`, mismo límite que `cambiar-modo`).

- **Rol:** ADMIN, ASISTENTE
- **Lock:** `OBLIGACION:{obligacion de la actividad}`
- **Idempotencia:** `offlineId` (sufijo `:liberar`); dedup también por estado (`CANCELADA` ya = no-op).

```ts
// Request
{
  motivo: string   // obligatorio (ALS A8: no silent mutation — toda liberación exige justificación)
  offlineId?: string
}

// Response 200
{
  actividadId: string
  obligacionId: string
  obligacionAnulada: boolean   // true si no queda ninguna otra Actividad activa
  montoRevertido: number
  deduped: boolean
}
```

| Error del use case | HTTP | Causa |
|---|---|---|
| `ACTIVIDAD_NOT_FOUND` | 404 | La actividad no existe |
| `PEDIDO_NOT_FOUND` | 404 | El pedido asociado no existe (dato inconsistente) |
| `ACTIVIDAD_NO_MODIFICABLE: ...` | 409 | La actividad no está `ASIGNADA` ni `EN_PROGRESO` (y no está ya `CANCELADA`) |

## Principios que rige este contrato (ALS §9-10, aplicados a los 3 endpoints nuevos)

- Ninguno de los 3 recalcula precio/diferencial en el cliente — el backend es la única autoridad, siempre recalculado fresco dentro de la transacción del lock.
- Ninguno es destructivo — `liberar` cancela (no borra), `cambiar-modo` conserva el histórico de la actividad original.
- Los 3 exigen rol ADMIN/ASISTENTE — no hay acción de N2 accesible a REPARTIDOR/CONTADOR/CONSUMIDOR_FINAL en esta fase.
- Los 3 son idempotentes por `offlineId`, listos para offline-first (`fetchResilient`) cuando se cableen a UI en Fase 5.

---

## Endpoint nuevo (Fase 4 / prerequisito del blueprint — BRECHA §9.1 de `03-blueprint-experiencia-hub.md`)

### `POST /api/pedidos/preview`

**Estado:** ✅ **implementado** (rama `feat/pedidos-preview-endpoint`, stack sobre PR #220). Ruta: `src/app/api/pedidos/preview/route.ts`; use case: `src/modules/pedidos/application/use-cases/PreviewPedidoUseCase.ts` (compuesto en `previewPedidoUseCase`). Plan ejecutado: `docs/pedidos/fase4-preview-endpoint-plan.md`. Verificado: 28 unit + 2 integración (read-only comportamental + proyección == commit campo a campo) + smoke en vivo contra el dev server.

Prepara una operación de **creación de pedido** sin persistir: calcula precios/total, proyecta virtualmente pagos/saldo/estado usando las reglas existentes, evalúa permisos y acciones disponibles, corre las reglas de riesgo detectivas contra el draft, y determina si requiere autorización. **No** crea `Pedido`/`PedidoItem`/`Factura`/`Pago` ni ninguna fila; **no** crea ni modifica `Cliente`; **no** toma lock; **no** abre transacción de escritura; **no** usa `offlineId` (read-only). El commit real (`POST /api/pedidos`) sigue siendo la autoridad final y recalcula/revalida todo.

- **Rol:** ADMIN, ASISTENTE (idéntico a `POST /api/pedidos`).
- **Lock:** ninguno.
- **Alcance:** cubre la **creación de `Pedido`** (`origen ∈ {PEDIDO, VENTA_RAPIDA}`). **`VENTA_LIBRE` queda fuera de esta brecha** — su captura se rediseñará cuando corresponda; el tipo histórico `VENTA_LIBRE` del dominio **no se toca ni se altera** por esto. El preview de venta rápida/libre para REPARTIDOR también queda fuera.
- **Autoridad reutilizada (cero lógica de negocio nueva):**
  - precios → `IPricingPort.loadPricingContext` + `resolverPrecios` (el mismo que usa `CrearPedidoUseCase`)
  - pagos / saldo / excedente → `normalizarPagos`, `calcularSaldo`, `calcularEstadoPago` (`src/modules/pedidos/domain/services/pagos-calculator.service.ts`)
  - proyección de `estadoPago` → `EstadoPagoVO.proyectar(total, totalPagado, estadoEntregaProyectado)`, accessor `.get()` (`src/modules/pedidos/domain/value-objects/EstadoPago.ts`)
  - crédito/fiado → `getFiadoStatusUseCase` (ya compuesto y exportado en `src/modules/pedidos`), que internamente usa `resolverLimiteFiados` + `getEstadoFiados`
  - acciones → derivadas de permisos + estado proyectado (heurística §1.3 del blueprint)
  - riesgo → `calcularAlertasCliente(cliente, [...últimos5PedidosVálidos, draftSintetico], { precioMinimos })` (`src/lib/alertas-detector.ts` — no toca Prisma; **ya excluye `CONSUMIDOR_FINAL` explícitamente** — se reutiliza esa autoridad)

```ts
// Request — subconjunto de PedidoCreateSchema, SIN campos de persistencia
// (offlineId, actualizarCliente, productos legacy). `clienteNuevo` SÍ se acepta, solo para calcular (B-19, #346).
{
  clienteId?: string                        // requerido salvo que venga `clienteNuevo`; 'CONSUMIDOR_FINAL' válido (= ausencia de cliente real)
  clienteNuevo?: { nombre: string; apellido?: string; telefono: string; direccion?: string; barrio?: string; fuente?: string }
  negocioId?: string
  canal?: 'PUNTO' | 'DOMICILIO'             // default 'DOMICILIO'
  origen?: 'PEDIDO' | 'VENTA_RAPIDA'         // default 'PEDIDO' — VENTA_LIBRE fuera de alcance
  items: Array<{ producto: 'PACA_AGUA'|'PACA_HIELO'|'BOTELLON'|'BOLSA_AGUA'|'BOLSA_HIELO'; cantidad: number; precioManual?: number }>   // min 1
  pagos?: Array<{ metodo: 'EFECTIVO'|'TRANSFERENCIA'|'NEQUI'|'DAVIPLATA'|'BONO'; monto: number }>
  entregado?: boolean                       // venta rápida: proyecta ANTICIPADO vs PAGADO
  pedidoOrigenId?: string                   // G11.B: valida existencia (404) e identidad cliente/negocio/canal (422)
  pedidoId?: string                         // modo EDICIÓN: preview de un PUT declarativo de items (404 si no existe)
}
```

**Cliente nuevo (`clienteNuevo` sin `clienteId`) — B-19 (#346):** el preview **no crea** el cliente; lo resuelve igual que el commit (`CrearPedidoUseCase`):
- si el `telefono` ya pertenece a un cliente, se previsualiza **como ese cliente** (su límite de fiados, bloqueo, precios y riesgo);
- si no, se trata como un cliente **sin historial**: precios base (identidad del canónico), sin fiados abiertos ni consulta de crédito (el commit revalida), y su dirección/barrio cuentan para la suficiencia de entrega.
- `valoresRelevantes.clienteId` es `__cliente_nuevo__` (id sintético) cuando aún no existe.
- Sin `clienteId` ni `clienteNuevo` → 400.

**Modo edición (`pedidoId` presente) — Composición C4:** el PUT `/api/pedidos/[id]` (`ActualizarPedidoUseCase`) es **declarativo de items** y conserva los pagos existentes. En este modo el preview:
- carga el pedido existente; `totalPagado` sale de **ahí**, no de `pagos` (que se **ignoran**); `saldoFavorProyectado = 0`.
- proyecta `estadoPago` contra el **`estadoEntrega` actual** del pedido (no `'PENDIENTE'`) — igual que el PUT.
- **no consulta ni bloquea por límite de fiados** (es un guard de alta, no de edición).
- mantiene `riskSignals` (cambiar precio/cantidad en un pedido existente ES un vector), pero **excluye el propio pedido** del historial de comparación.
- `allowedActions = ['actualizar']` (nunca `'crear'`); `auditPreview.accion = 'ACTUALIZAR_PEDIDO'`, `recurso = 'Pedido (edición)'`.

#### Semántica de cálculo (definición normativa)

| Campo | Definición |
|---|---|
| `precioUnitario` | precio final resuelto por Pricing. El recargo de domicilio se suma **solo** cuando el origen es el precio base (`precioOrigen='base'`), `canal=DOMICILIO` y el producto `aplicaDomicilio`. Manual, especial de cliente/negocio y volumen son finales y ya incluyen el domicilio (#493) |
| `subtotalItem` (`items[].subtotal`) | `precioUnitario × cantidad` |
| `total` | `Σ subtotalItem` |
| `recargoDomicilio` | `Σ (sobreCostoDomicilio_producto × cantidad)` sobre los ítems con `precioOrigen='base'` y `aplicaDomicilio=true`, **solo cuando `canal=DOMICILIO`**; `0` en `PUNTO` |
| `subtotal` | `total − recargoDomicilio` (el monto equivalente sin el recargo) |
| identidad | `total = subtotal + recargoDomicilio` |

El recargo **no se suma otra vez** sobre el precio ya resuelto: `precioUnitario` lo trae incorporado; `recargoDomicilio` es solo el desglose informativo de cuánto de ese total corresponde al recargo.

Pagos (proyección virtual, sin efecto):

| Campo | Definición |
|---|---|
| `pagosNormalizados` | `normalizarPagos(request.pagos, total).pagosAplicados` |
| `totalPagado` | `Σ pagosNormalizados.monto` |
| `saldoProyectado` | `calcularSaldo(total, totalPagado)` = `max(0, total − totalPagado)` |
| `saldoFavorProyectado` | `normalizarPagos(request.pagos, total).excedente` — lo que en el commit iría a `Cliente.saldoFavor` |
| `estadoEntregaProyectado` | `'ENTREGADO'` sólo si `entregado === true`; si no `'PENDIENTE'` |
| `estadoPagoProyectado` | `calcularEstadoPago(total, totalPagado, estadoEntregaProyectado)` |

```ts
// Response 200 — forma del Plan Técnico §13
{
  calculation: {
    items: Array<{
      producto: string
      cantidad: number
      precioUnitario: number                 // ya incluye recargo domicilio si aplica
      subtotal: number                       // precioUnitario × cantidad
      precioOrigen: 'manual' | 'cliente' | 'volumen' | 'base'
    }>
    subtotal: number                         // total − recargoDomicilio
    recargoDomicilio: number
    total: number                            // Σ items[].subtotal
    totalPagado: number                      // Σ normalizarPagos(...).pagosAplicados
    saldoProyectado: number                  // calcularSaldo(total, totalPagado)
    saldoFavorProyectado: number             // normalizarPagos(...).excedente
    estadoEntregaProyectado: 'PENDIENTE' | 'ENTREGADO'
    estadoPagoProyectado: 'PENDIENTE' | 'PARCIAL' | 'PAGADO' | 'ANTICIPADO'
  }
  permissions: {
    canCreate: boolean                       // rol OK && cliente no bloqueado && fiado dentro de límite
    canSetManualPrice: boolean               // hoy: true para ADMIN/ASISTENTE (sin política de umbral — PENDIENTE §8.2)
  }
  allowedActions: Array<'crear' | 'crear-y-enviar-a-ruta' | 'actualizar'>  // 'actualizar' en modo edición
  warnings: Array<{ code: string; message: string; field?: string }>
    // FIADO_SOBRE_LIMITE, CLIENTE_BLOQUEADO, DIRECCION_FALTANTE (DOMICILIO sin dirección), PRECIO_MANUAL_APLICADO
  credito?: { limite: number; abiertos: number; saldoAbierto: number; saldoOperacion: number
              abiertosDespues: number; saldoDespues: number; bloqueado: boolean
              causa?: 'LIMITE' | 'CLIENTE_BLOQUEADO' }
    // P0-3 (#357): bloque que pinta el panel de crédito del Hub. Ausente para CONSUMIDOR_FINAL, edición y cliente nuevo.
  excepcionNoAplica?: { id: string; motivo: 'VENCIDA' | 'SALDO_EXCEDE_AUTORIZADO'; saldoAutorizado: number }
    // la excepción enviada (`excepcionId`) ya no sirve: solo vale el día en que se autorizó (Bogotá) y hasta el saldo autorizado. Se acompaña del warning EXCEPCION_NO_APLICA.
  riskSignals: Array<{ tipo: string; severidad: 'BAJA' | 'MEDIA' | 'ALTA'; detalle: string }>
    // de calcularAlertasCliente. Vacío para CONSUMIDOR_FINAL (el detector lo excluye).
  requiresAuthorization: boolean             // SIEMPRE false hoy — se activa cuando exista política de umbral (PENDIENTE §8.2)
  authorizationPolicy?: string
  auditPreview: {
    actor: string                            // userId de la sesión
    accion: 'CREAR_PEDIDO'
    recurso: 'Pedido (nuevo)'
    valoresRelevantes: {
      total: number
      clienteId: string
      canal: string
      origen: string
      tienePrecioManual: boolean
    }
  }
}
```

| Error | HTTP | Causa |
|---|---|---|
| datos inválidos (Zod) | 400 | forma del request |
| no autenticado / rol | 401 / 403 | sesión / `requireRole` |
| `CLIENTE_NOT_FOUND` | 404 | `clienteId` no existe |
| `PEDIDO_ORIGEN_NOT_FOUND` | 404 | `pedidoOrigenId` no existe (G11.B) |
| `PEDIDO_ORIGEN_IDENTIDAD_INVALIDA` | 422 | Cliente, negocio o canal no coincide con el origen; la creación vuelve a comprobarlo dentro de la transacción |
| `PEDIDO_NOT_FOUND` | 404 | `pedidoId` (modo edición) no existe |

#### Historial para riesgo

El preview obtiene los **últimos 5 pedidos válidos** del cliente vía `IPedidoRepository.findMany({ clienteId, estadoEntrega: ['PENDIENTE','EN_RUTA','ENTREGADO','NO_ENTREGADO'] }, { take: 5, orderBy: 'desc' })` (excluye `ANULADO`/`CANCELADO` por inclusión de los estados válidos) y los mapea a la forma legacy que lee `calcularAlertasCliente` vía `Pedido.toLegacyFields()`. **No se crea `findRecentByCliente`.** El límite de 5 coincide con la lógica actual del detector (trabaja con los últimos 5; requiere ≥3 para la mediana de `MONTO_ANOMALO`).

**Principios del contrato:**

- **Read-only garantizado — verificado por comportamiento, no solo por `grep`.** Además del guardrail estático (el route no importa repos de escritura, `PrismaTransactionManager` ni `withAdvisoryLock` ni llama `$transaction`), el test de integración captura el estado de `Pedido`, `PedidoItem`, `Pago`, `Factura` y `Cliente` **antes y después** de `preview` y verifica que no cambió ninguna fila ni ningún campo.
- **`requiresAuthorization` es `false` hoy** para toda creación — no se inventa un umbral (PENDIENTE §8.2). El campo está en el contrato para que el frontend lo consuma; se activa cuando negocio defina la política de precio manual / doble control.
- **`riskSignals` ≠ bloqueo ≠ autorización.** Una señal nunca quita `'crear'` de `allowedActions`. Solo `warnings` derivados del estado de fiado/bloqueo del cliente pueden hacerlo — decisión del backend, no del preview.
- **`CONSUMIDOR_FINAL`** = ausencia de cliente real: sin historial/riesgo antifraude, sin comportamiento comercial de cliente real, sin crear ni modificar cliente. El preview reutiliza la exclusión que `calcularAlertasCliente` ya hace, no la reimplementa.
- **El commit real (`POST /api/pedidos`) revalida y recalcula todo** dentro del lock (OWASP Transaction Authorization: no confiar en datos preparados entre preview y commit). El preview proyecta virtualmente `saldoFavor`, la normalización de pagos y el excedente con las **mismas reglas**, pero **sin ejecutar ningún efecto**.

---

## `GET /api/pedidos/counts` — extendido (Fase 4a del Hub)

Conteos para la cabecera de focos del Pedido Hub (blueprint §2.2). **Aditivo** — los 4 campos previos (`fiadosCount`, `alertasCount`, `atrasadosCount`, `enRiesgoCount`) no cambian.

- **Rol:** ADMIN, ASISTENTE, CONTADOR, REPARTIDOR
- **Un solo request** — todos los conteos en un `Promise.all` (contrato §4.2: máximo un request adicional para conteos).

```ts
// Response 200 (campos nuevos)
{
  // ...previos...
  porPlanificarCount: number      // PENDIENTE con embarqueId null (hoy o atrasados)
  enRutaCount: number             // pedidos con estadoEntrega EN_RUTA
  esperandoPagoTotal: number      // Σ saldo de ENTREGADO con saldo > 0 (excluye CONSUMIDOR_FINAL)
  pendientesN2Count: number       // ObligacionPendiente con estado ABIERTA
}
```

---

## `GET /api/pedidos/[id]` — extendido (Fase 4b del Hub — BRECHA §9.2 resuelta)

Aditivo a la respuesta existente (`{ pedido: { ...PedidoResumenDTO, enrichment } }`). Solo lectura — el GET no toca use cases de escritura ni `$transaction`. Sigue exigiendo `requireOwnership('pedido', id)`.

```ts
// pedido: { ...previo, + }
{
  pendienteN2: {
    id: string; producto: string; remanente: number; estado: string
    actividades: Array<{ id, tipo, cantidad, cantidadCumplida, estado, modo, embarqueId }>
  } | null                                 // ObligacionPendiente (@unique pedidoId)
  embarqueResumen: { id, numeroDia, estado, repartidor, horaSalida } | null
  pagosDetalle: [{ id, metodo, monto, fecha, confirmacion }]   // P1-1 PR B (#379): hora y confirmación de cada pago
  items[].tramoVolumen: { cantMin, cantMax } | null             // P1-1 PR B (#379): tramo de volumen (tabla vigente; null si el precio ya no coincide)
  items[].autorizadoPorAdmin: boolean                           // P1-1 PR B (#379): precio manual autorizado por un admin
  creadoPor: string | null                                      // P1-1 PR B (#379): nombre de quien registró el pedido
  pedidosVinculados: Array<{ id, numero, rol: 'demanda' | 'origen', total, estadoEntrega }>  // G11.B
  casosAbiertos: Array<{ id, alertaTipo, severidad, status }>   // Caso status ABIERTO|EN_PROCESO
}
```

Tipo: `PedidoPeekExtras` en `src/modules/pedidos/application/dto/index.ts`.

## Excepciones de crédito — quien autoriza (P0-3 PR 2, #357)

Permiso **por usuario** (`User.puedeAutorizarExcepcionCredito`), no por rol. El servidor es la autoridad: la UI solo muestra u oculta botones.

### `GET /api/pedidos/excepciones-credito`
Solicitudes `PENDIENTE` (máx. 50, las más antiguas primero). Roles ADMIN/ASISTENTE/REPARTIDOR.
- Con permiso: `{ puedeResolver: true, excepciones: [{ id, motivoSolicitud, solicitadoAt, operacionSaldoSnapshot, cliente: {id, nombre}, solicitadoPor: {id, nombre} }] }`.
- Sin permiso: `200 { puedeResolver: false, excepciones: [] }` (el aviso del Hub no aparece; no es un error).

### `GET /api/pedidos/excepciones-credito/[id]` — extendido
Se agrega `puedeResolver: boolean` junto a `excepcion`. Es informativo: `PATCH` vuelve a exigir el permiso (403 sin él).

### UI
`/pedidos?openExcepcionCredito=<id>` (enlace de la notificación `EXCEPCION_CREDITO_SOLICITADA`) abre la ventana de decisión; el aviso de `/pedidos` lista las pendientes (refresco cada 30 s con la pestaña visible). Autorizar vale hasta el saldo autorizado y vence al cierre del día (Bogotá).

### Quién tiene el permiso de autorizar (P0-3 PR 3, #357)
Se administra en Administración > Usuarios y **solo lo cambia un ADMIN** (`PUT /api/users/[id]` con `puedeAutorizarExcepcionCredito`; el endpoint y la pantalla ya exigen rol ADMIN). Reglas en el servidor (`src/lib/autorizador-credito.ts`), serializadas con el lock `AUTORIZADOR_CREDITO`:
- Solo ADMIN o ASISTENTE pueden recibirlo (otro rol → 409). Cambiar a un rol sin derecho lo quita.
- No se puede quitar el permiso, cambiar de rol ni desactivar (`PUT` activo=false o `DELETE`) a la última persona activa que lo tiene → 409 con mensaje.
- Cada cambio queda en la auditoría (`User`, `UPDATE`).
- Al desplegar no hay migración: la columna ya existe y por defecto nadie tiene el permiso. Un ADMIN debe asignarlo (a sí mismo o a otra persona) para que las solicitudes tengan quién las resuelva.


## Consulta del Hub: filtros y resumen (#515, #516)

Implementación de la maqueta V6 aprobada por el PO en esta fase. El registro de
trabajo y evidencia de entrega permanece en los Issues #515 y #516; esta sección
describe el contrato técnico y no sustituye las decisiones de producto.

`GET /api/pedidos/consulta` conserva los permisos de `view:pedidos`. Devuelve
`pedidos`, `total`, `page`, `pageSize`, `leidoAt`, `consultaKey`, `repartidores` y
`resumen` en una transacción PostgreSQL Repeatable Read. Lista, conteo y resumen
usan el mismo conjunto; los totales no se calculan sobre la página visible.
`GET /api/pedidos`, Fiados, Alertas y el generador de habituales conservan sus
contratos independientes.

- Sin parámetros: Hoy en Bogotá, registros activos, ambos canales, sin resumen.
  Aplicar explícitamente filtros habilita el resumen; limpiar vuelve a Hoy.
- `desde`, `hasta`, `desdeHora`, `hastaHora`: intervalo continuo en Colombia,
  inclusivo de todo el minuto final. Sin hora se incluye el día completo. No es
  una ventana horaria que se repite cada día. `all=true` elimina las fechas y no
  admite horas sin fechas. Un rango inválido devuelve 400.
- `fechaBase`: `pedido` usa `Pedido.fecha`; `creacion` usa `createdAt`; `entrega`
  usa evidencia de entregas; `cobro` usa la clasificación monetaria canónica por
  fecha de registro. Una deuda antigua cobrada hoy puede aparecer en Cobros.
- `canal`, `origen`, estados, `clienteId`, `repartidorId` repetido, `search`,
  `pago`, `registro`, `foco`, `conRecurrencia`, `page`, `pageSize`: ver el parser
  compartido en `src/lib/pedidos-consulta.ts`. La búsqueda de texto es literal
  (incluidos `%` y `_`) y se aplica en el servidor antes de paginar.
- El repartidor del filtro es quien entregó según evidencia, no quien tiene un
  embarque asignado actualmente. Un pedido aparece una sola vez aunque varias
  entregas o repartidores coincidan.
- Pagado y saldo son los acumulados actuales de los pedidos seleccionados;
  fiado es un subconjunto del saldo entregado, nunca un importe adicional.
  Cobros muestra movimientos registrados en el intervalo, agrupados por medio,
  usando `cobros-periodo.ts`; conserva avisos de procedencia por conciliar.
- Los productos se cuentan por separado. Por fecha de entrega se suman deltas
  documentados dentro del rango. Históricos sin cantidades u hora verificable
  muestran la limitación, sin atribuir el acumulado completo a un horario.
- Solo ADMIN/CONTADOR reciben el enlace a la factura. El enlace usa su ID exacto
  y conserva el regreso al pedido y la consulta. Los retornos externos se
  rechazan también al abrir el pedido en otra pestaña.
- Respuesta privada, `no-store`. Un fallo devuelve 503; el cliente conserva la
  última lectura y su fecha, sin sustituirla por ceros ni mezclar consultas.

La gestión directa y Planificar utilizan los flujos existentes. No se cambia el
interruptor, la matriz de permisos, el proceso de pagos ni las comisiones. No se
reparan históricos ni se introduce una migración. El control horario de
Embarques queda fuera de esta fase; #516 no se cierra por este contrato.
