/**
 * Cache local de lecturas (offline-first).
 *
 * - Almacenamiento persistente versionado en localStorage (datos pequeños),
 *   aislado por usuario + organización + recurso + parámetros.
 * - Si hay red: pide a Supabase y al tener éxito guarda la copia y devuelve
 *   datos frescos. Si la red tarda más de SLOW_NETWORK_MS y hay copia,
 *   devuelve la copia al momento y la petición sigue en segundo plano
 *   actualizando la copia: ninguna pantalla se queda en "cargando" con
 *   una conexión lenta. Las lecturas simultáneas del mismo recurso se
 *   comparten (una sola petición).
 * - Si no hay red o la petición falla por red/tiempo agotado: devuelve la
 *   última copia buena y marca el estado "datos de la última vez" (fecha).
 * - Si el servidor responde un error real (RLS, validación, código Supabase),
 *   NO se enmascara con la copia: se propaga el error.
 * - Si no hay copia y no hay red: error claro en español pidiendo una primera
 *   conexión.
 * - Al cerrar sesión explícitamente se borra la cache de ese usuario
 *   (privacidad en equipo compartido); nunca se borra por estar sin conexión.
 *
 * Las funciones aceptan un almacenamiento inyectable para pruebas (node --test).
 */

export const CACHE_VERSION = 1;
export const CACHE_PREFIX = 'fondo.cache.v1.';
export const CACHE_INDEX_PREFIX = 'fondo.cacheIndex.v1.';
export const OFFLINE_CACHE_EVENT = 'fondo-offline-cache';
export const OFFLINE_STATUS_EVENT = 'fondo-offline-status';

const DEFAULT_TIMEOUT_MS = 8000;
const SLOW_NETWORK_MS = 700;
// Con copia guardada, la pantalla abre AL INSTANTE con ella y la red
// refresca detrás (stale-while-revalidate). Dentro de esta ventana ni
// siquiera se pide a la red: entrar y cambiar de pantalla no gasta datos.
const DEFAULT_MAX_AGE_MS = 30000;

export const OFFLINE_NEED_CONNECTION_MESSAGE =
  'Necesitas conexión a internet la primera vez para cargar estos datos. Después podrás verlos sin conexión.';
export const OFFLINE_ACTION_MESSAGE =
  'Esta acción necesita conexión a internet. El resto de la app sigue disponible con los datos guardados.';
export const OFFLINE_SAVED_DATA_MESSAGE =
  'Sin conexión. Mostrando los datos de la última vez que hubo conexión.';

function getDefaultStorage() {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // ignore
  }
  return null;
}

function nowIso() {
  return new Date().toISOString();
}

function safeJsonParse(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function stableStringify(value) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function normalizeScope(scope) {
  const userId = typeof scope?.userId === 'string' ? scope.userId : 'anon';
  const orgId = typeof scope?.orgId === 'string' ? scope.orgId : 'none';
  return { userId, orgId };
}

function scopeKey(scope) {
  const s = normalizeScope(scope);
  return `${s.userId}::${s.orgId}`;
}

export function buildCacheKey({ scope, resource, params }) {
  const s = normalizeScope(scope);
  const p = stableStringify(params || {});
  return `${CACHE_PREFIX}${encodeURIComponent(s.userId)}.${encodeURIComponent(s.orgId)}.${encodeURIComponent(
    String(resource || 'unknown'),
  )}.${encodeURIComponent(p)}`;
}

function indexKey(scope) {
  return `${CACHE_INDEX_PREFIX}${encodeURIComponent(scopeKey(scope))}`;
}

function readIndex(storage, scope) {
  const raw = storage.getItem(indexKey(scope));
  const parsed = raw ? safeJsonParse(raw) : null;
  return Array.isArray(parsed) ? parsed.filter((k) => typeof k === 'string') : [];
}

function writeIndex(storage, scope, keys) {
  const unique = [...new Set(keys.filter((k) => typeof k === 'string'))];
  storage.setItem(indexKey(scope), JSON.stringify(unique));
}

function addToIndex(storage, scope, key) {
  const keys = readIndex(storage, scope);
  if (!keys.includes(key)) {
    keys.push(key);
    writeIndex(storage, scope, keys);
  }
}

export function readCacheEntry({ scope, resource, params, storage = getDefaultStorage() }) {
  if (!storage) return null;
  const key = buildCacheKey({ scope, resource, params });
  const raw = storage.getItem(key);
  if (!raw) return null;
  const parsed = safeJsonParse(raw);
  if (!parsed || parsed.v !== CACHE_VERSION || !('data' in parsed)) return null;
  return {
    key,
    savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : null,
    data: parsed.data,
  };
}

export function writeCacheEntry({ scope, resource, params, data, storage = getDefaultStorage() }) {
  if (!storage) return null;
  const key = buildCacheKey({ scope, resource, params });
  const entry = { v: CACHE_VERSION, savedAt: nowIso(), data };
  try {
    storage.setItem(key, JSON.stringify(entry));
    addToIndex(storage, scope, key);
  } catch {
    // Si el almacenamiento está lleno, no romper la app.
    return null;
  }
  return { key, savedAt: entry.savedAt, data };
}

export function clearCacheForScope({ scope, storage = getDefaultStorage() }) {
  if (!storage) return 0;
  const keys = readIndex(storage, scope);
  let removed = 0;
  for (const key of keys) {
    try {
      storage.removeItem(key);
      removed += 1;
    } catch {
      // ignore
    }
  }
  try {
    storage.removeItem(indexKey(scope));
  } catch {
    // ignore
  }
  return removed;
}

// Invalida recursos concretos de un alcance (p. ej. tras sincronizar
// una operación, los saldos guardados ya no valen). No toca el resto.
export function invalidateCachedResources({ scope, resources, storage = getDefaultStorage() }) {
  if (!storage || !Array.isArray(resources) || resources.length === 0) return 0;
  const wanted = new Set(resources.map((r) => encodeURIComponent(String(r))));
  const keys = readIndex(storage, scope);
  let removed = 0;
  const kept = [];
  for (const key of keys) {
    const parts = key.split('.');
    // fondo.cache.v1.<user>.<org>.<recurso>.<params>
    if (wanted.has(parts[5])) {
      try { storage.removeItem(key); removed += 1; } catch { kept.push(key); }
    } else {
      kept.push(key);
    }
  }
  try { writeIndex(storage, scope, kept); } catch { /* ignore */ }
  return removed;
}

export function clearAllAppCache({ storage = getDefaultStorage() }) {
  if (!storage) return 0;
  const toRemove = [];
  try {
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (typeof k === 'string' && (k.startsWith(CACHE_PREFIX) || k.startsWith(CACHE_INDEX_PREFIX))) {
        toRemove.push(k);
      }
    }
  } catch {
    return 0;
  }
  for (const k of toRemove) {
    try {
      storage.removeItem(k);
    } catch {
      // ignore
    }
  }
  return toRemove.length;
}

