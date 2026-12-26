# #1332 fase C1: corrección de precio sin salir de conciliación

## Alcance y versiones

- Base dev exacta `03bb1a16cc8457807441a4d2da1953dbe10e32a7`. Solo C1; C2 (extra de otro producto), custodia #1345, sincronización global #1331/#1350, BONO #1348 y listado #1347 no se mezclan.
- Código probado en runtime R3: `a8bbafa230615a48b9a89ac8a7c60fab04f44a1b`, árbol `5d2a94e47434cc0a34effa37a228129f919767e8`.
- Candidato final R4: `e933631f007b79682312b01baa253ce65f188dae`, árbol `4126f8c8945c57ea7ebf5e2fac6ff957d22477a7`. R4 cambia exactamente tres literales de explicación en index.tsx; comparación textual byte a byte contra R3 tras las tres sustituciones, 25/25 pruebas focales y ESLint focal exit 0. No cambió ninguna condición, botón, handler, endpoint ni cálculo. Las capturas y builds son de R3, no se presentan como ejecución de R4. CI exacto final pendiente de publicación autorizada.

## Contratos

- Reutilización del panel y servicio de Pedidos. Producto seleccionado, motivo y confirmación ya existentes; la corrección se guarda al confirmar el panel, independientemente de que se cierre el embarque. Precio/total/saldo, factura, pagos históricos y saldo a favor permanecen bajo el escritor canónico.
- ADMIN activo con permiso vigente. ASISTENTE ve valores de solo lectura y no puede escribir por HTTP. La lectura del perfil tras refrescar precio falla de forma segura. El servicio verifica embarque en ruta, pedido y fotografía del precio/cantidad/pagos bajo el lock existente de pedido. No se cambia el precio mediante el borrador de cierre.
- ID de corrección repetido: solo el mismo contenido económico y actor puede obtener el resultado histórico. Un comando diferente no se convierte en éxito por reutilizar el ID. Se distingue prueba histórica positiva exacta de incertidumbre; no se infiere que la corrección no ocurrió a partir de una ausencia.
- Comando persistido antes del transporte en infraestructura IndexedDB existente y aislado por actor. Al recuperar, refrescar misión + lectura de FIFO + perfil; preservar anotaciones compatibles, solicitar revisión de cambios y no aplicar un borrador a otro pedido. Caso no verificable o ajeno: no mostrar contenido ajeno, no eliminar el comando, revisión explícita de datos y cierre exclusivamente en línea con vista previa válida de servidor. No encolar ese cierre aun ante AbortError o pérdida de respuesta. La nueva huella del servidor invalida corrección/pago concurrente anterior al cierre; una corrección posterior no se aplica al embarque cerrado. No se añade lógica comercial ni política de cobro.

## Pruebas y auditoría

Rondas con cobertura solapada, **no sumar**:

| Ronda | Resultado |
|---|---|
| R1 (`36f45919`) | 6 casos RED PostgreSQL reproducidos (base económica obsoleta, contexto incorrecto/cerrado, referencia distinta aceptada); GREEN 64/64 PG corrección, saldo a favor, crédito y permisos; 5/5 PG de cierre con NEQUI reportado previo, corrección, efectivo y saldo; 149 unitarias ampliadas y 28 focales. |
| R2 (`d61c4af3`, microdelta tipo/test `d1a29033`) | PG 18/18 permiso revocado antes/después, prueba histórica exacta, actor ajeno; PG 6/6 concurrencia, incluyendo cierre primero y corrección rechazada, revisión anterior obsoleta. 177/177 unitarias (16 archivos); 11/11 transporte online-only incluyendo AbortError. Typecheck exacto, ESLint y builds Node22 de ambos flags exit 0. |
| R3 (`a8bbafa2`) | 25/25 precio-inline y tarjetas, ESLint de archivos modificados, `npx tsc --noEmit` exit 0, builds V1 y V2 Node 22.23.0 exit 0. Artefactos aislados comprobados íntegramente por manifest antes de ejecutar. |
| R4 (`e933631f`) | 25/25 focales, ESLint del único archivo modificado, equivalencia textual exacta R3 salvo mensajes, diff check. No se repite build completo por tres literales; la CI final deberá validar R4. |

