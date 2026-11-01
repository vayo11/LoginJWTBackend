# Fuentes Izipay Dev y receta de empaquetado
Rama prevista: delivery/izipay-dev-v3-20261101. Publicación pendiente de verificar integraciones externas; no activar CI.
Esta receta solo construye un ZIP local. No contacta Azure, ejecuta SQL, configura credenciales ni despliega.

## Preparar el PC
Usar checkout limpio del commit de entrega, Linux x64 (WSL2 sirve), Python3.12+, Node22.23.4 y npm de ese Node. Nunca copiar node_modules de Windows. Usar npm ci, sin actualizar dependencias. No colocar .env reales en el checkout.
Los scripts de instalación de dependencias bloqueadas pueden descargar o compilar módulos nativos; no desactivar TLS. Para compilar bcrypt se requieren herramientas de compilación y cabeceras Node22. No modificar lockfiles.

## Garantías y límites
Destino nuevo fuera del repositorio, sin sobrescribir archivos. Solo se empaquetan los archivos enumerados en reference-*.json.
Diferencia explícita respecto a los ZIP revisados: se excluyen enlaces de comandos node_modules/.bin y temporales del compilador bcrypt/build-tmp-napi-v3. La lista exacta está en non-runtime-exclusions.json. No son runtime; node server.js no los necesita. Se conserva bcrypt_lib.node.
Se rechazan symlinks y rutas fuera del árbol. Código, lockfiles y dependencias JS deben coincidir con hashes revisados. Solo node_modules/.package-lock.json puede variar como metadata de instalación; queda registrado.
Un .node reconstruido distinto falla por defecto. Tras revisar y probar los binarios, --allow-native-rebuild permite registrar esas diferencias y comprueba carga del módulo. Esa comprobación NO sustituye pruebas funcionales/ABI en Azure.
El SHA del ZIP nuevo no tiene que coincidir con el anterior: timestamps fijos, metadata nueva y exclusiones explícitas. Comparar hashes de contenido, lockfiles, configuración y pruebas. No modificar manifiestos para ocultar diferencias.

## Antes de Azure
Verificar revisión independiente, commit descargado, rollback por servicio y aprobación específica de despliegue/reinicio/settings. Mantener pagos y revisión desactivados, con perfil payments-dev y STARTUP_INITIALIZE_ENABLED=false, STARTUP_WORKERS_ENABLED=false.
Las cuatro tablas aa_izipay_intents/events/transactions/resolutions YA fueron creadas en Dev por el operador autorizado. NO volver a ejecutar migraciones ni inicializadores. Preservar aa_payment_activations y todo historial.
La receta no valida Azure real, credenciales TEST, captura, 3DS ni IPN. No activar producción ni cobrar.

## Comandos desde la raíz del checkout
    node --version
    npm ci
    node --test test/*.test.js
    python3 delivery/package-dev.py --output ../SERVICE-Dev.zip

Sustituir SERVICE por el nombre del repositorio. Solo fuentes runtime y dependencias permitidas van al ZIP; docs/tests permanecen en la rama. Inicio: npm start.
Pruebas MySQL/arranque integrado requieren una base local efímera y fixtures sintéticos. Sin ella se reportan omitidas, nunca aprobadas. No ejecutarlas contra Dev/producción.

El recibo registra base_commit y working_tree_dirty; no atribuye cambios locales al HEAD. Construir para despliegue desde el commit de entrega limpio.