function isNavigatorOffline() {
  try {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  } catch {
    return false;
  }
}

export function isNetworkError(error) {
  if (!error) return false;
  if (error.name === 'AbortError') return true;
  if (error.name === 'TimeoutError') return true;
  if (error.isOfflineCache === true) return true;
  const message = String(error.message || error || '').toLowerCase();
  return (
    message.includes('failed to fetch') ||
    message.includes('networkerror') ||
    message.includes('network request failed') ||
    message.includes('load failed') ||
    message.includes('fetch failed') ||
    message.includes('sin conexión a supabase') ||
    message.includes('sin conexion a supabase') ||
    message.includes('timeout') ||
    message.includes('timed out') ||
    message.includes('aborted') ||
    message.includes('network')
  );
}

export function isServerError(error) {
  // Error de Supabase/servidor real: tiene código, status, o mensaje de negocio.
  if (!error || typeof error !== 'object') return false;
  if (isNetworkError(error)) return false;
  if (typeof error.code === 'string' && error.code) return true;
  if (typeof error.status === 'number' && error.status >= 400) return true;
  if (typeof error.statusCode === 'number' && error.statusCode >= 400) return true;
  // Los errores lanzados por nuestras funciones con mensajes de negocio/RLS
  // (no de red) se consideran del servidor.
  const message = String(error.message || '');
  if (!message) return false;
  // Si vino de supabase-js suele traer detalles; pero ya lo normalizamos a Error.
  // Heurística: si no parece de red, lo tratamos como error real del servidor/negocio.
  return !isNetworkError(error);
}

