# #1010 F2B.2B.1 — ensayo de ventanas de corte

## Estado y alcance
Continuación del diagnóstico no liquidable #1031. Base bf539c38181f81d73ef437d4c413c8e6cf34e43b. Regla PO vigente: cambios normales desde el siguiente día Bogotá (comentario 7162861077). El corte real sigue PENDIENTE de aprobación. Este slice ensaya una fecha sintética explícita, separa el segmento previo, divide el posterior en ventanas inclusivas de hasta 31 jornadas y reutiliza F2B.2A para un candidato diagnóstico posterior. No calcula saldos pagables, no se conecta a rutas, no persiste flags ni altera la liquidación. El límite de 31 no es una restricción comercial de nómina. Los helpers se usan exclusivamente en pruebas; una coincidencia de fuentes no certifica obligaciones monetarias.

## Inventario XMOD: comprobaciones directas en main
| Consumidor | Contrato actual / trabajo pendiente |
| --- | --- |
| src/lib/comision-repartidor.ts | comisionDeEmbarque, calcularComisionRepartidor, comisionRepartidoresDelDia; tarifa y elegibilidad actuales; fuentes ya separadas por #1031. |
| src/modules/embarques/application/use-cases/CerrarEmbarqueUseCase.ts | comisionDeEmbarque L320, incluido dryRun, devuelve comisionDetalle; CierrePresenter la propaga. Preservar preview y cierre real equivalentes. |
| src/lib/comision-pagada.ts | comisionDiaConEstado une pagos REPARTO y filas activas; trabajador desactivado sin pago puede quedar fuera; distinguir devengo y pago. |
| src/lib/cierre-resumen.ts y src/app/api/cierre/route.ts | comisionesDelCierre; snapshot de lectura RepeatableRead y guardado Serializable; preservar cierres guardados. |
| src/app/api/nomina/dia/route.ts y dia/pagar/route.ts | GET usa prisma directo; POST Serializable, idempotencia y evidencia F2A. La lectura y escritura deben coincidir sin confundir ausencia de evidencia con cero. |
| src/app/api/nomina/route.ts | AUTO usa elegibilidad actual y una tarifa por período, descuenta pagos previos y controla cobertura. No cambiar salario fijo/deudas por este alcance. |
| src/lib/nomina-historial-comisiones.ts | cálculo actual separado de evidencia F2A; no cambiar la evidencia histórica. |
| src/lib/comision-evidencia.ts | V1 representa una jornada y tres tarifas; preservar el lector y snapshots; no usar tarifa promedio para periodos mixtos. |
| src/app/api/produccion/route.ts, [id]/route.ts, preview/route.ts | POST guarda comRepartTotal con entregas de embarques agua/hielo por tarifa actual; PUT recalcula sellador con tarifa actual; preview lee tarifas actuales. No equiparar con devengo de reparto hasta clasificar todos los consumidores y coordinar #630/#645. |
| src/lib/comisiones.ts, cierre-resumen.ts | cálculo auxiliar de reparto por promedio y agregado de producción; verificar usos y semántica antes de retirar o adaptar. |

Inventario parcial, no exhaustivo: faltan búsqueda efectiva de símbolos en todos los clientes, jobs, exportaciones y pruebas; búsqueda GitHub del conector no devolvió resultados. No se han validado regresiones de UI ni producción.

## Escenarios y gates restantes
- Ventanas sin huecos ni solapamientos; corte inclusivo, año bisiesto, rango enteramente anterior/posterior, fecha inválida. Pruebas del helper.
- Conciliación pura implementada: compara identidad, origen y unidades por producto de cada ventana y del período completo, incluido segmento previo; impide candidato agregado si una ventana no concilia, hay revisión o suma insegura. Pendiente integración de lecturas dentro de una única transacción snapshot; la función pura no verifica el origen transaccional de sus insumos. Diseñar límites de costo/timeout antes de exposición real.
- Un período que cruza corte no debe publicar saldo pagable hasta conciliar el segmento previo; una fecha de activación no prueba tarifa antigua. Mantener pagos y cierres ya guardados, incluidas reversiones y ajustes. No sobrescribir evidencia.
- Fallback general solo para producto con actividad es propuesta pendiente de resolver junto con el contrato de tarifas no usadas; no presentar una tarifa inventada para un producto sin actividad.
- Revisar evidencia V1, desglose multi-jornada, lectura de inactivos, medio/fecha de desembolso, conciliación, sobrepagos, offline, permisos, reintentos y consistencia Cierre/Nómina/Embarques; UI requiere maquetas aprobadas.
- Fecha de corte real y tratamiento de saldos previos sin conciliar requieren PO; no activa dinero este PR. No migraciones, datos reales ni cambios de API/UI.

## Evidencia
Se compiló el helper aislado con tsc --strict y se ejecutaron 9 comprobaciones Node assert usando una copia del parser canónico de dates.ts; no equivale a typecheck ni Vitest completos del repositorio. Los diez casos iniciales Vitest y Type/Unit, integración y lint pasaron en CI 46094614268 para 55de801; gate falla deliberadamente por borrador/E2E diferido. Once casos adicionales y nuevo HEAD pendientes de CI. Sin flujo de usuario nuevo: QA navegador no aplica al helper aislado; no exime QA de futuras fases monetarias.

## Iteración 29-nov-2026
Base actualizada sin force a 75adc5e9d4f1fa3b70dd9f49273a831edc15321c. Reutilización de comparación de fuentes de F2B.2A, ahora rechaza cantidades negativas, fraccionarias o acumulados inseguros incluso en fuente canónica. Se corrige terminación al último día de 9999. Los parciales legítimos conservan identidad y suman unidades. Se conserva la evidencia previa sin valoración; totalPeriodoCandidato es null cuando hay segmento previo incluso sin actividad; el total posterior es explícitamente no liquidable. Ningún acceso nuevo a DB. No se acredita prueba real de snapshot, cobertura integral de consumidores ni certificación final. El turno exclusivo pertenece a #1000 según registro #896; se conserva borrador y no se solicita otro turno ni merge.

## Iteración de snapshot único
CI 46297866755 de 10af330: type/unit (643 archivos), integración y lint aprobados; 21 casos específicos verificados, E2E diferido deliberadamente. Se añade adaptador exclusivamente de diagnóstico con transacción propia RepeatableRead, SET TRANSACTION READ ONLY, 62 días máximos y timeout 30s (límites técnicos de ensayo, no comerciales). Reutiliza lector de versiones y fuente canónica, sin duplicar fórmulas. Un test de integración sintético usa 32 jornadas y dos parciales mediante handler real, cruza ventanas y corte, verifica pedido intacto y ausencia de pagos/nómina; otro comprueba rechazo de rango antes de transacción. Pendientes de CI nuevo, sin afirmar pruebas ejecutadas ni presupuesto de consultas suficiente para activación. El aislamiento evita mezclar snapshots, no demuestra que las fuentes históricas sean completas. No hay endpoint, escritura financiera ni cambio de consumidor. El inventario XMOD y aprobación de corte continúan pendientes.
