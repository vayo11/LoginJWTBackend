# Autismo Amigo · C01 (corte local)

Dos procesos independientes. **Identidad** valida un access token delegado v2 de Entra External ID y resuelve una cuenta ya vinculada con el par `tid + oid`. **Acceso** valida el token, resuelve la cuenta con Identidad y decide permisos de negocio para un niño. El cliente no suministra el rol ni el identificador de la persona que consulta. No se vinculan cuentas por correo ni se crean roles automáticamente.

Esta base no reemplaza aún el login en ningún frontend. Solo escucha en loopback; no uses estos archivos de prueba para guardar usuarios reales ni como base de producción. Entra gestiona el login; estos procesos no reciben contraseñas. No se usa SMS.

## Pruebas sin Azure (Node.js 22+)

Desde el directorio de este README:

```powershell
npm ci
npm test
```

Las pruebas levantan ambos servicios HTTP en puertos separados y generan claves/usuarios sintéticos. No contactan Azure.

## Conectar un tenant External ID de desarrollo (opcional)

1. En el tenant externo registra una **API** que emita access tokens v2 y exponga el scope delegado `access_as_user`. Registra también un cliente de pruebas (o el SPA de desarrollo), concédele ese scope y asócialo a un flujo de registro e inicio de sesión. Ver [configuración del flujo](https://learn.microsoft.com/en-us/entra/external-id/customers/how-to-user-flow-sign-up-sign-in-customers) y [metadata del tenant externo](https://learn.microsoft.com/en-us/entra/identity-platform/security-tokens).
2. Copia `.env.identity.example` a `.env.identity` y `.env.access.example` a `.env.access`. En ambos indica el host **ciamlogin.com**, ID del tenant, ID de la API y los IDs permitidos de los clientes de prueba separados por comas. No hay secretos de cliente en la API.
3. Para un usuario de prueba, agrega en una **copia local fuera de Git** del fixture de identidad un elemento con `tenantId`, `objectId` e `userId` ficticio. Agrega en una copia local de permisos `userId`, `childId`, `role` (parent/therapist) y `active` (booleano). Configura ambas rutas en los archivos .env. Con los fixtures versionados vacíos ningún usuario obtiene acceso.
4. Ejecuta `npm run identity` y `npm run access` en terminales distintas. Un cliente de prueba obtiene un **access token** para el scope de la API mediante el flujo interactivo de Entra. Prueba `GET http://127.0.0.1:5111/v1/identity/me` y `POST http://127.0.0.1:5112/v1/access/check` con ese Bearer token. El POST recibe JSON con `childId` y `action`; acciones del piloto: `child.profile.read`, `progress.read` y `record.read`. No guardes tokens en Git.

## Antes de cambiar el login actual

- Verificar el flujo con un token emitido por el tenant de desarrollo y luego integrar un frontend de desarrollo. Los contratos actuales y la base de usuarios están intactos.
- Cambiar los fixtures por persistencia propia, auditada y con restricciones únicas. Importar las asignaciones desde su fuente autorizada; decidir la política de migración de credenciales después de confirmar el proveedor anterior y el estado real de las cuentas.
- Hacer que cada API que entregue datos aplique la decisión en el servidor; una respuesta del endpoint no protege por sí sola las rutas antiguas. No usar este piloto como autorización para administrar roles.
- Mantenemos `develop` y `main` sin cambios. No se incluyen configuración de despliegue, datos reales, credenciales ni cambios en Azure.
