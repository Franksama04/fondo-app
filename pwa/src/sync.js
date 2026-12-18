import {
  SYNC_STATUS,
  loadSyncQueue,
  markItemPendingWithError,
  markItemSynced,
  markItemAsError,
} from './syncQueue.js';
import { replayPendingOperation } from './realOperations.js';
import { replayPendingOrderItem } from './realOrders.js';
import { hasSupabase } from './supabase.js';

// Sincronización real: los pendientes se reenvían por las RPC de Supabase,
// nunca escribiendo directo en las tablas. Las RPC son idempotentes por
// id: reintentar un pendiente nunca lo duplica.
// Las órdenes locales viejas (tipo 'orden', del sistema de ejemplo) aún no
// tienen RPC de reenvío: quedan pendientes y se avisa, no se borran ni se
// inventa un envío por REST que la base rechazaría.
async function sendQueueItem(item) {
  if (item.type === 'operacion') {
    return replayPendingOperation(item);
  }

  if (
    item.type === 'orden_crear' ||
    item.type === 'orden_confirmar' ||
    item.type === 'orden_fallida' ||
    item.type === 'orden_cancelar' ||
    item.type === 'compra_trabajador' ||
    item.type === 'solicitud_fondo' ||
    item.type === 'resolver_fondo'
  ) {
    return replayPendingOrderItem(item);
  }

  if (item.type === 'arqueo') {
    // Registro de una versión anterior: ya no hay cierres de caja en el
    // modelo, así que no se envía. Queda guardado en el equipo, sin
    // borrarse, y el resto de pendientes sigue su curso.
    throw new Error(
      'Este registro es de la versión anterior y ya no se envía. Sigue guardado en este equipo.',
    );
  }

  throw new Error(
    'Este pendiente es de una orden local de ejemplo y aún no se puede sincronizar con la nube. Sigue guardado, no se pierde.',
  );
}

async function runSync({ force = false } = {}) {
  const queue = loadSyncQueue();

  if (!hasSupabase || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return {
      configured: false,
      queue,
      attempted: 0,
      synced: 0,
      failed: 0,
      message: 'Sin conexión: los cambios siguen pendientes en este equipo. Se enviarán solos cuando vuelva internet.',
    };
  }

  const now = Date.now();
  const pendingIds = queue
    .filter((item) => item.status === SYNC_STATUS.PENDING)
    .filter((item) => force || !item.nextAttemptAt || new Date(item.nextAttemptAt).getTime() <= now)
    .map((item) => item.id);

  let currentQueue = queue;
  let synced = 0;
  let failed = 0;

  for (const itemId of pendingIds) {
    const current = loadSyncQueue().find((item) => item.id === itemId);

    if (!current || current.status !== SYNC_STATUS.PENDING) continue;

    try {
      await sendQueueItem(current);
      markItemSynced(itemId);
      synced += 1;
    } catch (error) {
      const message = error && error.message ? error.message : 'No se pudo sincronizar.';

      // Las órdenes locales viejas no son un error de red: se dejan
      // pendientes con su mensaje, sin marcarlas como error definitivo.
      if (current.type === 'orden') {
        markItemPendingWithError(itemId, message);
      } else if (!current.data || !current.data.id) {
        markItemAsError(itemId, message);
      } else {
        markItemPendingWithError(itemId, message);
      }

      failed += 1;
    }

    currentQueue = loadSyncQueue();
  }

  const pending = currentQueue.filter(
    (item) => item.status === SYNC_STATUS.PENDING,
  ).length;

  let message;

  if (failed === 0) {
    message = `Sincronización completa: ${synced} enviado(s), ${pending} pendiente(s).`;
  } else if (synced === 0) {
    message = `No se pudo sincronizar: ${failed} con error. Siguen pendientes y nada se pierde.`;
  } else {
    message = `Sincronización parcial: ${synced} enviado(s), ${failed} con error, ${pending} pendiente(s).`;
  }

  return {
    configured: true,
    queue: currentQueue,
    attempted: pendingIds.length,
    synced,
    failed,
    message,
  };
}

let activeSync = null;

// Evita dos envíos simultáneos si se pulsa el botón varias veces seguidas.
export function syncPendingItems(options) {
  if (activeSync) return activeSync;

  activeSync = runSync(options).finally(() => {
    activeSync = null;
  });

  return activeSync;
}
