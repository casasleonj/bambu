# #474 · Elegibilidad física de repartidores — candidato local

Base de implementación: `c661bacec2e7d96eecd8cf8dddbed1aff5e72b4e` (dev).
No producción, sin migraciones, sin cambio de rol de usuario ni de cargo laboral. Un
trabajador sin cuenta de acceso puede ser asignado por la oficina si está activo,
usa moto y tiene una capacidad válida (1–5000 kg según el contrato de Trabajadores).
El cálculo de nómina permanece independiente: FIJO no se transforma en COMISION;
las tarifas y la atribución histórica no se reescriben.

- Selectores de Embarques, detalle, Rutas, planificador y gestión de oficina comparten
  el predicado de elegibilidad. El endpoint de trabajadores conserva sus filtros
  históricos y añade un filtro operativo explícito `paraReparto=true`.
- Crear, reasignar y despachar validan autoridad actual y capacidad configurada.
  Recargar mercancía exige habilitación válida; no altera la posibilidad de cerrar,
  registrar retorno ni conciliar un embarque histórico o ya en ruta. Se preserva
  replay idempotente anterior a la validación. Un trabajador inválido no recibe
  una capacidad inventada de 500 kg. El límite de peso y tolerancia preexistentes
  se mantienen. El error de capacidad indica corregir la configuración en Trabajadores.
- Carreras: alta/carga/reasignación toma la fila de Trabajador con FOR SHARE dentro
  de la transacción y después del lock de misión existente, antes del candado de
  bodega. La desactivación toma FOR UPDATE antes de contar embarques activos;
  preserva exactamente la regla vigente de rechazo si existen. La edición
  administrativa ya toma FOR UPDATE. Se ordena por id para la selección de dos
  trabajadores de una ruta. No se agregan locks globales.
- No se amplían permisos de ADMIN/ASISTENTE, no se habilita login automático. Las
  rutas habituales mantienen su autorización ADMIN. No se cambia el cálculo de
  comisiones de #1342 ni se incorporan #1362/#1358. El override de propuesta no
  compromete mercancía: se revisa al asignar y se revalida al materializar.

## Evidencia inicial (no certificación)

4 suites unitarias focales, 83/83 PASS: predicado de reparto (14), PUT embarque
(41), enviar (17), DELETE trabajador (11). Node 22.23.0, una sola tarea ligera.
Revisión de diff limpia. Se prepararon seis casos PG sintéticos de selección,
permisos, asignación, límites y concurrencia. Aún **NO EJECUTADOS**. TSC, lint,
build, PostgreSQL, pruebas visuales Agent Browser PC/móvil y revisión Claude Pro
pendientes del turno de QA y rebase sobre el dev integrado de los otros frentes.
No publicación ni fusión.

## Certificación local R2/R3 — 2026-12-26 (QA sintético)

- Producto exacto auditado y compilado R2:
  `6ecc4f77c7e1eb9bf3fab5b467a37ac681538f6f`,
  árbol `695237f071ef4358ff8ae56de8fceb2bfdf499a2`.
- R3 local: `47010f0cb27ebef154e53558b7d93c1593ff0eef`,
  árbol `c07af5087dcccb77ba97b1b4bbcff10e10c0f565`.
  R2→R3 cambia únicamente `src/app/api/rutas/__tests__/route.test.ts`
  (aserción estructural de updatedAt, IDs previos y guardia antes del update).
  No cambia ejecución de producto; los builds R2 aplican a R3.
- TSC completo y ESLint delta R2 exit0, lint completo R1 exit0 (3 warnings
  previos). Build V1 y V2 Node22.23.0 exit0, SHA256 standalone V1
  `6313135c344b239d68e8c8d5c0b7be179712b9c3400d311ba1a5a3968df147c5`
  y V2 `aa099ae91481a5931d3d85877818b5799eb29a1ad6b9a28489aff7c7580bd8ff`.
- Unitarias focales R2: 84/84. Suite completa R2: 822/824 suites, 8052 PASS,
  1 TODO y 3 fallos (regex antigua de Rutas; 2 seed-guard por herencia de
  variables DATABASE_URL/DIRECT_URL locales). R3 refuerza la aserción
  estructural, sin quitar cobertura; se repitieron ambas suites con entorno
  limpio, 34/34 tres veces. No se declara suite completa verde en una sola
  ejecución; CI exacto posterior debe certificarla.
- PostgreSQL 17.12, esquema nuevo y 48 migraciones raw: 6/6 casos nuevos,
  127/127 regresiones (9 suites), 133/133 total. Se utilizaron los tests
  originales con única adaptación de ejecución de los dos scripts de
  preparación de DB en cloud: por el rechazo de socket IPC de `npx tsx`,
  el runner de laboratorio invocó la alternativa oficial `node --import tsx`
  solo para prisma/clean.ts y prisma/seed-test.ts; mismos scripts, parámetros,
  datos y aserciones. No se presenta como CI canónico. Regresiones incluyeron
  creación/asignación, recarga, temporal en oficina/venta/pago fiado,
  generación de plan, envío concurrente, #671 y #1340.
