### QA en navegador
- Estado: NO APLICA
- Build/SHA y entorno: ruta de servidor nueva (`POST /api/pedidos/[id]/trasladar-fiado`) sin ninguna pantalla que la llame y con la activación cerrada: responde 503 `TRASLADO_NO_ACTIVADO` antes de abrir ningún caso ni tocar dinero. Ningún usuario puede alcanzarla desde la interfaz.
- Herramienta: —
- Rol y datos: —
- Viewports: —
- Recorridos: 0/0
- Pasos: —
- Esperado / Observado: cobertura de integración contra PostgreSQL real por rol (403), cuerpo inválido (400) y activación cerrada (503 sin caso, deuda ni traslado), más prueba unitaria del traductor de errores. El recorrido en navegador se hará con la pantalla (F3b).
- Incidencia: ninguna.
