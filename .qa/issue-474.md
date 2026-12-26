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
