> Actualización de permisos: el PO eligió Contador solo consulta; [fase y evidencia #1176](1010-contador-solo-consulta.md). Las observaciones de permisos pendientes de este informe del 06/12 se conservan como evidencia histórica. La conciliación bruto/neto sigue pendiente según #569/#1010.

# #1010 F4 · validación transversal del motor vigente y el historial

**Estado: corrección #1174 IMPLEMENTADA / VALIDADA EN LOCAL. F4 sigue PARCIAL: permisos de Contador, revisión y certificación de integración pendientes. No certifica el cierre de #1010.**

Fecha: 06/12/2026 UTC. Main inspeccionado y probado: `9ffd67671d9b649e6f96f50e9d3050ff8227b324`, sin nuevos commits al iniciar. Autor: Codex/OpenAI en esta sesión; variante exacta no expuesta. No se ejecutó una auditoría de otra familia ni se hereda la excepción concedida específicamente a F3/#1172.

Inicio autorizado por el PO «Procede», después de informar que F4 quedaba pendiente; [registro de alcance](https://github.com/casasleonj/bambu/issues/1010#issuecomment-7448100926). Investigación directa conforme excepción específica de #1010, [7150841607](https://github.com/casasleonj/bambu/issues/1010#issuecomment-7150841607). La fase original define «validación transversal y QA autenticado con fixtures sintéticos», [7150806144](https://github.com/casasleonj/bambu/issues/1010#issuecomment-7150806144).

## Alcance y límites recuperados

Validar el recorrido **trabajo → pago diario en Cierre → historial → liquidación AUTO → pago/anulación → consulta posterior**. Comisión calculada, desembolso y liquidación siguen siendo cantidades distintas. Se prueban efectivo/digital, fechas de trabajo/pago/captura, correcciones, parciales, evidencias, reintentos, permisos, filtros y consulta sin escrituras. La investigación inicial no modificó el producto. Posteriormente el PO aprobó la corrección visual mínima de #1174, descrita abajo. No se modifica fórmula, política de roles, datos reales, configuración operativa o histórico financiero.

F3 está integrada por #1172; sus CI anteriores se conservan como evidencia del mismo SHA y sus propios escenarios, no se atribuyen a una nueva corrida F4. El histórico aprobado de tarifas conserva autoridad de producto, pero no certifica activación: decisión [7162861077](https://github.com/casasleonj/bambu/issues/1010#issuecomment-7162861077). #1130 continúa OPEN/DRAFT, HEAD `b599a24a0c64b137452c077e3d09ed7520378ca5`, incremento diagnóstico no liquidable; adaptación efectiva, corte y legado permanecen pendientes. No se activa por validar ni se declara cumplida esa parte de F2B.

## Preparación segura

- Worktree/branch independiente desde main: `test/1010-f4-validacion`.
- Base PostgreSQL **exclusiva local `bambu1010f4`**, contenedor local existente, roles/esquema y 27 migraciones de la lista canónica `scripts/migraciones-sql-crudas.txt`. No se usó otra base ni se cambiaron permisos productivos.
- Aplicación local en puerto3004, build de producción del runtime `1fded81e`, código idéntico al main9ffd; no se afirma recompilación nueva del producto. Prisma6.19.3, Playwright1.61.1, Chromium del entorno y PWA habilitada en las nuevas pruebas. Solo fixtures ficticios.
- Integración y E2E se ejecutan secuencialmente contra esa base, evitando resets concurrentes. Variables/cookies/secretos y trazas con autenticación no se publican.

## Productores, transformaciones y consumidores

| Contrato / consumidor | Fuente y relación esperada | Evidencia F4 / estado |
|---|---|---|
| Entregas/producción → comisión diaria | Fuentes válidas y cantidades efectivamente entregadas/producidas; no intercambiar stock y producción | Integración parciales#669, sellador#645, producción atrasada#645, comisiones#305; PASÓ |
| Pago diario | `POST /api/nomina/dia/pagar`, ID único, evidencia inmutable y replay de la misma clave sin nuevo desembolso | Pago#499, evidenciaF2A, fechas#673/#834 y nuevo ciclo UI; PASÓ en escritorio |
| Cierre | `comisionesDelCierre`/`leerPagosComisionCaja` → `cierre-resumen.ts`/API Cierre; solo efectivo por fecha efectiva reduce efectivo | Integración y ciclo: base1.000.000−20.000 efectivo=980.000; segundo pago35.000 Nequi no reduce otra vez; PASÓ escritorio |
| Historial lista/detalle | `GET /api/nomina/comisiones`, pago por ID; trabajo una vez por jornada/concepto, evidencia original ≠ cálculo actual | F1/F3 integración, F3E2E, QA exploratorio6/6; PASÓ |
| AUTO | `/api/nomina` descuenta pagos diarios de la comisión una vez; controla cobertura | 55.000−20.000=35.000; nuevo pago diario409 mientras la liquidación cubre jornada; integración y UI escritorio PASÓ |
| Pago/anulación de liquidación | `/api/nomina/[id]`; pago fuera de caja no crea gasto, anular conserva el desembolso diario y su evidencia | Integración#641 y nuevo ciclo UI escritorio PASÓ |
| Consulta posterior/offline | Consultar, expandir, enlaces, desconexión y reintento no alteran pagos/evidencia/nómina/gastos/cierre | Comparación exacta de filas, cero total anterior durante error y recuperación; PASÓ escritorio; recorrido móvil bloqueado antes |
| Liquidaciones móvil | Identidad, período, importe y acciones legibles para completar el recorrido sin elegir un trabajador equivocado | **FALLÓ inicialmente**; #1174 corregido tras aprobar maquetas. Revalidación local: PASÓ, siete anchuras y ciclo completo móvil/escritorio |
| Permisos lectura | ADMIN/CONTADOR leen; ASISTENTE/otros roles no acceden al historial | Integración y login real en QA: PASÓ |
| Permisos de operar liquidaciones | Pantalla y API deben concordar con decisión de producto verificable | Diferencia confirmada: Contador ve crear/consultar, no Pagar/Anular; API permite ambas. **PENDIENTE decisión**, no se cambia política por inferencia |

Dashboard/ventas, inventario global y saldos de clientes no son el mismo indicador que desembolsos de comisión. No se fuerzan igualdades ni se afirma cobertura completa de cada módulo financiero: se cubren los consumidores y relaciones anteriores del motor vigente. La activación histórica de F2B no se certifica.

## Pruebas iniciales realmente ejecutadas (antes de la corrección)

1. **Integración PostgreSQL: 123/123, 13 archivos, exit0, 72,57s.** F3/F1, evidencia, correcciones#834, medios#641, parciales#669, comisión/salario#305, sellador#645, producción atrasada#645, fechas#673, pago diario, sin embarque y detalle de cierre#646. Datos y handlers reales sintéticos.
2. **Playwright combinado: 8 aprobadas / 1 fallida, sin retries/omitidas, exit1, 2,5min.** Nuevo ciclo F4 escritorio PASÓ; móvil FALLÓ en identificación de tarjeta. Los dos F3 historial y los cinco existentes de Nómina PASARON. No se cambia el viewport, fuerza un clic oculto o sustituye la prueba para obtener verde.
3. **Recorrido exploratorio autónomo del autor: lectores6/6, exit0**, escritorio/móvil, ADMIN/CONTADOR/ASISTENTE, cargas/vacíos/error, rango parcial/excesivo, fuentes actuales vs evidencia, histórico incompleto, enlaces y permisos. Cero errores JS y cero mutaciones financieras durante consulta; filas financieras idénticas antes/después. Es QA de agente, no prueba con personas reales ni auditoría independiente.
4. **Diagnóstico UI adicional:** login real, escritorio1280 y móvil390/360/320. Nombre0px en las tres anchuras móviles; tarjeta286/256/216px respectivamente. Contenido387px en viewport360/320, desborde confirmado. Capturas sintéticas inspeccionadas.
5. **Permisos de liquidación:** Contador tiene botón Nueva Nómina, cero botones Pagar/Anular; peticiones API separadas contra la misma liquidación ficticia dieron PAGAR200/ANULAR200, conservando el pago diario, sin gasto por fuera de caja. No se atribuyen esas peticiones a clics inexistentes.
6. `npm run typecheck`: exit0. ESLint del spec F4: exit0. `git diff --check`: sin incidencias. No hay CI nuevo de F4 certificado ni merge autorizado de una corrección nueva.

El primer intento del ciclo de escritorio falló por un selector de prueba que encontraba el `<option>` oculto antes que la tarjeta; el log lo demuestra. Se corrigió únicamente el selector visible y se repitió: escritorio PASÓ. El fallo móvil posterior es diferente: nombre realmente sin área visible, confirmado por navegador y geometría. Ambos intentos se conservan; no se atribuye el primero a la aplicación.

## Hallazgos, propuesta y autorización

### #1174 · identificación de liquidaciones en móvil — confirmado, P1

[Hallazgo registrado](https://github.com/casasleonj/bambu/issues/1174). Relacionado con #816, pero distinto de uniformidad estética: impide identificar con claridad al destinatario de una liquidación. No se demostró pérdida monetaria. La prueba nueva reproduce la falla con trabajo/pagos válidos.

Tres iteraciones acotadas R1/R2 sobre la corrección propuesta:

1. **R1:** pago y AUTO correctos; problema visual real. **R2:** descartar cambiar cálculos o esquivar la tarjeta. El nombre se contrae a0 por flex, estado/importe que no ceden y márgenes anidados. Solo aumentar ancho no garantiza legibilidad con nombres/importes largos.
2. **R1:** recuperar tarjetas y utilidades ya usadas en el historial/Cierre. **R2:** propuesta local: quitar márgenes móviles duplicados, agrupar nombre/estado/fecha, separar importe/acciones en poco espacio, filtros que se acomodan y un solo símbolo monetario. Conservar handlers, campos, estados, precisión almacenada y permisos; escritorio conserva distribución compacta. No rediseño general.
3. **R1:** intentar romper el prototipo en320/360/390, anchuras intermedias y nombres/importes largos. **R2:** el primer prototipo desbordó el nombre a640; se corrigió solo el prototipo para ese intervalo. Prototipo final: siete anchuras320/360/390/640/768/1024/1280, nombre largo sin desborde y cero errores JS; solo la maqueta. Las verificaciones del prototipo no son prueba de la aplicación ni sustituyen repetir el ciclo F4 después de una implementación aprobada.

Fuente externa: documentación Tailwind de flex-shrink/flex-basis/min-width vía Context7 `/tailwindlabs/tailwindcss.com`. Se solicitó4.2.4 (instalada), pero el proveedor entregó documentación actual sin índice de esa versión; no se certifica coincidencia exacta de versión. La causa y los tamaños se sustentan en el DOM/Chromium real. No se introduce una librería ni sistema visual nuevo.

Maqueta independiente sin backend, [original HTML versionado](maquetas/1010-f4-liquidaciones.html), con datos ficticios: escritorio/móvil, confirmación, carga/error y nombre/importe largos. No conecta a APIs ni modifica dinero. **DECISIÓN: el PO respondió «Apruebo» a esas maquetas el 06/12/2026**, [constancia de alcance](https://github.com/casasleonj/bambu/issues/1174#issuecomment-7460841209). Esta aprobación permite la corrección visual; no resuelve la consulta separada de Contador ni concede merge o modificación financiera.

### Implementación autorizada y refutación posterior

Único archivo de producto modificado: `src/app/(app)/nomina/nomina-client/index.tsx`. Se reutilizan las tarjetas y controles existentes: se recupera ancho móvil eliminando espaciado anidado, los filtros caben en dos columnas, nombre/estado/período se acomodan y el importe/acciones ocupan otra fila cuando falta espacio. El nombre abre el detalle con un botón semántico accesible por teclado, conservando el clic de la tarjeta y evitando dispararlo también al pagar/anular. Se quita el prefijo literal `$` duplicado, conservando el formateador actual y sus reglas. No hay cambios en API, lectores, fórmulas, migraciones o escritores financieros.

La revisión visual de la aplicación detectó la etiqueta «Trabajador» pegada a un nombre largo en la confirmación: se añadió separación y ajuste de texto en pago/anulación. También se protegió el encabezado del detalle frente a una palabra larga. Estas correcciones pertenecen a las pantallas aprobadas, sin cambiar confirmaciones ni acciones.

Dos errores del guion exploratorio se distinguieron de fallos del producto: un importe sintético de1.234.567.890 excedía `Decimal(10,2)` y PostgreSQL lo rechazó; se probó un importe válido de99.979.999 (99.999.999−20.000), sin ampliar el esquema. El guion esperaba una carga de sesión, pero el servidor ya proporciona la sesión a `SessionProvider`; se corrigió para comprobar una respuesta de pago pendiente y sus botones bloqueados. No se cambió la autenticación para satisfacer esa expectativa. El caso final de nombre largo respeta el máximo de100 caracteres del validador.

La prueba F4 conserva la selección por nombre visible que fallaba, añade ausencia de desborde y símbolo monetario único, y usa un repartidor con capacidad de moto válida. No fuerza clics ocultos, omite escenarios ni cambia importes para obtener verde.

### Revalidación posterior a la corrección

| Requisito | Cambio o preservación | Prueba y resultado |
|---|---|---|
| Identificar y abrir una liquidación | Tarjeta adaptable, nombre completo y botón semántico | Ciclo F4 PC/móvil; QA real en320/360/390/640/768/1024/1280, sin desborde. Nombre de menos de100 caracteres con palabra larga y total99.979.999; PASÓ |
| No pagar dos veces ni borrar pagos diarios | Escritores y cálculos sin cambios | 55.000−20.000=35.000; replay, cobertura409, pagar fuera de caja, anular, pagar resto digital, consulta/offline; F4 PASÓ en ambos dispositivos |
| Preservar historial, filtros, evidencia y roles de lectura | Historial y API sin cambios | Dos E2E F3 y QA exploratorio6/6, ADMIN/CONTADOR/ASISTENTE; PASÓ |
| Confirmación, teclado y recuperación | Separación de etiqueta/nombre, símbolo único y controles existentes | Enter/Espacio/Escape; cancelar; pago pendiente deshabilita repetir; respuesta500 sintética conserva PENDIENTE; recarga. Filas financieras idénticas; PASÓ |
| Finanzas/medios sin regresión | Sin cambio de reglas ni esquema | Integración PostgreSQL posterior22/22 en3 archivos; historialF3, medio#641 y comisión sin embarque. Se conserva separadamente el baseline inicial123/123; no se suman como casos nuevos |

- **Build normal Next16.2.4/Turbopack: exit0**, TypeScript incluido. Último log: `build-ui-adversarial.log`; aplicación reiniciada con ese artefacto. Durante prerender apareció un log del catálogo de habituales sin `DATABASE_URL` en el proceso de build; terminó correctamente. No se certifica ese catálogo con esta prueba. El servidor y todas las pruebas financieras usaron la base local explícita y aislada.
- **Unitarias16/16 en2 archivos**, historial UI y cálculo de lectura. No se atribuye ejecución a un tercer archivo inexistente incluido inicialmente en el comando.
- **Playwright9/9**, sin retries/omitidas, sobre el candidato con corrección de confirmación (`ciclo-y-regresion-ui-final.log`). Tras el último ajuste del encabezado, se repitieron los **cuatro afectados F4/F3,4/4**, sin retries/omitidas,49,3s (`ciclo-y-historial-definitivo.log`). Los cinco de Nómina no se presentan como una segunda ejecución contra ese último artefacto.
- **QA exploratorio del autor:** siete anchuras y cinco flujos de Liquidaciones, más medición del detalle; lectores6/6. Cero errores JS. Consultar y cancelar no escriben; el único intento de pago del guion visual recibe un500 simulado, con comparación exacta de pagos/evidencia/nóminas/gastos/cierres sin cambios. El ciclo E2E sí realiza pagos ficticios reales, separados de esa comprobación de solo lectura.
- Typecheck y lint focalizado: exit0; `git diff --check`: limpio. No se declara CI final ni auditoría independiente aprobados. Producción y datos reales intactos.

Se inspeccionaron las capturas reales de escritorio, móvil, detalle y confirmación. Para medir un modal después de cambiar de viewport se espera que termine la transición del shell; su documento quedó390/390px y el detalle sin desborde. Las capturas de overlay usan el viewport, evitando atribuir distorsiones de `fullPage` a una pantalla real. Convergencia acotada: la última refutación corrigió nombres/palabras largas y separación en confirmación; no apareció motivo verificable para tocar dinero, roles o componentes globales.

### Roles de Contador — contradicción técnica confirmada, política pendiente

`nomina-client/index.tsx`69 declara `canManage` ADMIN/ASISTENTE; el wrapper actual617 solo admite ADMIN/CONTADOR; `api/nomina/[id]/route.ts`27 admite ADMIN/CONTADOR. No se deriva la regla comercial correcta de una de estas implementaciones. La búsqueda accesible no recuperó una decisión que resuelva la diferencia; se consultó al PO. Se mantiene la política actual hasta respuesta y plan acotado. Esto no revoca permisos de lectura del historial comprobados.

## Criterio para continuar y cierre

1. Maqueta mínima de #1174 aprobada e implementada. Confirmar aparte el alcance de permisos de Contador; sigue pendiente y no se infiere de la aprobación visual.
2. Corrección local validada con el ciclo y QA descritos, conservando la prueba que fallaba. Abrir PR acotado que cierre solo #1174 y refiera #1010.
3. Certificar CI/revisión/QA y merge según autorizaciones propias de la fase, sin heredar excepciones/turnos de #1172.
4. No cerrar globalmente #1010 mientras la adaptación histórica/corte/legado de F2B u otros requisitos sigan pendientes. F4 no se declara favorable con un consumidor operativo de alto impacto sin resolver.

Artefactos operativos locales: `regresion-integracion.log`, `ciclo-y-regresion-e2e.log`, `qa-resultado.json`, `qa-liquidaciones.json`, capturas y maquetas en `/workspace/scratch/1010-f4`. No son un backlog paralelo ni sustituyen fuentes originales; los resultados esenciales y enlaces de autoridad quedan en este informe y GitHub Issues.
