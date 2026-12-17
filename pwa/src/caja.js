import { supabase } from './supabase.js';
import { isNetworkError } from './offlineCache.js';

// Caja de los trabajadores (Supabase, solo jefe). No hay caja central
// ni apartado de tasas: el jefe asigna dinero directo a la caja de
// cada trabajador (asignar_fondo) y lo recoge desasignando
// (desasignar_fondo), que es el cierre manual. La tasa de cada compra
// o venta va escrita en la propia orden. Los saldos NUNCA se editan
// directo: cada asignación o desasignación es un movimiento en el libro.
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
  if (message.includes('SOLO_JEFE')) return 'Solo el jefe puede hacer esto.';
  if (message.includes('NO_ACTIVADO')) {
    return 'Tu cuenta está en modo lectura: activa tu fondo con el código de activación para poder usarla.';
  }
  return message ? `${fallback} (${message})` : fallback;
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
