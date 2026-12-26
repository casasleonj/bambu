# #1332 · Fase B: conciliación unificada y revisión de faltantes

## Versión y alcance

- Base integrada dev: `06d7b3a4d11093177ca242e593caa50c297d552f`; árbol `050b67ce7002d7bab544dc0705d09b0c122729a2`.
- Candidato de **código** certificado localmente: `fbc3a08aefa9f30ed907cb2b85080f2ab3d282ed`; árbol `578b9adcd16ea519b2bc09310798568ca9a97132`. Este documento es un commit posterior, sin modificación de producto.
- Cuatro pasos: Pedidos → Ventas Libres → Gastos → Conciliación; una sola conciliación física y monetaria. Se conservan las decisiones, retornos, permisos, cobros mixtos y comisión previos.
- Los gastos vinculados ya registrados se suman una vez, separados de nuevos; los digitales no restan efectivo; los sin medio conservan el tratamiento provisional #755. POST y DELETE se ordenan con CIERRE → EMBARQUE_CARGA. DELETE histórico sigue siendo permitido: no reescribe un cierre ni permite intercalarse durante su cálculo.
- Base existente separada de cobros: no es venta; no implementa custodia/arrastre de base #1345. Faltante sin justificar desde $1 genera caso pendiente, nunca deuda o descuento automático. Sobrante, medios y otros límites conservan sus reglas; el listado alerta sólo casos pendientes auténticos.
- El identificador de revisión se recalcula con los hechos relevantes en la transacción. Preview obsoleto no autoriza guardar. Cada 409 de cierre sin deduplicación explícita conserva cuerpo, autor y motivo; otro actor no puede reenviarlo ni restaurarlo. El borrador se conserva hasta resultado duradero; sólo PREVIEW_CIERRE_OBSOLETO con evidencia comparable de pedidos permite recuperar las anotaciones; los demás conflictos requieren revisión manual. El conteo en efectivo no anotado no equivale a cero cuando se espera dinero.
- Exclusiones: #1345 (custodia), #1347 (listado general), #1331 (realtime integral), #1346 (fiado prematuro), #1348 (BONO en cierre), #1332 fase C (precio/extra inline). No cambia la política de anonimato, captura de entrega, inventario general, crédito o conciliación de día. No prod/main/Vercel.

## Pruebas y auditoría

Entornos exclusivamente sintéticos, PostgreSQL aislado y navegador oficial Agent Browser 0.45.1. Las cifras de las distintas rondas se solapan; **no deben sumarse** como si fueran pruebas diferentes.

| Ronda | Evidencia |
|---|---|
| RED inicial | Faltantes $1/$100/$4.999, orden de pasos, gasto previo omitido; luego pruebas de dinero/flujo verdes. |
| R1 `b2c13a5a` | 561/561 unitarias (57 archivos), 134/134 integraciones PostgreSQL (20 suites). Carrera real POST gasto→cierre: 201 incorrecto RED, luego 400 sin insertar bajo candado. 10 dry-runs complejos de venta libre/parcial conservan las secuencias y permiten cierre con revisión estable. Cambio de gasto o confirmación digital con mismo total devuelve 409 sin mutar cierre/casos. |
| R2 `717509db` | 594/594 unitarias (59 archivos), 345/345 del alcance modificado tras ajustes, 24/24 PG final de tres suites incl. permiso HTTP por autor, proyección de pagos oficina vs repartidor y revisión exacta en parcial de dos misiones. Carrera real DELETE durante cierre RED→GREEN; DELETE anterior invalida la revisión; la corrección posterior conserva el permiso histórico. |
| R3 `afdcb14d` | Nueve RED reproducidos para conflictos de cierre tratados falsamente como dedup; GREEN 49/49 focal (41 sync, 6 offline, 2 recuperación). Preserva 409 de cobertura y desconocido, exacto 200 dedup y explícito dedup 409, 403 de cambio actor sin gastar intento. |
| Código final `fbc3a08a` | Sólo dos microdeltas post-R3: tipo sesión nulo→undefined y navegación Next Link. TSC exacto exit 0; ESLint exit 0 (3 advertencias existentes fuera de alcance); build V1 y V2 exactos exit 0 con Node 22.23.0. Claude Pro Opus High R1/R2/R3 auditó código; R3 APTO condicionado sin P0/P1 demostrados; delta final de dos líneas comprobado independientemente. Las hipótesis se contrastaron con fuente y pruebas; la auditoría no sustituye QA. |

La revisión 409 del cierre real revierte datos de negocio, sin duplicar pagos, entregas, gastos o casos. Como en el contrato histórico de secuencias, un rollback de una operación real puede dejar huecos de numeración; el **dry-run no consume folios** (10 repeticiones verificadas). No se reutilizan números.

### Integridad del artefacto

Compilación en entorno aislado, Node22.23.0 binario SHA256 `b587d8a062552ab52ecae2a7b0bcd079351d1dc61cf2555fd5994f558274ae58`; dummy env sin credenciales ni despliegues. Se verificaron ambos archivos, manifests de los archivos extraídos y carga nativa GNU Prisma/Sharp en Epic (GLIBC 2.43), seguido de arranque local y pruebas contra DB real sintética.

