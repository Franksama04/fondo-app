import { supabase } from './supabase.js';
import { enqueueSyncItem } from './syncQueue.js';
import { isOnline } from './useOnline.js';
import { cachedReadData, isNetworkError as isCacheNetworkError } from './offlineCache.js';
import { loadActiveSession } from './session.js';

// Arqueos REALES (Supabase, migración 0006, RPC registrar_arqueo).
// Un cierre de caja es UN arqueo por moneda: la RPC compara el efectivo
// contado con el saldo del libro y guarda la diferencia. No mueve dinero,
// solo registra. El jefe arquea la caja central (trabajador null); el
// trabajador solo puede arquear su propia caja (la RPC lo impone).
// Sin conexión, cada arqueo queda en la cola con su id y se envía solo
// al reconectar; la RPC es idempotente por id.

const READ_TIMEOUT_MS = 12000;

function getScope(scope, session) {
  if (scope && scope.userId) return scope;
  const s = session || loadActiveSession();
  if (s?.userId) return { userId: s.userId, orgId: s.orgId || '' };
  return { userId: 'anon', orgId: 'none' };
}

function requireSupabase() {
  if (!supabase) {
    const err = new Error('Sin conexión a Supabase.');
    err.isOfflineCache = true;
    throw err;
  }
}

function throwIfReal(error, fallback) {
  if (error && isCacheNetworkError(error)) throw error;
  throw new Error(error?.message || fallback);
}

function newUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function rpcMessage(error, fallback) {
  const message = String(error?.message || '');
  if (isNetworkError(error) || message.includes('Failed to fetch') || message.includes('NetworkError')) {
    return 'No se pudo conectar. Revisa tu conexión a internet e inténtalo de nuevo.';
  }
  if (message.includes('MONTO_INVALIDO')) return 'El efectivo contado debe ser 0 o más.';
  if (message.includes('MONEDA_NO_EXISTE')) return 'Esa moneda no existe en tu fondo.';
  if (message.includes('SOLO_JEFE')) return 'Solo el jefe puede hacer esto.';
  if (message.includes('TRABAJADOR_INVALIDO')) return 'Esa caja de trabajador no existe.';
  if (message.includes('NO_ACTIVADO')) {
    return 'Tu cuenta está en modo lectura: activa tu fondo con el código de activación para poder usarla.';
  }
  return message ? `${fallback} (${message})` : fallback;
}

export async function fetchRealArqueos(scope) {
  const resolvedScope = getScope(scope);
  return cachedReadData({
    scope: resolvedScope,
    resource: 'arqueos',
    timeoutMs: READ_TIMEOUT_MS,
    fetcher: async () => {
      requireSupabase();
      const { data, error } = await supabase
        .from('arqueos')
        .select(
          'id, trabajador_id, moneda_id, monto_contado, monto_sistema, diferencia, nota, ocurrio_en, creada_en:creado_en, monedas(codigo)',
        )
        .order('ocurrio_en', { ascending: false })
        .limit(100);
      if (error) throwIfReal(error, 'No se pudieron leer los arqueos.');
      return Array.isArray(data) ? data : [];
    },
  });
}

// Datos reales para los reportes por periodo, adaptados a la forma que
// espera buildPeriodReports (arqueos.js): operaciones con createdAt y
// tipo 'sell' para las ventas; órdenes con status delivered/failed/
// cancelled y sus fechas de evento.
export async function fetchRealPeriodData(session, scope) {
  const resolvedScope = getScope(scope, session);
  return cachedReadData({
    scope: resolvedScope,
    resource: 'periodData',
    params: { orgId: session?.orgId || null },
    timeoutMs: READ_TIMEOUT_MS,
    fetcher: async () => {
      requireSupabase();

      const [{ data: ops, error: opsError }, { data: ords, error: ordsError }, { data: eventos, error: evError }, { data: workers, error: wError }] =
        await Promise.all([
          supabase
            .from('operaciones')
            .select('id, tipo, trabajador_id, moneda_id, monto, total_cup, estado, ocurrio_en, monedas(codigo)')
            .neq('estado', 'anulada')
            .order('ocurrio_en', { ascending: true })
            .limit(500),
          supabase
            .from('ordenes')
            .select('id, trabajador_id, moneda_id, monto, estado, creada_en, completada_en, cancelada_en, monedas(codigo)')
            .order('creada_en', { ascending: true })
            .limit(500),
          supabase
            .from('orden_eventos')
            .select('orden_id, estado, ocurrio_en')
            .eq('estado', 'fallida')
            .order('ocurrio_en', { ascending: true })
            .limit(500),
          supabase
            .from('perfiles')
            .select('id, nombre, rol')
            .eq('org_id', session?.orgId || '')
            .eq('rol', 'trabajador'),
        ]);

      if (opsError) throwIfReal(opsError, 'No se pudieron leer las operaciones.');
      if (ordsError) throwIfReal(ordsError, 'No se pudieron leer las órdenes.');
      if (evError) throwIfReal(evError, 'No se pudieron leer los eventos de órdenes.');
      if (wError) throwIfReal(wError, 'No se pudieron leer los trabajadores.');

      const failedAtByOrder = new Map((eventos || []).map((e) => [e.orden_id, e.ocurrio_en]));
      const workerNameById = new Map((workers || []).map((w) => [w.id, w.nombre]));

      const operations = (ops || [])
        .filter((o) => o.tipo === 'venta_divisa' || o.tipo === 'compra_divisa')
        .map((o) => ({
          createdAt: o.ocurrio_en,
          type: o.tipo === 'venta_divisa' ? 'sell' : 'buy',
          usdCents: o.monedas?.codigo === 'USD' ? o.monto : 0,
          cupCents: o.total_cup || 0,
        }));

      const orders = (ords || []).map((o) => ({
        workerId: o.trabajador_id,
        workerName: workerNameById.get(o.trabajador_id) || 'Trabajador',
        status:
          o.estado === 'completada' ? 'delivered' : o.estado === 'fallida' ? 'failed' : o.estado === 'cancelada' ? 'cancelled' : 'pending',
        deliveredAt: o.completada_en,
        failedAt: failedAtByOrder.get(o.id) || null,
        cancelledAt: o.cancelada_en,
        currency: o.monedas?.codigo || '',
        amountCents: o.monto,
      }));

      return { operations, orders, workers: workers || [] };
    },
  });
}

