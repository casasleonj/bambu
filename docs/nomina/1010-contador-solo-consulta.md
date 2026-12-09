# Estado vigente R3 — 09/12/2026

El PO autorizó «Merge» del PR #1176 ([registro](https://github.com/casasleonj/bambu/issues/896#issuecomment-7539098008)). Antes de fusionar se detectó main avanzado a `5036c5071a8862a60a75b4f8ecb1be308d4c1961` por #1179/#570: abonos de deuda con medio, responsable e ingreso de efectivo a Caja. Se volvió a borrador y se rebasó sin conflictos; se conservan sus reglas y los permisos de la fase aprobada. Producto revalidado: `112ec5af8a4b084a6b62641d782f33699ec6e1ed`, build `C7zYGiwBQp02Ok-Z_50XE`.

Validación nueva: **6.902/6.902 unitarias**, **67/67 integración PostgreSQL** en ocho archivos, **133 E2E aprobadas/4omitidas preexistentes** en siete suites y **6/6 recorridos exploratorios** ADMIN/CONTADOR PC/móvil. Build, TypeScript explícito, lint focal y diff-check exit0. El informe incluye el fallo inicial de espera en un test de venta repetida, reproducido también sobre main limpio, y la repetición completa aprobada sin modificar código, timeouts ni aserciones. No se sustituye evidencia fallida por una afirmación de éxito inicial.

Los escritores de liquidaciones y sueldo solo cambian su guard ADMIN. GET y pagos diarios conservan permisos, descuentos autorizados y el nuevo ingreso de abonos a Caja. No hay migración propia, cambios monetarios históricos ni activación #1130. QA aprobado se limita a permisos; el hallazgo bruto/neto anterior de #569/#1010 sigue pendiente y el issue global no se cierra.

[Evidencia vigente, intentos y límites](../../.qa/pr-1176.md). Se preparó antes de la certificación final del candidato nuevo. Sus resultados CI, merge autorizado y comprobación postmerge se publican en el PR. El verde anterior sobre b1 no certifica esta base.

## Evidencia histórica R2 — base b1b86530

> R2 de certificación: el CI48138046125 detectó dos expectativas antiguas de permisos en roles-permisos/security-fixes. Se actualizaron al 403 aprobado, preservando lectura, inmutabilidad y el bloque ADMIN. Las seis suites locales ampliadas terminaron con98 aprobadas/4 omitidas preexistentes, sin fallos ni retries; tipos/lint exit0. No cambia código de producto. [Detalle y límites de la repetición](../../.qa/pr-1176.md).

# Actualización de certificación — 08/12/2026

El PO concedió el turno CI de #1176 ([registro](https://github.com/casasleonj/bambu/issues/896#issuecomment-7527270742)); no autorizó merge. Main avanzó a `b1b8653088fa5227e9799ee5c8223e8ae0f7250a`, con #1177 (descuentos) y #1178 (stock). Se rebasó sin conflictos, conservando su código y las decisiones de permisos ya aprobadas.

Sobre el producto `c28c1e8414c60538975dc19f0aa21cbd718b63a7`, build `vLSJnNtiuePssOELyzcY4`, se repitieron: 6.896 unitarias/695 archivos, 60 de integración en siete suites, 15 E2E en una sola ejecución sin retries/omitidas y seis recorridos exploratorios ADMIN/CONTADOR en PC/móvil. Build, TypeScript explícito, lint y diff-check exit0. No se reutilizan los conteos antiguos como evidencia de esta combinación.

La investigación de la nueva base añadió a la prueba el caso positivo Contador/comisión diaria con descuento autorizado: bruto $10.000, descuento $3.000, efectivo neto $7.000, deuda restante $6.000 y reintento sin otra deducción. Se verifican también las filas de autorización al rechazar escrituras de liquidaciones. Este caso preserva #569; no cambia fórmulas ni reglas de pago.

