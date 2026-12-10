# QA en navegador · #1185 «Sin entrega registrada» (resumen de facturas)

- Estado: **PASÓ** (QA local; aún sin PR, al abrirlo se copia a `.qa/pr-<N>.md`).
- Herramienta: agent-browser 0.45.0 sobre Chromium; app local `next dev` (puerto 3000), Postgres local con datos sintéticos (NO producción).
- Rol: ADMIN (`admin`, seed local). Dispositivos: escritorio 1280×900 y móvil 390×844.
- Datos sintéticos: 3 facturas con entrega registrada (92.000 + 46.000 + 46.000), 1 sin ninguna entrega (20 pedidas / 0 entregadas) y 1 adversarial (10 de 20 entregadas, anticipo 23.000 que cubre lo entregado).

| # | Recorrido | Resultado observado |
|---|---|---|
| 1 | Escritorio: login → Resumen → Por cobrar | Saldo $184.000; «Facturas con deuda 3»; «Sin entrega registrada 1»; tarjeta del 4.º en gris con aviso «20 × Paca Agua; 0 entregadas… se sumarán $46.000»; suma «de las 3 con deuda (+1 sin entrega registrada)». La adversarial (parcial cubierta por anticipo) NO lleva el rótulo: «Pago parcial · 50%». |
| 2 | Recarga | Persiste el rótulo y las cifras. |
| 3 | Móvil 390×844 | Sin desborde horizontal (scrollWidth 390); tarjeta, aviso y suma legibles. |
| 4 | Después: registrar entrega del 4.º (simulada en BD local) y recargar | Saldo $230.000; «Facturas con deuda 4»; el rótulo desaparece; «Suma de las 4 con deuda». |
| 5 | PDF y API desde la sesión | PDF 200 `application/pdf` (`%PDF-`); API: `totales{conDeuda:3, sinEntrega:1}` y `sinEntregaRegistrada` solo en la factura sin entrega. |

Observación: al recargar aparece el modal «Base de Caja» de la app (ajeno a este cambio); se cerró con «Ahora no».
No probado: rol ASISTENTE/CONTADOR (permisos sin cambios), conectividad intermitente, renderizado visual del PDF (se verificó que se genera, no su aspecto), producción.
Capturas (locales, no versionadas si `.qa/*.png` está ignorado): `escritorio-antes.png`, `movil-antes.png`, `movil-suma.png`. Las cifras «después» se verificaron por texto (la captura quedó tapada por el modal de la app y se descartó).
