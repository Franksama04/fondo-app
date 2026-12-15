import { supabase } from './supabase.js';
import { enqueueSyncItem } from './syncQueue.js';
import { isOnline } from './useOnline.js';
import { isNetworkError } from './offlineCache.js';

// Operaciones reales de compra/venta de divisas contra Supabase.
// - Con conexión: se envían por la RPC registrar_operacion (idempotente por
//   id: si el mismo id ya existe, la RPC devuelve el resultado sin duplicar).
// - Sin conexión: el payload completo queda en la cola de pendientes
//   (localStorage) y la pantalla de Sincronización lo envía por la misma
//   RPC cuando vuelve internet. Nada se borra por falta de red.
// Los saldos de ejemplo locales (operations.js) NO se usan aquí: una
// operación real solo mueve las cajas reales de Supabase.

function newUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildOperationPayload({ tipo, monedaId, montoCents, tasaId, nota, trabajadorId }) {
  return {
    id: newUuid(),
    tipo,
    moneda_id: monedaId,
    monto: montoCents,
    tasa_id: tasaId,
    nota: nota || null,
    ocurrio_en: new Date().toISOString(),
    trabajador_id: trabajadorId || null,
  };
}

function rpcMessage(error, fallback) {
  const message = String(error?.message || '');
  if (isNetworkError(error) || message.includes('Failed to fetch') || message.includes('NetworkError')) {
    return 'No se pudo conectar. Revisa tu conexión a internet e inténtalo de nuevo.';
  }
  if (message.includes('TASA_INVALIDA') || message.includes('TASA_NO_VIGENTE')) {
    return 'La tasa ya no es vigente. El jefe debe definir la tasa actual primero.';
  }
  if (message.includes('TASA_DESACTUALIZADA')) {
    return 'La tasa cambió mientras hacías la operación. Vuelve a intentarlo con la tasa actual.';
  }
  if (message.includes('SALDO_INSUFICIENTE')) {
    return 'No hay suficiente saldo para esta operación. Revisa la caja o pide fondo.';
  }
  if (message.includes('MONTO_INVALIDO')) return 'El monto debe ser mayor que 0.';
  if (message.includes('MONEDA_NO_EXISTE')) return 'Esa moneda no existe en tu fondo.';
  if (message.includes('SOLO_JEFE')) return 'Solo el jefe puede hacer esto.';
  if (message.includes('NO_ACTIVADO')) {
    return 'Tu cuenta está en modo lectura: activa tu fondo con el código de activación para poder usarla.';
  }
  return message ? `${fallback} (${message})` : fallback;
}

export async function sendOperationRpc(payload) {
  if (!supabase) throw new Error('Sin conexión a Supabase.');

  const { data, error } = await supabase.rpc('registrar_operacion', {
    p_id: payload.id,
    p_tipo: payload.tipo,
    p_moneda_id: payload.moneda_id,
    p_monto: payload.monto,
    p_tasa_id: payload.tasa_id,
    p_nota: payload.nota || null,
    p_ocurrio_en: payload.ocurrio_en || new Date().toISOString(),
    p_trabajador_id: payload.trabajador_id || null,
  });

  if (error) throw new Error(rpcMessage(error, 'No se pudo registrar la operación.'));
  return data;
}

// Devuelve { enviado: true, resultado } si se envió, o
// { enviado: false, pendiente: true } si quedó en la cola por falta de red.
export async function submitRealOperation(operation) {
  const payload = buildOperationPayload(operation);

  if (!isOnline()) {
    const item = enqueueSyncItem('operacion', payload);
    if (!item) throw new Error('No se pudo guardar la operación pendiente en este dispositivo.');
    return { enviado: false, pendiente: true, payload };
  }

  try {
    const resultado = await sendOperationRpc(payload);
    return { enviado: true, pendiente: false, resultado, payload };
  } catch (error) {
    // Si falla la red en mitad del envío, no se pierde: queda pendiente.
    if (isNetworkError(error) || String(error?.message || '').includes('Sin conexión')) {
      const item = enqueueSyncItem('operacion', payload);
      if (item) return { enviado: false, pendiente: true, payload };
    }
    throw error;
  }
}

// Reenvío desde la cola de sincronización. La RPC es idempotente por id,
// así que reintentar nunca duplica la operación.
export async function replayPendingOperation(item) {
  if (!item?.data?.id) throw new Error('Pendiente sin datos para reenviar.');
  return sendOperationRpc(item.data);
}
