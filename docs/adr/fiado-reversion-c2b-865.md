# #865 C2b-B — reversión compensatoria de una recuperación acreditada

Estado: estructura persistente inactiva, contrato puro y guardas del reporte; confirmación bloqueada hasta completar fuente contable, saldo neto y certificación. Base local C2b-A; no fusionar ni publicar una rama apilada. Esperar certificación de A en dev y adaptar B a su versión exacta.

## Decisiones vigentes
- 7264300403 excluye deshacer un traslado consumado y devolver dinero mediante el sistema de traslados; las excepciones monetarias se resuelven por fuera.
- 7855336287 exige reversión autorizada del abono, append-only, vínculo exacto y saldo neto, sin modificar factura de cliente o cierre histórico. 7855444385 y 7855901390 distinguen rectificación de devolución efectiva, conservan medios/fechas/procedencia y exigen evidencia y contabilización única.
- Una solicitud o declaración de devolución no es devolución acreditada. No crear otro motor de caja ni un desembolso automático. La corrección técnica de una transacción fallida es rollback, no un reverso.
- C2b-A deja congelada la fuente de pago. B no habilita cambios a la fuente original, ni a C1 ni a traslados/reasignaciones que carezcan de una política expresamente decidida.

## Protocolo de evidencia y atomicidad
1. Reporte sin efecto monetario o de saldo, sobre la confirmación C2a o línea exacta C2b (XOR); misma raíz, importe máximo recuperado por ese original menos reversos, fuente de corrección única, fecha efectiva, evidencia original/corrección, actor y solicitud idempotente.
2. Confirmación con autorización y evidencia de corrección independiente. La referencia contable debe ser única y verificada contra el flujo efectivamente registrado. No aceptar un booleano de API, texto libre o comprobante de pago sin acreditación. Diferenciar RECTIFICACION_SIN_MOVIMIENTO y RESTITUCION_EFECTIVA. En laboratorio únicamente, fuente sintética aislada, compuertas CHECK(false) abiertas en rollback; adaptador de producto falla cerrado mientras no existe verificación D10 y de la fuente monetaria.
3. Bajo CIERRE → RECOVERY_SOURCE → OBLIGACION → DEUDA_TRABAJADOR, releer saldo y original, verificar autorización, fechas reales y jornada actual abierta; el reporte no altera el saldo. Confirmación atómica con evento inmutable, auditoría y saldo anterior/resultante. Límite por original y saldo de la raíz. Repetición exacta devuelve el mismo evento; otro contenido no reutiliza clave/soporte. No reactivar responsables.
4. El lector histórico valida cada recuperación y reversión con su nexo y fuente; neto = abonos confirmados + retenciones pagadas − reversos acreditados. Principal = neto + pendiente. Caja solo consume el movimiento real ya acreditado una vez, no el reverso como otro ingreso/egreso; se preservan snapshots y factura pagada. Las lecturas antiguas no deben declarar la recuperación bruta como neta.
5. Pruebas con 23.000/10.000/13.000 y reverso exacto a 23.000; repetidos, parciales, cargos/reversiones cruzados, otros responsables, montos excesivos, evidencias inválidas y fechas cerradas. Competencia C2a, C2b y reversión bajo el mismo lock; conservar Caja, nómina, cartera, cierres, informes y deuda ordinaria. Los casos sin fuente contable verificada deben quedar en revisión, no modificar deuda.

No se considera lista la reversión ni se autoriza activar #865 con este documento. La semántica de una restitución de dinero fuera del procedimiento actual requiere fuente concreta validada antes de permitir un movimiento real.

## Fuente de ensayo (no productiva)
La confirmación sintética requiere dos referencias independientes de Historial en el laboratorio exacto: autorización QA y soporte contable QA ligado al reporte, raíz, importe, clase, hash, fecha y clave. No es un desembolso real. La actualización del saldo exige evento, auditoría y saldo neto agregado; se impide la reaplicación de una transición anterior. Ambos CHECK(false), ausencia de endpoint y rechazo del lector fuera de QA se conservan. Falta sustituir la fuente de ensayo por una fuente real acreditada antes de una futura activación.
