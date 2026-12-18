import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCacheKey,
  cachedRead,
  clearCacheForScope,
  readCacheEntry,
  writeCacheEntry,
  OFFLINE_NEED_CONNECTION_MESSAGE,
  invalidateCachedResources,
} from './offlineCache.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    key(index) {
      return [...map.keys()][index] ?? null;
    },
    get length() {
      return map.size;
    },
    _dump() {
      return new Map(map);
    },
  };
}

const scopeA = { userId: 'user-a', orgId: 'org-1' };
const scopeB = { userId: 'user-b', orgId: 'org-1' };

test('buildCacheKey aísla por usuario, org, recurso y parámetros', () => {
  const k1 = buildCacheKey({ scope: scopeA, resource: 'balances', params: { x: 1 } });
  const k2 = buildCacheKey({ scope: scopeB, resource: 'balances', params: { x: 1 } });
  const k3 = buildCacheKey({ scope: scopeA, resource: 'orders', params: { x: 1 } });
  const k4 = buildCacheKey({ scope: scopeA, resource: 'balances', params: { x: 2 } });
  const k5 = buildCacheKey({ scope: { userId: 'user-a', orgId: 'org-2' }, resource: 'balances', params: { x: 1 } });
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);
  assert.notEqual(k1, k4);
  assert.notEqual(k1, k5);
});

test('éxito de red guarda copia y devuelve datos frescos', async () => {
  const storage = createMemoryStorage();
  const result = await cachedRead({
    scope: scopeA,
    resource: 'balances',
    params: {},
    fetcher: async () => [{ moneda: 'USD', saldo: 100 }],
    storage,
  });
  assert.equal(result.fromCache, false);
  assert.deepEqual(result.data, [{ moneda: 'USD', saldo: 100 }]);
  assert.ok(result.savedAt);

  const entry = readCacheEntry({ scope: scopeA, resource: 'balances', params: {}, storage });
  assert.ok(entry);
  assert.deepEqual(entry.data, [{ moneda: 'USD', saldo: 100 }]);
  assert.equal(entry.savedAt, result.savedAt);
});

test('fallo de red devuelve la última copia buena con fecha', async () => {
  const storage = createMemoryStorage();
  const first = await cachedRead({
    scope: scopeA,
    resource: 'rates',
    params: { moneda: 'USD' },
    fetcher: async () => ({ compra: 400, venta: 420 }),
    storage,
  });

  const result = await cachedRead({
    scope: scopeA,
    resource: 'rates',
    params: { moneda: 'USD' },
    fetcher: async () => {
      throw new TypeError('Failed to fetch');
    },
    storage,
  });

  assert.equal(result.fromCache, true);
  assert.deepEqual(result.data, { compra: 400, venta: 420 });
  assert.equal(result.savedAt, first.savedAt);
});

test('red primero (maxAgeMs 0): error real del servidor no se enmascara con la copia', async () => {
  const storage = createMemoryStorage();
  await cachedRead({
    scope: scopeA,
    resource: 'orders',
    params: {},
    fetcher: async () => [{ id: 1 }],
    storage,
  });

  await assert.rejects(
    () =>
      cachedRead({
        scope: scopeA,
        resource: 'orders',
        params: {},
        maxAgeMs: 0,
        fetcher: async () => {
          const err = new Error('permiso denegado por RLS');
          err.code = '42501';
          throw err;
        },
        storage,
      }),
    (err) => {
      assert.equal(err.code, '42501');
      assert.match(err.message, /permiso denegado/i);
      return true;
    },
  );
});

test('sin copia y sin red da error claro en español', async () => {
  const storage = createMemoryStorage();
  await assert.rejects(
    () =>
      cachedRead({
        scope: scopeA,
        resource: 'balances',
        params: {},
        fetcher: async () => {
          throw new TypeError('Failed to fetch');
        },
        storage,
      }),
    (err) => {
      assert.equal(err.message, OFFLINE_NEED_CONNECTION_MESSAGE);
      assert.equal(err.code, 'OFFLINE_NO_CACHE');
      return true;
    },
  );
});