function makeOfflineError() {
  const err = new Error(OFFLINE_NEED_CONNECTION_MESSAGE);
  err.code = 'OFFLINE_NO_CACHE';
  err.isOfflineCache = true;
  return err;
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Tiempo de espera agotado al cargar ${label || 'datos'}.`);
      err.name = 'TimeoutError';
      reject(err);
    }, ms);
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

function emitEvent(name, detail) {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent(name, { detail }));
    }
  } catch {
    // ignore
  }
}

// Estado global en memoria (para el aviso en la UI).
let _offlineStatus = {
  offline: isNavigatorOffline(),
  usingCache: false,
  savedAt: null,
  resource: null,
  pendingCount: 0,
};

export function getOfflineStatus() {
  return { ..._offlineStatus };
}

export function reportOfflineStatus(patch) {
  _offlineStatus = { ..._offlineStatus, ...(patch || {}) };
  emitEvent(OFFLINE_STATUS_EVENT, getOfflineStatus());
  return getOfflineStatus();
}

export function reportCacheHit({ resource, savedAt }) {
  return reportOfflineStatus({
    usingCache: true,
    savedAt: savedAt || _offlineStatus.savedAt || null,
    resource: resource || _offlineStatus.resource || null,
  });
}

export function clearCacheHit() {
  // Mantiene offline/pendingCount, pero limpia marca de "mostrando copia".
  return reportOfflineStatus({ usingCache: false, savedAt: null, resource: null });
}

/**
 * Lectura cacheada.
 * @param {object} opts
 * @param {{userId?:string, orgId?:string}} opts.scope
 * @param {string} opts.resource
 * @param {any} [opts.params]
 * @param {() => Promise<any>} opts.fetcher  función que trae datos frescos (Supabase)
 * @param {Storage|null} [opts.storage]
 * @param {number} [opts.timeoutMs]
 * @param {boolean} [opts.forceNetwork] si true, no devuelve cache antes de intentar red
 * @returns {Promise<{data:any, fromCache:boolean, savedAt:string|null}>}
 */
// Peticiones en vuelo por clave: la precarga de App y la pantalla que
// se abre a la vez comparten una sola llamada a Supabase.
const inflightReads = new Map();

function fetchFreshShared(key, fetcher, timeoutMs, resource) {
  const existing = inflightReads.get(key);
  if (existing) return existing;
  const promise = withTimeout(fetcher(), timeoutMs, resource).finally(() => {
    if (inflightReads.get(key) === promise) inflightReads.delete(key);
  });
  inflightReads.set(key, promise);
  return promise;
}

export async function cachedRead({
  scope,
  resource,
  params,
  fetcher,
  storage = getDefaultStorage(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  forceNetwork = false,
  maxAgeMs = DEFAULT_MAX_AGE_MS,
}) {
  const entry = readCacheEntry({ scope, resource, params, storage });
  const offline = isNavigatorOffline();

  if (offline && !forceNetwork) {
    if (entry) {
      reportCacheHit({ resource, savedAt: entry.savedAt });
      return { data: entry.data, fromCache: true, savedAt: entry.savedAt };
    }
    throw makeOfflineError();
  }

  const key = buildCacheKey({ scope, resource, params });

  // Copia reciente: ni una petición. Copia vieja: se muestra ya y la
  // red refresca en segundo plano avisando con OFFLINE_CACHE_EVENT;
  // la pantalla que escucha recarga desde la copia ya fresca (dentro
  // de la ventana, sin otra petición). maxAgeMs=0 = red primero
  // (activación y panel de super admin), con copia si la red tarda.
  if (entry && !forceNetwork && maxAgeMs > 0) {
    const age = entry.savedAt ? Date.now() - new Date(entry.savedAt).getTime() : Infinity;
    if (!(age >= 0 && age < maxAgeMs)) {
      const bg = fetchFreshShared(key, fetcher, timeoutMs, resource);
      bg.then((data) => {
        const written = writeCacheEntry({ scope, resource, params, data, storage });
        emitEvent(OFFLINE_CACHE_EVENT, {
          type: 'fresh', resource, savedAt: written?.savedAt || nowIso(),
        });
      }).catch(() => { /* la copia sigue siendo la última buena */ });
    }
    reportCacheHit({ resource, savedAt: entry.savedAt });
    return { data: entry.data, fromCache: true, savedAt: entry.savedAt };
  }

  const freshPromise = fetchFreshShared(key, fetcher, timeoutMs, resource);

  if (entry && !forceNetwork) {
    const slow = new Promise((resolve) => {
      setTimeout(() => resolve('slow'), SLOW_NETWORK_MS);
    });
    const winner = await Promise.race([
      freshPromise.then(() => 'fresh', () => 'error'),
      slow,
    ]);
    if (winner === 'slow') {
      freshPromise
        .then((data) => {
          const written = writeCacheEntry({ scope, resource, params, data, storage });
          emitEvent(OFFLINE_CACHE_EVENT, {
            type: 'fresh', resource, savedAt: written?.savedAt || nowIso(),
          });
        })
        .catch(() => {});
      reportCacheHit({ resource, savedAt: entry.savedAt });
      return { data: entry.data, fromCache: true, savedAt: entry.savedAt };
    }
  }

  try {
    const data = await freshPromise;
    const written = writeCacheEntry({ scope, resource, params, data, storage });
    // Si llegó fresco, ya no estamos "mostrando copia" por este recurso.
    // (otros recursos podrían seguir en modo copia; el banner global se recalcula en App)
    reportOfflineStatus({ usingCache: false, offline: isNavigatorOffline() });
    emitEvent(OFFLINE_CACHE_EVENT, { type: 'fresh', resource, savedAt: written?.savedAt || nowIso() });
    return { data, fromCache: false, savedAt: written?.savedAt || nowIso() };
  } catch (error) {
    // Error real del servidor/negocio: no enmascarar.
    if (isServerError(error) && !isNetworkError(error)) {
      throw error;
    }
    // Fallo de red/timeout: usar copia si existe.
    if (entry) {
      reportCacheHit({ resource, savedAt: entry.savedAt });
      return { data: entry.data, fromCache: true, savedAt: entry.savedAt };
    }
    // Sin copia y sin red efectiva.
    if (isNavigatorOffline() || isNetworkError(error)) {
      throw makeOfflineError();
    }
    throw error;
  }
}

/**
 * Envuelve un lector async para que devuelva solo los datos (comodidad).
 */
export async function cachedReadData(opts) {
  const result = await cachedRead(opts);
  return result.data;
}

export function formatSavedAt(value) {
  if (!value) return '';
  try {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('es-ES');
  } catch {
    return '';
  }
}
