# Guardado de notificaciones: mitigación focal de privacidad del aviso de crédito

La matriz completa no se podía guardar (14 eventos de metadata y 11 en
validación). Al habilitar su guardado se vuelve configurable la solicitud de
crédito; el flujo F2 define que esa solicitud avisa a autorizadores elegibles.

- SOLICITADA: roles de oficina ADMIN/ASISTENTE con cuenta activa y permiso
  individual puedeAutorizarExcepcionCredito vigente. El endpoint de solicitudes
  pendientes excluye a CONTADOR y exige dicho permiso; REPARTIDOR no tiene
  acceso a la sección de oficina Pedidos. La regla configurada es un filtro de
  destinatarios, no una concesión de permiso. Se revalida la elegibilidad en cada
  envío, también para IDs explícitos previamente guardados. No se borra ni se
  reescribe ninguna preferencia a causa de un cambio de permiso.
- Aviso genérico sin motivo/nota libre ni ID del expediente; abre Pedidos. Los
  datos se conservan en el expediente y su flujo autenticado.
- RESUELTA conserva su contenido genérico y tratamiento vigente. No se crea un
  nuevo envío directo ni se redefine quién es responsable de autorizar. El
  diseño original F2 distingue solicitud a autorizadores de resolución a
  solicitante; resolver la atribución exacta de la segunda sería otro alcance.
- Otras reglas y destinatarios quedan intactos.

Seguimiento independiente: GET de excepción de crédito por ID verifica rol
pero no ownership del solicitante/repartidor. No se ha demostrado una fuga
real ni se ha cambiado ese endpoint aquí; verificar el contrato de consulta
legítima del solicitante y autorización de oficina antes de restringirlo.
No incluir IDs de expedientes de crédito en el push. Pruebas sintéticas sin
envío real, revisión/CI y navegador pendientes según el gate habitual.
