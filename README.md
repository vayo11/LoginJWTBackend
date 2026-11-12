# LoginJWTBackend: base de producción recuperada el 12/11/2026

Este repositorio contiene los archivos fuente de `wwwroot` recuperados en solo lectura de Azure App Service LoginJWTBackend. No se modificó producción. El manifiesto `docs/production-baseline-20261112/files.json` identifica los archivos recuperados y sus hashes.

## Preparación local

1. Usar Node 22, conforme al manifiesto del servicio productivo.
2. Copiar `.env.example` a `.env` y completar exclusivamente recursos de desarrollo: MySQL con TLS, Redis, secretos JWT y los servicios opcionales que se vayan a habilitar.
3. Revisar dependencias y ejecutar `npm ci --ignore-scripts`. No se incluyeron `node_modules` ni credenciales.
4. **El código actual requiere configuración Phase1 externa**. El arranque contiene `configureHost` y exige `--phase1-config` con ruta absoluta, lista de hashes y evidencia válida para el entorno. No se han eliminado estas comprobaciones. `npm start` sin esa configuración no basta.
5. Una vez preparada y validada la configuración aislada: `node server.js --phase1-config <RUTA_ABSOLUTA_CONFIG_LOCAL>`.

No copiar evidencia productiva como si validara otro entorno. El arranque también verifica la base de datos; no se incluye un esquema completo ni datos de pacientes. El código de registro, onboarding y comunicaciones puede escribir datos y emitir mensajes cuando se usa. No iniciar con destinos de producción para probar esta copia.

## Alcance y comprobaciones

Se preservó el código desplegado. `.env.example` fue regenerado sin valores reales. Se conservaron documentación y pruebas históricas útiles, y el Jenkinsfile de producción se guardó solo como referencia inactiva en `docs/production-baseline-20261112/`.

Se comprobó sintaxis con `node --check`, que no inicia servidores. No se ejecutó la aplicación, no se contactaron bases de datos ni proveedores y no se probaron registros, mensajes o pagos. El resultado detallado está en `syntax-check.json`. Las pruebas de integración y la configuración externa siguen pendientes.
