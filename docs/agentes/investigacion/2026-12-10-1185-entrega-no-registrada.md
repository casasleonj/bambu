# #1185 · Entrega física no registrada y conteo «por cobrar» (INVESTIGACIÓN, sin código)

Base: `main` @ `0ed4e39`. Investigación R1+R2 ×3 hecha por Claude (sin Codex, por decisión del PO). Estado: **DISEÑO CONVERGIDO CONDICIONADO**; sin implementación ni QA de navegador de la app.

## Hechos (código real)
- HECHO: `resumen-facturas/route.ts` calcula `debe` con `leerExigibles` (#656/#840). Pedido sin entrega registrada → exigible $0. Correcto según la regla vigente.
- HECHO: el conteo no sigue esa regla. `page.tsx:268` (pestaña), `totales.count` (hero, «Suma de las N por cobrar», PDF `pdf/route.ts`, compartir) cuentan toda factura EMITIDA/PARCIAL no anulada.
- HECHO (hallazgo R2): `fechaMasAntigua` ya excluye `saldo<=0`: «La más antigua» ignora la factura de exigible $0 mientras el conteo la incluye → inconsistencia interna.
- HECHO: la tarjeta muestra «Sin pagar» (azul) con «Debe $0» en verde: dos señales contradictorias.
- HIPÓTESIS/PENDIENTE: causa de que la entrega no se registrara. Sin evidencia privada (auditoría, sync, embarque) no hay causa raíz; no atribuir a offline, repartidor o software.

## Alternativas contrastadas
1. Dejar igual: descartada, mantiene la contradicción.
2. Sacar de «Por cobrar» las facturas con exigible $0: descartada. Oculta justo la señal que permitió detectar el incidente; el conteo de pestaña viene de `groupBy` por estado guardado y filtrarlo rompería lista/pestaña/PDF a la vez.
3. **Recomendada:** mantenerlas visibles; rótulo factual «Sin entrega registrada» (gris, no «Sin pagar»/verde), aviso con cantidades pedidas/entregadas; hero y suma cuentan «con deuda» (exigible>0) y muestran aparte «sin entrega registrada: N». Una sola función pura en `src/lib/resumen-facturas.ts` (REUSE/XMOD) que consumen pantalla, PDF y WhatsApp.
- Criterio de clasificación (corregido tras revisión del PO): factura EMITIDA/PARCIAL, no anulada, `debe==0`, `saldo contractual>0` **y ninguna entrega registrada** (Σ `cantEntrega`=0, pedido no ENTREGADO, sin `entregasExigibles`). Si existe cualquier entrega registrada (obsequio, anticipo que cubre lo entregado) el rótulo NO aparece: sería falso. Prueba negativa obligatoria. El rótulo dice «registrada», no «no entregada»: no afirma un hecho físico.

## Refutación / adversariales
- Entrega parcial: exigible>0 → cuenta como deuda; pendientes siguen en el detalle. Anticipo sin entrega (PARCIAL con exigible 0): cae en «sin entrega registrada», correcto.
- Pago posterior al registro, reversión, devolución, reintento offline: la clasificación se calcula al leer desde `leerExigibles`; no hay estado nuevo ni escritura, sin riesgo de doble cobro/inventario/comisión.
- Consumidores (XMOD): Fiados, Dashboard, Cartera ya usan exigible; no cambian. Solo cambian conteos/rótulos del resumen, PDF y WhatsApp. «Facturado» y «Debe» siguen siendo métricas distintas.
- Sin migración, sin cambio de permisos.

## Fuera de alcance (requiere decisión/evidencia del PO)
Regularizar la entrega de $46.000: solo por el flujo canónico (`EntregarPedidoUseCase`), con fecha efectiva, previsualización e idempotencia, tras reconstruir la cronología. No se toca producción.

## Pruebas propuestas
Unit de la función pura (exigible 0 / 20 entregadas sin pago = $46.000 / parcial / anticipo / anulada / caso $184.000+$46.000=$230.000); contrato de la ruta; test del componente; PDF; QA en navegador (admin, escritorio y móvil, recarga, camino adversarial).

## Aprobaciones pendientes
Maqueta `docs/agentes/maquetas/1185-sin-entrega-registrada/` (escritorio + móvil, carga y error; confirmación no aplica por ser solo lectura), rótulo exacto y opción 3.

## Adenda · verificación de solo lectura en BD (10-12-2026, sin identificadores)
- HECHO: de los 4 pedidos del caso, 3 están ENTREGADOS con exigible registrado (suma $184.000). El 4.º (20 pedidas, 0 entregadas) está PENDIENTE, **programado para entrega el 10-12 ~12:00 (Bogotá)**, sin repartidor ni embarque, sin ningún cambio desde que se creó.
- HECHO: el pedido que el PO citó como «el del caso» **sí tiene entrega registrada** (20/20, registrada en ~0,5 s tras el toque, 1 `EntregaExigible`). No es el pedido pendiente: el pendiente es otro, creado ~4 h antes de abrir el issue.
- HECHO: en 35 días, mediana de latencia entre el toque de entrega y el registro = 0,1 s; solo 3 de ~1.100 exigibles se registraron con >10 min de retraso. La sincronización lenta NO es sistémica.
- HECHO: 11 pedidos ENTREGADOS en 35 días no tienen fila `EntregaExigible`; `calcularExigibleVigente` (`entregas-exigibles.ts:109`) usa el saldo cuando `estadoEntrega=ENTREGADO`, por lo que su deuda sí se cuenta. No hay deuda perdida por esa vía.
- No existen tablas de auditoría/sync en BD; no hay forma de reconstruir si hubo un intento de entrega fallido para el pedido pendiente.
- CONCLUSIÓN: no se halló un defecto profundo. Explicación más simple y compatible: la entrega física se hizo antes de lo programado (o por fuera de la app) y aún no se registró. Pendiente confirmar con el PO qué pedido/factura vio.