- V1 (flags apagados) tar: `53d8e0ea6a44b405dd39fd8a309d21b495ce9bd128c5839c0a8262a849fb98cf`; manifest `17ac41f43c16b90cac025aaf9b9cb106e8c4f54e5c4aaecedb0bba9436feaa53`.
- V2 (PEDIDOS_V2/CIERRE_V2 activos) tar: `3925113e4b791ab0baa31ceb30cc4433e0d918591b9e440b287502f001efd349`; manifest `522966e5a323c4625abb48e3100a5e6d605bbec1999c41568056bbb7c21c9a52`.

## Agent Browser real + PostgreSQL: ocho cierres

Todos en la base local **nueva**, con datos ficticios (schema, 48 migraciones SQL y seed). Flujos de cierre ejecutados por interfaz real, no API simulada. API real autorizada para preparar fixtures, mutaciones concurrentes y comprobar resultados; base/cuentas/recepciones ficticias. Cuatro combinaciones rol/flag verificadas.

| Embarque QA | Rol / pantalla | Resultado observado y contrastado SQL |
|---:|---|---|
| 1 | V1 ADMIN PC | 3 pedidos, 30 pacas entregadas, $69.000 registros: $59.000 efectivo confirmado + $5.000 Nequi reportado + $5.000 transferencia reportada; gastos $5.000 previos + $2.000 nuevos, base $20.000, efectivo $72.000 exacto; 5 pagos, 0 casos, 0 deudas. |
| 2 | V1 ADMIN PC, conflicto directo | Tras preview/modal otro ASISTENTE registra exactamente el gasto $2.000 ya anotado («Gasolina, QA nuevo»); el servidor rechaza con 409, el embarque sigue EN_RUTA, el borrador sobrevive en IndexedDB. Al recuperar, se ve bloque **Gastos ya registrados (no los vuelvas a agregar)** con $5.000 + $2.000, y aparte la fila editable de $2.000, total $9.000. Se quita sólo la fila nueva con el botón ×, total corregido $7.000, nueva verificación y efectivo $72.000. Cierre real, 5 pagos sin duplicar; borrador obsoleto retirado sólo después de éxito. |
| 3 | V2 ASISTENTE móvil 390px, offline real | Agent Browser nativo `set offline on/off` (sin mock ni cambio de navigator). Se conservan offlineId, revisión y borrador exactos de $72.000 en requestQueue. Otro ADMIN ingresa gasto $1.000; al reconectar, 409 real mueve a failedItems conservando los mismos IDs; EN_RUTA. Sesión distinta ADMIN en el mismo perfil no ve borrador ni lo reenvía; al regresar ASISTENTE lo recupera. $59.000−$8.000+$20.000=$71.000 efectivo, cierre real y failedItem retirado. 5 pagos, 0 casos y 0 deudas. Sin desborde global (390/390). |
| 4 | V2 ASISTENTE móvil | $43.000 esperados, $42.999 entregados → caso exacto $1 ABIERTA, sin deuda. |
| 5 | V2 ASISTENTE móvil | $43.000 esperados, $42.900 entregados → caso $100. Detalle → enlace Casos por revisar abre exclusivamente #5. Marcar revisado SIN_CARGO con nota; caso RESUELTA_SIN_CARGO, no deuda; desaparece alerta en listado, cierre sigue CERRADO. Ver todos muestra #4 y #6. |
| 6 | V2 ASISTENTE móvil | $43.000 esperados, $23.000 entregados → caso $20.000 ABIERTA, sin cargo/deuda automático. |
| 7 | V2 ADMIN PC | 2 pedidos ya entregados en ruta, 20 pacas y $46.000 capturados: $36.000 efectivo; Nequi $5.000 CONFIRMADO por usuario sintético autorizado, transferencia $5.000 REPORTADO. La interfaz muestra «Confirmado» y «Por verificar» por método. No se presupone nueva entrega, cuatro pagos originales exactos; efectivo $56.000 incluyendo base, 0 casos. |
| 8 | V1 ASISTENTE móvil | 10 pacas, un pedido $23.000 en efectivo, base $20.000, efectivo entregado $43.000; cierre completo, 0 casos, sin desborde global (390/390). |

SQL final de los ocho: CERRADO, todos los saldos de los pedidos en cero; cantidades entregadas y conteo de pagos/gastos exactos; ningún caso creado en cierres cuadrados ni DeudaTrabajador en ninguno, casos $1/$100/$20.000 correctos y $100 resuelto sin cargo. Los casos subpeso, 0/4.999/5.000 y el umbral histórico de sobrante se cubren en las pruebas PG, no se simularon como un resultado visual no recorrido.

### Evidencia conservada

Archivos de laboratorio, sólo sintéticos, conservados fuera del código: no se agregan binarios ni volcado de datos al repositorio.