Claude Pro independiente Opus High (suscripción autorizada, no API gasto): APTO code-only R1 `36f45919`, R2 `d61c4af3`, R3 `a8bbafa2`; microdelta de tipos y test contrastado por coordinador. Auditoría no sustituye QA runtime. Riesgos no demostrados como P1: otro comando ajeno puede reemplazar el marcador opaco de revisión, mitigado por nueva huella servidor; comando no resuelto se conserva incluso tras cierre para revisión posterior (#323/#1350); timeout/perfil y fallback HTML del transporte preexistentes no se amplían. R4 es solo claridad de texto, no nuevo flujo.

Builds R3, Node22 exacto en laboratorio aislado y dos flags separados:

- V1 ID `MfJ32-QFdUqKcIvPI0ycf`, tar SHA256 `e222933ea50d226be3498e2386a866c41d17fe04d80f34045b56c7acc9658445`, manifest `c602f02625c47ddd3d52c13f3d2083f63a424f6f1844c95648866d0142046186`.
- V2 ID `wNlGbRE6QUO_hcV7A3FXk`, tar SHA256 `bc0efda25d5817cd1610cb164e8d48365a84a45b024b413497fb45b6ff0efb84`, manifest `9bd9621f6a260e6ad3d211fb92be1a94c29cfe897dfc2c94335ddfc89d72500c`.

## QA visual y transaccional

Agent Browser oficial 0.45.1 real, credenciales, pedidos y base exclusivamente sintéticos; escritorio 1280×900 y móvil 390×844. V1 y V2 flags separados. Sin Vercel, ni main, ni producción. Se usaron acciones nativas de navegador (offline y reconexión), autenticación y cambio de rol reales, sin parchear respuestas, navigator o condiciones de seguridad. Los casos de navegación de controles sticky y logout requirieron reanudar desde el ref visible real; no se sustituyó el cierre por API. Pruebas de PG sí son complementarias. Resultados:

1. R2 V1 ADMIN desktop: corrección inmediata 2.300→2.200, 10 pacas, $22.000 anotado, conserva borrador. ASISTENTE móvil no ve editor y HTTP 403. Cierre real $42.000 incluyendo $20.000 base.
2. R2 V2 ADMIN móvil: sin conexión conserva comando, otra sesión del mismo actor escribe exactamente una vez; administrador custodio distinto revoca permiso, POST 403; histórico exacto permite recuperar. Cierre $42.000. R2 observó que seguía visible el botón tras revocación, sin escritura no autorizada. Corregido en R3.
3. R2 V2 móvil: fallo de permiso sin histórico no se considera aplicado; cambio real a ASISTENTE en mismo perfil sin exponer contenido, revisión, offline no encola ni muta, reconexión y cierre $43.000; propietario conserva comando.
4. R3 V1 ADMIN desktop y ASISTENTE móvil: repite caso negativo completo. Cierre #4 $43.000, consulta histórica vacía, ninguna corrección. Regreso por logout/login real del propietario y comparación exacta ID/SHA256 del cuerpo preservado. Capturas del aviso excepcional y paso de revisión. Tras cierre no se descarta la evidencia.
5. R3 V2 ADMIN móvil: evidencia histórica exacta aplicada, perfil canónico confirma permiso falso, desaparece editor sin perder cantidades/cobros previamente anotados, precio $2.200, cierre #5 $42.000. Una corrección histórica exacta APLICADA; permiso de fixture restaurado.

SQL independiente después de los recorridos, los cinco embarques sintéticos:

| Embarque | Precio | Total pagado | Efectivo conciliado (incluye base) | Entregadas | Pagos | Correcciones | Deuda trabajador |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 2.200 | 22.000 | 42.000 | 10 | 1 | 1 | 0 |
| 2 | 2.200 | 22.000 | 42.000 | 10 | 1 | 1 | 0 |
| 3 | 2.300 | 23.000 | 43.000 | 10 | 1 | 0 | 0 |
| 4 | 2.300 | 23.000 | 43.000 | 10 | 1 | 0 | 0 |
| 5 | 2.200 | 22.000 | 42.000 | 10 | 1 | 1 | 0 |

Todos CERRADO, saldo de pedido 0; sin pagos repetidos ni responsabilidad automática. Evidencia sintética conservada fuera del código de producto:

- `c1-r3-browser-sql.json`
- `qa1332c-r3-v1-unresolved-063a67-admin-unresolved-owner-desktop.png`, `...-admin-pending-foreign-mobile.png`, `...-admin-offline-blocked.png`, `...-admin-cerrado.png`, `...-retained.json`.
- `qa1332c-r3-v2-applied-f37bfe-admin-historical-resolution-revoked-no-button.png`, `...-admin-cuadre.png`, `...-admin-cerrado.png`.
- R2 prefijos `qa1332c-v1-online-5b8390`, `qa1332c-v2-applied-02beb2`, `qa1332c-v2-unresolved-10e16a`.
- Logs `c1-pg-red.log`, `c1-pg-green.log`, `c1-pg-cierre.log`, `c1-r2-pg.log`, `c1-r2-race-pg.log`, `c1-r2-unit.log`, `c1-r4-copy-unit.log`, `c1-r4-copy-lint.log`. Los intentos de driver interrumpidos se conservan y se complementaron sobre las mismas sesiones/fixtures.

## Puerta de publicación

La interacción principal fue aprobada en las maquetas; la recuperación excepcional se presentó al PO por separado. Publicación/fusión, CI y posmerge los coordina la raíz; no se ha publicado desde este worktree. C2 permanece pendiente de C1 certificado en dev. No se cambió main ni producción.
