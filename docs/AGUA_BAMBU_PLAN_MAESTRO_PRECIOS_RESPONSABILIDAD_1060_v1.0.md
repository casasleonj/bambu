# Plan Maestro #1060 · Control de precios y responsabilidad económica (v1.0, F4)

- **Estado:** `DISEÑO CONVERGIDO CONDICIONADO` · **pendiente de aprobación del PO**. Este documento no autoriza implementación, migración, merge ni despliegue.
- **Issue rector:** #1060. Absorbe #1056, #1057, #1058 y #1059 como fases. Vínculos sin duplicar: #865, #614, #796.
- **Base técnica:** lectura del código del checkout (rama `ccr-1d9fc04d-pknnvc`; SHA de `main` no confirmado). Sin navegador, sin datos de producción.
- **F0 bloqueada:** el Contexto Maestro no es accesible. La matriz de precios se toma del texto de #1060 como decisión del PO publicada; no se contrastó contra el Contexto Maestro.
- **Investigación:** R1/R2 hechas por el agente con código, ADR y esquema. `codex` no estaba disponible; no hubo contraste externo (brecha declarada).

## 1. Decisiones

| ID | Decisión | Origen | Estado |
|---|---|---|---|
| D1 | El precio del cierre es **solo lectura para todos**, ADMIN incluido. Las correcciones van por `corregir-precio` (ADR-CIERRE-004) y solo las hacen identidades con permiso. | Propuesta 1, aprobada por el PO en conversación | DECISIÓN |
| D2 | Se **desactiva** el cron `generar-deudas-trabajador`. Su función pasa a un `ResponsibilityCase` `FIADO_NO_COBRADO` resuelto con autorización y responsable elegido por pedido. | Propuesta 2, aprobada | DECISIÓN |
| D3 | Tarifas: **unificar resolvers** y luego añadir `canal` opcional a `PrecioVolumen` (migración aditiva y reversible). Se descarta precio base + recargo para el tramo 1–3. | Propuesta 3, aprobada | DECISIÓN |
| D4 | Permiso por usuario `puedeModificarPrecios`, verificado en servidor, mismo patrón que `puedeConfirmarPagos`. | Propuesta 4, aprobada | DECISIÓN |
| D5 | Matriz de precios (pacas de agua por unidad): 1–3 PUNTO 2800 / DOMICILIO 3000; 4–9 ambos 2500; 10+ ambos 2300. | Texto de #1060 | PENDIENTE contrastar con Contexto Maestro |
| D6 | Las tres identidades con permiso las define el PO **en privado**; no se publican ni van al repositorio. | #1060 | PENDIENTE (PO) |

## 2. Alcance

**Dentro:** resolución de precio de pacas de agua por tramo y modalidad; permiso de precio manual por identidad; cierre en solo lectura; flujo de responsabilidad para fiados no cobrados; pruebas de paridad (preview, commit, legado, venta libre, offline) y de comisión independiente.