- `b-r3b-browser-sql-final.json` — ocho cierres contrastados.
- `qa1332b-v1-clean-1c1f70-admin-*.png`; cierre #1.
- `qa1332b-v1-duplicate-7803c2-admin-{conflict,duplicate-visible,duplicate-removed,duplicate-recounted,recovered-and-closed}.png` — 409 directo y gasto duplicable explícitamente revisado.
- `qa1332b-v2-offline-e32241-asis-{queue-before,failed}.json` y `{conflict,recovered,other-actor-no-draft,author-list-restored,recovered-gastos,recounted,recovered-and-closed}.png` — cola real/reanudación/aislamiento.
- `qa1332b-v2-offline-e32241-asis-{faltante-1,faltante-100,faltante-20000,listado-faltante-1,listado-faltante-100,listado-faltante-20000}.png`; `qa1332b-v2-boundary-100-{filtered,resolved}.png` y `qa1332b-v2-boundaries-{filter-all,resolved-list}.png` — casos y filtros.
- `qa1332b-v2-admin-cross-full.png` — físico y dinero en una sola pantalla, estados digitales distintos.
- `qa1332b-v1-asistente-cross-full.png` — rol y viewport móvil.
- Logs locales: `b-pg-red-gastos.log`, `b-pg-green-gastos.log`, `b-pg-red-preview.log`, `b-pg-green-preview.log`, `b-pg-red-race2.log`, `b-pg-green-race.log`, `b-red-cola.log`, `b-red-delete.log`, `b-green-delete.log`, `b-pg-r2-final.log`, `b-r3-red.log`, `b-r3-green.log`; auditorías Claude bajo `b-claude-*`. Builds/TSC/lint exactos bajo logs R3b del laboratorio.

## Límites y decisión

- Se observaron dos detalles visuales no bloqueantes: el pie fijo puede cubrir temporalmente un control de pago hasta desplazar la pantalla (accesibilidad real comprobada con scroll); la barra de pasos tiene scroll horizontal local en móvil, sin desbordar el documento. El flujo de los cuatro pasos fue operable.
- Riesgo P2 de recuperar una anotación que coincide con un gasto ya registrado: el recorrido adversarial real demostró separación visible y advertencia, remoción del borrador sin eliminar el previo, nueva revisión y cierre sin duplicación. Se mantiene revisión expresa del operador; no se infiere si dos gastos textualmente idénticos representan el mismo hecho. Los cambios de evidencia de pedidos/cobros impiden restaurar automáticamente; conflictos no comparables conservan el cuerpo, pero exigen revisión manual. No se afirma reconstrucción completa de borradores legacy sin autor/evidencia.
- Sin certificación de sincronización realtime integral #1331 (no sustituir con polling ni afirmar live). #1345 y #1348 permanecen separados.
- Entorno de navegador y servidores propios detenidos. No hubo producción, despliegue, datos reales ni publicación. Gate pendiente: CI remoto completo en dev sobre el PR y verificación posmerge, además de la autorización de publicación conforme al flujo del coordinador.

## Corrección de contrato E2E tras CI remoto (sin cambio de producto)

- CI 51915722623 sobre f73c899d: 2.301 PostgreSQL (300 suites), 7.993 unitarias + 1 TODO (820 suites), Hub y 7/8 shards E2E verdes. Falló exclusivamente shard 3 (160512165747), por la aserción obsoleta de `embarques-mission-detail.spec.ts` que exigía CTA al trabajador para un caso FALTANTE_CAJA abierto.
- ADR-RESPONSABILIDAD-001 §13 exige resolución autorizada, nunca un cargo automático; la decisión aprobada #1332 dirige el caso abierto a Casos por revisar del embarque. Se conserva el CTA a la ficha del trabajador cuando existe una deuda atribuida. No se modifica la aplicación certificada fbc3a08 ni se relaja una aserción: se comprueba el href exacto, navegación real, solo el caso de la misión (se siembra otro ajeno) y ausencia de deuda antes/después; prueba separada de deuda atribuida conserva el href al trabajador.
- GREEN local: spec completo 5/5 en Chromium real (12,5 s) sobre el build V1 certificado y una copia aislada de la base sintética del laboratorio; 31/31 unitarias (4 ficheros) y 16/16 PostgreSQL (3 suites) de casos, responsabilidad e historial. El caso sembrado prueba la navegación sin efectos económicos; las pruebas PG y los cierres anteriores prueban el comportamiento de negocio. Logs `b-ci-recheck-{e2e,unit,pg}.log`. No se alteró la evidencia de los ocho cierres originales.
- Auditoría independiente Claude Pro Opus High del delta de pruebas: APTO, sin bloqueantes; confirma cobertura reforzada, sin ocultar regresión. Observaciones no bloqueantes: el negativo está acotado al panel completo (contenedor estado-operativo), posible endurecimiento futuro del orden de aserciones, escenario mixto y control por trabajador. No se afirma nueva certificación CI hasta reejecución. Resultado local `audit-ci-recheck/answer.jsonl`.
