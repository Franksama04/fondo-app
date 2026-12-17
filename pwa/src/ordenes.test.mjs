import test from 'node:test';
import assert from 'node:assert/strict';

// Stubs mínimos de navegador para syncQueue (localStorage + evento).
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
const dispatched = [];
globalThis.window = {
  dispatchEvent: (event) => {
    dispatched.push(event.type);
    return true;
  },
};
globalThis.CustomEvent = class CustomEvent {
  constructor(type) {
    this.type = type;
  }
};

const {
  parseTasaToCents,
  equivalenteCupCents,
  buildCreateOrderPayload,
} = await import('./realOrders.js');
const { enqueueSyncItem, loadSyncQueue, SYNC_QUEUE_EVENT } = await import(
  './syncQueue.js'
);
const { cachedRead, writeCacheEntry } = await import('./offlineCache.js');

test('tasa: parseo exacto y rechazos', () => {
  assert.equal(parseTasaToCents('960'), 96000);
  assert.equal(parseTasaToCents('960,50'), 96050);
  assert.equal(parseTasaToCents('0'), null);
  assert.equal(parseTasaToCents('-5'), null);
  assert.equal(parseTasaToCents(''), null);
  assert.equal(parseTasaToCents('960.505'), null);
});

test('equivalente CUP exacto en los ejemplos del caso de uso', () => {
  // 100 USD a 960 = 96.000 CUP; 80 USD a 940 = 75.200 CUP (centavos).
  assert.equal(equivalenteCupCents(10000, parseTasaToCents('960')), 9600000);
  assert.equal(equivalenteCupCents(8000, parseTasaToCents('940')), 7520000);
  assert.equal(equivalenteCupCents(10000, parseTasaToCents('960,50')), 9605000);
});

test('payload de venta lleva tipo, tasa y equivalente; entrega va sin tasa', () => {
  const venta = buildCreateOrderPayload({
    trabajadorId: 'w1',
    monedaId: 'usd',
    monedaCodigo: 'USD',
    montoCents: 10000,
    beneficiario: 'María',
    tipo: 'venta',
    tasaCents: parseTasaToCents('960'),
  });
  assert.equal(venta.tipo, 'venta');
  assert.equal(venta.tasa, 960);
  assert.equal(venta.equivalente_cup, 9600000);
  assert.equal(venta.beneficiario_telefono, null);

  const entrega = buildCreateOrderPayload({
    trabajadorId: 'w1',
    monedaId: 'usd',
    monedaCodigo: 'USD',
    montoCents: 5000,
    beneficiario: 'Pedro',
    tipo: 'entrega',
    tasaCents: parseTasaToCents('960'),
  });
  assert.equal(entrega.tipo, 'entrega');
  assert.equal(entrega.tasa, null);
  assert.equal(entrega.equivalente_cup, null);
});

test('encolar avisa para sincronizar solo y no duplica el mismo id', () => {
  store.clear();
  dispatched.length = 0;
  const payload = buildCreateOrderPayload({
    trabajadorId: 'w1',
    monedaId: 'usd',
    monedaCodigo: 'USD',
    montoCents: 10000,
    beneficiario: 'María',
    tipo: 'compra',
    tasaCents: parseTasaToCents('940'),
  });
  const item = enqueueSyncItem('orden_crear', payload);
  assert.ok(item);
  assert.deepEqual(dispatched, [SYNC_QUEUE_EVENT]);
  const again = enqueueSyncItem('orden_crear', payload);
  assert.equal(again.id, item.id);
  assert.equal(loadSyncQueue().length, 1);
  // El pendiente guarda tipo/tasa/equivalente para reenviar tal cual.
  assert.equal(loadSyncQueue()[0].data.tipo, 'compra');
  assert.equal(loadSyncQueue()[0].data.tasa, 940);
  assert.equal(loadSyncQueue()[0].data.equivalente_cup, 9400000);
});

test('red lenta con copia: devuelve la copia sin esperar a la red', async () => {
  const scope = { userId: 'u-lento', orgId: 'org-lenta' };
  writeCacheEntry({
    scope,
    resource: 'orders',
    params: {},
    data: [{ id: 'copia' }],
  });
  const started = Date.now();
  const result = await cachedRead({
    scope,
    resource: 'orders',
    params: {},
    timeoutMs: 30000,
    fetcher: () =>
      new Promise((resolve) => setTimeout(() => resolve([{ id: "fresco" }]), 4000)),
  });
  const elapsed = Date.now() - started;
  assert.equal(result.fromCache, true);
  assert.deepEqual(result.data, [{ id: 'copia' }]);
  assert.ok(elapsed < 6000, `tardó ${elapsed}ms, debía cortar a los ~2,5s`);
});
