### QA en navegador · lote dev→main (PR #1291) · SHA 2935f35
- Estado: PASÓ
- Quién y dónde: QA ejecutado por Claude Code (agente, no persona) en la PC del PO, 2026-12-21 entre 21:00 y 22:45 hora de Bogotá, con Playwright sobre un build de producción local. Autorizado por Ernei. Las capturas (datos sintéticos) quedaron fuera del repositorio.
- Build/SHA:
  - Código probado: `2935f356b` de `chore/sincronizar-main-en-dev-lote-759` (dev + main, incluye #1275 de main 915a1c7).
  - `next build` (salida standalone) servido con `node .next/standalone/server.js` en `localhost:3001`.
  - Primero se intentó combinar `a9f7a67` con `origin/main` 915a1c7: dio conflicto en `src/app/(app)/cierre/cierre-client/confirmar-pago-comision.tsx` (props de observación #1264 contra reparto #1275). Se abortó sin resolver; `2935f35` ya trae esa unión resuelta y es lo que se probó.
- Base: Postgres LOCAL nueva `bambu_qalote` (docker-compose, 5433). Nunca producción ni la vista previa de Vercel.
  - En cada comando (prisma, psql, seed, build, start) se exportaron `DATABASE_URL` y `DIRECT_URL` a esa base. Las demás variables de `.env.production` (Sentry, Vercel, Turbo) se vaciaron o se forzaron a local (`AUTH_URL` y Redis locales).
  - El envoltorio aborta si alguna variable contiene `supabase`, `pooler` o `.vercel.app`; no abortó.
  - `SELECT current_database()` → `bambu_qalote`.
  - En `/proc/<pid>/environ` del servidor: base local, `NODE_ENV=production` y 0 variables de producción.
- Flags: sin `NEXT_PUBLIC_PEDIDOS_V2` ni `NEXT_PUBLIC_CIERRE_V2` (formulario clásico de pedido y cierre clásico). No se comprobó el valor de esos flags en producción.

#### Transición de esquema
1. Worktree de `origin/main` (915a1c7) para armar la base como CI:
   - `npx prisma db push` (sin `--force-reset`): OK.
   - `bash scripts/aplicar-migraciones-sql-crudas.sh`: 38 SQL, OK.
   - `prisma/seed.ts`: OK.
2. Con psql, desde el worktree del lote, en orden:
   - `20261218_cliente_telefono_unico_759/migration.sql` → `COMMIT`.
   - `20261219_observaciones_1264_additive/migration.sql` → OK.
   - `20261218_cliente_telefono_unico_759` **otra vez** → termina sin error: exit 0, 0 `ERROR`, solo `NOTICE … already exists, skipping`.
3. `npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --script`, desde el lote (el esquema Prisma de `a9f7a67` y de `2935f35` es idéntico: `git diff a9f7a67 2935f35 -- prisma/` vacío).
   - **Solo quedan** los objetos de #865 creados por SQL crudo (`20261216_fiado_reasignacion_865_additive`) y no modelados en Prisma:
     - `DROP CONSTRAINT` de `fk_865_reasignacion_destino/origen/raiz`, `fk_865_case_identity` y `fk_865_debt_identity`.
     - `DROP INDEX` de `uq_865_debt_identity`, `uq_865_traslado_pedido` y `uq_865_case_identity`.
   - Es la misma deriva que da el esquema de `main` (línea base): no la introduce el lote. **No hay que aplicar ese diff** (borraría restricciones de #865).
   - El mismo diff contra el esquema de `main` lista además los objetos del lote (`ClienteTelefonoReserva`, `ClienteUnificacion`, columnas `observacion`, `Gasto.nominaId`), lo que confirma que la base sí los tiene.

#### Recorridos
- Herramienta: Playwright + Chromium headless (`--disable-dev-shm-usage --disable-gpu --renderer-process-limit=2`).
- Login real por la pantalla: `admin/admin123`; además asistente y contador para permisos de notas.
- Escritorio 1280×900 y móvil 390×844 (táctil). Ninguna pantalla desborda: `scrollWidth` 1280 / 390.
- Datos sintéticos creados por la UI: clientes Ana QA, Eva QA, Beto y Fabio (rechazados). Base de caja $500.000. Pedidos #1–#3, sueldo de Edwin, producción de Kevin, habitual de Eva.

| # | Caso | Dispositivo | Esperado | Observado | Resultado |
|---|------|-------------|----------|-----------|-----------|
| a | #759 crear | Escritorio | Cliente nuevo con teléfono nuevo queda guardado | Ana QA `300 111 2233` → 201; sigue tras recargar | PASÓ |
| a | #759 duplicado | Escritorio | El mismo teléfono en otro formato se rechaza con enlace a la ficha | Beto con `+57 3001112233` → 409 `CLIENTE_TELEFONO_DUPLICADO`; «Ese teléfono ya está registrado. Corrígelo o consulta la ficha existente.» con enlace «Consultar ficha de Ana»; campo inválido y «Crear cliente» deshabilitado | PASÓ |
| a | #759 duplicado | Móvil | Igual en móvil; el enlace abre la ficha | Eva `3002223344` creada; Fabio con `300-222-3344` → 409 y «Consultar ficha de Eva», que abre la ficha de Eva («Saldo a favor: no tiene») | PASÓ |
| a | #759 editar | Escritorio | Editar la ficha persiste | Apellido de Eva → «QA Editada», PUT 200, sigue tras recargar | PASÓ |
| a | #759 adverso | Escritorio | Editar con el teléfono de otro se rechaza | Eva con el teléfono de Ana → PUT 409 con «Consultar ficha de Ana»; la base no cambia. «Guardar» sigue habilitado (incidencia ya anotada en el QA de #1263) | PASÓ |
| b | #1268 saldo a favor | Escritorio | Pedido de $2.800 sin pago a un cliente con $10.000 a favor: `ANTICIPADO`, pagado $2.800, saldo $0; cliente con $7.200 | Pedido #1 de Ana ($5.600) pagado con $15.600 en efectivo por la UI → saldo a favor $10.000. Pedido #2 (1 paca, sin pago) → 201 `ANTICIPADO`, `totalPagado` 2800, saldo 0. `Cliente.saldoFavor` 7200. Tras recargar, la ficha dice «Saldo a favor $ 7.200» y la lista «#2 … $ 2.800 ✓ PENDIENTE ANTICIPADO» | PASÓ |
| b | #1268 adverso | Móvil | Pedido mayor que el saldo: se descuenta solo lo disponible | Pedido #3 (3 pacas, $8.400) → `PARCIAL`, pagado $7.200, saldo $1.200; saldo a favor 0. La ficha móvil dice «Saldo a favor: no tiene» tras recargar | PASÓ |
| c | #1267 sueldo con nota | Escritorio | La nota se guarda con el pago y se ve en Caja y en Nómina | Edwin con sueldo semanal (lunes) de $300.000, creado por la UI; en Cierre › Pagos al personal «Sueldo del 21 de diciembre (toca hoy)». Pago en efectivo con nota → 201; `Nomina.observacion` guardada. Se ve en Cierre › Gastos del día › «Ver observación» y en Nómina › detalle («OBSERVACIONES») tras recargar | PASÓ |
| c | #1267 límite | Escritorio | La nota se corta en 500 | 520 caracteres pegados → el campo queda en 500 y dice «500 / 500» | PASÓ |
| c | #1267 comisión con nota | Móvil | La nota se guarda con el pago de comisión | Pago de la comisión de Kevin ($20.000, efectivo) con nota → 201; `PagoComisionRepartidor.observacion` guardada. Se ve en Cierre › «Pagos atribuidos a esta caja» › «Ver observación» y en Nómina › Comisiones pagadas › «Ver trabajo y trazabilidad» › «Fechas, responsables y correcciones» | PASÓ |
| c | #1267 cierre con observación | Escritorio | La observación se ve al consultar el cierre; no sale en el PDF ni en el Reporte Jefes | Cierre del día con conteo cuadrado ($185.600) y observación → `POST /api/cierre` 201. Tras recargar, «OBSERVACIÓN DEL CIERRE» visible. PDF generado de «Imprimir / Guardar como PDF» (`/cierre/reporte`): 0 coincidencias de las tres notas. Snapshot `CierreDia.reporte`: sin notas | PASÓ |
| c | #1267 permisos | Escritorio | ASISTENTE no ve notas; ADMIN y CONTADOR sí | ASISTENTE: `/cierre` lo lleva a `/dashboard`, y `GET /api/cierre` → 200 sin `observacionesNomina`/`observacionesComision` ni texto de notas (antes y después de cerrar). ADMIN y CONTADOR: las ven | PASÓ |
| d | #1275 reparto + observación | Escritorio y móvil | En el pago de la comisión del sellador se ven el reparto del equipo y el campo de observación, y ambos funcionan | Producción de Kevin por la UI: 100 pacas, con Edwin (empacó) en «🔵 El sellador reparte» a $80 → «Edwin $8.000 · Kevin, lo que queda $12.000 · ✔ Suman $20.000 de $20.000»; 201, y el historial lo conserva tras recargar. El diálogo de pago muestra a la vez «De este efectivo, Kevin Caballero le da a: Edwin Vargas $ 8.000», «se queda con $ 12.000» y «Observaciones (opcional) 0 / 500». Pago confirmado en móvil con nota (201); tras recargar «Pagado $ 20.000» y «Cómo repartir» intacto | PASÓ |
| d | #1275 adverso | Escritorio | No se puede pagar dos veces | En Caja la fila queda «Pagado» sin botón de pago. Nómina › «Registrar comisión» solo ofrece reparto (así lo dice `docs/nomina/1264-…`) | PASÓ |
| e | #1262 editar habitual | Escritorio y móvil | Las cantidades editadas persisten | Habitual de Eva creado en escritorio (5 de agua, cada semana, recoge en punto) → 201. En móvil: + agua ×3 y + hielo ×2 → «Guardar cambios», PUT 200. Tras recargar, lista «8 Paca de agua · 2 Paca de hielo» y editor 8/2; `PlantillaProducto` 8/2 | PASÓ |
| e | #1262 adverso | Escritorio | Menos del mínimo no guarda | 2 de agua y 0 de hielo → «Total: 2 pacas (mín. 3)» y «Mínimo 3 productos por entrega»; sin PUT; la base sigue en 8/2 | PASÓ |
| f | #1274 tarifa con producción y pago | Escritorio | «Rige desde hoy»: lo ya pagado no se toca y la diferencia queda pendiente | Kevin $200 → $250 (ya pagado $20.000): 409 `CONFIRMAR_VIGENCIA_TARIFA` abre «¿Aplicar la tarifa nueva a lo de hoy?» con Agua · 100 pacas $20.000 → $25.000, «Ya pagado hoy $20.000», «Queda pendiente $5.000». «Aplicar desde hoy» → PUT 200. En el cierre: «del día $25.000 · Pagado $20.000 · Pendiente $5.000», y el reparto pasa a Edwin $8.000 / Kevin $17.000 | PASÓ |
| f | #1274 sin producción | Móvil | Aviso «rige desde hoy» y guardado directo | Jose → $150: «La tarifa nueva rige desde hoy, lunes, 21 de diciembre…», PUT 200 sin pregunta; versión con `fechaVigencia` 2026-12-21 | PASÓ |
| f | #1274 adverso | Escritorio | Recargar con la confirmación abierta no guarda | Kevin → $300, confirmación abierta, recarga: sigue en $250 y con 2 versiones | PASÓ |
| g | #1277 reporte de ventas | Escritorio y móvil | Los totales del día igualan la lista de pedidos del día | `/reportes/ventas` del 21/12: 3 pedidos, Ventas $16.800, Pagado $15.600, filas #3/#2/#1 = $8.400 + $2.800 + $5.600, iguales a la lista de Pedidos de hoy. Los pedidos se crearon entre las 21:52 y las 22:00 de Bogotá (ya 22/12 en UTC) y cuentan el 21 ✓. Igual tras recargar y en móvil | PASÓ |
| g | #1277 adverso | Escritorio | El día anterior no los incluye | API del 20/12 → 0 pedidos, $0 | PASÓ |

#### Consola y red
- 0 respuestas 5xx en todo el recorrido; log del servidor sin errores.
- Los 409 de consola son los esperados: duplicado de teléfono (#759) y confirmación de tarifa (#1274).
- Como ASISTENTE, al entrar a `/cierre` y ser redirigido, la consola anota `[base-caja] Error checking base: TypeError: Failed to fetch`: es la consulta de base de caja cortada por la redirección, sin efecto visible.

#### Hallazgos y observaciones (no bloquean el lote; no se registraron issues por indicación del PO)
1. **Excedente en efectivo que pasa a saldo a favor no entra a la caja esperada.**
   - Lo observado: el pedido #1 ($5.600) se pagó con $15.600 en efectivo. Se guardó un solo `Pago` de $5.600 y los $10.000 se acreditaron con `incrementarSaldoFavor`, sin `IngresoSaldoFavor`. Resultado: el cierre esperaba $505.600 cuando físicamente entraron $515.600. «Por método de pago» del Reporte de Ventas tampoco lo muestra.
   - No es del lote: `main` tiene el mismo código (`CrearPedidoUseCase`, «FIX Fase 2 §3.4»).
   - Relacionado con #561 / #1244. Conviene que el PO decida si ese excedente debe registrarse como ingreso de caja.
2. **El formulario clásico de pedido no anticipa el saldo a favor.** El resumen decía «Saldo $8.400» y el pedido quedó con saldo $1.200 al aplicar $7.200 a favor. Lo correcto lo decide el servidor (#1268), pero quien crea el pedido no lo ve antes de guardar.
3. **Reporte de Ventas: los métodos no suman lo pagado.** «Pagado $15.600» frente a «Por método de pago: Efectivo $5.600»: el saldo a favor aplicado no genera `Pago`. «Fiado $0» con el #3 de saldo $1.200 es intencional (el fiado solo cuenta pedidos entregados). Anterior al lote.
4. **La nota del sueldo no se ve tras cerrar.** Una vez cerrado el día, la nota del sueldo (gasto de nómina) ya no aparece en Cierre › Gastos; la de comisión y la del cierre sí. El código lo restringe a propósito a «día abierto» y sigue visible en Nómina › detalle. Anotarlo por si el PO quiere lo mismo para todas.
5. Rótulo distinto para lo mismo: el alta de habitual dice «Recoge en punto» y el editor «Retira en local».
6. Para tener comisión editable hubo que pasar a Kevin y a Jose de «Fijo» a «Comisión» (el seed los deja «Fijo» con tarifa 200 oculta). El registro de producción calcula con la tarifa oculta aun siendo «Fijo».

#### Límites
- QA hecho por un agente, no por una persona; datos sintéticos.
- Sin flags V2; no se probaron embarques, reparto ni Cierre V2.
- No se corrieron tests automáticos ni E2E en esta pasada.
- El día 21/12 quedó cerrado en la base local `bambu_qalote`.
