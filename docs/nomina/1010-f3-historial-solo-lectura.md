# #1010 F3 · Historial de comisiones pagadas

## Alcance aprobado

El PO aprobó el 05/12/2026 el plan y las maquetas de escritorio/móvil para consultar en Nómina los pagos diarios registrados desde Cierre. Investigación y plan: [#1010, comentario 7440820800](https://github.com/casasleonj/bambu/issues/1010#issuecomment-7440820800). Aprobación: [7441029362](https://github.com/casasleonj/bambu/issues/1010#issuecomment-7441029362). Base inspeccionada: `dae9955fc37e4124c557817e6d205bc9b3116e66`.

F3 agrega dos vistas: **Liquidaciones**, con los handlers y acciones existentes, y **Comisiones pagadas**, exclusivamente de lectura. Reutiliza `GET /api/nomina/comisiones`, sus lectores y el intérprete de evidencia V1. No crea pagos, liquidaciones, gastos, migraciones o un motor financiero nuevo. No activa #1130, no importa #1065 y no redondea a centenas (#1029 HU-06). No cierra #1010: F4 queda pendiente.

La comisión calculada representa trabajo; un desembolso representa dinero pagado; una liquidación calcula un período y descuenta lo ya pagado. El resumen del historial incluye únicamente desembolsos diarios, identificados por ID de pago. Nunca vuelve a sumar el agregado `comisionPagadaCaja` de las liquidaciones ni infiere un saldo de evidencias incompletas.

## Contrato de consulta

- Lista paginada por trabajador, jornada de trabajo y concepto. Cada pago conserva importe, medio, día efectivo (nullable), captura, responsable y última corrección. Los totales del filtro son independientes de la página.
- El usuario elige explícitamente **fecha de trabajo** o **fecha de pago**. Se conserva el lector compartido: un pago legado sin fecha confirmada se ubica por captura, con advertencia visible; no se presenta la captura como fecha efectiva.
- Un rango por pago puede incluir solo parte de los desembolsos de la jornada. Se muestran subtotal filtrado y total de jornada; los pagos restantes quedan identificados como fuera del rango en el detalle.
- El detalle se solicita únicamente al desplegar un grupo. Un panel de trabajo por jornada/concepto permite seleccionar una evidencia por pago; las versiones acumuladas no se suman ni se repiten dentro de cada desembolso.
- **Evidencia al registrar** usa los datos conservados, no fuentes nuevas. **Cálculo actual** usa la lectura operativa existente y está rotulado; no es evidencia histórica ni saldo pendiente.
- Producción conserva registros/items y turnos separados. Una tarifa implícita es el cociente exacto guardado, no una tarifa contractual histórica ni un promedio. Un dato no respaldado se muestra como **No verificable**, sin ocultar el pago o sustituirlo por cero.
- Se reutiliza el formato exacto disponible para importes con centavos; no se cambia `formatCurrency` global ni el valor registrado.
- Se incluye el opt-in existente `trabajadores?activo=all` únicamente para el selector del historial. El formulario de liquidaciones mantiene su contrato de trabajadores activos.
- Una respuesta atrasada o un error del filtro anterior no sustituye los resultados actuales. Un error de detalle mantiene visibles los pagos y ofrece reintento. Si lista y detalle observaron cambios de pago/fecha, se solicita actualizar el historial antes de mezclar estados.
- ADMIN/CONTADOR se verifican en el servidor. El cambio de sesión retira la vista del usuario anterior. Las APIs son `private, no-store`; el service worker existente aplica `NetworkOnly` a `/api/`.

## Extensiones mínimas de lectura

`src/lib/nomina-historial-comisiones.ts` conserva el contrato previo y agrega al detalle:

1. `correcciones`: cadena de correcciones de los pagos de la jornada con ID, pagoId, fecha anterior/nueva, motivo, responsable e instante. La lista conserva su campo de última corrección. Una consulta del grupo, no una por pago; límite explícito de 10.000, con error en lugar de truncamiento silencioso.
2. `referencias`: existencia y rótulos **actuales** de pedidos/embarques/producciones identificados por la evidencia. Se resuelven por lotes y no aportan unidades/tarifas nuevas al snapshot. Una fuente ausente conserva su ID y no obtiene un enlace certificado. La producción se detalla inline por registro/turno, sin inventar una ruta individual.

No se cambian escritores, fecha efectiva, cálculo de comisiones, descuentos de liquidación, saldos, reglas de Caja, schema o migraciones.

## Matriz requisito → cambio → prueba

| Escenarios | Cambio / invariante | Evidencia reproducible |
|---|---|---|
| F3-01: dos vistas y liquidaciones | Selector de vistas; bloque de liquidaciones y handlers conservados | `historial-comisiones.test.tsx`: formulario original; `nomina.spec.ts` para regresión; E2E F3 vuelve a Liquidaciones |
| F3-02: 55.000, 20.000 pagados y AUTO | Un pago por ID; fórmula sin cambios | `nomina-historial-f3.test.ts`: AUTO deja 35.000, jornada cubierta rechaza pago diario; anular liquidación conserva pago |
| F3-03: dos pagos, replay y trabajador mixto | Agrupación por concepto y evidencia única seleccionada | Integración F3 con handlers de pago reales: 20.000/35.000, replay 200, producción aparte; unidad y E2E no duplican unidades |
| F3-04: rango parcial y paginación | Subtotal filtrado separado de total jornada | Integración F3 y F1; componente y E2E cambian a fecha de pago, recargan y conservan filtro |
| F3-05/06: tres fechas y captura legado | Bogotá y NULL preservados | Integración F3/F1/#834; unidad conserva captura como desconocida y centavos |
| F3-07: correcciones sucesivas | Cadena completa en detalle, mismo pago | Integración F3 realiza dos correcciones por handler y comprueba cambios de rango sin duplicación |
| F3-08/09: tarifa/fuente/inactivo y parcial anterior | Evidencia separada de cálculo actual y referencias actuales | Integración F3, F2A y #669: parcial 3 de 5, pedido anterior, desactivación y anulación; snapshot/pago intactos |
| F3-10: evidencia incompleta o inconsistente | No verificable y diferencias explícitas; no saldo inferido | Intérprete V1 existente, componente cambia evidencia disponible/ausente y cálculo sin fuentes |
| F3-11/12: caja, digital, fuera de caja, anulación y solo lectura | No nuevo dinero por consultar; liquidaciones fuera del resumen | Integración F3/#641: compara filas financieras antes/después, caja por método, pago fuera de caja y anulación; E2E compara pagos/evidencia/nóminas/gastos |
| F3-13/14: permisos y respuestas obsoletas | Rol servidor y cancelación+identidad de consulta | Integración F3 y F1 401/403/200; componentes invierten respuestas y retiran datos al perder permiso |
| F3-15/16: estados, límites y detalle diferido | Sin totales falsos ni fetch por fila | Unidad: rango >93 no consulta, error de detalle conserva pagos; E2E cuenta cero detalles al listar y uno al expandir |
| F3-17/18: precisión y experiencia | Centavos registrados, teclado, móvil y links verificables | Unidad 1.234,56; E2E a 1280/390, Enter, pedido real por ID en otra pestaña, recarga y sin overflow |
| F3-19: navegación con PWA activa | URL como texto serializable al cambiar vista o guardar filtros | E2E F3 habilita service worker y exige cero errores de navegador; unidad comprueba el contrato de navegación |

Rutas de pruebas: componentes bajo `src/app/(app)/nomina/nomina-client/__tests__/`; integración bajo `src/lib/__tests__/integration/`; E2E `e2e/nomina-comisiones-historial.spec.ts`. QA exploratorio y resultados finales se registran en `.qa/pr-<N>.md`; las pruebas previstas no se presentan como ejecutadas por existir en esta matriz.

## Refutación y decisiones conservadas

Las tres iteraciones R1/R2 del plan rechazaron otro pagador/ledger, recálculo histórico con tarifa vigente, unidades por cada pago, promedio de tarifas, selector solo activo, formato sin centavos y un endpoint paralelo. Las correcciones completas y las referencias por lotes nacen de brechas comprobadas del detalle previo. El componente Tabs existente carece de selección; F3 usa botones locales accesibles sin repararlo globalmente.

Adversariales de implementación: respuesta anterior pese a AbortSignal, dato sin evidencia, fuente retirada, producción modificada, varias tarifas del mismo producto, trabajador desactivado, fecha corregida después de cargar lista, filtro que deja parte de la jornada afuera y liquidación anulada. Ninguno permite cambiar importes para cuadrar una pantalla.

La refutación posterior detectó dos defectos de la implementación y se corrigieron dentro de F3: aplicar un rango inválido dejaba el total del filtro anterior visible; y pasar un objeto `URL` a `history.replaceState` fallaba cuando Serwist reenviaba esa navegación por `postMessage`. Se oculta el resultado anterior al rechazar el rango y se entrega una dirección como texto. Se añadieron aserciones de regresión y las E2E F3 activan PWA, sin cambiar la configuración global de los demás specs. Las tarjetas usan colores locales explícitos para representar la maqueta aprobada aun cuando faltan tokens del componente genérico.

Para F3-19 se contrastaron Next 16.2.4 (`linking-and-navigating.md`, History API) y la implementación instalada de `@serwist/turbopack` 9.5.12 (`index.react.mjs`, `cacheOnNavigation`). Context7 `/serwist/serwist` aportó la configuración general, pero no confirmó la serialización exacta; esa conclusión se basa en el código instalado y la reproducción con PWA activa.

Investigación primaria del 05/12: [Odoo 19](https://www.odoo.com/documentation/19.0/applications/hr/payroll/payslips.html) (separación conceptual), [WAI Disclosure](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/) (toque/teclado), [React useEffect](https://react.dev/reference/react/useEffect) y Context7 `/reactjs/react.dev` (respuestas fuera de orden), documentación local de Next 16.2.4. Son precedentes adaptados; no reemplazan reglas de Agua Bambú. Los originales privados del Contexto Maestro no se publican ni se reconstruyen.

## Estado y límites de certificación

La aprobación cubre implementación de F3, no merge. La implementación y las verificaciones del autor no equivalen a una auditoría independiente ni a QA por otra persona. Antes de integración se requiere evidencia del CI del PR, QA del candidato, revisión independiente conforme instrucciones y autorización de merge. No se heredan excepciones de #1150. F4 sigue pendiente.
