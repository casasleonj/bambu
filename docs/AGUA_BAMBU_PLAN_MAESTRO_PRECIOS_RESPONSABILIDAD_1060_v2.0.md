# Plan Maestro #1060 · Control de precios y responsabilidad económica (v2.0, revisión 2.8 propuesta)

- **Estado:** `DISEÑO CONVERGIDO CONDICIONADO` tras tres rondas de refutación. El PO autorizó en conversación, fase por fase, la ejecución de F1, F2, F3, F4a y F5; **la interfaz de F2/F3 sigue pendiente** y requiere su aprobación expresa (maquetas y merge). La aprobación del PO sobre cada fase no se extiende a las siguientes. Este plan no autoriza implementación, migración, merge ni despliegue de lo pendiente.
- **Revisión 2.8 propuesta (14-dic-2026):** ver anexo final, decisiones de ampliación #865 confirmadas por PO; contrato técnico pendiente de aprobación. D9 y F4b se amplían sin duplicar motor; D10 rev. 2.7 mantiene autoridad.

- **Revisión 2.1 (decisión del PO en conversación):** P6 resuelta como **traslado (B)**; ver D9 y F4b. Las demás secciones no cambian.
- **Revisión 2.2 (30-nov-2026, el PO delegó la decisión):** F4b **sale de #1060 y pasa a #865** (su F2b–F4); ver «Traspaso de F4b a #865» en la sección F4. D9 queda sin la cláusula de reversión.
- **Revisión 2.3 (1-dic-2026, solo estado de ejecución; el diseño no cambia):** se agrega la sección «Estado de ejecución» con lo realmente fusionado en `main` @ `17255b7`. No sustituye ninguna decisión; no modifica el Contexto Maestro. Evidencia: PR #1064, #1068, #1071 y #1072 fusionados; #1073 (F5) fusionado el 1-dic-2026 tras #1105; la tabla de abajo refleja ese estado.
- **Revisión 2.4 (1-dic-2026, solo estado y decisiones del PO; el diseño no cambia):** D6 resuelta (una sola identidad), P4 cerrada por mitigación, F5 fusionada y maquetas de F2 y F3 aprobadas por el PO. La interfaz de F2 y F3 sigue sin implementar.
- **Revisión 2.5 (1-dic-2026, decisiones del PO en conversación y estado de ejecución, sobre la 2.4; no cambia el diseño aprobado):** (1) **D5, D7 y D8 confirmadas** por el PO. (2) Se registra la **aclaración del PO sobre la regla de los 7 días** y el **diseño A3** (D10), **aprobado en principio por el PO**: reemplaza la parte «traslado automático a los 7 días» de la decisión del 18-nov y conserva el objetivo de recoger cada semana; maquetas e implementación siguen pendientes. (3) Se corrige D9: se quita la frase sobre revertir, ya retirada por el PO el 29-nov (rev. 2.2). (4) Estado de ejecución al día, con el trabajo de #865 que consume este plan. No modifica el Contexto Maestro, al que el agente no tiene acceso.
- **Revisión 2.7 (5-dic-2026, REEMPLAZA parte de D10 por decisión del PO):** el PO indicó que **no se requiere un motor de tareas**. Se **retiran** la tabla `TareaCobroFiado`, la pestaña «Cobro semanal», el cron del cobro semanal y sus avisos/escalada automáticos (que ya estaban en `main` pero nunca se activaron: la tabla estuvo vacía en producción). **Se conserva** de D10: el traslado con motivo categorizado y la segunda aprobación (pendiente), y la **renovación de la promesa** (una vez, hasta 7 días más, con motivo, ADMIN/ASISTENTE), ahora implementada en Fiados → «Ver pedidos» → «Renovar promesa»; el registro queda en el historial del pedido sin tabla nueva. «Cambiar dueño» de la tarea queda **descartado**. Hallazgo: Vercel producción no tiene `CRON_SECRET`, por lo que los crons protegidos responden 401 (acción del PO).
- **Revisión 2.6 (3-dic-2026, solo correcciones y estado; el diseño no cambia):** (1) Se corrige en D10 la mención al abogado laboral: fue una cautela del agente, no un requisito del PO. (2) El PO aprobó las maquetas del camino inverso en Fiados («Trasladados»), del cobro semanal y del diálogo de traslado con categorías y segunda aprobación (3-dic-2026); su implementación sigue pendiente. (3) Verificado en producción en solo lectura (3-dic-2026, solo conteos): existe **1 trabajador activo con rol administrativo**, sin usuario vinculado; esto cubre la comprobación pedida en D10 sobre que el administrativo exista como trabajador.
- **Revisión 2.6 (2-dic-2026, solo estado de ejecución; el diseño y las decisiones no cambian):** las pantallas de F2 y F3 salieron a `main` (PR #1120 y #1121); se fusionaron también #1105 (precio sin comprador), #1106 (V2 sin precio), #1111 (regla offline #1088) y #1116 (prueba inestable #1110). D6 y P4 siguen como en la 2.4. Sigue sin implementarse la lista de tarjetas móvil de la maqueta de F2. No modifica el Contexto Maestro, al que el agente no tiene acceso. Cada dato se contrastó con los PR fusionados el 2-dic-2026; nada se reverificó en producción.
- **Revisión 2.7 (2-dic-2026, PR #1135, solo estado de ejecución; el diseño y las decisiones no cambian):** la pantalla de F2 queda completa con las tarjetas en celular (PR #1128). Se fusionó la venta libre del repartidor sin un total inventado (PR #1131, maqueta aprobada en #1129), parte de #1075; lo que resta de #1075 (el respaldo `DEFAULT_PRICES` del formulario antiguo y de hooks internos, que producción no usa) se registró en #1134. No se verificó nada en producción. No modifica el Contexto Maestro, al que el agente no tiene acceso.
- **Reemplaza:** v1.0 (mismo archivo, versión anterior en el historial de git). Issue rector #1060; absorbe #1056–#1059; vínculos #865, #614, #796.
- **Base:** lectura del código del checkout (rama `ccr-1d9fc04d-pknnvc`; SHA de `main` no confirmado). Sin navegador ni datos de producción. **F0 bloqueada:** sin Contexto Maestro; la matriz de precios sale del texto de #1060. La refutación la hizo el agente (sin `codex`, sin contraste externo).

## 0. Qué cambió respecto de v1.0 y por qué

Cada cambio nace de un ataque que **rompió** la v1.0 y que se comprobó en el código. Los marcados ⚠ **modifican el detalle de una decisión ya aprobada** y necesitan tu confirmación expresa.

| # | Ataque que rompió v1.0 | Evidencia | Cambio en v2.0 |
|---|---|---|---|
| R1 | Rechazar en el servidor una venta offline hecha por alguien que tenía el permiso al vender, pero ya no al sincronizar, **pierde una venta real** con dinero ya cobrado. | `venta-libre` ya clasifica ventas tardías/sospechosas sin descartarlas (`clasificarVentaLibre`). | Nunca se descarta una venta ejecutada. Se guarda con marca «precio manual pendiente de revisión» y una persona con permiso la aprueba o la corrige (§4 F3). |
| R2 | «El servidor rechaza `preciosReales` distintos» falla con clientes PWA viejos y con una corrección hecha mientras el cierre está abierto: **falso rechazo** del cierre. | La UI del cierre siempre envía `preciosReales`, precargados con el precio del pedido. | El servidor **ignora** `preciosReales`, usa el precio vigente del pedido, avisa en la respuesta y registra el intento. No rechaza (§4 F3). ⚠ refina D1. |
| R3 | `canal` nulo + dos índices únicos parciales: **Prisma no declara índices parciales**, el repo no tiene precedente y el `upsert` actual depende de la clave compuesta. | Solo hay `UNIQUE INDEX` simples en `prisma/migrations`. | `canal` **no nulo** con valor `AMBOS` por defecto (`AMBOS`/`PUNTO`/`DOMICILIO`, con CHECK) y `@@unique([productoId, canal, cantMin])` (§4 F2). ⚠ refina D3. |
| R4 | «Gana el tramo del canal; si no, el genérico» es ambiguo con rangos solapados (específico 1–5 vs genérico 4–9, cantidad 4). | Algoritmo actual: gana el mayor `cantMin`. | Se **prohíben** solapes dentro del conjunto efectivo de cada canal y huecos desde 1; la validación se hace al escribir (bajo bloqueo) y también como regla del verificador de integridad (§4 F2). |
| R5 | Revertir el código con tramos por canal ya cargados **cobra mal**: el código viejo ignora `canal` y elige un tramo cualquiera. | `resolverPrecio` filtra solo por cantidad. | Orden de reversión fijo: primero desactivar filas con canal, luego revertir código (§4 F2). |
| R6 | Cualquier ADMIN puede darse a sí mismo el permiso de precio: se rompe «tres identidades». | `PATCH /api/users/[id]` deja a cualquier ADMIN cambiar permisos; solo el de crédito tiene guardas y bloqueo. | El permiso de precio se concede y se revoca **solo por quien ya lo tiene, nunca a sí mismo**, con auditoría, aviso si hay más de tres titulares y guarda de «no quedar sin ninguno» (patrón de `resolverCambioAutorizador`). El primer alta la hace el PO fuera del repositorio (§4 F3). |
| R7 | F4 de v1.0 «abre un caso» automáticamente, pero **no hay dato** para distinguir un fiado legítimo de un faltante: el pedido no guarda si nació fiado o contra entrega. Además `ResponsibilityCase` **no tiene `pedidoId`** y el resolver crea la deuda a nombre de `caso.trabajadorId`. | `schema.prisma` (modelo `ResponsibilityCase`), `ResolverResponsibilityCaseUseCase.ts`. | El caso lo abre una **persona con una acción explícita** sobre un pedido; no hay detección automática ni se infiere responsabilidad (#865 lo pide así). Migración aditiva con `pedidoId` único por tipo; el resolver recibe el responsable elegido (§4 F4). ⚠ refina D2. |
| R8 | La no-duplicación de deuda no tenía mecanismo: **nada** en el código une un pago del cliente con la deuda del trabajador de ese pedido. | Sin referencias a `deudaTrabajador` en `modules/pedidos` ni `api/pedidos`. | La conversión a deuda (`CON_CARGO`) queda **bloqueada hasta decidir P6** (garantía, traslado u otro). Casos y `SIN_CARGO` no dependen de P6 (§4 F4). |
| R9 | Venta offline con tarifa vieja: el servidor hoy resuelve el precio al sincronizar y **puede registrar un precio distinto del que pagó el cliente**. | `venta-libre/route.ts:195` usa el precio resuelto en el servidor para ítems no manuales. | Si el precio enviado no corresponde a una tarifa vigente en `capturedAt`, la venta se registra y se **señala** la diferencia; no se reescribe en silencio ni se descarta (§4 F3/F5). **Comprobado: `PrecioHistorial` NO permite resolver la tarifa de un tramo a una fecha** (solo guarda producto, precio y fecha; sin tramo ni canal; se escribe sin garantía con `.catch`). F2 añade versiones de tarifa (ver F2). |
| R10 | «Medianoche» (#1060): no hay cambio automático de jornada (#751). | Hallazgo #751. | No se implementa medianoche. Queda como opción separada (P7). |

**Ataques que v1.0 resistió:** línea duplicada del mismo producto (el validador `itemsSinProductosDuplicados` la rechaza, así que el tramo se calcula sobre el total del producto); comisión (independiente del precio); especiales de negocio/cliente (siguen ganando).

## 1. Decisiones

| ID | Decisión | Estado |
|---|---|---|
| D1 | Precio del cierre solo lectura para todos, ADMIN incluido; correcciones por `corregir-precio`, solo identidades con permiso. | APROBADA (detalle de implementación ⚠ R2) |
| D2 | Se desactiva el cron `generar-deudas-trabajador`; su función pasa a `ResponsibilityCase` `FIADO_NO_COBRADO` resuelto con autorización y responsable elegido por pedido. | APROBADA (detalle ⚠ R7/R8) |
| D3 | Unificar resolvers y añadir `canal` a `PrecioVolumen` (migración aditiva y reversible). | APROBADA (detalle ⚠ R3: valor `AMBOS` en lugar de nulo) |
| D4 | Permiso por usuario `puedeModificarPrecios`, verificado en servidor. | APROBADA (gobierno del permiso: R6) |
| D5 | Matriz de pacas de agua por unidad: 1–3 PUNTO 2800 / DOMICILIO 3000; 4–9 ambos 2500; 10+ ambos 2300. | **CONFIRMADA por el PO** (1-dic-2026, «correcta»). El agente no pudo contrastarla con el Contexto Maestro. **Pendiente:** el `precioMinimo` de cada fila (el PO indica que hay casos especiales con mínimo 0) y la ejecución de la carga en producción por un ADMIN |
| D6 | Las identidades con permiso de precio las define el PO en privado. | **RESUELTA (1-dic-2026, PO en conversación): es UNA sola identidad, no tres.** El nombre no se escribe en el repositorio ni en GitHub; el primer alta la hace el PO fuera del repositorio. |
| D7 | El tramo se calcula sobre las **unidades cobradas del producto en el pedido**; las unidades de regalo no cuentan. Es el comportamiento actual; se documenta. | **CONFIRMADA por el PO** (1-dic-2026) |
| D8 | Venta ejecutada nunca se descarta por permisos: se guarda con marca de revisión (R1). | **CONFIRMADA por el PO** (1-dic-2026) |
| D9 | **P6 = traslado (B).** Con autorización de los jefes, la deuda del cliente se **elimina** y la asume el trabajador responsable; la empresa la trata como no cobrada al cliente. Si el trabajador le cobra al cliente, ocurre fuera de los libros de la empresa. Monto: **el saldo completo exigible del fiado**. Si el cliente paga a la empresa después del traslado, ese dinero **baja la deuda del trabajador**. **Sin reversión dentro del sistema** (decisión del PO del 29-nov-2026; las devoluciones excepcionales se resuelven fuera de él). El pago de la deuda se registra **en la deuda del trabajador** (`/api/deudas/[id]/abonar`); Fiados y el pedido solo lo muestran. | APROBADA por el PO en conversación (reemplaza la recomendación de «garantía (A)») |
| D10 | **Cobro semanal de fiados vencidos y responsable del traslado (diseño A3).** Aclaración del PO (1-dic-2026): los dueños requieren recoger las deudas cada semana; fallan los repartidores y, a veces, administración no se lo recuerda; por eso **el responsable debe elegirse** (repartidor o administrativo) y el sistema no puede decidirlo solo. **Diseño A3, APROBADO EN PRINCIPIO por el PO (1-dic-2026, «ok»):** **Día 0:** vence la promesa. **Día 7:** se crea la **tarea de cobro** con un **dueño de seguimiento** (por defecto, quien entregó; campo **aparte** del caso, para no limitar a quién se puede trasladar) y se **avisa** al dueño y a administración, con **registro de quién fue avisado y cuándo**; sin dinero. **Día 14:** si sigue sin cobrarse, **escala a los dueños de la empresa** con un **resumen semanal** (confirmado por el PO). **Decisión humana:** seguir cobrando (la deuda sigue en Fiados como deuda del cliente y reaparece en la lista semanal) o **trasladar** con motivo categorizado («no cobró el repartidor», «no se avisó desde administración», «otro») y el registro de avisos a la vista. **Segunda aprobación** (decidida por el agente por delegación del PO; revisable): obligatoria solo si el responsable es quien autoriza o tiene rol administrativo; la da un ADMIN distinto del que autoriza y del responsable; si no existe, el traslado se bloquea y se escala a los dueños. **Renovación de la promesa** (decidida por el agente por delegación del PO; revisable): una sola vez, hasta 7 días más, con motivo, por ADMIN o ASISTENTE; sin más renovaciones. **Descuento por nómina:** paso aparte con orden escrita por caso (CST art. 149; el agente no validó la regla de faltantes. **Corrección 3-dic-2026:** la mención de «un abogado laboral» fue una cautela del agente, no una decisión ni un requisito del PO; si se necesitara una validación legal, la gestionaría el administrador). **«Dar por perdida» una deuda:** no se diseña ahora; queda pendiente de decisión del PO. **Reemplaza** la parte «traslado automático a los 7 días» de la decisión del 18-nov (#865); **conserva** el objetivo de recoger cada semana. Esto también resuelve el choque con «No quiere: cobro o deuda automáticos al repartidor» (sección 2). **Evidencia:** la explicación del PO y la investigación del agente (cobranza con dueño de cuenta y escalamiento, responsabilidad por faltantes, CST art. 149); no se contrastó con el Contexto Maestro. **Pendiente:** maquetas (lista semanal, diálogo con categorías y registro de avisos) y su aprobación; verificar que los avisos por rol existan con la infraestructura actual (Alertas y notificaciones, no verificado); comprobar que el administrativo exista como trabajador en producción; revisar cómo se renueva hoy una promesa. | **A3 APROBADA EN PRINCIPIO (PO); implementación y maquetas PENDIENTES** |

## 2. Alcance, preservaciones y exclusiones

- **Dentro:** matriz por tramo y canal; permiso de precio manual; cierre sin edición de precios; contrato de servidor de responsabilidad; paridad y pruebas.
- **Fuera:** históricos; comisiones; tarifas de otros productos; rendimiento (#891); la pantalla «Convertir» de Fiados (#865); deducciones de nómina; «medianoche».
- **Preservar:** especiales de negocio/cliente; `precioBase` y recargo de domicilio para productos sin tramos; `PedidoItem.precio`, facturas y `PrecioHistorial` ya escritos; `leerExigibles` y FIFO; crédito legítimo; comisión por unidades × tarifa; alertas de precio como segunda barrera.
- **No quiere:** cobro o deuda automáticos al repartidor; deuda duplicada; aceptar en silencio una diferencia; descartar una venta real; que un ADMIN se auto-conceda el permiso.

## 3. Escenarios (todos con certeza «propuesto» salvo nota)

| ID | Escenario | Fase |
|---|---|---|
| E1/E2 | 3 pacas: 2800 punto, 3000 domicilio. 4: 2500. 10: 2300. Tramos por unidades cobradas (D7). | F2 |
| E3 | Negocio con especial pide 5 pacas: se cobra su especial. *Preservado.* | F2 |
| E4 | Cambio de canal con «Recalcular»: tramos se recotizan, manuales y especiales se conservan. | F2 |
| E5 | Sin permiso: precio manual rechazado en UI y en API directa, con mensaje claro. | F3 |
| E6 | Con permiso: precio manual marcado, auditado y sin alerta de sospecha. | F3 |
| E7 | Cierre: los precios no se editan; si el precio está mal se corrige en el pedido antes de cerrar. Un cliente viejo que envíe precios es ignorado y avisado. | F3 |
| E8 | Venta offline con precio manual cuyo autor perdió el permiso antes de sincronizar: se guarda, queda «pendiente de revisión», y un titular la aprueba o la corrige con `corregir-precio`. | F3 |
| E9 | Tarifa cambiada entre venta offline y sincronización: se señala la diferencia, sin reescribir ni descartar. | F3/F5 |
| E10 | Faltante en un pedido (9000 con 6900 recibidos, saldo 2100): una persona autorizada abre el caso desde el pedido, elige al responsable real, y la deuda (si P6 lo permite) se crea una sola vez. | F4 |
| E11 | Reintento de abrir caso o de resolverlo: un solo caso y una sola deuda. | F4 |
| E12 | Misma cantidad con distinto precio: misma comisión. | F5 |
| E13 | Dos administradores editan tramos a la vez: no quedan solapes ni huecos. | F2 |
| E14 | Revertir F2: primero desactivar filas con canal. | F2 |
| E15 | Un titular intenta concederse el permiso, o revocar al último titular: se rechaza. | F3 |

## 4. Fases (una rama y un PR por fase)

### F1 · Un solo algoritmo (#1058)
`pricing-algorithm.service.ts` es la única implementación; `lib/pricing.ts` delega. **Antes de tocar nada**, tabla de caracterización ejecutada contra los puntos de entrada reales (formulario, preview, commit, venta libre, cierre, diferencial, recurrentes, recálculo de canal). Sin UI ni migración. Una diferencia hallada entre copias se documenta antes de unificar.

### F2 · Tarifas por tramo y canal (#1056) — requiere maquetas
- **Esquema aditivo:** `PrecioVolumen.canal` texto no nulo, `DEFAULT 'AMBOS'`, CHECK (`AMBOS`,`PUNTO`,`DOMICILIO`); `@@unique([productoId, canal, cantMin])` en lugar de `@@unique([productoId, cantMin])`; el `upsert` del seed y de la API de precios se adaptan. Filas existentes quedan en `AMBOS` (comportamiento idéntico).
- **Regla:** conjunto efectivo del canal = tramos del canal + tramos `AMBOS`. Dentro del conjunto, los rangos **no se solapan y cubren desde 1**; gana el único que contiene la cantidad. Si el producto no tiene tramos, se mantiene el fallback precio base + recargo.
- **Escritura:** validación de solape y cobertura dentro de la transacción, con bloqueo por producto (`acquireAdvisoryLockTx`); misma regla como verificador de integridad.
- **Carga de la matriz en producción:** solo por la administración de precios, con autorización expresa del PO y rastro en `PrecioHistorial`, **después** de desplegar el código. Ninguna migración carga precios.
- **Consumidores:** API `precios` y `precios/resolver`, impacto, `getPriceTable`, alertas de precio mínimo (`precioMinimo` por fila), versión de precios y caché (`use-price-sync`), cálculo local (#925), seeds y pruebas.
- **UI:** administración de precios con canal y estados de confirmación, carga y error → maquetas de escritorio y móvil aprobadas antes.
- **Versiones de tarifa (R9, comprobado):** tabla aditiva `PrecioVolumenVersion` (producto, canal, `cantMin`, `cantMax`, precio, `precioMinimo`, `vigenteDesde`, `vigenteHasta`, autor), escrita **en la misma transacción** que cada alta, cambio o desactivación de tramo (hoy la auditoría y el historial se escriben fuera de la transacción y sin garantía). Permite resolver la tarifa de una fecha (`capturedAt`) y es lo que usa F3 para señalar diferencias. Sin reescribir el pasado: el backfill parte de las filas actuales con `vigenteDesde` = fecha de la migración.
- **Desactivar, no borrar:** hoy crear un tramo con el mismo `cantMin` que uno inactivo **borra** el inactivo (`api/precios/route.ts`). Con `canal` en la clave y con la reversión por desactivación, el borrado se elimina: un tramo inactivo se reactiva o se conserva, nunca se borra.
- **Reversión (orden obligatorio):** 1) desactivar filas con canal ≠ `AMBOS` (sin borrarlas); 2) revertir el código; 3) la columna y la tabla de versiones pueden quedar sin uso.
- **Dependencia:** F1.

### F3 · Permiso por identidad y cierre sin edición de precios (#1057) — requiere maquetas
- **Esquema aditivo:** `User.puedeModificarPrecios Boolean @default(false)`.
- **Gobierno (R6):** conceder/revocar solo lo hace un titular y nunca sobre sí mismo; el rol debe poder tener el permiso; queda en auditoría con antes/después; aviso si hay más de tres titulares; no se puede revocar al último. Primer alta: el PO, fuera del repositorio.
- **Verificación:** en cada operación el servidor lee el permiso en base (no del token) en `POST /api/pedidos`, `PATCH /api/pedidos/[id]`, venta libre y `corregir-precio`. Los especiales de negocio/cliente no cuentan como «manual».
- **Offline (R1, R9):** una venta ya ejecutada nunca se descarta; se guarda marcada «pendiente de revisión» (permiso no vigente) o «diferencia de tarifa»; un titular la aprueba o la corrige con `corregir-precio`. Si el titular la rechaza, el precio vuelve a la tarifa mediante `corregir-precio` y el dinero de diferencia sigue los flujos existentes.
- **Cierre (R2):** `preciosReales` se ignora; se usa el precio vigente del pedido; la respuesta incluye aviso y se registra el intento. La UI muestra el precio en solo lectura con el enlace «corregir en el pedido» (ADR-CIERRE-004).
- **UI:** cierre de solo lectura, cola de «precio pendiente de revisión», mensajes de rechazo → maquetas de escritorio y móvil aprobadas antes.
- **Antes de implementar:** D6 (resuelta el 1-dic-2026: una sola identidad). Con un único titular la guarda «no se concede a sí mismo» y «no se revoca al último» implica que añadir o cambiar al titular se hace fuera de la aplicación; el aviso de «más de tres titulares» queda sin efecto práctico y se revisa en la interfaz de F3.

### F4 · Responsabilidad económica (#865, #614, #796)
- **F4a (sin P6):** desactivar el cron (respuesta que lo indica, sin crear deudas; las ya creadas no se tocan; antes se confirma si algo externo lo ejecuta). Migración aditiva: `ResponsibilityCase.pedidoId` nullable y `@@unique([tipo, pedidoId])` (los `null` no chocan). Caso creado por una **acción explícita** de ADMIN/ASISTENTE sobre un pedido; idempotente por pedido. Resolución `SIN_CARGO` sin cambios.
  - **Implementación F4a (30-nov-2026, PO aprobó empezar):** `POST /api/pedidos/[id]/responsabilidad` (ADMIN/ASISTENTE; 201 la primera vez, 200 si ya existía; 409 si el pedido no está entregado o no tiene saldo). El cron `generar-deudas-trabajador` responde `deshabilitado: true` y no lee pedidos ni crea deudas. P4: `vercel.json` solo programa `alertas-batch`, ningún workflow llama al cron y producción tiene 0 deudas de trabajador y 0 pedidos que el cron habría tomado; un programador externo no se puede descartar desde el repositorio, pero la ruta es inocua. Sin interfaz: el servidor se ejercita con pruebas de rutas reales.
- **F4b (P6 resuelta: traslado):** resolución `CON_CARGO` con **responsable elegido** (históricamente trabajador activo; la ampliación 14-dic permite atribución financiera a inactivos sin reactivarlos, ver rev. 2.8 propuesta; puede no ser el repartidor del embarque), autorizante y resolutor (ADR-RESPONSABILIDAD-001 §13) y registro de quién autorizó y cuándo. En **una sola transacción**: crea **una** `DeudaTrabajador` con `pedidoId` por el saldo completo exigible, y el saldo del pedido pasa a un componente **«trasladado»** (no es un pago: no entra a caja ni al cierre). El invariante del pedido pasa a `total = totalPagado + saldo + trasladado`: **requiere un campo nuevo en el pedido** (migración aditiva) y revisar los verificadores V1–V3 y los consumidores (cartera, fiados, factura, cierre, dashboard).
  - **Cobro:** el pago de la deuda se registra en la deuda del trabajador (abonos existentes y plan de pago); descontar de nómina es un paso aparte sujeto a autorización legal. Fiados y el pedido muestran el estado («trasladado a <trabajador> · pendiente $X / pagada») en solo lectura, para no tener dos lugares donde marcar el pago.
  - **Pago posterior del cliente a la empresa:** baja `montoPendiente` de la deuda del trabajador (hasta 0); si excede, queda como saldo a favor del cliente (ADR-SALDO-FAVOR-EXCEDENTE-001).
  - ~~**Reversión** con devolución de lo pagado~~ — **RETIRADA** (decisión del PO del 29-nov en #865: sin subsistema de restitución; las devoluciones excepcionales se resuelven fuera del sistema; solo cabe deshacer una transacción técnica fallida).
  - **Idempotencia:** un traslado por pedido; el reintento no duplica la deuda ni mueve el saldo dos veces.
- **Traspaso de F4b a #865 (rev. 2.2):** #865 ya planifica el mismo trabajo (F2b motor transaccional, F2c consumidores, F2d carreras, F3 pantallas y autorizaciones, F4 recuperación por nómina). Dos motores crearían doble deuda y dos fórmulas de saldo. **#1060 no implementa F4b.** Lo que #1060 entrega y #865 consume: `ResponsibilityCase.pedidoId` (único por tipo y pedido) y el cron apagado (F4a, #1071). Contrato para #865 (condiciones, no diseño):
  1. **Un solo motor**: el traslado lo materializa una operación; el caso (`CON_CARGO`) no crea otra deuda por su cuenta. Hoy un caso de F4a nace sin trabajador, así que `CON_CARGO` falla con `RESPONSIBILITY_CASE_SIN_TRABAJADOR` y no genera deuda; esa barrera debe mantenerse hasta que exista el motor.
  2. **Monto**: solo lo entregado y no pagado; nunca mercancía no entregada (regla que ya fija el contrato de #1070).
  3. **Idempotencia y orden de locks**: un traslado por pedido; reintento y concurrencia no duplican deuda ni mueven el saldo dos veces; reutilizar los locks CARTERA→PEDIDO.
  4. **Saldo**: una sola fórmula para pedido, cartera, factura, cierre y dashboard; el traslado no es un pago (no entra a caja ni a `totalPagado`).
  5. **Casos ya resueltos**: el índice único `(tipo, pedidoId)` impide un segundo caso del mismo tipo para el mismo pedido; si #865 necesita reabrir o abrir un caso nuevo por hechos nuevos, debe decidirlo ella.
  6. **Puerta laboral**: un fiado impago autorizado no se imputa al trabajador sin falta individual atribuible y revisión laboral previa (documentado en #865); la autorización del traslado no equivale a la autorización de descontar de nómina.
  7. **Sin reversión** de un traslado consumado (ver arriba).
- **UI:** la pantalla «Convertir» sigue en #865; esta fase entrega el contrato de servidor y sus pruebas. Si se añade pantalla de casos, maquetas antes.
- **XMOD:** cartera, pedido, factura, ficha del trabajador, nómina, caja y cierre.

### F5 · Pruebas transversales (#1058, #1059)
Paridad preview/commit/legado/venta libre en los límites 3/4 y 9/10 y ambos canales; offline con cambio de tarifa y con permiso revocado; reintentos idempotentes; comisión idéntica para las mismas unidades con precios distintos, en cierre completo y parcial y en nómina; QA en navegador con datos sintéticos y roles reales (`.qa/pr-<N>.md`).

## Estado de ejecución (2-dic-2026, `main` posterior a #1131)

| Fase | Estado | Evidencia |
|---|---|---|
| F1 · Un solo algoritmo (#1058) | `IMPLEMENTADO` | PR #1064 |
| F2 · Tarifas por tramo y canal (#1056) | `IMPLEMENTADO` (servidor, migración y pantalla, con tarjetas en celular, «Inactivos» y vista previa) | PR #1064, #1120, #1128 |
| F3 · Permiso por identidad (#1057) | `IMPLEMENTADO` (servidor, permiso por usuario y pantallas: campo de precio manual solo con permiso, etiqueta de precio de la tabla con canal y rango, casilla en usuarios, cierre de solo lectura y alertas) | PR #1068, #1121 |
| F4a · Cron apagado y caso «fiado no cobrado» (#865) | `IMPLEMENTADO`, migración aplicada con autorización | PR #1071 |
| F4b · Traslado de deuda | Pasó a #865 (rev. 2.2) | PR #1072 |
| F5 · Pruebas transversales (#1058, #1059) | FUSIONADO (PR #1073, 1-dic-2026); QA en navegador PASÓ | PR #1073 |

**Trabajo de #865 que consume este plan (F4b reubicada):**

| Parte | Estado | Evidencia |
|---|---|---|
| F1 · Diagnóstico y pruebas sintéticas | `IMPLEMENTADO` | PR #1021 |
| F2a · Contrato sintético | `IMPLEMENTADO` | PR #1070 |
| Botón «Convertir» de Fiados desactivado con aviso (el formulario antiguo daba error 400 y reabría el traslado agregado) | `IMPLEMENTADO`; QA en navegador PASÓ | PR #1090 |
| F2b · Motor transaccional (migración idempotente, bloqueos, idempotencia global, pruebas en PostgreSQL real; escritor cerrado por código y por la base) | `IMPLEMENTADO`, migración aplicada en producción con autorización | PR #1087 |
| F2c · Guarda en base y consumidores de pedidos trasladados (cartera, fiado al corte, verificador V1) | `IMPLEMENTADO`, migración aplicada en producción con autorización | PR #1122 (apilado en #1087) |
| F2d · Errores claros y serialización frente a pedidos trasladados | `IMPLEMENTADO` | PR #1132 |
| F3a · Ruta del servidor del traslado (apagada: responde 503 hasta la activación) | `IMPLEMENTADO` | PR #1136 |
| F3b · Pantalla de traslado por pedido (botón y diálogo en dos pasos; solo aparece si el servidor marca el traslado como activado) | `IMPLEMENTADO`; QA en navegador PASÓ con la activación simulada | PR #1141 |
| F3c · Origen del traslado en el detalle de deudas del trabajador (quién registró, quién autorizó, fecha y motivo; «Sin origen registrado» en los antiguos) | `IMPLEMENTADO`; QA en navegador PASÓ con la respuesta simulada | PR #1148 |
| Camino inverso en Fiados («Trasladados»), categorías, renovación y segunda aprobación (D10) | #1158, #1162 y #1173 fusionados; segunda aprobación real pendiente; cobro semanal descartado rev. 2.7 | #865, #1060 |
| F4 · Recuperación por nómina y activación del traslado | PENDIENTES; la activación es decisión del PO | #865 |

El traslado **no está activado** en producción.

Estado global: **PARCIAL**. No se declara 100%. El checklist del issue #1060 se actualizó el 1-dic-2026 con esta misma tabla. Falta: nada de las pantallas de F2 y F3 (implementadas); **D10 (rev. 2.7: tareas semanales retiradas, renovación implementada; segunda aprobación efectiva pendiente)**, el `precioMinimo` de cada fila de D5 (el PO confirmó el 2-dic-2026 que la matriz cargada en producción «está bien»; el agente no la puede ver desde aquí), integridad transversal y verificación en producción de lo pendiente. Defectos del CI ajenos al plan: #1080 (E2E inestable), #1089 y #1098 (pruebas dependientes de la hora y números repetidos) y #1110 (prueba de reducción comercial) ya están corregidos.

## 5. Orden y compuertas

`F1 → F2 → F3`, con `F4a` en paralelo tras F1 si el PO lo aprueba; `F4b` **reubicada en #865** (rev. 2.2); `F5` al final. F3 y F2 se pueden solapar solo en pruebas.

| Compuerta | F1 | F2 | F3 | F4a | F4b | F5 |
|---|---|---|---|---|---|---|
| Plan aprobado | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| Maquetas aprobadas | — | ✔ | ✔ | si hay UI | si hay UI | — |
| Migración compatible | — | ✔ | ✔ | ✔ | — | — |
| Verificación de solo lectura en producción (con autorización) | — | ✔ | ✔ | ✔ | — | — |
| QA en navegador | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| Aprobación de merge | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |

## 6. Pendientes del PO

- **P1:** retirado como criterio automático (R7). Confirmar que la apertura de casos es una acción explícita.
- **P2:** ~~contraste de D5 con el Contexto Maestro y carga de la matriz~~ **Resuelta en conversación:** el PO confirmó D5 (3000 a domicilio) y autorizó la carga de la matriz. El contraste con el Contexto Maestro sigue sin acceso; la carga en producción no se reverificó en esta revisión. **Rev. 2.4:** el PO confirmó de nuevo que D5 es correcta y delegó el resto; la carga la ejecuta un ADMIN y falta el `precioMinimo` de cada fila (P10).
- **P3:** ~~D6, identidades (privado)~~ **Resuelta (1-dic-2026):** una sola identidad, nombre fuera del repositorio.
- **P4:** ¿algo externo ejecuta `generar-deudas-trabajador`? El PO cree que no se programó o no se ejecutó, sin certeza. **Decisión (1-dic-2026, el PO delegó la decisión en el agente): se cierra por mitigación.** F4a deja la ruta inerte (responde `deshabilitado: true`, no lee pedidos ni crea deudas), por lo que aunque un programador externo la invoque no hay efecto. Riesgo residual: ninguno funcional; si se quiere, retirar la ruta es una limpieza futura. Sigue sin confirmarse que no exista un programador externo.
- **P5:** aprobar este plan y, por fase, las maquetas.
- ~~P6~~ **Resuelta (D9): traslado.** La práctica vigente del negocio ya era esa y los jefes la autorizaron.
- **P7:** si se quiere «medianoche», habrá que añadir un proceso programado; no está en este plan.
- ~~P8~~ **Resuelta (1-dic-2026):** el PO confirmó D7 y D8.
- **P9:** ~~decidir la regla de los 7 días~~ **A3 aprobada en principio por el PO (1-dic-2026)** (D10). Quedan: aprobar las maquetas, comprobar que el administrativo existe como trabajador y decidir más adelante si se necesita «dar por perdida» una deuda.
- **P10:** definir el `precioMinimo` de cada fila de D5 (hay casos especiales con mínimo 0) y quién ejecuta la carga y cuándo.

## 7. Riesgos residuales y límites

- Alertas de precio mínimo, API de impacto, UI de administración de precios, nómina, inventario y finanzas se enumeran como consumidores pero no se auditaron en detalle.
- Comprobado: `PrecioHistorial` no sirve para resolver la tarifa a una fecha; F2 añade `PrecioVolumenVersion` (propuesta nueva, requiere aprobación). El backfill no reconstruye tarifas pasadas: las ventas offline anteriores a la migración no podrán compararse con la tarifa de su día.
- Los hallazgos son de lectura estática; ninguno es un defecto reproducido.
- Quedan decisiones de producto (P1–P8), no defectos de diseño; por eso la refutación se detiene aquí.


## Revisión 2.8 (14-dic-2026) — ampliación #865, decisiones PO y contrato candidato

**Estado: decisiones de alcance confirmadas por PO; diseño técnico PENDIENTE de aprobación; maquetas base APROBADAS por PO (ver registro al final); NO autoriza código, activación, merge ni datos reales.** Base de lectura selectiva: main `589cf7137ae49588789dc386239ae4a5e876cefd`. Fuente: [#865, ampliación 14-dic](https://github.com/casasleonj/bambu/issues/865#issuecomment-7720471877) y orden expresa posterior del PO de JL Completo, sin datos personales. El Contexto Maestro v1.1 fue recuperado en el Proyecto (no se copia al repositorio ni se modifica). Este anexo prevalece sobre cualquier texto anterior contradictorio en D9, D10, F4b y tabla de estado. #865 es el único propietario del motor de traslado; #1060 documenta decisiones y dependencias, no implementa otro motor.

### Decisiones vigentes y alcance

- D9 se conserva: traslado extingue la obligación del cliente por la cantidad autorizada, sin registrar pago, venta, ingreso ni comisión; ordinariamente se traslada el saldo completo exigible del pedido, una sola vez. Cliente que paga posteriormente a la empresa: aplicar a deuda del trabajador, no reabrir cartera ni registrar una segunda venta. No reversión de traslado consumado ni restitución automática (PO 29-nov).
- D9 ampliada: permitir conciliación demostrada de saldos desplazados por FIFO; atribución inicial al responsable original aun inactivo; no reactivar empleo, usuario, asignaciones, rutas, nómina o comisiones. El estado laboral no extingue la obligación. Abonos reales de inactivos permitidos.
- D11: trasladar posteriormente responsabilidad económica pendiente total o parcial entre trabajadores, con motivo, evidencia, actor y autorización expresa. El gestor de cobro es independiente del responsable económico. Para pasar responsabilidad de un extrabajador al administrador, primero registrar al responsable original; segundo, autorización explícita de jefes. No inferir deuda por rol, entrega, FIFO ni retiro. Mantener segunda aprobación independiente de D10 en casos administrativos/autointerés; sin prueba válida, bloquear. La autorización no equivale a descuento salarial.
- D10 (rev. 2.7 del 5-dic) prevalece: NO motor de tareas, cron/avisos/escalada semanal ni cambio de dueño de tarea. Conservar motivo categorizado, renovación de promesa única de hasta 7 días, segunda aprobación. La regla automática del 18-nov está reemplazada. El gestor de cobro nuevo no resucita el motor de tareas descartado.
- Reasignación parcial se refiere inequívocamente al saldo económico pendiente entre trabajadores. Para una conciliación histórica donde un pedido mezcla deuda legítima y saldo desplazado, la parte legítima debe sobrevivir: el mecanismo específico de extinción parcial de cartera, si es necesario, es contrato candidato a aprobar (no ampliar indiscriminadamente el traslado inicial ordinario D9).

### Estado técnico y no duplicación (lectura selectiva a SHA)

- PRs fusionados #1021, #1070, #1071, #1087, #1090, #1122, #1132, #1136, #1141, #1148, #1158 (Trasladados), #1162 (categorías y guard de segunda aprobación), #1173 (renovación y retiro de tareas), #1177 (motor de deducciones #569). #1177 excluye deudas de fiado trasladadas según su descripción; verificar consumidores antes de activación.
- `fiado-traslado-prisma.ts`: guard false; CARTERA→PEDIDO; rechaza inactivo; escritor crea deuda, caso y traslado único por pedido con saldo completo. `trasladar-fiado-dialog.tsx`: pide activos; API trabajadores permite activo=all/false. `trasladar-fiado/route.ts`: rechaza segunda aprobación aún no disponible, sesión como actor.
- `api/deudas/[id]/abonar/route.ts`: no exige activo; comparte DEUDA_TRABAJADOR con deducciones, CIERRE para efectivo; no se observó clave de idempotencia persistente en comando de abono. `api/deudas/[id]/route.ts`: PATCH admite cambiar saldo con versión optimista, sin restricción específica por origen visible. Blindar deudas bajo expediente antes de activar; conservar otras deudas y flujos.
- `FiadoTraslado`: pedidoId/caseId/debtId únicos y trabajador original; `DeudaTrabajador`: monto original, pendiente, abonos y deducciones. GET Trasladados actualmente lee solo deuda raíz y marca saldada si raíz=0; sería incorrecto tras reasignación completa con descendientes pendientes.
- `Pago`: pedido aplicado, receptor, fecha hecho/registro, confirmación, embarque, espejo identificado, correcciones y regularización; no garantiza evidencia de intención histórica. `cobro-fifo-aplicar.ts` ya comparte FIFO. #1209 fusionado, #1244 abierto, #1224 relacionado; no cambiar FIFO global ni usar la aplicación como prueba de receptor.
- PR #1137 abierto de maqueta semanal obsoleta por rev. 2.7; no continuar ese diseño. No se observó PR abierto de esta ampliación en búsqueda de PRs del 14-dic. Una sesión local no publicada no puede descartarse.

### Contrato candidato y tres rondas de refutación (análisis directo, no Codex CLI)

1. R1: comparar editar titular histórico (descartar: borra origen), marcar pago/crear NC/registrar ingreso (descartar: inventa dinero), duplicar deudas (descartar: doble cobro), y expediente más movimiento de responsabilidad no monetario (preferido). Conciliación primero: lista de pedidos originales y afectados, entregas reales, pagos confirmados/correcciones, receptor, fecha, espejos por ID, soportes, saldo legítimo y deudas/abonos existentes. No atribuir automáticamente por FIFO. Estado por conciliar si falta evidencia; no ejecutar propuesta.
2. R2: una FK de trabajador mutable o un simple saldo trasladado no soportan división ni abonos anteriores. Propuesta: conservar `FiadoTraslado` raíz inmutable, expediente de conciliación con asignaciones de origen y saldo afectado, y eventos inmutables de reasignación con deuda origen/destino, cantidad, versión, autorización, evidencia, fecha, actor, clave/huella. Proyectar deudas existentes con decremento de pendiente origen e incremento/creación de tramo destino vinculado a misma raíz, sin cambiar abonos/deducciones, y sin contar tramos hijos como nueva exposición originada. Si ya existe una deuda indebida sobre otro trabajador, reconciliarla como origen del movimiento, no además crear otra. Evitar mezclar préstamos/adelantos sin evidencia; caso directo sin pedido solo con fundamento y vínculo de expediente verificable.
3. R3 de análisis/refutación (no implementación): saldo raíz cero no significa exposición saldada; reportar suma de pendientes por rama, no suma de originales. Los abonos tardíos deben dirigirse a los saldos actuales acreditados de la raíz sin cargar dos veces el efectivo; si hay varios destinos, no inferir reparto sin contrato aprobado. Si se agota saldo, bloquear exceso para revisión externa conforme D9, no reabrir cartera. Aprobación debe ligar versión, monto, origen/destino y evidencia; se invalida si el saldo cambia. Abonos, descuentos y reasignación deben compartir DEUDA_TRABAJADOR por todas las personas involucradas, orden determinista por ID, relectura y guardia de versión dentro de una sola transacción; comprobar orden global con CIERRE→DEUDA_TRABAJADOR y CARTERA→PEDIDO antes de implementar, no introducir inversión. Protección de saldo contra PATCH genérico y cualquier otro escritor; claves únicas con huella, resultado original en reintento idéntico; colisión rechazada, rollback integral y auditoría dentro de transacción. No reusar cola offline genérica. No se ha probado el comando real. Convergencia condicionada a revisión de consumidores, aprobación del contrato/maquetas y contraste independiente.

Precedentes: [Odoo: pagos y conciliación](https://www.odoo.com/documentation/saas-19.2/es/applications/finance/accounting/payments.html) separa aplicación y hecho monetario; adaptar evidencia y conciliación, no importar políticas de reversión de Odoo. [Oracle Receivables: receipt application](https://docs.oracle.com/cd/E18727-01/doc.121/e13522/T355475T382159.htm) diferencia importe aplicado y saldo; adaptar control de aplicación, no copiar su ajuste automático. [PostgreSQL 17: explicit locking](https://www.postgresql.org/docs/17/explicit-locking.html) orden uniforme de locks, adquirir en transacción; no sustituye revisión de escritores y pruebas reales. Investigación directa sin CLI/revisor independiente.

### Invariantes y ejemplo sintético

Importes en unidades menores enteras con rango de Decimal(10,2). Por obligación: cantidad atribuida = recuperaciones efectivas netas + suma de saldos pendientes de todos los responsables vigentes. Trasladar no cambia cantidad atribuida, recuperaciones, total ventas, efectivo, stock, comisión bruta ni cierre guardado; la atribución a trabajador extingue solo deuda legítimamente sustituida del cliente. Conservar pedido original y pedido aplicado, recepción/registro del dinero y gestor como conceptos independientes. Ejemplo: exposición 20.000 atribuida a A (inactivo), abono efectivo 5.000, autorización posterior a trasladar 10.000 a C: A 5.000 + C 10.000 + recuperado 5.000 = 20.000. Caja solo recibe 5.000. Si A solo cambia gestor a C, A sigue debiendo 15.000 y C no debe nada.

### Escenarios y criterios de aceptación (definidos, no ejecutados en producto)

| ID | Caso | Resultado exigido |
|---|---|---|
| H01 | FIFO desplaza deuda a pedido posterior; dos receptores | reconstrucción con evidencia; sin culpar por receptor aparente |
| H02 | varios pedidos, parcial, deuda legítima mezclada, saldo a favor | únicamente parte demostrada; conservar resto y saldos |
| H03 | Pago y Abono espejo, pagos corregidos/no confirmados, BONO, evidencia incompleta | contar una sola vez; no inferir recepción ni tratar bono como efectivo; bloqueo si incierto |
| H04 | deuda ya creada a tercero, abonos previos, caso sin pedido | no crear doble exposición; conciliar antes; vínculo probado o bloqueo |
| H05 | extrabajador, homónimo, desactivación, permisos | identidad estable, sin reactivar; no asignaciones operativas |
| H06 | cambiar gestor, sin autorización de jefes | no cambia responsabilidad económica |
| H07 | traslado total/parcial, varias ramas, ida y vuelta autorizada | historia inmutable, pendiente global conservado, sin duplicados; raíz no saldada si hay hijos |
| H08 | pago tardío, abono inactivo, descuento autorizado, exceso | una recuperación; no venta ni caja ficticia; distinguir medio, fecha y pagador; exceso por conciliar |
| H09 | abono/descuento/traslado concurrentes, dos destinos, doble clic, retry, payload cambiado | mismo resultado o conflicto; no saldo negativo; autorización obsoleta invalida; locks ordenados |
| H10 | fallo intermedio, PATCH directo, permisos cambiados, autoaprobación | rollback, bloquear modificación libre, autorización independiente dentro de tx |
| H11 | corte histórico, factura, cartera, pedido, caja, nómina, comisión, reportes | antes/después/corte consistente; sin reescribir pagos, caja histórica o comisión causada |
| H12 | PC/móvil, sesión/permiso, conexión perdida, reload, error | confirmación, carga y error visible, reintento seguro; no falsas confirmaciones |
| H13 | regresión de fiados normales, préstamos, abonos, #569/#570, FIFO #1203/#1224/#1243 | preservar comportamiento autorizado, no duplicar motor |
| H14 | abono efectivo con día cerrado, digital y cambio fecha | conservar regla de cierre y medio existentes; no reabrir ni fingir efectivo |
| H15 | autorizante administrativo sin segundo aprobador independiente o autorización de jefes no verificable | bloquear y escalar a jefes; no alterar saldos |

Evidencia ejecutada en esta sesión: 357.390 combinaciones de importes enteros sintéticos con conservación (total, pagado, atribuido, recuperación y movimiento posterior); extremos repetidos incluidos. Prueba del modelo aritmético, no de código de producto, PG, concurrencia, idempotencia ni CI. No usar como certificación.

### Fases de continuación, exclusivamente #865

- A: completar F0/F1 sobre SHA vigente: inventario escritores/lectores, migraciones y CI, contratos de pagos, regularización, descuentos, abonos, cierre y facturas; tres rondas Codex CLI y contraste independiente según AGENTS. Reusar F1–F3 fusionadas. F0 parcial: histórico recuperado de issues/plan y Contexto Maestro; no afirmar cobertura total de conversaciones.
- B: cerrar contrato y completar estados de la maqueta PC/móvil base ya aprobada, de conciliación por expediente, selector financiero de inactivos, deuda con historial, gestionar cobro y reasignación con doble aprobación; mantener Trasladados y renovar promesa existentes. Estados de evidencia insuficiente, confirmación, carga, error, saldo cambiado, autorización pendiente y éxito. No repetir aprobación de las vistas base; presentar cambios visuales materiales y estados nuevos no cubiertos antes de implementarlos.
- C: backend aditivo, conciliación en lectura primero; autorización y escritura de atribución, reasignación y recuperación por raíz; adaptar API abono existente y motor #569, no duplicarlos. Migración sin backfill de inferencias; no activar. Una fase/rama/PR según gates.
- D: consumidores y UI aprobada: cartera, facturas, deuda, reportes, corte histórico, nómina/comisiones, auditoría y cierre; una única proyección, mismos filtros. Validar offline sin escritura genérica.
- E: unitarias, integración PostgreSQL real con migraciones, conexiones independientes, pruebas de rollback y concurrencia, E2E y QA navegador real con ADMIN/ASISTENTE en PC 1280×900 y móvil 390×844, evidencia SHA en .qa, CI y revisión independiente. No considerar pruebas antiguas evidencia de esta ampliación.
- F: aprobación separada de migración/merge/activación; conciliación real de solo lectura y autorización expresa antes de cualquier escritura financiera. #865 permanece abierto hasta certificación integral. No modificar Contexto Maestro ni datos reales.

Pendientes genuinos a resolver tras inventario: modo verificable de acreditar la autorización de jefes y segunda aprobación, reparto de pago tardío si múltiples responsables vigentes, y contrato de extinción parcial histórica con saldo legítimo coexistente. No confundir propuesta técnica con decisión de producto ni condicionar el resto a preguntas ya resueltas.

### Registro de aprobación PO — maquetas (14-dic-2026)

El PO respondió expresamente «Apruebo maquetas» a las propuestas de escritorio (expediente de conciliación, importes por verificar, selección de responsable inactivo y gestor separado) y móvil (detalle de deuda, saldo, gestor, abono, traslado e historial). **Diseño base APROBADO.** No repetir esta aprobación para las vistas ya presentadas. Las cifras de ejemplo son sintéticas. Los estados adicionales de confirmación, carga, error, autorización y conflicto deben especificarse siguiendo este diseño y someter solo cambios materiales nuevos a aprobación. La aprobación visual no resuelve por sí misma las cuestiones abiertas del contrato financiero, no levanta la compuerta de activación ni autoriza merge, migración o escrituras reales. Mantener #865 como único ejecutor.