test('sin copia y offline da error claro en español', async () => {
  const storage = createMemoryStorage();
  const original = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
  try {
    await assert.rejects(
      () =>
        cachedRead({
          scope: scopeA,
          resource: 'monedas',
          params: {},
          fetcher: async () => ['no debe llamarse'],
          storage,
        }),
      (err) => {
        assert.equal(err.message, OFFLINE_NEED_CONNECTION_MESSAGE);
        return true;
      },
    );
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: original, configurable: true });
  }
});

test('aísla datos por usuario y borrar sesión borra solo ese usuario', async () => {
  const storage = createMemoryStorage();
  await cachedRead({ scope: scopeA, resource: 'balances', params: {}, fetcher: async () => ({ a: 1 }), storage });
  await cachedRead({ scope: scopeB, resource: 'balances', params: {}, fetcher: async () => ({ b: 2 }), storage });

  const entryA = readCacheEntry({ scope: scopeA, resource: 'balances', params: {}, storage });
  const entryB = readCacheEntry({ scope: scopeB, resource: 'balances', params: {}, storage });
  assert.deepEqual(entryA.data, { a: 1 });
  assert.deepEqual(entryB.data, { b: 2 });

  const removed = clearCacheForScope({ scope: scopeA, storage });
  assert.ok(removed >= 1);

  const afterA = readCacheEntry({ scope: scopeA, resource: 'balances', params: {}, storage });
  const afterB = readCacheEntry({ scope: scopeB, resource: 'balances', params: {}, storage });
  assert.equal(afterA, null);
  assert.deepEqual(afterB.data, { b: 2 });
});

test('writeCacheEntry guarda estructura versionada con fecha', () => {
  const storage = createMemoryStorage();
  const written = writeCacheEntry({ scope: scopeA, resource: 'monedas', params: {}, data: [{ id: 1 }], storage });
  assert.ok(written.savedAt);
  const entry = readCacheEntry({ scope: scopeA, resource: 'monedas', params: {}, storage });
  assert.deepEqual(entry.data, [{ id: 1 }]);
});

test('copia reciente: cero peticiones; copia vieja: inmediata y refresca detrás', async () => {
  const storage = createMemoryStorage();
  writeCacheEntry({ scope: scopeA, resource: 'balances', params: {}, data: [{ saldo: 1 }], storage });
  let calls = 0;
  const recent = await cachedRead({
    scope: scopeA, resource: 'balances', params: {}, storage,
    fetcher: async () => { calls += 1; return [{ saldo: 2 }]; },
  });
  assert.equal(recent.fromCache, true);
  assert.equal(calls, 0);

  // Envejecer la copia a mano y comprobar respuesta inmediata + refresco.
  const key = buildCacheKey({ scope: scopeA, resource: 'balances', params: {} });
  const entry = JSON.parse(storage.getItem(key));
  entry.savedAt = new Date(Date.now() - 60000).toISOString();
  storage.setItem(key, JSON.stringify(entry));
  const started = Date.now();
  const stale = await cachedRead({
    scope: scopeA, resource: 'balances', params: {}, storage,
    fetcher: () => new Promise((resolve) => setTimeout(() => resolve([{ saldo: 3 }]), 300)),
  });
  assert.equal(stale.fromCache, true);
  assert.deepEqual(stale.data, [{ saldo: 1 }]);
  assert.ok(Date.now() - started < 200, 'debía responder al instante con la copia');
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(
    readCacheEntry({ scope: scopeA, resource: 'balances', params: {}, storage }).data,
    [{ saldo: 3 }],
  );
});

test('invalidateCachedResources borra solo los recursos pedidos', () => {
  const storage = createMemoryStorage();
  writeCacheEntry({ scope: scopeA, resource: 'balances', params: {}, data: [1], storage });
  writeCacheEntry({ scope: scopeA, resource: 'orders', params: { role: 'jefe' }, data: [2], storage });
  writeCacheEntry({ scope: scopeA, resource: 'monedas', params: {}, data: [3], storage });
  const removed = invalidateCachedResources({ scope: scopeA, resources: ['balances', 'orders'], storage });
  assert.equal(removed, 2);
  assert.equal(readCacheEntry({ scope: scopeA, resource: 'balances', params: {}, storage }), null);
  assert.ok(readCacheEntry({ scope: scopeA, resource: 'monedas', params: {}, storage }));
});
