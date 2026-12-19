# Revisión integral del Pedido Hub — decisiones, paridad e integridad

> **Referencia técnica o plan fechado.** Sus instrucciones de ramas, merge o despliegue son históricas. Para retomar trabajo, aplicar el [flujo GitHub vigente](../../docs/agentes/flujo-entrega.md). Esto no invalida las decisiones de producto que sigan aprobadas.

- **Versión:** 1.1 — 2026-10-08. La v1.1 incorpora la respuesta del equipo ("Resolución integral del Hub de Pedidos"), la confirmación del negocio sobre las 57 operaciones y la contención ejecutada.
- **Estado:** contención P0 **ejecutada**. El procedimiento de regularización histórica (§10) espera aprobación. Las correcciones de código siguen el plan §6.
- **Actualización v1.2 — 2026-10-14:** este documento llega a `main` (antes vivía solo en la rama `claude/soak-status-67xd9k`, aunque `AGENTS.md` y el código lo citaban). El §12 registra qué del plan §6 ya está en `main` (#287) y agrega dos brechas nuevas (B-19, B-20) que la matriz del §4 había calificado ✅ por presencia de la pantalla. El cuerpo v1.1 (§0–§11) se conserva sin cambios, salvo las filas marcadas en la matriz del §4. Seguimiento: #345 (umbrella), #346, #347.
- **Datos sensibles:** el repositorio es **público**. Este documento solo tiene cifras agregadas y números de pedido. La matriz con nombres de clientes y usuarios se entregó aparte al equipo y **no** se versiona.
- **Origen:** solicitud del equipo "Revisión integral del nuevo Hub de Pedidos" (2026-10-08).
- **Base de código revisada:** `main` @ `a4e97fc2`.
- **Datos de producción:** consultas de solo lectura y agregadas (Supabase), 2026-10-08.

---

## 0. Fuentes de autoridad

| # | Fuente pedida por el equipo | Disponible | Qué se usó en su lugar |
|---|---|---|---|
| 1 | Contexto Maestro v1.1 | ❌ no está en el repo ni en el historial de la sesión | `AGENTS.md` (contratos del proyecto) |
| 2 | Plan Maestro Consolidado v3.1 | ❌ no está en el repo | `AGUA_BAMBU_INTEGRIDAD_COMERCIAL_CONVERGENCIA_v1.0.md` + ADRs `Aceptado` |
| 3 | Plan Técnico de Desarrollo de Pedidos v1 | ⚠️ parcial | `AGUA_BAMBU_PEDIDOS_PLAN_TECNICO_UX_ANTIFRAUDE_v1.0.md`, `00-plan-frontend-rediseno-integral.md` |
| 4 | Plan de Crédito/Fiado y Excepciones v1.1 | ⚠️ versiones v1.0 | `AGUA_BAMBU_F1_DISENO_TECNICO_AUTORIDAD_CREDITO_v1.0.md`, `AGUA_BAMBU_F2_MAPA_Y_DISENO_EXCEPCIONES_CREDITO_v1.0.md` |
| 5 | ALS UX + decisiones posteriores | ✅ | `AGUA_BAMBU_PEDIDOS_UX_ARCHITECTURE_LEVEL_SPECIFICATION_v1.0.als.md`, `03-blueprint-experiencia-hub.md`, `PEDIDOS_PENDIENTES_DECISION_PO_v1.0.md`, `VENTA_LIBRE_EXPERIENCIA_HUB_v1.0.md` |
| 6 | Código de `main` | ✅ | `a4e97fc2` |

> **Actualización v1.1 (b):** el v3.1 tampoco está en el historial de esta sesión de Claude Code (revisados todos los mensajes y adjuntos). En la raíz del repo existe `plan-maestro-v11.1-equipo-desarrollo.md`, pero su alcance es embarques, ledgers, cartera y conciliación, no el plan comercial v3.1. Se usa como fuente complementaria.
>
> **Actualización v1.1:** el equipo confirma que el Plan Maestro Consolidado v3.1 está en los archivos del Proyecto Agua Bambú. Esa ubicación **no es accesible desde este entorno**: se buscó en el repo, en el historial de la sesión y en Google Drive, sin resultado. Las afirmaciones del equipo sobre su contenido se toman como DECIDIDAS donde el equipo las cita explícitamente (p. ej. que la regularización post-entrega existe como principio, §5). El resto queda marcado **NO VERIFICADO contra v3.1** hasta poder leerlo. Pedido: adjuntar el v3.1 (y el Contexto Maestro íntegro) a la sesión o al repo privado.

Convención de clasificación usada en todo el documento:

- **DECIDIDO** — decisión aprobada con fuente.
- **PROPUESTA** — documentada, no aprobada.
- **PENDIENTE** — el negocio no la ha decidido.
- **ESTADO TÉCNICO** — lo que hace `main` hoy.
- **BRECHA** — diferencia entre plan y código.

---

## 1. Incidente P0 activo — ventas rápidas sin pago persistido

**ESTADO TÉCNICO (producción, verificado 2026-10-08):**

| | 14 días antes de activar el Hub | Desde la activación (2026-09-23 ~19:35 Bogotá) |
|---|---|---|
| `VENTA_RAPIDA` creadas | 88 · **todas `PAGADO`**, saldo $0 | 57 entregadas + 2 anuladas · **todas `PENDIENTE` de pago** |
| Filas `Pago` | normales | **0** (la última es del 2026-09-23 23:34 UTC, justo antes de activar) |
| Saldo registrado | $0 | **$621.900**, todo a cargo de `CONSUMIDOR_FINAL` |
| `CierreDia` en la ventana | — | 0 |
| Último pedido | — | 2026-10-06 20:36 UTC (el Hub sigue activo) |

**Causa raíz (verificada en código):**

1. El workspace del Hub no tiene zona de cobro. `DraftPedido.pagos` nace `[]` (`workspace-reducer.ts:26`). La acción `SET_PAGOS` existe (`workspace-reducer.ts:121`), pero **ningún componente la dispara**. El commit envía `pagos: state.draft.pagos` (`pedido-workspace/index.tsx:313`), es decir siempre vacío.
2. El servidor solo crea `Pago` si recibe `pagos` (`CrearPedidoUseCase.ts`, `normalizarPagos(input.pagos || [], …)`). Con `[]` la venta queda `ENTREGADO` + `PENDIENTE` con saldo igual al total.
3. **El backend no impide saldo sobre `CONSUMIDOR_FINAL`.** `GetFiadoStatusUseCase.ts:92` devuelve `NOT_APPLICABLE` para el cliente canónico sin mirar si la operación deja saldo. El legacy lo impedía **solo en la UI** (`pedido-form-unified/index.tsx`: `requiereCliente = … || saldoPendiente > 0`). Eso viola la ALS A6 ("UI guidance ≠ security"). El Hub no replicó la regla de UI, y nada la sostuvo en el servidor.
4. Ningún test (unit, integración ni E2E del Hub) verifica que una venta del Hub persista `Pago` y quede `PAGADO`. Por eso pasó los gates F10-1..F10-8.

**Regla del soak (`fase10a-preflight-informe.md`, "Reglas del soak") — DECIDIDO:** "Rollback inmediato ante regresión crítica (… precio o saldo incorrecto …)". **El caso cumple el criterio.** Recomendación: `NEXT_PUBLIC_PEDIDOS_V2=false` en Production + redeploy de `main` actual. No conviene promover el deploy legacy del 23/09, porque se perderían #277–#285.

**Datos históricos:** no se corrige nada sin conciliación. Ver §6, P0-4, y §10.

### 1.1 Contención ejecutada (2026-10-08)

| Verificación previa | Resultado |
|---|---|
| `main` actual | `5ac19f3a` (#286). Igual al deploy de Production vigente `dpl_BPWroRFaCw42quVc8zCcWVftmt47` |
| Flag | `NEXT_PUBLIC_PEDIDOS_V2="true"` (Production, id `dqwoz62SlHQexlN3`). Se lee como `=== 'true'` (`src/lib/flags.ts:15`) |
| Legacy sobre ese mismo commit | Build local de `5ac19f3a` con el flag OFF + Postgres local. E2E: venta rápida legacy → "Pagar completo" → "Cobrar". En BD: `Pago` creado (1), monto = total, `estadoPago = PAGADO`, saldo 0. **PASA** |
| Compatibilidad con cambios posteriores | Se redesplegó el **mismo** commit `5ac19f3a`, no el deploy del 23/09; #277–#286 se conservan |

| Acción | Detalle |
|---|---|
| Flag | `NEXT_PUBLIC_PEDIDOS_V2 = "false"` en Production, con comentario de contención |
| Redeploy | `dpl_7PVDLdT8GKDsk83NhBSfGNFatxWu` (commit `5ac19f3a`), creado **después** del cambio del flag. `READY`, servido en `portal.aguabambu.com` |
| Prueba controlada posterior | Pendiente de evidencia: verificación read-only de las primeras ventas **reales** posteriores al deploy (`Pago` y `estadoPago`). No se fabrican ventas en producción |
| Reactivación | Solo después del fix P0 (§6) y con un soak nuevo |

### 1.2 Confirmación del negocio (2026-10-08) y hallazgos de conciliación

- **Negocio:** las 57 operaciones se pagaron, **excepto las de una clienta identificada**.
- **Hallazgo:** en el sistema, **ninguna** de las 57 está a nombre de esa clienta. Todas son `CONSUMIDOR_FINAL`, porque la venta rápida del Hub no permitía elegir cliente (B-05).
- **Identificación confirmada por el negocio (08/10):** son las ventas a precio $2.000 por paca: **4 ventas, $220.000**. Las otras **53 se pagaron: $401.900**. **Cerrado (negocio, 08/10):** las 4 fueron fiadas completas, sin abonos, y la que coincidía con el pedido prepagado es **compra nueva** (no hay doble conteo). Tratamiento R3: corrección de identidad auditada, sin `Pago`. El pedido prepagado de la clienta sigue pendiente de entrega y se revisa aparte.
- ~~**Posible doble conteo:**~~ descartado por el negocio. La clienta tiene un pedido anterior **pagado por anticipado y no entregado**, y una de las 57 coincide exactamente en producto, cantidad y monto con él. Si fue la entrega de lo ya pagado, no es una venta nueva y no se le registra pago.
- **Posibles duplicados por doble clic:** 2 pares de ventas con el mismo minuto y los mismos ítems.
- **Evidencia de caja en el sistema: ninguna.** No hay `Pago`, `Abono`, `Gasto` ni `CierreDia` en la ventana (nunca se ha registrado un `CierreDia`). El medio de pago solo puede salir de evidencia externa: la hoja de control del negocio, extractos Nequi/Daviplata/banco, el conteo de caja.
- **Brecha de auditoría preexistente:** `Pedido.createdById` está vacío en todos los pedidos desde septiembre (antes y después del Hub). El usuario que registró cada venta solo consta en `Historial`.

---

## 2. Decisiones históricas recuperadas

### 2.1 Origen, canal, cumplimiento y situación económica

| ID | Decisión | Clase | Fuente |
|---|---|---|---|
| D-OC1 | `origen` = **procedencia / mecanismo de captura** (`PEDIDO`, `VENTA_RAPIDA`, `VENTA_LIBRE`, `RECURRENTE`). No determina el estado final; ese sale de lo ocurrido (entrega/pago) | DECIDIDO | ADR-PEDIDO-ORIGEN-CANAL-001 §3 |
| D-OC2 | `canal` (`PUNTO`/`DOMICILIO`) es independiente de `origen`. Las 4 combinaciones son válidas, incluida `VENTA_RAPIDA + DOMICILIO` | DECIDIDO | ADR-PEDIDO-ORIGEN-CANAL-001; ALS §7 ("Nunca `PUNTO = VENTA_RAPIDA`") |
| D-OC3 | `VENTA_RAPIDA` = "experiencia de captura rápida en punto, no un tipo de negocio" | DECIDIDO | ADR-PEDIDO-ORIGEN-CANAL-001 §3 (cita Plan §22) |
| D-OC4 | **`origen` se deriva de si hay cliente real**: cliente seleccionado o nuevo → `PEDIDO`; sin cliente (`CONSUMIDOR_FINAL`) → `VENTA_RAPIDA`. Nunca de `canal` | DECIDIDO (PO 2026-09-06, PR #205) | `PEDIDOS_PENDIENTES_DECISION_PO_v1.0.md` §5.5.2 |
| D-OC5 | `CONSUMIDOR_FINAL` = **ausencia de cliente real**, no un tipo comercial | DECIDIDO | AGENTS.md; ALS §21; Plan Técnico UX ("Consumidor final") |
| D-OC6 | Intent picker: "Vender ahora (mostrador/ruta)" → `VENTA_RAPIDA` (oficina); `VENTA_LIBRE` (repartidor) **diferido** con el modo REPARTIDOR | DECIDIDO + PENDIENTE §8.3 | Blueprint §3.1, §8.3–8.4 |
| D-OC7 | `VENTA_LIBRE` = operación originada en ejecución logística sin pedido previo (`embarqueOrigenId`). El comprador es cliente existente, cliente nuevo o consumidor final **como elección explícita** | DECIDIDO | ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001; `VENTA_LIBRE_EXPERIENCIA_HUB_v1.0.md` §11 (VL-05) |
| D-OC8 | La venta rápida puede entregarse después (`entregado=false` → `PENDIENTE` + `ANTICIPADO` si va prepagada). Gated por flag, **OFF en producción** | DECIDIDO | ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001 |
| D-OC9 | Origen / canal / entrega / pago se presentan **contextualmente**, nunca colapsados en un "tipo" | DECIDIDO | Blueprint §1.1 (4), gate G5 |

> ⚠️ **TENSIÓN ENTRE FUENTES (requiere decisión, §7 D1).** D-OC4 (PO, 06/09) hace `VENTA_RAPIDA ⇔ sin cliente real`. La solicitud del equipo del 08/10 pide **no** inferir "Venta Rápida = Consumidor Final" y quiere una venta rápida con cliente cuando hace falta. D-OC4 fue declarada "no se reabre" en cuatro documentos. No se resuelve por inferencia: o la solicitud reabre D-OC4 explícitamente, o se mantiene y la "venta rápida con cliente" se registra como `PEDIDO` capturado con la experiencia rápida (§7 D1).

### 2.2 Dinero, crédito y fiado

| ID | Decisión | Clase | Fuente |
|---|---|---|---|
| D-$1 | `venta ≠ cobro ≠ cartera ≠ efectivo` | DECIDIDO | Blueprint §1.4 |
| D-$2 | Prepago / pago al crear viaja en `pagos[]` del `POST /api/pedidos` (ADMIN/ASISTENTE/REPARTIDOR) | DECIDIDO | Blueprint §1.4 |
| D-$3 | Cobro posterior de un fiado → `POST /api/pedidos/pagar-fiado` (lock `CARTERA:{clienteId}`, FIFO multi-factura). El rediseño de Pedidos **no** rediseña Cartera | DECIDIDO | Blueprint §1.4, §6.2 |
| D-$4 | Autoridad única de crédito: `GetFiadoStatusUseCase` (Preview, Commit, Venta Libre). Bloquea **solo si la operación deja saldo** y `count >= límite` | DECIDIDO (F1) | F1 Diseño §1, §7 |
| D-$5 | `CONSUMIDOR_FINAL` **nunca se bloquea por límite** (`NOT_APPLICABLE`) | DECIDIDO (F1) | F1 Diseño §7 |
| D-$6 | Una operación con saldo **exige cliente identificado** | ESTADO TÉCNICO solo en UI legacy; el servidor no lo exige | `pedido-form-unified/index.tsx` (`requiereCliente`); la solicitud del 08/10 lo pide como regla |
| D-$7 | Excepción de crédito autorizada (`excepcionId`) permite superar el límite con traza | DECIDIDO (F2) | F2 Mapa/Diseño; `validators.ts:114-115` |
| D-$8 | Saldo a favor se aplica automáticamente; el excedente se acredita | DECIDIDO | `POLITICA_SALDO_FAVOR_Y_DIFERENCIAL_NEGATIVO_v1.0.md`; `CrearPedidoUseCase` |
| D-$9 | Pagos de embarque: captura y conciliación propias | DECIDIDO | ADR-PAGO-EMBARQUE-CAPTURA-001, ADR-PAGO-REPORTADO-CONFIRMADO-001 |

> D-$5 y D-$6 no se contradicen. D-$5 dice que a `CONSUMIDOR_FINAL` no se le aplica el *límite de fiados*. D-$6 dice que una operación *con saldo* no puede quedar a cargo de `CONSUMIDOR_FINAL`. Hoy D-$6 vive solo en la UI legacy, y eso es la **BRECHA B-02**.

### 2.3 Precios, promociones y regalos

| ID | Decisión | Clase | Fuente |
|---|---|---|---|
| D-P1 | El backend calcula precio y total; el frontend muestra (A1) | DECIDIDO | ALS §2 A1, §9 |
| D-P2 | Precedencia de precio: `negocio.preciosEspeciales` → `cliente.preciosEspeciales` → tabla/volumen | DECIDIDO | AGENTS.md Known Issue #18 (`/api/precios/resolver`) |
| D-P3 | Precio excepcional: autorizado vs propuesto, diferencia, motivo y autorización si la política lo pide | DECIDIDO | ALS §9, §14 |
| D-P4 | Regalo/promoción: consume inventario **una vez**, exige `autorizadoPorId`, nunca es un cobro ficticio. Movimiento `PROMOCION` en el ledger físico | DECIDIDO | ADR-PROMOCION-001, ADR-AUTORIZACION-REGALOS-001 |
| D-P5 | Descuento: registrar valor, %, motivo, usuario y autorización | PROPUESTA (Plan Técnico UX) | Plan Técnico UX "Descuentos" |
| D-P6 | Umbrales monetarios de control | PENDIENTE DE NEGOCIO | Blueprint §8.2 |

### 2.4 Cumplimiento, embarque y detalle

| ID | Decisión | Clase | Fuente |
|---|---|---|---|
| D-C1 | Cumplimiento parcial: el pedido conserva identidad; el remanente se gestiona por N2 (modo, diferencial sobre la parte afectada) | DECIDIDO | N2 ALS v2.0, `CUMPLIMIENTO_PARCIAL_ALS_v2.md`, ADR-OBLIGACION-001 |
| D-C2 | Corrección (G11.A) ≠ nueva demanda (G11.B), elección explícita | DECIDIDO | Blueprint §5.2 |
| D-C3 | Peek por capas; el **detalle completo `/pedidos/[id]` sigue existiendo** para deep-links y casos que el peek no cubre | DECIDIDO | Blueprint §3.5 |
| D-C4 | Vincular a embarque no inventa entrega ni pago | DECIDIDO | Blueprint §6.2 |

---

## 3. Diagnóstico contra `main`

| ID | Hallazgo | Evidencia | Severidad |
|---|---|---|---|
| **B-01** | El Hub no captura pagos: `pagos` siempre `[]` | `pedido-workspace/index.tsx:313`; `workspace-reducer.ts:26,121`; ningún dispatch de `SET_PAGOS` | **P0** |
| **B-02** | El servidor acepta saldo sobre `CONSUMIDOR_FINAL` | `GetFiadoStatusUseCase.ts:92`; producción: 57 ventas, $621.900 | **P0** |
| **B-03** | Ningún test verifica `Pago` persistido + `estadoPago` desde el Hub | inventario de `e2e/pedidos-hub.spec.ts` y `src/components/pedido-workspace/__tests__` | **P0** |
| **B-04** ✅ #357 | El Hub no envía `excepcionId`: un cliente en límite con saldo no tiene camino de excepción desde el Hub | `DraftPedido` sin `excepcionId` (`pedido-workspace/types.ts`) | P0 (crédito) |
| **B-05** 🟡 #394 | Venta rápida forzada a `CONSUMIDOR_FINAL` sin opción de identificar al comprador | `pedido-workspace/index.tsx` (`intent === 'venta-rapida'` → `clienteId: 'CONSUMIDOR_FINAL'`; panel fijo "Venta rápida — Consumidor Final") | P1 (depende de §7 D1) |
| **B-06** | El origen se deriva en el commit de `tieneClienteReal`, no de la intención. Elegir "Tomar un pedido" sin cliente produce `VENTA_RAPIDA` | `pedido-workspace/index.tsx:305` | P1 (consistente con D-OC4; choca con la solicitud del 08/10) |
| **B-07** ✅ #377 | El detalle da 404: el peek y el command menu enlazan a `/pedidos/${id}`, que no existe | `peek-panel.tsx:163`, `command-menu.tsx:90`; no existe `src/app/(app)/pedidos/[id]/` | **P1** |
| **B-08** ✅ #377 | `?openPedido=` solo abre si el pedido está en la lista cargada (hoy) | `pedidos-client/index.tsx:609-616` | P1 |
| **B-09** | Venta rápida sin "Entregar después" en el Hub. El legacy lo tiene, gated por flag OFF en producción | `SET_ENTREGADO` sin dispatch; legacy `entrega-ahora`/`entrega-despues` | P2 (flag OFF) |
| **B-10** 🟡 #389 | La venta rápida oculta la zona de entrega: no puede ser `DOMICILIO` con datos | `pedido-workspace/index.tsx` (`!esVentaRapida && <WorkspaceEntrega>`) | P1 (D-OC2 exige `VENTA_RAPIDA + DOMICILIO`) |
| **B-21** ✅ #419 (#421) | No hay forma de cambiar el destino (dirección, barrio o link) solo para un pedido; y en una persona sin tienda escribir otra dirección sobrescribe la guardada del cliente | `pedido-workspace/workspace-entrega.tsx` (con entrega suficiente solo hay resumen); `resolve-actualizar-cliente.ts` + `CrearPedidoUseCase` (`updateDireccion`); `ubicacion-entrega-input.tsx` (no leía links cortos) | P1 |
| **B-11** ✅ #385 (#388), #392 (#393) | La búsqueda cubre nombre, teléfono, contactos, negocios, barrio, dirección y referencia, pero el resultado no indica **qué entidad** coincidió ni preselecciona el negocio | `src/lib/cliente-search.ts`; `PedidoContextPanel` | P2 |
| **B-12** | Precio editable en línea y "Restaurar precio base": **existen** (paridad OK) | `pedido-item-editor.tsx:111-121` | — |
| **B-13** | Precios especiales y por volumen: el preview los aplica (`precioOrigen`). Paridad a confirmar con E2E por cliente con precio especial | `use-preview.ts`, `PreviewPedidoUseCase` | P2 (verificación) |
| **B-14** | Promoción, regalo y descuento: **no hay captura en ninguna UI de Pedidos** (ni legacy ni Hub). Solo se ve el movimiento `PROMOCION` en el ledger de Embarques | `movimiento-timeline.tsx`; sin coincidencias en `pedidos/`, `pedido-workspace/`, `pedido-form-unified/` | No es regresión; brecha de plan (§7 D4) |
| **B-15** | Venta originada en ruta (`VENTA_LIBRE`): no está en el Hub, **diferida por decisión** (§8.3). Sigue por `/repartidor` | Blueprint §2.5, §8.3 | No es regresión |
| **B-16** ✅ #453 | Embarque y repartidor: visibles en el peek (`peek-relaciones.tsx:48-50`); en la lista solo "asignado / sin planificar" | `derive-operacion.ts:74` | P2 |
| **B-17** ✅ #434 | "Nueva operación" visible para CONTADOR (backend 403) | O-2 del informe F10a | P2 |
| **B-18** | `PedidoAuditDiff` no existe (F10-5) | informe F10a §F10-5 | Gate F10b |

---

## 4. Matriz de paridad funcional y UX (legacy → Hub)

| Capacidad | Legacy | Hub | Brecha | Prioridad |
|---|---|---|---|---|
| Pago al crear (chips de método + monto, pago combinado, "pagar completo") | ✅ | ❌ | B-01 | P0 |
| Saldo > 0 exige cliente | ✅ solo UI | ❌ | B-02 (mover a backend) | P0 |
| Bloqueo por límite de fiados con saldo | ✅ (backend F1) | ✅ (backend F1) | — | — |
| Excepción de crédito | ⚠️ revisar | ✅ (2026-10-21, #358 #365 #371) | B-04 | P0 |
| Venta rápida con comprador identificado | ⚠️ derivado (con cliente pasa a `PEDIDO`) | ✅ P1-3 (#394): bloque «Comprador» único | B-05, §7 D1 | P1 |
| Venta rápida + domicilio | ✅ (con D-OC4) | ✅ (P1-2, #389; dirección obligatoria) | B-10 | P1 |
| Entregar ahora / después (venta rápida) | ✅ (flag) | ❌ | B-09 | P2 |
| Precio editable en línea + restaurar | ✅ | ✅ | — | — |
| Precio especial / volumen automático | ✅ | ✅ (preview) | verificar E2E | P2 |
| Búsqueda multi-campo | ✅ | ✅ | B-11 resuelto (#388, #393) | P2 |
| Cliente nuevo rápido sin salir | ✅ | ✅ corregido en `main` (#356, issue #346; E2E que verifica `Cliente` + `Pedido` en BD) | B-19 (#346) | P1 |
| Crear pedido sin conexión (cola Dexie, offline-first) | ✅ | ✅ corregido en `main` (#356, issue #347; E2E con una sola creación tras reintentar el sync) | B-20 (#347) | P1 |
| Detalle completo / deep-link | ✅ modal | ✅ pantalla nueva + enlace por id (2026-10-21, #378 #380) | B-07, B-08 | P1 |
| Repetir / patrón de consumo | parcial | ✅ | — | — |
| Corrección vs nueva demanda (G11) | ❌ | ✅ | — | — |
| Pendiente N2 (remanente, diferencial) | ❌ | ✅ | — | — |
| Edición VENTA_LIBRE / RECURRENTE | ✅ | sigue en legacy | consumidor vivo F10b | F10b |
| Promo / regalo / descuento | ❌ | ❌ | B-14 | decisión |

---

## 5. Caso adversarial obligatorio — cliente 4/4 fiados

| Momento | Comportamiento esperado (solicitud + F1/F2) | Hoy en `main` |
|---|---|---|
| **Antes de entregar**, sin pago completo | Preview muestra límite, exposición actual, nueva operación, exposición resultante y exceso; el commit se bloquea salvo excepción F2 autorizada | Backend ✅ bloquea (`CLIENTE_DEBE`). Hub: muestra el warning, pero **no ofrece pedir excepción** (B-04) |
| **Antes de entregar**, pagado completo | No se bloquea | ✅ (F1: solo bloquea si queda saldo). El Hub hoy no puede registrar el pago (B-01), así que **sí queda bloqueado** |
| **Después de una entrega real** sin pago | Documentar el hecho físico y la obligación; regularizar con control. No borrar la deuda, no inventar pago, no pasarla a CF, no culpar automáticamente al trabajador | **No existe camino**: el commit rechaza por límite y no hay "regularización post-entrega". Hoy la salida fácil es registrarla como CF, que es justo lo que pasó 57 veces. Requiere diseño sobre F2 (§7 D3) |

---

## 6. Plan de corrección priorizado

Cada ítem es una rama y un PR, en orden y entrando a `main` antes del siguiente (Flujo de Entrega). Ninguno empieza sin aprobación.

### P0 — Integridad

| # | Corrección | Archivos | Prueba que la demuestra |
|---|---|---|---|
| P0-0 | **Rollback operativo**: Hub OFF en Production (decisión del equipo, no código) | Vercel env | Smoke: venta rápida en legacy → `Pago` creado |
| P0-1 | **Backend: saldo > 0 exige deudor identificado.** `CrearPedidoUseCase` (y Preview, `allowedActions` sin `crear`) rechazan `clienteId = CONSUMIDOR_FINAL` con `totalPagado < total`. Error tipado `DEUDOR_REQUERIDO`. Venta Libre igual | `CrearPedidoUseCase.ts`, `PreviewPedidoUseCase`, `venta-libre` | Integración Postgres: CF + saldo → 4xx; CF pagado → 201 + `Pago`. Regresión de los 3 consumidores F1 |
| P0-2 | **Hub: zona Dinero** (total, pago recibido, método(s), cambio, aplicado, saldo). Atajo "Pagado completo" por defecto en venta rápida inmediata; pago combinado; saldo → pide cliente sin perder el draft | `pedido-workspace/*`; reusar `METODOS_PAGO` | Unit reducer; E2E: venta rápida efectivo → `Pago` en BD y `estadoPago=PAGADO`; combinado; parcial con cliente |
| P0-3 | **Hub: excepción de crédito** (`excepcionId`) en el flujo con límite alcanzado | workspace + endpoints F2 existentes | E2E 4/4: bloqueado sin excepción; pasa con excepción autorizada |
| P0-4 | **Conciliación de las 57 ventas** (sin modificación masiva): listado por fecha, monto e ID para que el equipo confirme contra caja y cierres reales. Corrección **solo** con confirmación escrita, por script auditado (`Pago` con método confirmado, `logAudit`) | script read-only + script de corrección revisado | Antes/después por pedido; saldo CF = 0; cuadre por día |

### P1 — Fallos funcionales

| # | Corrección | Prueba |
|---|---|---|
| P1-1 | 404: `/pedidos/[id]` como ruta real (server component que carga por id y abre el detalle o peek). `?openPedido=` carga por id aunque no esté en la lista | E2E: abrir detalle desde peek y command menu → 200; deep-link a pedido de otra fecha |
| P1-2 | Venta rápida con canal `DOMICILIO` (zona de entrega cuando aplica) — D-OC2 | E2E `VENTA_RAPIDA + DOMICILIO` desde el Hub |
| P1-3 | Comprador en venta rápida según §7 D1 | según la decisión |

### P2 — Paridad y UX

| # | Corrección |
|---|---|
| P2-1 | Búsqueda: mostrar la entidad que coincidió (negocio / contacto / barrio) y preseleccionar el negocio |
| P2-2 | "Entregar después" en el Hub (respetando el flag) |
| P2-3 | Embarque y repartidor visibles en la lista |
| P2-4 | Ocultar "Nueva operación" a CONTADOR (O-2) |
| P2-5 | E2E de precio especial / volumen automático desde el Hub |

### Gates antes de F10b (sin cambios, se mantienen)

`PedidoAuditDiff` (F10-5), los 4 E2E del peek móvil (O-3), el inventario de cobertura E2E del Hub (F10-6), los consumidores legacy vivos (edición VL/RECURRENTE, deep-link desde Clientes, `cliente-detail-cache.ts:154`) y la extracción de dependencias de `pedido-form-unified`. **Además: un soak nuevo y limpio después de P0.**

---

## 7. Decisiones — estado tras la respuesta del equipo (v1.1)

| # | Tema | Resolución |
|---|---|---|
| D1 | Origen comercial | **DECIDIDO, se mantiene D-OC4** (PO 06/09, PR #205): sin cliente real → `VENTA_RAPIDA`; con cliente real → `PEDIDO`. La experiencia de captura rápida aplica a ambos; el origen persistido lo determina el sistema |
| D2 | Contención | **EJECUTADA** (§1.1) |
| D3 | Regularización post-entrega | **DECIDIDO como principio** (Plan Maestro v3.1, según el equipo). Queda por definir la **implementación técnica** y su integración con F2 (diseño a presentar) |
| D4 | Promo / regalo / descuento | Revisar los ADRs (ADR-PROMOCION-001, ADR-AUTORIZACION-REGALOS-001: DECIDIDO a nivel dominio). La UI de Pedidos sigue sin decisión; no se clasifica como regresión; no se inventan umbrales (D-P6 PENDIENTE) |
| D5 | Las 57 | Negocio: pagadas salvo las de una clienta. **Falta identificar** cuáles son, más los pares duplicados y el posible doble conteo (§1.2) |

### 7.0 Texto original de v1.0 (se conserva)

| # | Pregunta | Opciones | Por qué no se infiere |
|---|---|---|---|
| **D1** | ¿Se reabre D-OC4 (origen derivado de cliente real)? | (a) Se mantiene: la experiencia rápida con cliente crea `PEDIDO`, y `VENTA_RAPIDA` sigue significando "sin cliente". (b) Se reabre: `origen` sale de la **intención** ("Vender ahora" → `VENTA_RAPIDA`, con o sin cliente) | D-OC4 está aprobada y declarada "no se reabre"; la solicitud del 08/10 pide lo contrario. Cambia reportes que leen `origen` |
| **D2** | Rollback del Hub en Production ahora | sí / no | Toca a los 6 usuarios; la regla del soak lo indica |
| **D3** | Regularización post-entrega para cliente en límite | ¿se modela como excepción F2 con estado "post-entrega" o como flujo propio? | No hay diseño aprobado; F2 cubre la excepción preventiva |
| **D4** | Promoción, regalo y descuento en Pedidos | ¿entran en este alcance o siguen solo en Embarques? | ADR-PROMOCION-001 existe, pero no hay decisión de UI de Pedidos; D-P6 (umbrales) sigue PENDIENTE |
| **D5** | Las 57 ventas | ¿todas de contado? ¿con qué método? ¿hubo fiado real? | Solo la operación real lo sabe; no se fabrican pagos |

---

## 8. Maquetas

Las 14 maquetas pedidas (móvil + escritorio) se producen **después** de D1, porque D1 cambia la estructura de los flujos 1, 5, 7 y 9. Orden propuesto: primero las que bloquean P0 (venta rápida ordinaria con Dinero, pago parcial con cliente, límite alcanzado, mercancía ya entregada) y después el resto.

---

## 9. Riesgos residuales

- Mientras el Hub siga ON, cada venta rápida nueva agrega deuda falsa a CF.
- Los reportes de ventas y de caja del 24/09 al 06/10 están subestimados en dinero cobrado.
- El soak de F10a no es válido como evidencia de cierre; hay que repetirlo.
- Fuentes v1.1/v3.1 no disponibles: alguna decisión puede estar más actualizada fuera del repo.

---

## 10. Procedimiento de regularización histórica — PARA APROBACIÓN

**No se ejecuta nada en producción sin la autorización explícita del equipo para cada lote.** Ninguna actualización masiva a `PAGADO`.

### 10.1 Insumos que debe entregar el negocio

1. Cuáles de las 57 son de la clienta identificada (por número de pedido). Para cada una: fiada completa, abono parcial (monto y medio) o pagada.
2. Respuesta sobre el posible doble conteo: ¿fue la entrega de un pedido ya pagado o una compra nueva?
3. Los 2 pares sospechosos: ¿dos clientes o doble clic?
4. Evidencia del medio de pago por día: hoja de control del negocio (si se usó en la ventana), extractos Nequi/Daviplata/banco, conteo de caja.

### 10.2 Clasificación de cada venta

| Clase | Condición | Tratamiento propuesto |
|---|---|---|
| **R1 — Pagada con medio demostrado** | negocio confirma el pago + evidencia del medio | crear un `Pago` por cada medio y monto demostrado |
| **R2 — Pagada sin medio demostrado** | negocio confirma el pago, sin evidencia del medio | **no se inventa el medio.** El equipo decide: (a) `EFECTIVO` como declaración del negocio, marcado en la auditoría como "medio declarado sin comprobante", o (b) dejarla abierta hasta tener evidencia |
| **R3 — Venta de la clienta** | identificada por la operación | corrección de identidad auditada (`clienteId` CF → clienta, con motivo), y luego, según el caso, fiado real con el saldo íntegro, abono parcial (`Pago` por lo abonado) o pagada (R1/R2) |
| **R4 — Doble conteo** | era la entrega de un pedido ya pagado | anular la venta duplicada (con motivo) y registrar la entrega del pedido original. Sin `Pago` nuevo |
| **R5 — Duplicado por doble clic** | confirmado por la operación | anular una de las dos (con motivo). Sin `Pago` |

### 10.3 Mecanismo técnico

`POST /api/pedidos/pagar-fiado` **no sirve**: aplica pagos por cliente en orden FIFO, no a un pedido concreto, y sobre `CONSUMIDOR_FINAL` repartiría el dinero entre ventas arbitrarias. Se propone un **script dedicado**:

- **Entrada:** un CSV aprobado, una fila por venta, con `pedidoNumero, clase, metodo, monto, evidencia, clienteIdDestino?`.
- **Dry-run obligatorio:** imprime antes y después de cada pedido (`totalPagado`, `saldo`, `estadoPago`, factura) sin escribir. El equipo aprueba el dry-run.
- **Transacción por pedido** con lock `CARTERA:{clienteId}`. Usa la misma lógica de dominio que el commit: `EstadoPagoVO.proyectar` y la sincronización de `Factura`. Nunca escribe `estadoPago` a mano.
- **Idempotencia:** `Pago.offlineId = 'regul-hub-2026-10:<pedidoId>:<n>'`. Re-ejecutar no duplica.
- **Fecha:** `Pago.createdAt` = fecha de la venta original (el hecho), con la fecha real de la regularización en la auditoría.
- **Auditoría:** `logAudit` por pedido (actor, motivo "regularización incidente Hub", evidencia, antes/después), más un `Historial` UPDATE.
- **Caja:** el script **no** crea `CierreDia`. Los cierres de esos días no existen; si el equipo quiere reconstruirlos es una decisión aparte, para no fabricar cierres.
- **Verificación posterior:** saldo de CF = 0 para las ventas regularizadas, cuadre por día contra la evidencia, y cartera de la clienta = histórico + fiado confirmado.

### 10.4 Pendiente relacionado (otro hallazgo histórico)

La clienta tiene un pedido de julio con `totalPagado > 0` y **sin fila `Pago`**, anterior al Hub. Se incluye en la misma conciliación, como R1/R2 según la evidencia.

---

## 11. Segundo incidente P0, anterior al Hub: el `Pago` subregistra el efectivo de las ventas anónimas

**Hallazgo (2026-10-08, solo lectura):** de las ventas a `CONSUMIDOR_FINAL` en estado `PAGADO` (206 ventas, $1.964.500), las filas `Pago` suman solo **$1.378.300**. **Faltan $586.200** en el registro de pagos, repartidos en 160 ventas entre el **2026-07-24** y el **2026-09-23** (último día antes del Hub). En 95 la diferencia es exactamente $4.100 y 55 no tienen ningún `Pago`. `Pedido.estadoPago` y `totalPagado` dicen pagado; lo que falla es la fila `Pago`, que es la que alimenta caja y cierres.

**Mecanismo (verificado en datos + código):**

1. Desde el pedido #71 (24/07), cada venta anónima tiene un `Pago` igual a `total − X`, con X constante (primero $3.700, después $4.100).
2. `CrearPedidoUseCase` aplica el saldo a favor del cliente **antes** de normalizar los pagos (`getSaldoFavor` → `aplicarSaldoFavor`) y **acredita el excedente** al cliente (`incrementarSaldoFavor`). Con `CONSUMIDOR_FINAL` esto produce un ciclo:
   - una venta registra un monto recibido mayor al total (el billete, es decir el **cambio**) → el excedente queda como "saldo a favor" de Consumidor Final;
   - la venta siguiente consume ese saldo como crédito, así que su `Pago` se registra por `total − X`;
   - el pago completo vuelve a generar el mismo excedente → el saldo se repone;
   - se repite en cada venta.
3. **Causa raíz:** el cambio entregado al cliente se modela como saldo a favor de un cliente anónimo. `Consumidor Final` no puede tener saldo a favor: no hay a quién devolverlo ni de quién reclamarlo.

**Impacto:** cualquier reporte de caja o ingresos que sume `Pago` subestima el efectivo real en ~$586.200 para ese período. Los estados de los pedidos son correctos.

**Corrección propuesta (entra en el PR P0, junto con la zona Dinero):**

- Backend: con `CONSUMIDOR_FINAL` **no** se aplica ni se acredita saldo a favor. El excedente sobre el total es **cambio** y no se persiste como crédito.
- UI: distinguir dinero recibido, cambio y dinero aplicado (el pedido del equipo, §4.4 de su mensaje). El `Pago` registra el dinero **aplicado**.
- Test de regresión: dos ventas anónimas seguidas con billete mayor al total → cada `Pago` = total y el saldo a favor de CF = 0.

**Regularización histórica de este segundo incidente:** necesita su propio procedimiento y aprobación (no se mezcla con las 57). Se presentará con la misma estructura del §10.

---

## 12. Addendum v1.2 (2026-10-14) — estado frente a `main` y brechas nuevas

- **Base de código revisada:** `main` @ `fa84866`. Verificación **por lectura de código**; las brechas nuevas aún no se han reproducido con una prueba (se hará al implementarlas, ver "Criterio" abajo).
- **Flag:** `NEXT_PUBLIC_PEDIDOS_V2` sigue **OFF** (contención §1.1). Reactivarlo es el Paso 8 de #345 y exige que las filas ❌ de la matriz estén resueltas.

### 12.1 Estado del plan §6

| # | Ítem | Estado en `main` |
|---|---|---|
| P0-0 | Rollback operativo (flag OFF) | ✅ ejecutado (§1.1) |
| P0-1 | Backend: saldo > 0 exige deudor (`DEUDOR_REQUERIDO`); CF sin saldo a favor | ✅ #287 |
| P0-2 | Hub: zona Dinero (`workspace-dinero.tsx`) | ✅ #287 |
| P0-3 | Hub: excepción de crédito (`excepcionId`) — B-04 | ✅ completo en `main` (2026-10-21): PR 1/3 (solicitante) #358; PR 2/3 (quien autoriza: aviso + ventana de decisión + listado de pendientes) #365; PR 3/3 (permiso por usuario en Administración > Usuarios, solo ADMIN) #371. Detalle PR 1: panel de crédito, pedir excepción, detectar autorización y crear con `excepcionId`. Regla: vale hasta el saldo autorizado y vence al cierre del día (Bogotá). Issue #357 |
| P0-4 | Conciliación de las 57 ventas | depende del negocio (§10) |
| P1-1 | `/pedidos/[id]` y `?openPedido=` por id — B-07, B-08 | ✅ completo en `main` (2026-10-21). PR A (#378, issue #377): ruta `/pedidos/[id]` (redirige y abre el detalle), `?openPedido=` por id, peek y menú de comandos abren el detalle sin recargar. PR B (#380, issue #379): nueva pantalla de detalle (maqueta aprobada 2026-10-21): cajón lateral en escritorio y pantalla completa en móvil, con dinero, línea de tiempo de entrega, pagos con hora y confirmación, contacto (llamar/WhatsApp/cómo llegar) y acciones fijas abajo; el GET de detalle suma `pagosDetalle`, `creadoPor` y `embarqueResumen.horaSalida`; cada producto muestra el origen de su precio (volumen con su tramo, especial, manual); la advertencia «manual · sin autorizar» solo la ven ADMIN y CONTADOR |
| P1-2 | Venta rápida + `DOMICILIO` — B-10 | ✅ completo en `main` (2026-10-22, #391, issue #389). Decisión del PO (2026-10-22): la **dirección es obligatoria** en venta rápida a domicilio, en la pantalla y en el servidor (`requiereEntregaSuficiente` suma `origen = VENTA_RAPIDA`, aunque la venta ya esté entregada; 422 `ENTREGA_INSUFICIENTE`). La venta rápida del Hub nace en `PUNTO` (como el formulario antiguo); `DOMICILIO` es una elección explícita |
| P1-3 | Comprador identificable en venta rápida — B-05 (D1: se mantiene D-OC4) | ✅ completo en `main` (2026-10-22, #399, issue #394). Maqueta v2 aprobada (2026-10-22): un solo bloque «Comprador» (tienda o persona) en toda la pantalla de creación del Hub; se elige de un toque, **nada preseleccionado** (antes quedaba la persona como «domicilio principal»), la búsqueda muestra lo que se buscó (tienda → solo la tienda con el dueño como dato secundario; persona → ella y sus tiendas), «Sin identificar» reemplaza «Consumidor Final» en pantalla. Con comprador real el origen es `PEDIDO` (D1); a domicilio nace por entregar, en el punto nace entregado |
| P1-4 | Destino de un solo pedido — B-21 (#419) | ✅ completo en `main` (2026-10-23, #421, issue #419). Maqueta v2 aprobada (2026-10-23). La zona Entrega ofrece siempre «Cambiar el destino de este pedido» (dirección, barrio, link o GPS); **lo escrito es solo del pedido** y nunca cambia al cliente ni a la tienda salvo la casilla explícita «Guardar también como dirección del cliente» (antes, en una persona sin tienda, escribir otra dirección pisaba la guardada sin avisar). **Con una ubicación, dirección y barrio son opcionales**; sin ubicación la dirección sigue obligatoria. Los links acortados de Maps (`maps.app.goo.gl`, los de WhatsApp) ahora se resuelven en el Hub. Sin migración |
| P2-1 | Búsqueda con entidad que coincidió + preselección del negocio — B-11 | ✅ completo en `main` (2026-10-22, #388 issue #385; #393 issue #392) |
| P2-4 | Ocultar la creación de pedidos a quien no puede — B-17 | ✅ completo en este PR (issue #434). Solo ADMIN/ASISTENTE (igual que `POST /api/pedidos`) ven el «+» flotante, «Nueva operación» del menú de comandos y el «Crear Pedido» de la lista vacía; `?new=1` no abre el formulario a los demás y limpia el enlace. `canCreatePedidos(role)` en `permissions.ts`. Fuera de alcance: acciones sobre pedidos ya creados |
| P2-3 | Embarque y repartidor visibles en la lista — B-16 | ✅ completo en este PR (issue #453). La fila del Hub muestra «Embarque #N · Repartidor» bajo el estado (solo si el pedido tiene embarque). `GET /api/pedidos` y la carga inicial de `/pedidos` comparten `embarque-lista.ts` (una consulta por página, sin N+1) y la lista escucha también `embarque.*`. Sin migración |
| P2-2 | «Entregar después» en la venta rápida | ✅ completo en `main` (#476, issue #463), detrás de `NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR` |
| #425 | Botón «Cobrar $X» cuando el pago cubre el total | ✅ completo en este PR (issue #425). `PedidoCommitBar` recibe `cobrado` (pago aplicado > 0, total > 0 y `saldoProyectado` ≤ 0 del preview del servidor); sin conexión, edición y entregar después mantienen su texto. Solo cambia la etiqueta: sin servidor ni migración. Mutation check: forzar `cobrado=false` rompe la prueba unitaria y la E2E |
| P2-5 | E2E de precio especial / volumen automático desde el Hub | ✅ completo en este PR (issue #477). 3 specs en `pedidos-hub.spec.ts` verifican en la BD el precio y `precioOrigen` de cada línea: especial del cliente, el de la tienda gana al del cliente (y la persona sin tienda cae al del cliente), y tramo de volumen por cantidad. Mutation check: desactivar el precio de la tienda hace fallar el spec. Sin cambios de código de producción |

### 12.2 Brechas nuevas

| ID | Hallazgo | Evidencia (lectura de código) | Severidad | Issue |
|---|---|---|---|---|
| **B-19** ✅ #346 (#356) | El workspace no podía crear un **cliente nuevo**: el botón de crear no se habilita | `use-preview.ts` `isPreviewable` exige `draft.clienteId`; `onCrearNuevo` solo hace `setMostrarNuevo(true)` y no despacha `SET_CLIENTE`; con `clienteId: null` el reducer deja la fase en `EMPTY` (`afterDraftChange`) y `canCommit` exige `PREVIEW_READY`. `handleCommit` sí arma `clienteNuevo`, pero nunca se alcanza | P1 | #346 |
| **B-20** ✅ #347 (#356) | El workspace no podía crear un pedido **sin conexión** | `use-preview.ts`: sin red → `onError('NETWORK_ERROR')`; el reducer `PREVIEW_ERROR` no cambia la fase (queda `DRAFTING`) y `canCommit` exige `PREVIEW_READY` + `allowedActions`. El legacy encolaba en Dexie vía `fetchResilient`. El E2E offline del Hub no cubre la creación | P1 | #347 |

### 12.3 Por qué la matriz del §4 no lo vio

La fila "Cliente nuevo rápido sin salir" se calificó ✅ porque `PedidoContextPanel` está montado en el workspace. Es el mismo patrón de B-03: **se calificó por presencia de la pantalla, no por el resultado persistido**. Regla desde esta versión: una fila de la matriz solo es ✅ cuando existe una prueba que ejecuta el flujo de punta a punta y verifica el resultado en la base de datos (`Cliente`, `Pedido`, `Pago`, `estadoPago`, `saldoFavor`) o en la cola offline; "el componente existe" se anota como ⚠️.

### 12.4 Criterio de cierre de B-19 y B-20

- B-19: E2E del Hub (Punto y Domicilio) que crea un cliente nuevo y verifica `Cliente` + `Pedido` en BD, con paridad frente al legacy.
- B-20: E2E offline que crea un pedido en el workspace, reconecta y verifica **un único** `Pedido` (misma `offlineId`) y el `Pago` esperado.
- Antes de corregir, cada una se reproduce con una prueba que falla.

### 12.5 Orden de trabajo (alineado con #345)

> **Activación (Paso 8):** guía de encendido, vigilancia, reglas de parada y reversa en [`ACTIVACION_HUB_RUNBOOK.md`](ACTIVACION_HUB_RUNBOOK.md) (borrador, 2026-10-26).

Cada paso es una rama y un PR, entra a `main` antes del siguiente, y para cada uno se entrega primero la explicación en lenguaje sencillo, ejemplos y maqueta (las 14 maquetas del §8 se producen ahora que D1 está decidido; primero las que bloquean P0), y después la implementación: P0-3 → B-19 → B-20 → P1-1 → P1-2 → P1-3 → P2 → activación gradual con rollback ensayado.

### 12.6 Decisiones del PO sobre las maquetas (2026-10-14)

Respuesta a las cuatro preguntas de las maquetas P0 (artifact "Maquetas Hub P0"):

| # | Maqueta | Decisión |
|---|---|---|
| 1 | Límite de fiado, preventivo | **Aprobada.** Panel de límite + **Pedir excepción**; autoriza quien tenga `User.puedeAutorizarExcepcionCredito` (permiso por usuario, ya implementado en el servidor) |
| 2 | Mercancía ya entregada (D3) | **Opción A**: extender la excepción de crédito (F2) con la marca "ya se entregó". Verificación del repositorio (2026-10-14): el principio consta en §5 y §7 D3, pero no hay ADR ni diseño técnico escrito en `main` ni en las ramas remotas; el Plan Maestro v3.1, que según el equipo lo respalda, sigue sin estar disponible. Queda cerrada con esta decisión; el diseño técnico se presenta antes de implementar |
| 3 | Venta rápida con cobro | **UX elegida por el equipo de desarrollo, según el PO "la que dé mejor UX":** el botón dice lo que va a pasar. Pago cubre el total → **"Cobrar $X"**; queda saldo → **"Crear pedido $X"**; sin conexión → **"Guardar sin conexión"**. Entra "Identificar comprador (opcional)" (P1-3) |
| 4 | Pago parcial con cliente | **Aprobada.** Resumen de fiados y saldo dentro del cobro; "Elegir cliente" cuando hay saldo sin deudor |

### 12.7 Avance

- **B-19 (#346) y B-20 (#347)** se implementan y verifican en el PR siguiente (cada una con su prueba que primero falló). Hallazgo durante B-19: el commit del workspace enviaba `clienteId` vacío con cliente nuevo y `PedidoCreateSchema` lo rechaza (400); aunque el botón se habilitara, la venta no se habría creado.
