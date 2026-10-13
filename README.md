# LoginJWTBackend

API de autenticación y usuarios. Snapshot del código desplegado en Azure recuperado el 12 de octubre de 2026, sin historial Git ni configuración secreta.

## Preparación y ejecución

1. Usar Node 20 LTS, la versión configurada en Azure al recuperar el código; revisar soporte y compatibilidad antes de un despliegue nuevo.
2. Copiar `.env.example` a `.env` y completar solo recursos de desarrollo/prueba. Los valores vacíos son intencionales.
3. Revisar el código de inicio y después instalar dependencias con `npm ci`. Esta instalación no se ejecutó durante la recuperación.
4. Iniciar manualmente con `npm start` únicamente cuando las dependencias y destinos estén configurados y autorizados.

No se adjunta un esquema completo de la base de datos ni datos de producción. Revisar las variables y valores de fallback antes de iniciar.

`REDIS_URL` es obligatoria para los consumidores Redis heredados: se quitó una credencial incrustada. Rotar la credencial anterior por separado; esta recuperación no cambió credenciales ni configuración de Azure. El Jenkinsfile histórico de AWS se conserva inactivo en `docs/legacy/Jenkinsfile.reference`.

## Verificación realizada

- 9 archivos JavaScript aprobados por `node --check`; el chequeo no ejecuta la aplicación.
- Archivos JSON legibles y dependencias raíz del lockfile coincidentes con `package.json`.
- Referencias locales estáticas: 0 sin resolver.
- No existe una suite automatizada de pruebas declarada en el manifiesto recuperado.
- Revisión de patrones de secretos, archivos privados y alcance de los cambios. No es una auditoría exhaustiva de seguridad ni de lógica clínica.

No se inició el servidor, no se conectó a bases/servicios de producción y no se desplegó. Las pruebas de integración, instalación de dependencias y funcionamiento completo quedan pendientes.

## Recuperación y seguridad

Se excluyeron `.env` reales, dependencias, logs, metadatos privados, copias duplicadas y datos personales. Los únicos ajustes funcionales intencionales son los cambios de configuración/privacidad enumerados en `RECOVERY.json`; los demás cambios son documentación y reglas de exclusión. Nunca guardar secretos reales ni datos de pacientes en Git.

## Ubicación en el primer ingreso de padres

La ampliación local incorpora catálogos versionados de Perú, Colombia y Chile,
validación de la ubicación y almacenamiento aditivo en `users.metadata`, sin
migraciones SQL. La ubicación se completa en la primera página del formulario
autenticado de dos páginas `/quick-profile`, después de crear cuenta o iniciar
sesión. La página pública de registro no solicita ubicación. El guardado
transaccional y la lectura privada `/api/auth/profile-location` usan únicamente
el ID del padre autenticado; los clientes antiguos pueden omitir el campo. Consultar [contrato y despliegue](docs/parent-registration-location.md)
y [atribución y licencias de los catálogos](data/LOCATION-NOTICE.md).

Pruebas aisladas, sin iniciar el servidor ni conectar recursos reales:
`node --test test/*.test.js`. No confundir su resultado con una prueba de registro
o persistencia en producción. El despliegue debe preservar la configuración
Redis actual según las instrucciones del documento de la funcionalidad.

Los nuevos catálogos usan una conexión Azure Managed Redis dedicada mediante
`LOCATION_REDIS_HOST`, `LOCATION_REDIS_PASSWORD` y puerto opcional 10000, con TLS
obligatorio. No se cambia la conexión heredada ni las claves de notificaciones.
Consultar [configuración y puesta en marcha segura](docs/location-redis-azure.md).
