import { supabase } from './supabase.js';
import { cachedReadData, isNetworkError } from './offlineCache.js';
import { loadActiveSession } from './session.js';

const READ_TIMEOUT_MS = 12000;

function getScope(scope) {
  if (scope && scope.userId) return scope;
  const session = loadActiveSession();
  if (session?.userId) return { userId: session.userId, orgId: session.orgId || '' };
  return { userId: 'anon', orgId: 'none' };
}

function requireSupabase() {
  if (!supabase) {
    const err = new Error('Sin conexión a Supabase.');
    // se tratará como red/offline en cachedRead
    err.isOfflineCache = true;
    throw err;
  }
}

function throwIfReal(error, fallback) {
  if (error && isNetworkError(error)) throw error;
  throw new Error(error?.message || fallback);
}

export async function fetchBalances(scope) {
  const resolvedScope = getScope(scope);
  return cachedReadData({
    scope: resolvedScope,
    resource: 'balances',
    timeoutMs: READ_TIMEOUT_MS,
    fetcher: async () => {
      requireSupabase();
      const { data, error } = await supabase
        .from('v_saldos_cuenta')
        .select('cuenta_id, org_id, tipo, trabajador_id, moneda_codigo, nombre, saldo')
        .order('tipo', { ascending: true })
        .order('moneda_codigo', { ascending: true });

      if (error) throwIfReal(error, 'No se pudieron leer los saldos.');
      return Array.isArray(data) ? data : [];
    },
  });
}

export async function fetchActiveRates(scope) {
  const resolvedScope = getScope(scope);
  return cachedReadData({
    scope: resolvedScope,
    resource: 'rates',
    timeoutMs: READ_TIMEOUT_MS,
    fetcher: async () => {
      requireSupabase();
      const { data, error } = await supabase
        .from('tasas_cambio')
        .select('id, moneda_id, tasa_compra, tasa_venta, monedas(codigo, nombre)')
        .is('vigente_hasta', null)
        .order('moneda_id', { ascending: true });

      if (error) throwIfReal(error, 'No se pudo leer la tasa vigente.');
      return Array.isArray(data) ? data : [];
    },
  });
}

export async function fetchMonedas(scope) {
  const resolvedScope = getScope(scope);
  return cachedReadData({
    scope: resolvedScope,
    resource: 'monedas',
    timeoutMs: READ_TIMEOUT_MS,
    fetcher: async () => {
      requireSupabase();
      const { data, error } = await supabase
        .from('monedas')
        .select('id, codigo, nombre, es_base')
        .order('es_base', { ascending: false })
        .order('codigo', { ascending: true });

      if (error) throwIfReal(error, 'No se pudieron leer las monedas.');
      return Array.isArray(data) ? data : [];
    },
  });
}

export async function fetchWorkerOrders(userId, scope) {
  const resolvedScope = getScope(scope);
  return cachedReadData({
    scope: resolvedScope,
    resource: 'workerOrders',
    params: { userId: userId || null },
    timeoutMs: READ_TIMEOUT_MS,
    fetcher: async () => {
      requireSupabase();
      let query = supabase
        .from('ordenes')
        .select(
          'id, codigo, beneficiario_nombre, beneficiario_telefono, monto, estado, creada_en, moneda_id, monedas(codigo)',
        )
        .order('creada_en', { ascending: false })
        .limit(20);

      if (userId) query = query.eq('trabajador_id', userId);

      const { data, error } = await query;

      if (error) throwIfReal(error, 'No se pudieron leer tus órdenes.');
      return Array.isArray(data) ? data : [];
    },
  });
}
