# ADR-GASTO-CORRECCION-CERRADA-001 · Correcciones de gastos operativos cerrados

Estado: **alcance y maquetas aprobados por el PO; implementación candidata en esta fase**.

Fuentes: #755; investigación y propuesta [7720786697](https://github.com/casasleonj/bambu/issues/755#issuecomment-7720786697); aprobación [7753964495](https://github.com/casasleonj/bambu/issues/755#issuecomment-7753964495). Esta aprobación cubre desarrollo y pruebas, no aplicar la nueva migración productiva ni merge. Base técnica inicial `c34722a0`.

Un gasto de un día cerrado se conserva. Sus correcciones son `CorreccionGasto` vinculadas al original, con revisión consecutiva, importe/medio/estado anterior y posterior, autor, captura, motivo y evidencia. No son otro desembolso ni una devolución de dinero. Se conservan `Gasto` y `CierreDia`, incluso sus metadatos. No se crean gastos negativos ni reversiones de cobros.

ADMIN activo registra importe/medio mal digitados o anulación de un registro duplicado/dinero que nunca salió. ADMIN y CONTADOR consultan. Los permisos existentes de días abiertos y Nómina siguen su contrato; no se extrapola la restricción de Contador de Nómina a Gastos. Movimientos de personal/Embarques, contrapartidas, gastos ya anulados y procedencia sin respaldo quedan fuera de esta acción.

La operación usa el lock CIERRE de la fecha efectiva original, vuelve a leer origen, huella, versión y revisión, e inserta corrección y `logAudit` en la misma transacción. No modifica la fecha efectiva ni `createdAt` del gasto. La solicitud UUID es única, asociada a actor/contenido. Un reintento recupera su operación y la proyección vigente actual; no devuelve una revisión anterior como si fuera vigente ni restaura cambios posteriores. Un conflicto conserva el formulario y exige consultar el estado actual. Un fallo de auditoría revierte todo.

Solo la última revisión determina importe/medio/estado vigentes: 30.000 → 20.000 → 25.000 da 25.000. Lista, conteo y total de Gastos comparten snapshot RepeatableRead; el total considera todo el filtro, no solo la página. Dashboard y Reportes usan el mismo servicio. Una transacción existente se reutiliza, sin anidarla. Las consultas operativas pueden diferir del cierre histórico y deben identificar su carácter vigente.

Cierre y PDF guardados conservan sus cifras. El GET añade novedades posteriores, de solo lectura, únicamente para ADMIN/CONTADOR; no se suman a caja, ventas, cobros ni comisiones. La participación de un gasto en un cierre solo se afirma si su ID consta en el desglose guardado. Si falta, se informa **No verificable**; ni `updatedAt`, importe parecido, anotación o clasificación posterior prueban pertenencia al corte. Una corrección no resuelve alertas ni certifica arqueos automáticamente.

Fuera de esta fase: traslado A→B, reintegros reales, pagos mixtos y administración de personal/Embarques. La corrección de una corrección agrega otra revisión, no edita ni borra las anteriores. El endpoint de día abierto conserva el rechazo de jornadas cerradas.

## Reutilización y límites

Se reutilizan PostgreSQL/Prisma existentes, fechas Bogotá, locks CIERRE, auditoría, notificación `gasto.updated`, permisos y el detalle canónico accesible por `?openGasto=id`. No hay otro backlog, base, almacenamiento de archivos ni motor contable. `Historial` no se usa como proyección monetaria; `CorreccionAbono` no es un gasto. #834 aporta el patrón de novedades separadas, no las reglas de comisión.

Context7 no tiene Prisma 6.19.3 indexado y devolvió `distinctOn()` de una API posterior; se descartó. La implementación usa delegados y tipos generados 6.19.3 ya utilizados en el repositorio, contrastados con PostgreSQL. Next 16.2.4: documentación instalada `route.md` consultada. Precedentes de diseño: [Stripe, solicitudes idempotentes](https://docs.stripe.com/api/idempotent_requests) y [Odoo 18, períodos bloqueados](https://www.odoo.com/documentation/18.0/applications/finance/accounting/reporting/year_end.html); no se copia el traslado automático de fechas de Odoo.

## Esquema y liberación

Migración aditiva `20261215_correccion_gasto_cerrado_755`, sin backfill ni actualización de originales. PK/FK con Restrict, claves únicas, CHECK monetarios/estado, RLS sin políticas públicas y trigger que rechaza UPDATE/DELETE. El rol privado `app_write`, si ya existe, recibe SELECT/INSERT y una política privada; los roles públicos no reciben política. No se crean roles productivos. La tabla forma parte del catálogo de limpieza sintética y de la lista SQL cruda común a CI/local.

La tabla es requisito de lectores nuevos. Aplicar y verificar esquema/índices/constraints/trigger/ACL **antes** de desplegar el código, con autorización productiva explícita; el código previo sigue operando sin usar la tabla nueva. Conservar la tabla y su evidencia al volver al código previo; ese código mostrará el registro original, limitación que debe advertirse. No DROP ni borrado de correcciones como rollback.

Las pruebas de persistencia, concurrencia, roles, cadena, repetición, centavos, inmutabilidad, fuentes incompletas y consumidores figuran en `gastos-cerrados-ajustes-755.test.ts`. El estado QA y sus límites deben registrarse por SHA en `.qa/pr-<N>.md`; la aprobación del diseño no demuestra pruebas ni despliegue.
