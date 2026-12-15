import { supabase } from './supabase.js';
import { isNetworkError } from './offlineCache.js';

// Caja y tasas reales (Supabase, solo jefe). Los saldos NUNCA se editan
// directo: se mueven con movimientos (aporte/retiro), que es lo que hace
// registrar_aporte / registrar_retiro. Las tasas se cambian con
// definir_tasa, que cierra la tasa anterior y crea una fila nueva.
// Montos en centavos (minor units): 100 = 1.00 en la moneda.

function newUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function parseMoneyToCents(input) {
  const normalized = String(input ?? '')
    .trim()
    .replace(',', '.');
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const [wholePart, fractionPart = ''] = normalized.split('.');
  const cents = Number(wholePart) * 100 + Number(fractionPart.padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

function rpcMessage(error, fallback) {
  const message = String(error?.message || '');
  if (message.includes('SALDO_CENTRAL_INSUFICIENTE')) {
    return 'No hay suficiente dinero en la caja central para ese retiro.';
  }
  if (message.includes('MONTO_INVALIDO')) return 'El monto debe ser mayor que 0.';
  if (message.includes('MONEDA_NO_EXISTE')) return 'Esa moneda no existe en tu fondo.';
  if (message.includes('TASA_INVALIDA')) {
    return 'La tasa debe ser mayor que 0 en compra y en venta.';
  }
  if (message.includes('MONEDA_BASE_SIN_TASA')) {
    return 'La moneda base (CUP) no lleva tasa.';
  }
  if (message.includes('TASA_MAS_NUEVA_EXISTE')) {
    return 'Ya hay una tasa más nueva registrada para esa moneda.';
  }
  if (message.includes('SOLO_JEFE')) return 'Solo el jefe puede hacer esto.';
  if (message.includes('NO_ACTIVADO')) {
    return 'Tu cuenta está en modo lectura: activa tu fondo con el código de activación para poder usarla.';
  }
  return message ? `${fallback} (${message})` : fallback;
}

export async function registrarAporte({ monedaId, montoCents, nota }) {
  if (!supabase) throw new Error('Esta acción necesita conexión a internet. El resto de la app sigue disponible con los datos guardados.');
  const { error } = await supabase.rpc('registrar_aporte', {
    p_id: newUuid(),
    p_moneda_id: monedaId,
    p_monto: montoCents,
    p_nota: nota || null,
  });
  if (error) throw new Error(rpcMessage(error, 'No se pudo registrar el aporte.'));
}

export async function registrarRetiro({ monedaId, montoCents, nota }) {
  if (!supabase) throw new Error('Esta acción necesita conexión a internet. El resto de la app sigue disponible con los datos guardados.');
  const { error } = await supabase.rpc('registrar_retiro', {
    p_id: newUuid(),
    p_moneda_id: monedaId,
    p_monto: montoCents,
    p_nota: nota || null,
  });
  if (error) throw new Error(rpcMessage(error, 'No se pudo registrar el retiro.'));
}

export async function definirTasa({ monedaId, compra, venta }) {
  if (!supabase) throw new Error('Sin conexión a Supabase.');
  const compraNum = Number(String(compra).replace(',', '.'));
  const ventaNum = Number(String(venta).replace(',', '.'));
  if (!Number.isFinite(compraNum) || compraNum <= 0) {
    throw new Error('La tasa de compra debe ser mayor que 0.');
  }
  if (!Number.isFinite(ventaNum) || ventaNum <= 0) {
    throw new Error('La tasa de venta debe ser mayor que 0.');
  }
  const { error } = await supabase.rpc('definir_tasa', {
    p_id: newUuid(),
    p_moneda_id: monedaId,
    p_tasa_compra: compraNum,
    p_tasa_venta: ventaNum,
  });
  if (error) throw new Error(rpcMessage(error, 'No se pudo cambiar la tasa.'));
}
