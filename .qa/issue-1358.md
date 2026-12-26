# #1358 · vínculo inicial de cuenta y trabajador — QA pendiente

Base `b6812ce67c2fa42e2902eac386767d86d3857e09`; rama `fix/1358-vincular-usuario-trabajador`. Worktree dedicado. Fase inicial aprobada por PO; maquetas V2 aprobadas y revisión visual independiente solicitada. Sin despliegue, PR ni datos reales.

## Investigación y decisiones

- R1: `User.trabajador` / `Trabajador.userId` ya son 1:1 opcional por FK/unique; `/repartidor` obtiene el trabajador por `userId`. Las rutas de administración no exponían operación de vínculo. No se crea un segundo modelo ni registro laboral.
- R2: el vínculo inicial debe ejecutarse en la misma transacción que alta/edición y con la misma operación desde ambas secciones. Bloqueos User → Trabajador; actualización condicional, unique y auditoría transaccional. Ocupado, inactivo, cuenta técnica, perfil repartidor sin moto o embarque activo bloquean. Un reintento del mismo vínculo no cambia nada. Roles de acceso y cargo laboral son distintos; cualquier cuenta activa con rol de login puede asociarse a un trabajador activo, pero REPARTIDOR exige usaMoto, sin exigir cargo laboral REPARTIDOR. Cambiar explícitamente entre rol de acceso de reparto/otro preserva la relación, exige elegibilidad al pasar a REPARTIDOR y se rechaza si hay embarque abierto o en ruta.
- R3 (decisión PO fase inicial): no desvincular ni reasignar. No se puede inferir una cola offline vacía por ausencia de datos servidor. No se borra sesión ni cola ni cambia contraseña; el vínculo inicial no intercambia identidades, `/repartidor` resuelve asociación en DB en cada nueva navegación. Verificar sesión antigua sin perfil y aislamiento entre usuarios en QA. Los demás controles de autorización de Mi Ruta, reactivación de trabajadores y #474 no se rediseñan en este cambio.
- UI: selección voluntaria explícita, no inferencia por nombre. Aviso «Sin vínculo: no podrá acceder a Mi Ruta» solo REPARTIDOR. Vínculo fijo visible, sin CTA para cambiar. Desde Trabajadores la línea `Usuario` es administrativa; muestra login existente o «Sin vínculo · Vincular». Error de competencia refresca catálogo y limpia exclusivamente selección, respetando otros campos. Sin modificación a bloque de contraseña, permisos, salarios ni tarifas.

## Pruebas ejecutadas (locales, sin DB)

- RED: suite `src/lib/__tests__/vinculo-usuario-trabajador-1358.test.ts` falló por import inexistente antes del helper (test escrito primero).
- GREEN: 18/18 en política inicial + pruebas existentes de POST Users.
- GREEN UI: 53/53 (9 suites) en formularios Usuarios, permisos crédito/reducción/precios/confirmación, tarjeta Trabajador, casos nuevos alta/edición/conflicto/CTA, helper y POST Users. Hay advertencias React act en suites preexistentes, sin fallo.
- GREEN posterior al delta de transición de rol: 30/30 (3 suites), PUT/POST Users y helper.

## Pruebas requeridas todavía NO EJECUTADAS

- PostgreSQL real aislado `vinculo-usuario-trabajador-1358.test.ts`: alta atómica y rollback; edición/acción de Trabajador, audit idempotente, dos carreras concurrentes, rol posterior, inactivo/sin moto/misión/403. No ejecutar contra base real de operación.
- TypeScript, ESLint de cambios, build; Agent Browser PC/móvil: cuenta sin vínculo → aviso y Mi Ruta sin perfil; vincular por cada entrada, carga/error/selección; nueva navegación/login de cuenta vinculada con trabajador sin misión → vacío normal; asignar ruta sintética, confirmar identidad y ownership y recorrido entrega/cobro/cierre/comisión al mismo trabajador; otra cuenta no ve ni cambia la misión; conflicto y cuenta/trabajador inactivo, rol posterior, sin reasignar ni limpiar cola. Verificar seguridad/coherencia de sesión y cache. No simular pruebas de integración con fixtures mocks.
- Revisión de código independiente Claude Pro, CI completo y posintegración dev. No marcar issue completo mientras fase segura de desvinculación/reasignación siga pendiente.

**Estado: NO VERIFICADO integralmente.** Pruebas focales locales aprobaron, no representan certificación PostgreSQL/navegador/CI. No cerrar ni publicar automáticamente.