- Claude Pro independiente código R1/R2: APTO, sin bloqueantes P0/P1
  demostrados. Prueba de UI de selección histórica realizada a continuación.

### Agent Browser 0.45.1 real (escritorio y móvil)

Laboratorio PostgreSQL 17.10 nuevo, 48 migraciones raw, localhost, Redis
exclusivo, datos sintéticos. Builds standalone verificados con hashes
anteriores; Node22.23.0, x64, módulos127, N-API10, OpenSSL3.5.7; glibc de
cloud2.41 y destino2.43, arranque y recorridos reales exitosos.

| Recorrido | Resultado verificado |
| --- | --- |
| ADMIN V1 PC 1280×900 — Trabajadores | Empacador pasa de sin moto a moto 350 kg; SQL mantiene EMPACADOR, FIJO, sin cuenta de usuario. |
| ADMIN V1 — Nuevo Embarque | Sellador, Entubador y Empacador aparecen; Sin Moto, Inactivo e Histórico no son opciones. Creación real del #2 con Empacador y pedido de 3 pacas (30 kg), una carga y un movimiento. |
| ADMIN V1 — Editar/Reasignar | Vehículo de 1 kg ante 30 kg muestra error del servidor «Peso excede capacidad del repartidor (30kg > 1kg)»; sigue Empacador. Reasignación a Sellador válida: mismo ID de línea, 3 unidades, una carga y un movimiento, observación guardada. Sin conductor seleccionado no muestra capacidad inventada y Guardar deshabilitado. |
| ADMIN V1 — Histórico | Inactivo actual aparece como opción deshabilitada «No disponible para nueva asignación». Nota guardada, mismo conductor inactivo, misma línea 5 unidades, una carga y un movimiento. |
| ASISTENTE V2 móvil 390×844 — Crear y editar | Nuevo #3 con Entubador (4 pacas/40 kg, 1 pedido). Selector operativo correcto. Reasignado a Empacador, mismo ID de línea, 4 unidades, una carga y un movimiento, sin cambio de cargo/tipo de pago. |
| ASISTENTE V2 — Planificador | Propuesta generada para 2 pedidos pendientes (11 unidades). Selector excluye inactivo/sin moto, cambio de grupo a Empacador guardado en PlanGrupo; no se confirmó ni materializó la propuesta. Materialización protegida por guardia del use case y tests PG. |
| ADMIN V2 PC — Rutas habitual | Actual histórico visible y deshabilitado como nueva opción, los no aptos no aparecen en lista de respaldo. Cambio de nombre preserva ID de conductor inactivo, verificado en SQL. |

Stock de agua sintético 100; tres cargas físicas 5 + 3 + 4 = 12, stock
canónico final 88; hielo 30, sin variación. Total 3 cargas, 3 movimientos;
ningún pago de comisión ni nómina creados. Se verificó que los movimientos
no se duplicaron tras editar/reasignar, sin cambiar reglas de compensación.

Capturas y resultados SQL conservados por QA: `admin-v1-create-before.png`,
`admin-v1-capacity-rejected.png`, `admin-v1-reassigned.png`,
`admin-v1-historical-edit.png`, `asist-v2-entubador.png`,
`asist-v2-reassigned.png`, `asist-v2-planificador-empacador.png`,
`admin-v2-ruta-historica-before.png`, `admin-v2-route-historical.sql.txt`,
`ab-final-aggregate.sql.txt`, `ab-final-stock.json`. Una captura inicial
de formulario correspondió a una sesión que perdió el proceso servidor;
se reinició únicamente ese servidor en primer plano y se completó el
recorrido real. No se cuenta aquella captura como aprobación.

Observaciones fuera del alcance (no se cambiaron): texto preexistente
«Excede peso recomendado — proceder con precaución», aunque el servidor
rechaza explícitamente el exceso de capacidad comprobado; un tooltip
del botón Nuevo Embarque llegó a sobreponerse en el viewport móvil.
No se certifica todo el responsive ajeno al selector. #1346 de etiqueta
fiado prematura separado. Propuesta del plan no equivale a confirmación
de un embarque; no se amplió ningún contrato de negocio.

Limpieza: todas las sesiones Agent Browser y servidores del laboratorio
V1/V2 cerrados; contenedores PostgreSQL, Redis y navegador propios detenidos.
No se modificaron producción, otros programas, main ni dev remoto; no se
publicó ni fusionó. Validación pos-CI y autorización de publicación a cargo
del coordinador.
