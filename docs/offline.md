# Modo sin conexión (offline-first)

## Causa encontrada

Las pantallas cargaban sus datos directamente desde Supabase (consultas y RPC en `pwa/src/realData.js`, `pwa/src/realOrders.js`, `pwa/src/realArqueos.js`, `pwa/src/auth.js` y las pantallas). Cuando no había conexión, esas lecturas fallaban y la interfaz mostraba errores de carga (por ejemplo, en Operaciones: "No se pudieron cargar las tasas/monedas"). Además:

- La sesión real se guardaba en `localStorage`, pero `App.jsx` podía borrarla al restaurar si `supabase.auth.getSession()` devolvía sin sesión (por ejemplo por un fallo de red), y `handleActivated` cerraba sesión ante cualquier fallo de relectura.
- El service worker (`pwa/public/sw.js`) solo precacheaba el shell (index, `assets/app.js`, `assets/index.css`, manifest e icono) y no cubría bien la recarga de navegación sin conexión. No cacheaba datos de Supabase.
- Las escrituras ya usaban cola de sincronización (`pwa/src/syncQueue.js`) con clave de idempotencia, pero las lecturas no tenían copia local.

## Qué se guarda ahora en el equipo

Se agregó `pwa/src/offlineCache.js`, una caché local persistente y versionada en `localStorage`:

- Clave aislada por usuario + organización + recurso + parámetros.
- Cada entrada guarda `{ guardadoEn, datos }` con fecha/hora.
- Solo se guardan lecturas de datos de negocio (saldos, tasas, monedas, órdenes, solicitudes, arqueos, reportes/historial, estado de activación y códigos de administración visibles al administrador).
- La caché de un usuario se borra al cerrar sesión explícitamente (privacidad en equipo compartido). Nunca se borra por estar sin conexión.
- Las respuestas de Supabase **no** se cachean en el service worker; los datos los maneja la caché de la app.

## Cómo funciona

- **Con conexión:** la app pide datos a Supabase, guarda la copia local y muestra datos frescos.
- **Sin conexión o fallo de red/tiempo agotado:** la app devuelve la última copia buena y muestra un aviso claro con la fecha/hora de la última actualización.
- **Error real del servidor** (RLS, validación, código de Supabase): no se enmascara con la copia; se muestra el error real.
- **Sin copia y sin conexión:** se muestra un mensaje claro indicando que hace falta conectarse una primera vez para cargar esos datos.
- Las lecturas tienen tiempo de espera razonable para evitar cargas infinitas.

## Qué se puede hacer sin conexión

Siempre que esos datos se hayan cargado antes con conexión:

- Abrir y recargar la app sin que se cierre la sesión.
- Ver saldos, tasas, monedas, trabajadores, órdenes, solicitudes, arqueos e historial/reportes según el rol.
- Registrar compra/venta de divisas (queda pendiente de enviar).
- Crear órdenes, confirmar entrega, marcar "No se pudo" y cancelar (queda pendiente).
- Solicitar fondo y resolver solicitudes (queda pendiente).
- Registrar arqueo/cierre de caja (queda pendiente).

Lo hecho sin conexión aparece marcado como **"Pendiente de enviar"** y se envía automáticamente al volver la conexión. La cola usa idempotencia por identificador para no duplicar al reconectar.

## Qué sigue necesitando conexión

- Iniciar sesión y registro.
- Activar la cuenta con código.
- Acciones de administración/caja central que cambian configuración en servidor: depositar/retirar en caja central, cambiar tasas, invitar trabajadores.
- La primera carga de datos (cuando todavía no hay copia guardada).

Cuando una acción necesita conexión, la app muestra un mensaje claro en español y el resto de la app sigue disponible con los datos guardados.

## Aviso en pantalla

Cuando no hay conexión o se muestran datos guardados, aparece un aviso:

> "Sin conexión. Mostrando los datos de la última vez que hubo conexión (fecha y hora). Lo que hagas se guardará en este equipo y se enviará al volver la conexión."

También se muestra cuántos cambios están pendientes de enviar. Al volver la conexión, la cola se sincroniza automáticamente y los datos se refrescan.

## Service worker

`pwa/public/sw.js` se actualizó a `fondo-shell-v9`. Cachea el shell de la app (navegación con respaldo a `index.html`, y recursos estáticos con actualización en segundo plano). No cachea respuestas de Supabase.

## Cómo ejecutar la prueba

### Pruebas unitarias (caché)

```bash
cd pwa
npm run test
```

### Build

```bash
cd pwa
npm run build
```

### Prueba E2E offline (Playwright)

Script: `pwa/tests/offline.e2e.mjs`. Workflow: `.github/workflows/probar-offline.yml` (ejecución manual `workflow_dispatch`).

El workflow instala Playwright/Chromium y ejecuta:

```bash
cd pwa
node tests/offline.e2e.mjs
```

Variables de entorno (las pasa el workflow):
- `MODO`: `reproducir` o `completo`.
- `APP_URL`: URL publicada de la app.
- `JEFE_CORREO`, `JEFE_CLAVE`: credenciales de prueba (solo modo completo).
- `TRABAJADOR_TELEFONO`, `TRABAJADOR_PIN`, `CODIGO_INVITACION`: datos de prueba del trabajador (solo modo completo).

El modo `reproducir` registra un usuario de prueba, carga pantallas con conexión, pasa a sin conexión, recarga y verifica que cada pantalla cargue sin error. El modo `completo` además valida operaciones pendientes sin conexión y su sincronización al volver la conexión.
