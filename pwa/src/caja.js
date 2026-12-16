import { supabase } from './supabase.js';
import { isNetworkError } from './offlineCache.js';

// Asignaciones y tasas reales (Supabase, solo jefe). No hay caja central:
// el jefe asigna dinero directo a la caja de cada trabajador
// (asignar_fondo) y lo recoge desasignando (desasignar_fondo), que es el
// cierre manual. Los saldos NUNCA se editan directo: cada asignación o
// desasignación es un movimiento en el libro. Las tasas se cambian con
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
  if (message.includes('SALDO_TRABAJADOR_INSUFICIENTE')) {
    return 'El trabajador no tiene suficiente dinero en esa moneda para desasignar ese monto.';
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


export async function cargarTrabajadoresCaja() {
  if (!supabase) return [];
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData?.user) throw new Error('No se pudo cargar la lista de trabajadores.');
  const { data: perfil, error: perfilError } = await supabase
    .from('perfiles')
    .select('org_id')
    .eq('id', userData.user.id)
    .single();
  if (perfilError || !perfil?.org_id) throw new Error('No se pudo cargar la lista de trabajadores.');
  const { data, error } = await supabase
    .from('perfiles')
    .select('id, nombre, estado')
    .eq('org_id', perfil.org_id)
    .eq('rol', 'trabajador')
    .order('nombre', { ascending: true });
  if (error) throw new Error('No se pudo cargar la lista de trabajadores.');
  return data || [];
}

export async function asignarDineroTrabajador({ trabajadorId, monedaId, montoCents, nota }) {
  if (!supabase || !navigator.onLine) {
    throw new Error('Esta acción necesita conexión a internet. El resto de la app sigue disponible con los datos guardados.');
  }
  const { error } = await supabase.rpc('asignar_fondo', {
    p_id: crypto.randomUUID(),
    p_trabajador_id: trabajadorId,
    p_moneda_id: monedaId,
    p_monto: montoCents,
    p_nota: nota?.trim() || null,
  });
  if (error) {
    const message = String(error.message || '');
    if (message.includes('TRABAJADOR')) {
      throw new Error('Ese trabajador no pertenece a tu fondo. Elige otro trabajador.');
    }
    throw new Error(rpcMessage(error, 'No se pudo asignar el dinero.'));
  }
}

export async function desasignarDineroTrabajador({ trabajadorId, monedaId, montoCents, nota }) {
  if (!supabase || !navigator.onLine) {
    throw new Error('Esta acción necesita conexión a internet. El resto de la app sigue disponible con los datos guardados.');
  }
  const { error } = await supabase.rpc('desasignar_fondo', {
    p_id: crypto.randomUUID(),
    p_trabajador_id: trabajadorId,
    p_moneda_id: monedaId,
    p_monto: montoCents,
    p_nota: nota?.trim() || null,
  });
  if (error) {
    const message = String(error.message || '');
    if (message.includes('SALDO_TRABAJADOR_INSUFICIENTE')) {
      throw new Error('El trabajador no tiene suficiente dinero en esa moneda para desasignar ese monto. Revisa su saldo y el monto.');
    }
    if (message.includes('TRABAJADOR')) {
      throw new Error('Ese trabajador no pertenece a tu fondo. Elige otro trabajador.');
    }
    throw new Error(rpcMessage(error, 'No se pudo desasignar el dinero.'));
  }
}