export function buildArqueoPayload({ trabajadorId, monedaId, contadoCents, nota, monedaCodigo }) {
  return {
    id: newUuid(),
    trabajador_id: trabajadorId || null,
    moneda_id: monedaId,
    moneda_codigo: monedaCodigo || '',
    monto_contado: contadoCents,
    nota: String(nota || '').trim() || null,
    ocurrio_en: new Date().toISOString(),
  };
}

export async function sendArqueoRpc(payload) {
  if (!supabase) throw new Error('Sin conexión a Supabase.');
  const { data, error } = await supabase.rpc('registrar_arqueo', {
    p_id: payload.id,
    p_trabajador_id: payload.trabajador_id,
    p_moneda_id: payload.moneda_id,
    p_monto_contado: payload.monto_contado,
    p_nota: payload.nota,
    p_ocurrio_en: payload.ocurrio_en,
  });
  if (error) throw new Error(rpcMessage(error, 'No se pudo registrar el arqueo.'));
  return data;
}

function isNetworkError(error) {
  const message = String(error?.message || '');
  return (
    message.includes('Failed to fetch') ||
    message.includes('NetworkError') ||
    message.includes('Sin conexión') ||
    message.includes('sin conexión') ||
    message.includes('Tiempo de espera agotado') ||
    isCacheNetworkError(error)
  );
}

export async function submitRealArqueo(payload) {
  if (!isOnline()) {
    const item = enqueueSyncItem('arqueo', payload);
    if (!item) throw new Error('No se pudo guardar el arqueo pendiente en este dispositivo.');
    return { enviado: false, pendiente: true, payload };
  }
  try {
    const resultado = await sendArqueoRpc(payload);
    return { enviado: true, pendiente: false, resultado, payload };
  } catch (error) {
    if (isNetworkError(error)) {
      const item = enqueueSyncItem('arqueo', payload);
      if (item) return { enviado: false, pendiente: true, payload };
    }
    throw error;
  }
}

export async function replayPendingArqueo(item) {
  if (!item?.data?.id) throw new Error('Pendiente sin datos para reenviar.');
  return sendArqueoRpc(item.data);
}

// Agrupa las filas de arqueo (una por moneda) por momento de cierre, para
// mostrar un cierre con USD/CUP/EUR juntos como antes.
export function groupArqueosByClose(rows) {
  const byTime = new Map();
  for (const row of rows || []) {
    const key = row.ocurrio_en;
    if (!byTime.has(key)) {
      byTime.set(key, {
        id: `cierre-${key}`,
        createdAt: key,
        boss: '',
        expectedUsdCents: 0,
        expectedCupCents: 0,
        expectedEurCents: 0,
        countedUsdCents: 0,
        countedCupCents: 0,
        countedEurCents: 0,
        differenceUsdCents: 0,
        differenceCupCents: 0,
        differenceEurCents: 0,
        note: row.nota || '',
        hasUsd: false,
        hasCup: false,
        hasEur: false,
      });
    }
    const group = byTime.get(key);
    const code = row.monedas?.codigo || '';
    const field =
      code === 'USD' ? 'Usd' : code === 'CUP' ? 'Cup' : code === 'EUR' ? 'Eur' : null;
    if (!field) continue;
    group[`expected${field}Cents`] = row.monto_sistema;
    group[`counted${field}Cents`] = row.monto_contado;
    group[`difference${field}Cents`] = row.diferencia;
    group[`has${field}`] = true;
    if (!group.note && row.nota) group.note = row.nota;
  }
  return [...byTime.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}
