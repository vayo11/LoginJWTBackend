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

## Error `EXPLICIT_PHASE1_CONFIG_REQUIRED` en Windows

`node server` y `npm start` sin argumentos no seleccionan el archivo externo requerido. No es un error de Express ni se corrige cambiando Node. Este proyecto declara Node 22.x; usar esa versión para reproducir el entorno soportado.

El siguiente comando es válido **solo cuando ya existe una configuración Phase1 validada para la base de datos y los servicios de desarrollo**. La ruta es un ejemplo: reemplazarla por el archivo real, no por un archivo de producción.

```powershell
$config = (Resolve-Path -LiteralPath 'D:\AutismoAmigo-local\phase1\config.local.json' -ErrorAction Stop).Path
node .\server.js --phase1-config $config
# Alternativa equivalente:
# npm start -- --phase1-config $config
```

La configuración NO se obtiene copiando `.env.example`. `.env` define conexiones; `--phase1-config` selecciona el contrato de integridad y activación. Si el archivo todavía no existe, el entorno local está pendiente de preparación y el comando anterior no lo crea.

Antes del arranque se deben validar recursos aislados de desarrollo: MySQL con su esquema/índices/restricciones Phase1, cobertura de cohortes coherente con `releaseDigest`, Redis y los servicios de comunicaciones habilitados. El JSON debe contener `version`, `releaseDigest`, `apps.login.files` (inventario SHA-256 de esta versión) y evidencia real de las comprobaciones exigidas por `assignmentPhase1/staged-phase1-host/preflight.cjs`. No marcar indicadores como verdaderos para omitir pruebas, no reutilizar evidencia productiva y no comentar `configureHost` o `verifyGlobal`.

Diagnóstico de errores posteriores:

- `ABSOLUTE_PHASE1_CONFIG_REQUIRED`: la ruta no es absoluta.
- `ENOENT`: la ruta seleccionada no existe.
- `PHASE1_ACTIVATION_EVIDENCE_INCOMPLETE` / `PHASE1_CUTOVER_EVIDENCE_INCOMPLETE`: faltan comprobaciones del entorno.
- `INSTALLED_RELEASE_HASH_MISMATCH`: el inventario no corresponde a los archivos locales. Revisar la versión, no omitir la verificación.
- `PHASE1_SCHEMA_STRUCTURAL_SUBSET_FAILED`: la base seleccionada no cumple el subconjunto de esquema requerido.

El arranque completo y la integración local requieren esos recursos; esta guía no afirma que hayan sido provisionados. Nunca apuntar el checkout local a producción para evitar estos errores.

## Diagnóstico local limitado (sin activar Phase1)

Existe un entrypoint separado para comprobar credenciales de una cuenta **activa y verificada** de desarrollo. No sustituye el sistema completo ni hace compatibles los tokens con otros backends. No inicia registro/onboarding, no envía correos, no accede a almacenamiento, no activa asignaciones, chat ni pagos. Las demás rutas devuelven 503. `server.js` y todos los controles Phase1 permanecen intactos.

Preparar un archivo privado fuera de Git con `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` y opcional `LOCAL_PORT=5050`. Solo se acepta localhost/127.0.0.1 o el servidor Dev `devautismoamigo11.mysql.database.azure.com` con base `autismoamigodev`. **No usar túneles locales a producción.** El archivo se analiza sin cargar `.env` ni heredar conexiones externas. Azure Dev usa verificación TLS. No publicar el archivo privado.

Desde la raíz del checkout, con dependencias instaladas:

```powershell
npm ci --ignore-scripts
$env:NODE_ENV = 'development'
$localEnv = (Resolve-Path -LiteralPath 'D:\AutismoAmigo-local\.env.local-only' -ErrorAction Stop).Path
node .\scripts\start-local-dev.cjs --local-only --local-env $localEnv
```

La ruta anterior es un ejemplo: usar el archivo privado preparado para el equipo. Escucha únicamente en `127.0.0.1:5050`; admite orígenes HTTP locales. Endpoints: `GET /health`, `POST /api/auth/login` (JSON email/password), `GET /api/auth/me` (Bearer del login local). Rechaza cuentas pendientes y no reanuda verificación. Solo ejecuta SELECT; no escribe usuarios. El token tiene audiencia local, caduca en 15 minutos y deja de funcionar al reiniciar. No se usa `JWT_SECRET` compartido. No conectar este token a las APIs productivas ni presentarlo como una sesión funcional del frontend completo.

Prueba focalizada: HTTP con Express/bcrypt/JWT reales y pool sintético, validando login/me, rechazo de contraseña incorrecta y cuenta pendiente/deshabilitada, ausencia de contraseña en respuestas, rutas de escritura 503 y rechazo de Host/Origin externos. Esta prueba no certifica el stack completo de desarrollo.