**Fuera:** cambiar históricos, comisiones, tarifas de otros productos, rendimiento (#891), la pantalla de conversión de Fiados (#865, issue propio), reglas de nómina. No se inventan tarifas para otros productos.

## 3. QUIERE / NO QUIERE / PRESERVAR

- **QUIERE:** tarifa correcta por tramo y modalidad; precio manual solo por identidades autorizadas; un solo algoritmo de precio; deuda al responsable real y con autorización; misma comisión para las mismas unidades con distinto precio comercial.
- **NO QUIERE:** cobro o deuda automáticos al repartidor; deuda duplicada; precios del cierre que no recalculan `total`/`saldo`/factura; aceptar en silencio una diferencia de precio al sincronizar.
- **PRESERVAR:** especiales legítimos de negocio/cliente (siguen ganando sobre el tramo); tarifas de otros productos; `precioBase` y recargo de domicilio como fallback para productos sin tramos; históricos (`PedidoItem.precio`, facturas, `PrecioHistorial`); `leerExigibles`, FIFO de cobro, crédito legítimo; comisión por unidades × tarifa; alertas de precio como segunda barrera.

## 4. Mapa de escenarios (lenguaje cotidiano)

| ID | Escenario | Certeza |
|---|---|---|
| E1 | Cliente de punto pide 3 pacas: paga 2800 c/u. Pide 4: paga 2500 c/u. | Propuesto (D5) |
| E2 | Mismo cliente a domicilio pide 3: paga 3000 c/u. Pide 4: 2500 c/u. Pide 10: 2300 c/u. | Propuesto (D5) |
| E3 | Un negocio con precio especial pide 5 pacas: se cobra su especial, no el tramo. | Preservado (código actual) |
| E4 | El pedido pasa de punto a domicilio con «Recalcular»: líneas por tramo se recotizan; líneas con precio manual o especial se conservan. | Preservado + por probar con tramos por canal |
| E5 | Una asistente sin permiso intenta un precio manual (UI o API directa): el servidor lo rechaza con mensaje claro. | Propuesto (D4) |
| E6 | Una persona con permiso fija un precio manual: queda marcado y auditado; no dispara alerta de precio sospechoso. | Propuesto |
| E7 | En el cierre nadie cambia precios; si el precio está mal, se corrige desde el pedido y el cierre toma el precio vigente del pedido. | Propuesto (D1) |
| E8 | Una venta libre offline con precio manual se sincroniza después de revocar el permiso: no se acepta; queda visible para revisión. | Propuesto |
| E9 | La tarifa cambia entre la venta offline y la sincronización: la diferencia se señala; no se acepta en silencio ni se reescribe el histórico. | Propuesto |
| E10 | 3 pacas a domicilio = 9000; se recibe 6900; saldo 2100 sigue siendo un fiado del pedido. Si no hay crédito autorizado, se abre un caso de responsabilidad; una persona autorizada elige al responsable real y la deuda se crea una sola vez. | Propuesto (D2) |
| E11 | Un fiado de un cliente con crédito autorizado no abre caso de responsabilidad. | Propuesto; ver §8 P1 |
| E12 | Misma cantidad con distinto precio: la comisión del repartidor es idéntica. | Confirmado a nivel de cálculo; falta prueba de cierre |
| E13 | Reintento de una operación ya guardada: no duplica pedido, deuda ni caso. | Preservado + por probar |
| E14 | Se revierte la fase de tarifas: los tramos con canal se desactivan y vuelve el comportamiento anterior. | Propuesto |

## 5. Fases (una fase = una rama = un PR desde `main` verificado)

### Fase 1 · Un solo algoritmo de precio (#1058)
- **Cambio:** `pricing-algorithm.service.ts` pasa a ser la única implementación. `lib/pricing.ts` (`resolverPrecio`, `resolverPreciosConContexto`) delega en ella. Sin cambio de comportamiento.
- **Prueba antes de tocar:** tabla de casos de caracterización ejecutada contra todos los puntos de entrada (formulario, preview, commit, venta libre, cierre, diferencial, recurrentes, recálculo de canal).
- **UI:** ninguna. **Migración:** ninguna.
- **Riesgo:** divergencia sutil entre copias (por ejemplo, el recargo con precio manual). Cualquier diferencia hallada se documenta antes de unificar.

### Fase 2 · Tarifas por tramo y modalidad (#1056)
- **Esquema (aditivo):** `PrecioVolumen.canal` nullable (`null` = ambos canales). El `@@unique([productoId, cantMin])` actual no sirve con `null` (Postgres trata los `null` como distintos): reemplazar por dos índices únicos parciales, uno para `canal IS NULL` y otro para `canal IS NOT NULL` sobre `(productoId, canal, cantMin)`. El `upsert` del seed y la API de precios dejan de usar la clave compuesta antigua.
- **Regla:** si algún tramo específico del canal cubre la cantidad, gana; si no, el tramo genérico. El tramo es precio final con domicilio incluido (#493). El fallback `precioBase` + recargo se conserva solo para productos sin tramos.
- **Carga de la matriz (D5):** en producción solo por la administración de precios, con autorización expresa del PO y registro en `PrecioHistorial`. El seed de desarrollo se alinea a la política. Ninguna migración carga precios.
- **Consumidores a adaptar:** API `precios` y `precios/resolver`, impacto, `getPriceTable`, alertas de precio mínimo (`precioMinimo` por fila), caché y versión de precios (`use-price-sync`), cálculo local (#925), seeds, tests.
- **UI:** la administración de precios debe mostrar y editar el canal del tramo → **maquetas de escritorio y móvil con confirmación, carga y error, aprobadas por el PO antes de implementar**.
- **Reversión:** desactivar (`activo=false`) los tramos con canal restaura el comportamiento previo; la columna puede quedar sin uso. `git revert` no revierte datos.
- **Dependencia:** Fase 1.

### Fase 3 · Permiso por identidad y cierre en solo lectura (#1057)
- **Esquema (aditivo):** `User.puedeModificarPrecios Boolean @default(false)`. La asignación a las tres identidades la hace el PO fuera del repositorio.
- **Servidor:** se verifica el permiso leyendo la base en cada operación (no un claim de sesión) en `POST /api/pedidos`, `PATCH /api/pedidos/[id]`, venta libre y `corregir-precio`. Las operaciones offline se validan al sincronizar con el permiso vigente en ese momento.
- **Cierre:** el servidor deja de aceptar `preciosReales` distintos del precio vigente del pedido (rechazo explícito `PRECIO_CIERRE_SOLO_LECTURA`). La UI deja el campo de solo lectura con el enlace «corregir en el pedido» (ADR-CIERRE-004).
- **Preservar:** especiales de negocio/cliente (no son «manual»); precios ya persistidos por cierres anteriores.
- **UI:** cierre en solo lectura, mensaje de rechazo y estado de operación offline rechazada → **maquetas escritorio y móvil aprobadas antes de implementar**.
- **Pendiente antes de implementar:** D6 (identidades, privado).

### Fase 4 · Responsabilidad económica (#865, #614, #796)
- **Desactivar el cron:** la ruta deja de crear deudas (respuesta que indica que está desactivada). Antes, el PO confirma si algún programador externo la ejecuta. Las deudas ya creadas no se tocan.
- **Casos de responsabilidad:** un fiado no cobrado sin crédito autorizado abre `ResponsibilityCase` `FIADO_NO_COBRADO`, con `pedidoId` y sin responsable preasignado. La resolución con cargo exige autorizante y resolutor (ADR-RESPONSABILIDAD-001 §13), elige el responsable real y crea **una** `DeudaTrabajador` con `pedidoId`. Idempotencia por pedido.
- **No duplicar:** la pantalla «Convertir» de Fiados y la atribución por pedido siguen en #865. Esta fase aporta el contrato de servidor y las pruebas de no duplicación.
- **Conciliación (XMOD):** cartera, pedido, factura, ficha del trabajador, nómina, caja y cierre. Un saldo de pedido y su deuda de trabajador no pueden cobrarse dos veces.
- **Nómina:** ninguna deducción sin autorización legal; fuera de alcance.
- **UI:** si se añade pantalla de casos → maqueta aprobada antes; si solo cambia backend, no aplica.
- **Pendiente:** §8 P1.

### Fase 5 · Pruebas transversales (#1058, #1059)
- Paridad preview/commit/legado/venta libre con la matriz nueva en los límites 3/4 y 9/10, ambos canales.
- Offline: reconexión con cambio de tarifa y con permiso revocado; reintentos idempotentes.
- Comisión: mismas unidades, precios comerciales distintos → misma comisión, en cierre completo y parcial y en nómina.
- QA en navegador con datos sintéticos y roles reales (`.qa/pr-<N>.md`).

## 6. Orden, ramas y compuertas

`F1 → F2 → F3 → F4 → F5`. F3 y F4 pueden ir en paralelo tras F1 si el PO lo aprueba. Una rama y un PR por fase. El merge a `main` puede desplegar producción: QA en navegador antes de cada merge y aprobación de merge del PO por PR.

| Compuerta | F1 | F2 | F3 | F4 | F5 |
|---|---|---|---|---|---|
| Aprobación de este plan | ✔ requerida | ✔ | ✔ | ✔ | ✔ |
| Maquetas aprobadas | — | ✔ | ✔ | si hay UI | — |
| Migración con plan de compatibilidad | — | ✔ | ✔ | — | — |
| Verificación en producción de solo lectura (con autorización) | — | ✔ | ✔ | — | — |
| QA en navegador | ✔ | ✔ | ✔ | ✔ | ✔ |
| Aprobación de merge | ✔ | ✔ | ✔ | ✔ | ✔ |

## 7. Consumidores y riesgos transversales (XMOD)

- **Precio:** formulario, preview, commit, venta libre (incluida offline), cierre, diferencial, recurrentes, recálculo de canal, API de impacto, alertas, dashboard, reportes de ventas, caché de precios.
- **Dinero:** `totalVentas`, caja, factura, cartera, fiados, `DeudaTrabajador`, nómina. Una métrica nueva de «valor entregado» no debe competir con la fuente canónica `Pedido.total`.
- **Riesgos principales:** copia divergente del algoritmo (F1); índice único con `null` (F2); permiso leído de sesión en lugar de base (F3); cron externo no detectado (F4); deuda duplicada por reintento (F4).

## 8. Pendientes del PO

- **P1 (F4):** criterio de apertura de casos `FIADO_NO_COBRADO`. Propuesta: solo para saldos de entregas sin crédito autorizado; los clientes con crédito autorizado no abren caso.
- **P2:** contraste de D5 con el Contexto Maestro y carga de la matriz en producción (autorización expresa).
- **P3:** D6, identidades con permiso (privado).
- **P4:** confirmar si algún programador externo ejecuta `generar-deudas-trabajador`.
- **P5:** aprobar este plan y, por fase, las maquetas.

## 9. Criterios de éxito

Límites 3/4 y 9/10 en ambos canales; especiales preservados; permiso verificado en servidor, incluida la API directa y la revocación; cierre sin cambio de precios; sin deuda duplicada ni cobro automático; misma comisión para las mismas unidades; saldo y efectivo conciliados; históricos intactos; otros productos sin cambios; migraciones reversibles por desactivación de filas.

## 10. Cobertura no verificada

Alertas de precio mínimo, API de impacto, UI de administración de precios, nómina, inventario y finanzas se enumeran como consumidores pero no se auditaron en detalle. Los resultados de F1–F3 son lectura estática, no defectos reproducidos.
