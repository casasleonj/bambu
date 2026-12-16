# Contrato de corrección de gasto cerrado · #755

[Decisión aprobada](../adr/ADR-GASTO-CORRECCION-CERRADA-001.md). No cambia las rutas de corrección/anulación de día abierto.

## Consulta

`GET /api/gastos/{id}/ajustes?page=1` · ADMIN/CONTADOR. Devuelve original, vigente, evidencia individual del cierre (`VERIFICABLE` o `NO_VERIFICABLE`), `puedeAjustar`, procedencia/compatibilidad y página de historial. Páginas de 20, orden revisión descendente, `total`, `page`, `totalPages`. La última revisión vigente es independiente de la página visible. No genera escrituras.

## Registro

`POST /api/gastos/{id}/ajustes` · ADMIN activo verificado de nuevo en la transacción.

Comunes obligatorios: `solicitudId` UUID, `revision` vigente (0 sin ajustes), `versionGasto`, `motivo` (5–450), `evidencia` (3–500), `confirmarRegistroOriginal: true`.

- `tipo: IMPORTE`: `monto` positivo, hasta 99.999.999,99, máximo dos decimales. Cadena decimal con punto o número representable con hasta dos decimales. No tolerar pequeñas fracciones por flotante.
- `tipo: MEDIO`: `metodoPago` EFECTIVO/NEQUI/DAVIPLATA/TRANSFERENCIA. Mantiene importe y estado vigente.
- `tipo: ANULAR`: importe vigente cero, estado anulado. Representa duplicado o dinero no desembolsado, nunca reintegro real.

Cuerpos estrictos: no acepta fecha, devolución, medio BONO ni campos de otro tipo de acción. Referencias se muestran como texto; no se ejecutan enlaces ni HTML de evidencia.

201 nueva operación; 200 repetición genuina (`deduped: true`). Devuelve `correccion` original de esa solicitud y `vigente` actual, que puede incluir una revisión posterior. 400 JSON/validación; 401/403 sesión/rol; 404 original ausente; 409 revisión/versión/original cambiado o clave usada por otro contenido/actor; 422 día abierto, origen protegido/no verificable o sin cambios. 500 no confirma éxito; reintentar **el mismo cuerpo y clave** o consultar historial, sin asumir que falló el commit.

Original operativo verificable: importe positivo, sin anulación previa, no personal/Embarques/contrapartida/BONO y con creador o auditoría CREATE atribuida. Un histórico sin esos datos permanece consultable, pero no se reconstruye su origen para habilitar una corrección.

## Lectores e invariantes

`resumenGastosVigentes` suma el original más el delta de la última revisión de cada gasto. No suma todas las revisiones. `proyectarGasto` conserva el original identificable y expone revisión/estado vigentes. Los llamadores que combinan consultas usan RepeatableRead. El número de registros mantiene gastos originales, incluidos los anulados; no cuenta correcciones como gastos nuevos. Los filtros de cada consumidor se conservan: Gastos solicita origen OPERATIVO y excluye personal/Embarques; un indicador que incluya esos otros egresos puede tener otro total. La conciliación exige la misma fecha, origen y filtro; compartir proyección no equipara universos diferentes.

GET Cierre cerrado añade hasta 50 novedades más recientes y su cantidad total; cada una enlaza con el historial paginado del original. Los totales guardados y el PDF original se conservan. El resto se consulta desde el historial del gasto. No es una conciliación física ni una certificación automática de diferencia explicada.

## Operación y recuperación

Aplicar SQL aditivo solo tras autorización de producción y preflight del proyecto/rol correctos. Verificar tablas/índices, FK, CHECK, inmutabilidad y acceso privado antes del merge que despliega. Ensayar con una base sintética del esquema anterior y gastos/cierres preservados; repetir la migración no debe duplicar evidencia ni modificar movimientos.

El rollback de código conserva datos y restricciones. El cliente previo no conoce la proyección y muestra originales; conservar acceso al historial mediante una versión compatible y no confundir ese rollback con reversión financiera. Corregir un ajuste equivocado mediante otra revisión autorizada. No desactivar el trigger, borrar filas o modificar un cierre para cuadrar cifras.
