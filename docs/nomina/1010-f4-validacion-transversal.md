# #1010 F4 · validación transversal del motor vigente y el historial

**Estado: VALIDACIÓN PARCIAL / BLOQUEADA. No certifica el cierre de #1010.**

Fecha: 06/12/2026 UTC. Main inspeccionado y probado: `9ffd67671d9b649e6f96f50e9d3050ff8227b324`, sin nuevos commits al iniciar. Autor: Codex/OpenAI en esta sesión; variante exacta no expuesta. No se ejecutó una auditoría de otra familia ni se hereda la excepción concedida específicamente a F3/#1172.

Inicio autorizado por el PO «Procede», después de informar que F4 quedaba pendiente; [registro de alcance](https://github.com/casasleonj/bambu/issues/1010#issuecomment-7448100926). Investigación directa conforme excepción específica de #1010, [7150841607](https://github.com/casasleonj/bambu/issues/1010#issuecomment-7150841607). La fase original define «validación transversal y QA autenticado con fixtures sintéticos», [7150806144](https://github.com/casasleonj/bambu/issues/1010#issuecomment-7150806144).

## Alcance y límites recuperados

Validar el recorrido **trabajo → pago diario en Cierre → historial → liquidación AUTO → pago/anulación → consulta posterior**. Comisión calculada, desembolso y liquidación siguen siendo cantidades distintas. Se prueban efectivo/digital, fechas de trabajo/pago/captura, correcciones, parciales, evidencias, reintentos, permisos, filtros y consulta sin escrituras. No se modifica UI, fórmula, política de roles, datos reales, configuración operativa o histórico financiero durante la validación.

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
| Liquidaciones móvil | Identidad, período, importe y acciones legibles para completar el recorrido sin elegir un trabajador equivocado | **FALLÓ**, #1174; nombre con ancho cero y columnas superpuestas |
| Permisos lectura | ADMIN/CONTADOR leen; ASISTENTE/otros roles no acceden al historial | Integración y login real en QA: PASÓ |
| Permisos de operar liquidaciones | Pantalla y API deben concordar con decisión de producto verificable | Diferencia confirmada: Contador ve crear/consultar, no Pagar/Anular; API permite ambas. **PENDIENTE decisión**, no se cambia política por inferencia |

Dashboard/ventas, inventario global y saldos de clientes no son el mismo indicador que desembolsos de comisión. No se fuerzan igualdades ni se afirma cobertura completa de cada módulo financiero: se cubren los consumidores y relaciones anteriores del motor vigente. La activación histórica de F2B no se certifica.

## Pruebas realmente ejecutadas

1. **Integración PostgreSQL: 123/123, 13 archivos, exit0, 72,57s.** F3/F1, evidencia, correcciones#834, medios#641, parciales#669, comisión/salario#305, sellador#645, producción atrasada#645, fechas#673, pago diario, sin embarque y detalle de cierre#646. Datos y handlers reales sintéticos.
2. **Playwright combinado: 8 aprobadas / 1 fallida, sin retries/omitidas, exit1, 2,5min.** Nuevo ciclo F4 escritorio PASÓ; móvil FALLÓ en identificación de tarjeta. Los dos F3 historial y los cinco existentes de Nómina PASARON. No se cambia el viewport, fuerza un clic oculto o sustituye la prueba para obtener verde.
3. **Recorrido exploratorio autónomo del autor: lectores6/6, exit0**, escritorio/móvil, ADMIN/CONTADOR/ASISTENTE, cargas/vacíos/error, rango parcial/excesivo, fuentes actuales vs evidencia, histórico incompleto, enlaces y permisos. Cero errores JS y cero mutaciones financieras durante consulta; filas financieras idénticas antes/después. Es QA de agente, no prueba con personas reales ni auditoría independiente.
4. **Diagnóstico UI adicional:** login real, escritorio1280 y móvil390/360/320. Nombre0px en las tres anchuras móviles; tarjeta286/256/216px respectivamente. Contenido387px en viewport360/320, desborde confirmado. Capturas sintéticas inspeccionadas.
5. **Permisos de liquidación:** Contador tiene botón Nueva Nómina, cero botones Pagar/Anular; peticiones API separadas contra la misma liquidación ficticia dieron PAGAR200/ANULAR200, conservando el pago diario, sin gasto por fuera de caja. No se atribuyen esas peticiones a clics inexistentes.
6. `npm run typecheck`: exit0. ESLint del spec F4: exit0. `git diff --check`: sin incidencias. No hay CI nuevo de F4 certificado ni merge autorizado de una corrección nueva.

El primer intento del ciclo de escritorio falló por un selector de prueba que encontraba el `<option>` oculto antes que la tarjeta; el log lo demuestra. Se corrigió únicamente el selector visible y se repitió: escritorio PASÓ. El fallo móvil posterior es diferente: nombre realmente sin área visible, confirmado por navegador y geometría. Ambos intentos se conservan; no se atribuye el primero a la aplicación.

## Hallazgos y propuesta mínima (sin implementar)

### #1174 · identificación de liquidaciones en móvil — confirmado, P1

[Hallazgo registrado](https://github.com/casasleonj/bambu/issues/1174). Relacionado con #816, pero distinto de uniformidad estética: impide identificar con claridad al destinatario de una liquidación. No se demostró pérdida monetaria. La prueba nueva reproduce la falla con trabajo/pagos válidos.

Tres iteraciones acotadas R1/R2 sobre la corrección propuesta:

1. **R1:** pago y AUTO correctos; problema visual real. **R2:** descartar cambiar cálculos o esquivar la tarjeta. El nombre se contrae a0 por flex, estado/importe que no ceden y márgenes anidados. Solo aumentar ancho no garantiza legibilidad con nombres/importes largos.
2. **R1:** recuperar tarjetas y utilidades ya usadas en el historial/Cierre. **R2:** propuesta local: quitar márgenes móviles duplicados, agrupar nombre/estado/fecha, separar importe/acciones en poco espacio, filtros que se acomodan y un solo símbolo monetario. Conservar handlers, campos, estados, precisión almacenada y permisos; escritorio conserva distribución compacta. No rediseño general.
3. **R1:** intentar romper el prototipo en320/360/390, anchuras intermedias y nombres/importes largos. **R2:** el primer prototipo desbordó el nombre a640; se corrigió solo el prototipo para ese intervalo. Prototipo final: siete anchuras320/360/390/640/768/1024/1280, nombre largo sin desborde y cero errores JS; solo la maqueta. Las verificaciones del prototipo no son prueba de la aplicación ni sustituyen repetir el ciclo F4 después de una implementación aprobada.

Fuente externa: documentación Tailwind de flex-shrink/flex-basis/min-width vía Context7 `/tailwindlabs/tailwindcss.com`. Se solicitó4.2.4 (instalada), pero el proveedor entregó documentación actual sin índice de esa versión; no se certifica coincidencia exacta de versión. La causa y los tamaños se sustentan en el DOM/Chromium real. No se introduce una librería ni sistema visual nuevo.

Maqueta independiente sin backend, [original HTML versionado](maquetas/1010-f4-liquidaciones.html), con datos ficticios: escritorio/móvil, confirmación, carga/error y nombre/importe largos. No conecta a APIs ni modifica dinero. Aprobación pendiente conforme instrucción UI del PO en AGENTS.md; no se cambió el componente de aplicación.

### Roles de Contador — contradicción técnica confirmada, política pendiente

`nomina-client/index.tsx`69 declara `canManage` ADMIN/ASISTENTE; el wrapper actual617 solo admite ADMIN/CONTADOR; `api/nomina/[id]/route.ts`27 admite ADMIN/CONTADOR. No se deriva la regla comercial correcta de una de estas implementaciones. La búsqueda accesible no recuperó una decisión que resuelva la diferencia; se consultó al PO. Se mantiene la política actual hasta respuesta y plan acotado. Esto no revoca permisos de lectura del historial comprobados.

## Criterio para continuar y cierre

1. Aprobar maqueta mínima de #1174 antes de modificar UI; confirmar aparte el alcance de permisos de Contador.
2. Implementar únicamente lo aprobado, sin tocar fórmulas ni fuentes históricas; repetir nuevo ciclo escritorio/móvil, regresión pertinente y QA real, con la misma prueba fallida conservada.
3. Certificar CI/revisión/QA y merge según autorizaciones propias de la fase, sin heredar excepciones/turnos de #1172.
4. No cerrar globalmente #1010 mientras la adaptación histórica/corte/legado de F2B u otros requisitos sigan pendientes. F4 no se declara favorable con un consumidor operativo de alto impacto sin resolver.

Artefactos operativos locales: `regresion-integracion.log`, `ciclo-y-regresion-e2e.log`, `qa-resultado.json`, `qa-liquidaciones.json`, capturas y maquetas en `/workspace/scratch/1010-f4`. No son un backlog paralelo ni sustituyen fuentes originales; los resultados esenciales y enlaces de autoridad quedan en este informe y GitHub Issues.