**Brecha heredada y abierta:** se reprodujo en navegador que el historial aún muestra esos $10.000 como efectivo, aunque Cierre descuenta correctamente $7.000. Fuente: [Hallazgo en el Issue existente #569](https://github.com/casasleonj/bambu/issues/569#issuecomment-7527863938) y [#1010](https://github.com/casasleonj/bambu/issues/1010#issuecomment-7527864378). Los lectores afectados no cambian en #1176. Se mantiene su corrección separada, sin alterar pagos originales ni hacer pasar bruto por efectivo. Permisos validados no equivale a conciliación global terminada.

La evidencia vigente y los límites están al inicio de [.qa/pr-1176.md](../../.qa/pr-1176.md); la certificación CI final se informa en el PR. Lo que sigue se conserva como investigación y evidencia de la base anterior, con sus SHA y conteos propios.

## Registro original de la fase

# #1010 — Contador solo consulta liquidaciones

## Decisión y alcance

El PO eligió **«Solo consultar»** para Contador en Nómina. Se sustituye el permiso
anterior de crear, pagar y anular liquidaciones mediante API; se conserva la
consulta de Liquidaciones y Comisiones pagadas. Fuentes primarias:

- [Decisión del PO](https://github.com/casasleonj/bambu/issues/1010#issuecomment-7503298570).
- [Decisión delegada sobre Cierre](https://github.com/casasleonj/bambu/issues/1010#issuecomment-7504094683):
  el PO indicó «Decide tú» y el agente eligió restringir también el pago de sueldo
  fijo desde Cierre, porque crea y paga una liquidación. No se atribuye al PO una
  elección literal de esa alternativa.
- [Aprobación del plan y las maquetas](https://github.com/casasleonj/bambu/issues/1010#issuecomment-7504341561),
  recibida en la conversación el 08/12/2026. Maquetas elaboradas con datos
  sintéticos sobre las tarjetas existentes, en escritorio y móvil.

**Ejemplo hipotético:** Contador consulta un sueldo pendiente de $100.000 en
Cierre, pero su pago lo registra Administrador. Contador puede consultar después
la liquidación pagada y su detalle. Las comisiones diarias siguen siendo un flujo
distinto: se conservan sus permisos ADMIN/CONTADOR.

Base técnica investigada: `2b1eedc5f6e80403ae7a541e243c4ca9f5c39e4f`.
Base de implementación: `76aedbb3906abaa2f66c36e48aacc0a0b787fcae`.
El cambio intermedio #1171 afecta precios, sin modificar estos escritores ni UI.

## Causa verificada y cambio mínimo

La API admitía ADMIN/CONTADOR en POST de liquidaciones, PUT de pago/anulación y
POST de sueldo fijo. La UI ocultaba Pagar/Anular a Contador, pero mostraba Nueva
Nómina. Ocultar botones no protegía las peticiones directas.

Se reutiliza `requireRole` para autorizar ADMIN antes de leer el cuerpo, consultar
la liquidación o escribir. GET conserva ADMIN/CONTADOR. No se añade un sistema de
permisos ni se cambia la autorización de todo el prefijo `/api/nomina`.

En Nómina, creación y confirmaciones quedan reservadas a ADMIN. Una nueva sesión
o un cambio de rol descarta formularios e intenciones anteriores. El lector puede
cerrar explícitamente el detalle y el vacío deja de invitarle a crear.

En Cierre se separa el permiso de sueldo del de comisión en el componente
existente PagosPersonal. Se conservan importes y estados; cuando corresponde se
indica una sola vez quién registra el sueldo. Cambiar de usuario/rol descarta las
confirmaciones abiertas de la sección.

## Escenarios y matriz de verificación

| Escenario | Cambio o preservación | Prueba ejecutable |
| --- | --- | --- |
| C1: Contador consulta liquidaciones e historial | GET mantiene su permiso; filtros y detalle de lectura | Integración `nomina-contador-lectura-1010`; UI `contador-lectura`; E2E `nomina-contador-lectura` |
| C2: Contador intenta crear AUTO/MANUAL, pagar o anular | Guard ADMIN en los escritores existentes | Integración: dos reintentos por operación y comparación de filas financieras completas |
| C3: Contador intenta pagar sueldo desde Cierre | Guard ADMIN temprano y permiso visual independiente | Integración: 403 sin liquidación huérfana; UI PagosPersonal y E2E |
| C4: petición anónima, cuerpo roto o rol falsificado | 401 anónimo; 403 para rol no autorizado antes del JSON; la sesión manda | Integración: roles ASISTENTE/SELLADOR/REPARTIDOR/desconocido/sin rol y cuerpo `role: ADMIN` |
| C5: Administrador crea, paga y anula | Escritores, cálculos, egreso y contrapartida preservados | Integración nueva y suites #641/#644; E2E de Nómina y ciclo ADMIN |
| C6: Contador paga comisión diaria | Mantener autorización y escritor; no crear liquidación | Integración producción con centavos, evidencia y reintento; E2E Cierre; regresión #1010 F3/F4 |
| C7: cambio de sesión con una intención abierta | Remontar la sección por usuario/rol; guardas visuales y de servidor | UI: creación, pago y anulación ADMIN→CONTADOR→ADMIN no reviven la intención |
| C8: lectura en móvil, vacío y cierre de detalle | Mantener tarjetas; botón Cerrar para el lector y texto coherente | UI tres estados de liquidación; E2E 1280/390; QA exploratorio documentado en el PR |

La comparación de denegaciones incluye filas y valores de Nómina, Gasto,
DeudaTrabajador, DeduccionDeuda, DescuentoRepartidor, pagos diarios, sus evidencias,
correcciones de fecha y CierreDia. No basta que el conteo de egresos sea igual.

## Refutación y límites

1. **Solo esconder Nueva Nómina:** descartado; un cliente antiguo conserva acceso
   directo a la API. Se restringen los tres escritores.
2. **Cambiar solo POST/PUT de liquidaciones:** insuficiente; sueldo/pagar los llama
   internamente. Se restringe también su entrada y se separan capacidades en Cierre.
3. **Bloquear todos los POST de Nómina a Contador:** descartado; rompería comisiones
   diarias. Sus permisos se conservan y se prueban.
4. **Solo ocultar una confirmación tras perder permiso:** insuficiente si reaparece
   una intención antigua al recuperar el rol. La identidad/rol reinicia la sección.

No cambia el mecanismo de autenticación o renovación de sesiones. La autorización
usa el rol que entrega el mecanismo vigente, sin confiar en campos del cliente.
Una petición ya autorizada en curso conserva las garantías transaccionales
existentes; no se introduce una regla nueva de cancelación de operaciones.

No hay migraciones, fórmulas nuevas, redondeo, modificación de datos de producción,
reescritura histórica ni activación de #1130. El registro histórico del pago sigue
visible; consultar no registra egresos. Esta fase no cierra el conjunto de #1010.

## Evidencia de ejecución

Las pruebas usan exclusivamente PostgreSQL local con datos sintéticos. La
evidencia final de comandos, resultados, SHA, QA y CI se conserva en el PR y su
archivo `.qa/pr-<N>.md`. Los escenarios descritos son criterios; solo se consideran
aprobados cuando el registro de ejecución correspondiente lo confirma.

Durante la preparación, una prueba usó por error `role` en vez del campo Prisma
`rol`; se corrigió la fixture. Otra consulta de prueba omitía la contrapartida de
anulación vigente, registrada como OTRO sin trabajadorId; se incluyó esa fila y se
exige conservar el egreso original y su reversión exacta. No se cambiaron fórmulas
ni escritores para satisfacer esas pruebas. El primer typecheck agotó el heap
predeterminado y el primer build rechazó un symlink externo de dependencias; la
verificación se repite con heap suficiente y dependencias locales, sin cambiar la
configuración del producto.

La primera ejecución E2E completó 12 casos, falló uno y dejó dos sin ejecutar:
el guion nuevo buscaba Consultar sin desplegar los filtros móviles existentes.
Se inspeccionó la captura y se añadió esa acción, sin retirar aserciones ni
modificar producto. La repetición de los seis casos nuevos terminó 6/6, sin
reintentos ni omitidos; los nueve casos existentes de Nómina, F3 y F4 ya habían
pasado sobre el mismo runtime. No se presenta el primer run como íntegramente verde.

En Node 24, el primer run unitario completo terminó con 6.872 aprobadas y una
fallida: la suite auxiliar `baseline-ci-vitest` esperaba TAP y recibió el reporter
spec aunque sus doce subcasos pasaron. El caso pasó con `NODE_OPTIONS=--test-reporter=tap`;
se repite la suite completa con ese entorno, sin editar ni debilitar la aserción.

### Resultados locales

| Comando / comprobación | Resultado |
| --- | --- |
| `npx vitest run` sobre los cinco archivos UI afectados y de regresión | 50/50, exit 0 |
| Repetición de `contador-lectura.test.tsx` tras preservar la variante del botón ADMIN | 8/8, exit 0 |
| Integración PostgreSQL `nomina-contador-lectura-1010.test.ts` | 11/11, exit 0 |
| Integración #641, #644, historial F3 y comisión sin embarque | 30/30, cuatro archivos aprobados |
| `NODE_OPTIONS=--max-old-space-size=4096 npx tsc --noEmit` | exit 0, también después del ajuste del guion móvil |
| ESLint sobre archivos modificados | exit 0, sin advertencias |
| `NODE_OPTIONS=--max-old-space-size=4096 npm run build` | exit 0, Next 16.2.4/Turbopack |
| E2E Playwright, seis casos nuevos (1280 y 390 px) | 6/6, exit 0; nueve regresiones existentes aprobadas por separado |
| QA exploratorio por agente (Playwright + Chromium) | 6/6; cero errores JS y cero mutaciones financieras durante consulta/cancelación |
| `NODE_OPTIONS=--test-reporter=tap npx vitest run --maxWorkers=4` | 6.873/6.873, 692 archivos, exit 0 (511,05 s) |

El QA exploratorio hizo login por formulario con ADMIN y CONTADOR, comprobó
teclado, cierre de detalle, recarga, historial, filtros, carga, vacío, error
inyectado y cancelación de confirmaciones. Se inspeccionaron capturas reales de
escritorio/móvil. El primer intento encontró la exigencia existente de base
diaria; se preparó una base ficticia antes de comenzar la repetición. Crear las
fixtures y esa base son preparación de datos de prueba, no operaciones realizadas
por consultar Nómina. Los pagos y anulaciones sintéticos del ciclo positivo se
ejecutaron en E2E/integración; la exploración posterior solo consultó/canceló.

Logs, capturas y JSON sintéticos locales: `/workspace/scratch/1010-contador-lectura/`.
El producto probado corresponde a `06326eed9a5cbb64fcd643cdd15a5f23e3c0b450`;
las correcciones posteriores afectan únicamente el guion de prueba y esta evidencia.
Build local: `vKYqRnMCiglczmSZS3eP6`. No es validación humana ni auditoría independiente.

Baseline CI de main `76aedbb3`: [run 47975474349](https://github.com/casasleonj/bambu/actions/runs/47975474349), SUCCESS. Este verde pertenece a main; no certifica el nuevo PR. El CI final del candidato requiere turno en #896 y no se sustituye por resultados de borrador.
