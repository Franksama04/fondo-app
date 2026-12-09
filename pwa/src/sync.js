import {
  SYNC_STATUS,
  loadSyncQueue,
  markItemPendingWithError,
  markItemSynced,
  markItemAsError,
} from './syncQueue.js';

const TABLE_BY_TYPE = {
  operacion: 'operaciones',
  orden: 'ordenes',
};

// Las credenciales se leen únicamente de import.meta.env. Si faltan, no se
// intenta ninguna conexión y la cola permanece intacta.
export function getSupabaseConfig() {
  const env = import.meta.env || {};
  const url = typeof env.VITE_SUPABASE_URL === 'string' ? env.VITE_SUPABASE_URL.trim() : '';
  const anonKey =
    typeof env.VITE_SUPABASE_ANON_KEY === 'string'
      ? env.VITE_SUPABASE_ANON_KEY.trim()
      : '';

  if (!url || !anonKey) return null;

  return {
    url: url.replace(/\/+$/, ''),
    anonKey,
  };
}

function buildPayload(item) {
  return {
    ...item.data,
    id: item.data.id,
  };
}

async function sendQueueItem(item, config) {
  const table = TABLE_BY_TYPE[item.type];

  if (!table) {
    throw new Error(`Tipo de pendiente desconocido: ${item.type}`);
  }

  const response = await fetch(`${config.url}/rest/v1/${table}?on_conflict=id`, {
    method: 'POST',
    headers: {
      apikey: config.anonKey,
      Authorization: `Bearer ${config.anonKey}`,
      'Content-Type': 'application/json',
      // El id local es la clave de idempotencia: si ya existe, se actualiza,
      // nunca se inserta un duplicado.
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify(buildPayload(item)),
  });

  if (!response.ok) {
    let detail = '';

    try {
      detail = await response.text();
    } catch {
      // Sin cuerpo de respuesta legible; basta con el código HTTP.
    }

    const suffix = detail ? `: ${detail.slice(0, 160)}` : '';
    throw new Error(`HTTP ${response.status}${suffix}`);
  }
}

async function runSync() {
  const queue = loadSyncQueue();
  const config = getSupabaseConfig();

  if (!config) {
    return {
      configured: false,
      queue,
      attempted: 0,
      synced: 0,
      failed: 0,
      message: 'Sin conexión a Supabase: queda pendiente, nada se pierde',
    };
  }

  // Se captura la lista de pendientes de este intento. Los ítems que ya están
  // sincronizados nunca entran aquí y, por tanto, no se vuelven a enviar.
  const pendingIds = queue
    .filter((item) => item.status === SYNC_STATUS.PENDING)
    .map((item) => item.id);

  let currentQueue = queue;
  let synced = 0;
  let failed = 0;

  for (const itemId of pendingIds) {
    // Se relee la cola por si el ítem cambió de estado entre envíos.
    const current = loadSyncQueue().find((item) => item.id === itemId);

    if (!current || current.status !== SYNC_STATUS.PENDING) continue;

    try {
      await sendQueueItem(current, config);
      markItemSynced(itemId);
      synced += 1;
    } catch (error) {
      const message = error && error.message ? error.message : 'No se pudo sincronizar.';

      // Si el ítem no tiene datos utilizables se marca error; un fallo de red o
      // del servidor deja el ítem pendiente con el error para poder reintentar.
      if (!current.data || !current.data.id || !TABLE_BY_TYPE[current.type]) {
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
export function syncPendingItems() {
  if (activeSync) return activeSync;

  activeSync = runSync().finally(() => {
    activeSync = null;
  });

  return activeSync;
}
