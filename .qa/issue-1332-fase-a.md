# #1332 Fase A — checkpoint local, NO CERTIFICADO

Base dev: 781b8b1936db8d07d1cb1a90fcc14a2397e8c078.
Mockup aprobado con datos sintéticos: tarjeta compacta directa, estado acumulado, cero nueva cantidad inicial, cobro explícito con el patrón real de Pedidos, pagos mixtos/FIFO, distinción del pago digital pendiente. Fase A no modifica datos financieros o inventario en servidor.

- RED inicial: 8 fallos y 1 control verde. GREEN focal: 9/9 al corregir la comparación de cantidades homogéneas.
- Se conservan precios de solo lectura y los controles de entrega/regalo canónicos. Los regalos se proyectan desde PedidoItem y no se cobran. Los deltas con regalo no se editan en este cierre (servidor requiere desglose); se usa el flujo existente de Pedidos. El pendiente sin entrega nueva conserva el contrato NO_ENTREGADO.
- Se extraen únicamente componentes de presentación de pagos de Pedidos; su lógica original no cambia. Se exige medio elegido, importe anotado y no confirmación de digital en cierre. No se habilita Bono nuevo. Se conserva orden de métodos. El FIFO real ya registrado se muestra desde la proyección existente; lo nuevo es previsto hasta guardar.
- V1/V2 comparten presentación; no activar la bandera V2 ni cambiar los contratos backend. El gate de cobro de V1 sigue vigente: no afirmar que el saldo de una entrega previa se pueda cobrar en V1 sin verificación del servidor.
- Pruebas unitarias después del último cambio: 27 archivos, 253/253. Lint exacto aprobado antes del microajuste final de copy. E2E adaptados a registrar explícitamente las cantidades; aún NO ejecutados en candidato.
- Dos intentos de TypeScript completos en Epic fueron interrumpidos preventivamente con RAM disponible inferior a 700 MB (exit 130); NO VERIFICADO. Build, PG regresión, QA real en ambos flags/roles y Claude Pro independiente del candidato: pendientes.
- QA baseline fue sobre dev 781b8b19, admin y asistente móvil, con pedidos sintéticos ya entregados y pagados que mostraban diferencia falsa de 100%. No sustituye QA del candidato.
- Fuera de Fase A: corrección de precio inline, extra adicional vinculado, pasos del wizard, faltantes de caja, indicadores de casos y base física conservada (#1345). No modificar ni publicar sin completar y certificar su fase. No main/producción ni datos reales.

