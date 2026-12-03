# Plan Maestro #1060 · Control de precios y responsabilidad económica (v2.0, revisión 2.5)

- **Estado:** `DISEÑO CONVERGIDO CONDICIONADO` tras tres rondas de refutación. El PO autorizó en conversación, fase por fase, la ejecución de F1, F2, F3, F4a y F5; **la interfaz de F2/F3 sigue pendiente** y requiere su aprobación expresa (maquetas y merge). La aprobación del PO sobre cada fase no se extiende a las siguientes. Este plan no autoriza implementación, migración, merge ni despliegue de lo pendiente.
- **Revisión 2.1 (decisión del PO en conversación):** P6 resuelta como **traslado (B)**; ver D9 y F4b. Las demás secciones no cambian.
- **Revisión 2.2 (30-nov-2026, el PO delegó la decisión):** F4b **sale de #1060 y pasa a #865** (su F2b–F4); ver «Traspaso de F4b a #865» en la sección F4. D9 queda sin la cláusula de reversión.
- **Revisión 2.3 (1-dic-2026, solo estado de ejecución; el diseño no cambia):** se agrega la sección «Estado de ejecución» con lo realmente fusionado en `main` @ `17255b7`. No sustituye ninguna decisión; no modifica el Contexto Maestro. Evidencia: PR #1064, #1068, #1071 y #1072 fusionados; #1073 (F5) fusionado el 1-dic-2026 tras #1105; la tabla de abajo refleja ese estado.
- **Revisión 2.4 (1-dic-2026, solo estado y decisiones del PO; el diseño no cambia):** D6 resuelta (una sola identidad), P4 cerrada por mitigación, F5 fusionada y maquetas de F2 y F3 aprobadas por el PO. La interfaz de F2 y F3 sigue sin implementar.
- **Revisión 2.5 (1-dic-2026, decisiones del PO en conversación y estado de ejecución, sobre la 2.4; no cambia el diseño aprobado):** (1) **D5, D7 y D8 confirmadas** por el PO. (2) Se registra la **aclaración del PO sobre la regla de los 7 días** y el **diseño A3** (D10), **aprobado en principio por el PO**: reemplaza la parte «traslado automático a los 7 días» de la decisión del 18-nov y conserva el objetivo de recoger cada semana; maquetas e implementación siguen pendientes. (3) Se corrige D9: se quita la frase sobre revertir, ya retirada por el PO el 29-nov (rev. 2.2). (4) Estado de ejecución al día, con el trabajo de #865 que consume este plan. No modifica el Contexto Maestro, al que el agente no tiene acceso.
- **Revisión 2.6 (2-dic-2026, solo estado de ejecución; el diseño y las decisiones no cambian):** las pantallas de F2 y F3 salieron a `main` (PR #1120 y #1121); se fusionaron también #1105 (precio sin comprador), #1106 (V2 sin precio), #1111 (regla offline #1088) y #1116 (prueba inestable #1110). D6 y P4 siguen como en la 2.4. Sigue sin implementarse la lista de tarjetas móvil de la maqueta de F2. No modifica el Contexto Maestro, al que el agente no tiene acceso. Cada dato se contrastó con los PR fusionados el 2-dic-2026; nada se reverificó en producción.
- **Revisión 2.7 (2-dic-2026, PR #1135, solo estado de ejecución; el diseño y las decisiones no cambian):** la pantalla de F2 queda completa con las tarjetas en celular (PR #1128). Se fusionó la venta libre del repartidor sin un total inventado (PR #1131, maqueta aprobada en #1129), parte de #1075; lo que resta de #1075 (el respaldo `DEFAULT_PRICES` del formulario antiguo y de hooks internos, que producción no usa) se registró en #1134. No se verificó nada en producción. No modifica el Contexto Maestro, al que el agente no tiene acceso.
- **Revisión 2.8 (3-dic-2026, solo estado de ejecución; el diseño y las decisiones no cambian):** D10 (cobro semanal de fiados vencidos, diseño A3) avanza: maqueta aprobada por el PO el 2-dic-2026; fase 2 (modelo `TareaCobroFiado` y migración aditiva) en PR #1140, aplicada en producción con autorización del PO; fase 3, planificación pura sin ruta ni cron, en PR #1153 (fusionado el 3-dic-2026 con «Merge» del PO, head `1c539eba`, CI completo en verde). Trazabilidad: #1140 se fusionó con la etiqueta de excepción `sin-cadena-agentes`, que no correspondía; la etiqueta fue retirada y se dejó nota en el PR, sin reejecutar la auditoría. #1153 también se fusionó sin que corriera la auditoría «Agent Instructions Audit», lo que queda sin verificar. Pendientes de D10: fase 3 parte 2 (ruta y cron detrás de variable de entorno, apagados por defecto), fase 4 (pantallas de Fiados según la maqueta) y fase 5 (traslado y renovación, que toca el motor de #865). El cron no está activado. Decisiones pendientes del PO: D5 (`precioMinimo` por fila, P10), #1134 (`DEFAULT_PRICES`) y la confirmación del bloqueo offline de #1088. Nada verificado en producción. No modifica el Contexto Maestro, al que el agente no tiene acceso.
- **Revisión 2.9 (3-dic-2026, decisiones del PO en conversación; no cambia el diseño aprobado ni el Contexto Maestro):** (1) **D5, sin precio mínimo por fila en el sistema.** El PO indica que el cajero no puede vender a menor precio porque el sistema no deja editar el precio; si falta dinero, la responsabilidad se resuelve después, fuera del sistema, y muy probablemente recae en el cajero. Esto cierra P10 («precioMinimo» por fila: no se define). Condición que el PO debe confirmar: vale para quien no tiene permiso `puedeModificarPrecios`; quien sí lo tiene puede cambiar el precio y esa edición queda sin mínimo. (2) **#1134: se quita el respaldo `DEFAULT_PRICES`.** Consumidores a cambiar: formulario antiguo (`pedido-form-unified`), `venta-rapida-form`, `use-item-pricing` y `use-resolver-precios`. Sin tabla, el precio queda sin valor y no se guarda un total inventado. La implementación toca la interfaz del formulario antiguo: requiere maqueta aprobada antes de cambiar la pantalla. (3) **#1081 y #1088: se mantienen como están.** En V2 se muestra el precio real de la tabla, no «—»; en venta sin conexión con saldo y sin cliente se bloquea el guardado (#1111). No hay código nuevo por esta decisión. Nada verificado en producción. No modifica el Contexto Maestro, al que el agente no tiene acceso.
- **Revisión 2.10 (3-dic-2026, decisión del PO en conversación; sin cambio de diseño):** el PO confirma que el mínimo de D5 **también aplica a quien tiene `puedeModificarPrecios`**, y fija los valores: **precio mínimo 2300 en DOMICILIO y 2100 en PUNTO**. Se corrige la rev. 2.9: el mínimo no se deja fuera del sistema. Pendiente de confirmar por el PO: (a) si el mínimo **bloquea** la venta o solo **alerta** (la alerta `PRECIO_POR_DEBAJO_TABLA` ya existe en el código); (b) si los «casos especiales con mínimo 0» siguen vigentes. Los valores no se han cargado en la tabla de producción; la carga la ejecuta un ADMIN. Nada verificado en producción. No modifica el Contexto Maestro, al que el agente no tiene acceso.
- **Revisión 2.11 (3-dic-2026, decisión del PO «1 ok» sobre la rev. 2.10; sin cambio de diseño aprobado):** el mínimo de D5 **bloquea** la venta por debajo de 2300 (DOMICILIO) y 2100 (PUNTO), también para quien tiene `puedeModificarPrecios`; no solo alerta. Esto reemplaza la alerta `PRECIO_POR_DEBAJO_TABLA` como criterio de bloqueo, para la decisión de bloqueo; la alerta puede quedar como aviso adicional, a decidir al implementar. Pendiente: (b) de la rev. 2.10, si los casos especiales con mínimo 0 siguen vigentes. La implementación cambia la pantalla de precio: requiere maqueta aprobada (escritorio y móvil, con estados de confirmación, carga y error) antes de codificar. Nada implementado ni verificado en producción. No modifica el Contexto Maestro, al que el agente no tiene acceso.
- **Revisión 2.12 (3-dic-2026, decisiones del PO en conversación; sin cambio de diseño aprobado):** (1) El mensaje del bloqueo **muestra la cifra del mínimo** (sí). (2) **Se mantiene** la alerta `PRECIO_POR_DEBAJO_TABLA` además del bloqueo («da buena UX»). (3) **Casos con mínimo 0: sí existen y son solo para tres clientes dueños** (nombres fuera del repositorio). Para esos clientes el mínimo es 0 y no bloquea; para el resto aplica el mínimo por canal de la rev. 2.10. Cierra la pregunta (b) de la rev. 2.10 y la pendiente de la rev. 2.11. Maqueta actualizada en `docs/agentes/maquetas/d5-precio-minimo-bloqueo/` (pendiente de aprobación final, por el cambio de la alerta). Nada implementado ni verificado en producción. No modifica el Contexto Maestro, al que el agente no tiene acceso.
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
| D10 | **Cobro semanal de fiados vencidos y responsable del traslado (diseño A3).** Aclaración del PO (1-dic-2026): los dueños requieren recoger las deudas cada semana; fallan los repartidores y, a veces, administración no se lo recuerda; por eso **el responsable debe elegirse** (repartidor o administrativo) y el sistema no puede decidirlo solo. **Diseño A3, APROBADO EN PRINCIPIO por el PO (1-dic-2026, «ok»):** **Día 0:** vence la promesa. **Día 7:** se crea la **tarea de cobro** con un **dueño de seguimiento** (por defecto, quien entregó; campo **aparte** del caso, para no limitar a quién se puede trasladar) y se **avisa** al dueño y a administración, con **registro de quién fue avisado y cuándo**; sin dinero. **Día 14:** si sigue sin cobrarse, **escala a los dueños de la empresa** con un **resumen semanal** (confirmado por el PO). **Decisión humana:** seguir cobrando (la deuda sigue en Fiados como deuda del cliente y reaparece en la lista semanal) o **trasladar** con motivo categorizado («no cobró el repartidor», «no se avisó desde administración», «otro») y el registro de avisos a la vista. **Segunda aprobación** (decidida por el agente por delegación del PO; revisable): obligatoria solo si el responsable es quien autoriza o tiene rol administrativo; la da un ADMIN distinto del que autoriza y del responsable; si no existe, el traslado se bloquea y se escala a los dueños. **Renovación de la promesa** (decidida por el agente por delegación del PO; revisable): una sola vez, hasta 7 días más, con motivo, por ADMIN o ASISTENTE; sin más renovaciones. **Descuento por nómina:** paso aparte con orden escrita por caso (CST art. 149; el agente no validó la regla de faltantes: la valida un abogado laboral). **«Dar por perdida» una deuda:** no se diseña ahora; queda pendiente de decisión del PO. **Reemplaza** la parte «traslado automático a los 7 días» de la decisión del 18-nov (#865); **conserva** el objetivo de recoger cada semana. Esto también resuelve el choque con «No quiere: cobro o deuda automáticos al repartidor» (sección 2). **Evidencia:** la explicación del PO y la investigación del agente (cobranza con dueño de cuenta y escalamiento, responsabilidad por faltantes, CST art. 149); no se contrastó con el Contexto Maestro. **Pendiente:** maquetas (lista semanal, diálogo con categorías y registro de avisos) y su aprobación; verificar que los avisos por rol existan con la infraestructura actual (Alertas y notificaciones, no verificado); comprobar que el administrativo exista como trabajador en producción; revisar cómo se renueva hoy una promesa. | **A3 APROBADA EN PRINCIPIO (PO); implementación y maquetas PENDIENTES** |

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
- **F4b (P6 resuelta: traslado):** resolución `CON_CARGO` con **responsable elegido** (trabajador activo; puede no ser el repartidor del embarque), autorizante y resolutor (ADR-RESPONSABILIDAD-001 §13) y registro de quién autorizó y cuándo. En **una sola transacción**: crea **una** `DeudaTrabajador` con `pedidoId` por el saldo completo exigible, y el saldo del pedido pasa a un componente **«trasladado»** (no es un pago: no entra a caja ni al cierre). El invariante del pedido pasa a `total = totalPagado + saldo + trasladado`: **requiere un campo nuevo en el pedido** (migración aditiva) y revisar los verificadores V1–V3 y los consumidores (cartera, fiados, factura, cierre, dashboard).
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
| F2b · Motor transaccional (migración idempotente, bloqueos, idempotencia global, 14 pruebas en PostgreSQL real; escritor cerrado por código y por la base) | EN CURSO: borrador, sin revisión independiente, atrasado respecto de `main` | PR #1087 |
| F2c · Cartera, reportes y nómina; F2d · carreras y reversión técnica; F3 · pantallas (maquetas aprobadas); F4 · recuperación por nómina | PENDIENTES | #865 |

El traslado **no está activado** en producción.

Estado global: **PARCIAL**. No se declara 100%. El checklist del issue #1060 se actualizó el 1-dic-2026 con esta misma tabla. Falta: nada de las pantallas de F2 y F3 (implementadas); **D10 (regla de los 7 días, diseño A3: maqueta aprobada; fases 1 y 2 en #1140 y fase 3 (planificación) en #1153; fase 3 parte 2 y fases 4 y 5 pendientes)**, el `precioMinimo` de cada fila de D5 (el PO confirmó el 2-dic-2026 que la matriz cargada en producción «está bien»; el agente no la puede ver desde aquí), integridad transversal y verificación en producción de lo pendiente. Defectos del CI ajenos al plan: #1080 (E2E inestable), #1089 y #1098 (pruebas dependientes de la hora y números repetidos) y #1110 (prueba de reducción comercial) ya están corregidos.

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
