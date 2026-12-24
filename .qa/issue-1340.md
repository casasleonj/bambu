# QA · issue #1340 · comisiones por reparto al usar moto

- **Estado: PASÓ** en entorno local sintético. Tulop, Agent Browser/Chromium, ADMIN, 24-dic-2026. Escritorio 1280×900 y móvil 390×844. Sin acceso a producción/Vercel ni dinero real.
- Código R4 original dd69f65d0e985b32f8e818df611c4589fb2c86f5, árbol auditado idéntico al índice eba2f5e7ec87bf97a222ef17e73b3b54dd70b123; Claude Pro Opus R4 APTO. Delta SHA256 71c186351f1f1eef413e317001b6daf2cfca3badd1e7841c412b3a79d23c3b38. Rebase sin conflicto y range-diff idéntico sobre dev b97b54c646133215418781e95aa5ea8d334ab4e9: código d793f13e9790dd7e6c0fd2574b5820b032aae7b3, árbol 49d9254c937943c0fa783af4e66c9b86035a35f2.
- PO aprobó publicación y merge a dev condicionado al CI completo (24-dic 18:06 COT). No autoriza producción.

| Recorrido | Esperado | Observado |
|---|---|---|
| Alta EMPACADOR con moto R4 | Producción y reparto independientes | Guardado 120/110/100 y 425/0/500; recarga móvil, edición muestra 0 y aviso de tarifa predeterminada. |
| Alta ENTUBADOR con moto, rebase exacto b97 | Campos separados; cero usa respaldo; preservar producción | Guardado 95/65/100 y 550/0/500; recarga móvil conserva todos, aviso visible. |
| SELLADOR | Mismo bloque reparto al seleccionar moto; FIJO no muestra ambos, MIXTO sí | Agent Browser R2/4 y pruebas UI. Sin cambiar norma de cálculo. |
| Caja tras handler moderno oficina + producción | Cada EMPACADOR/ENTUBADOR tiene 30×120=3.600 y 2×500=1.000; pagos separados únicos | En build b97, dos REPARTO 1.000 pagado y dos PRODUCCIÓN 3.600 pagado, total 9.200 efectivo. |
| Nómina | Descontar exactamente lo pagado en Caja | Build b97: COMISION 4.600−4.600+0=0; MIXTO 4.600−4.600+10.000=10.000. Viewports PC/móvil, ancho 390/390 tras estabilizar. |
| Responsividad | Campos visibles y sin overflow estable | Agent Browser PC/móvil y reapertura; sin errores de consola observados. Capturas sintéticas b97-entubador-pc, b97-reabrir-movil, b97-caja-movil, b97-nomina-pc/movil. |

Pruebas exactas rebase: 81/81 UI/unitarias (6 suites), 26/26 PostgreSQL relacionadas (4 suites) + 2/2 moderno (fixture final). Build producción termina sin errores. Esquema local anterior ya tenía migraciones crudas; db push sobre base con constraint existente #865 rechazó eliminar índice, se preservó y aplicó exclusivamente migración nueva fotoBodega JSONB, generado Prisma; verificó columna y constraint existentes. Esto no es fallo de aplicación ni migración desplegada.

Límite preexistente: cambio posterior de tarifa de reparto histórica puede variar comisión calculada (ejemplo sintético 1.000 pagado y luego del día 600); se registró en [#1010 fase B2B](https://github.com/casasleonj/bambu/issues/1010#issuecomment-8047469295), no se cambia cálculo histórico en este PR. ADMIN/CONTADOR con datos legados incoherentes y tarjetas que visualizan tarifa cero son observaciones preexistentes, no se certificarán sin prueba específica. El formulario restringe roles operativos conforme reglas vigentes. No se consultó producción.

Gate pendiente: CI completo y Backlog sobre candidato con esta evidencia; únicamente fusionar a dev si verdes y verificar árbol/CI posmerge exactos.
