import { supabase } from './supabase.js';
import { cachedRead } from './offlineCache.js';
import { loadRealSession } from './session.js';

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

async function pedirTrabajadoresCaja(orgId) {
  const { data, error } = await supabase
    .from('perfiles')
    .select('id, nombre, estado')
    .eq('org_id', orgId)
    .eq('rol', 'trabajador')
    .order('nombre', { ascending: true });
  if (error) throw new Error('No se pudo cargar la lista de trabajadores.');
  return data || [];
}

// Antes: 3 peticiones en cadena (getUser + perfil + trabajadores).
// Ahora el org_id sale de la sesión guardada en el teléfono y queda
// 1 sola petición, con la última copia local para abrir sin conexión
// o con internet muy malo (la red actualiza detrás, sin bloquear).
export async function cargarTrabajadoresCaja() {
  if (!supabase) return [];
  const session = loadRealSession();
  if (session?.orgId) {
    return cachedRead({
      scope: { userId: session.userId, orgId: session.orgId },
      resource: 'caja-trabajadores',
      params: {},
      fetcher: () => pedirTrabajadoresCaja(session.orgId),
    });
  }
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData?.user) throw new Error('No se pudo cargar la lista de trabajadores.');
  const { data: perfil, error: perfilError } = await supabase
    .from('perfiles')
    .select('org_id')
    .eq('id', userData.user.id)
    .single();
  if (perfilError || !perfil?.org_id) throw new Error('No se pudo cargar la lista de trabajadores.');
  return pedirTrabajadoresCaja(perfil.org_id);
}

export async function asignarFondo({ trabajadorId, moneda, montoCentavos, nota, idempotencyKey }) {
  if (!supabase) throw new Error('La conexión con el fondo no está configurada.');
  const { data, error } = await supabase.rpc('asignar_fondo', {
    p_trabajador_id: trabajadorId,
    p_moneda: moneda,
    p_monto_centavos: montoCentavos,
    p_nota: nota?.trim() ? nota.trim() : null,
    p_idempotency_key: idempotencyKey || newUuid(),
  });
  if (error) throw new Error(rpcMessage(error, 'No se pudo asignar el dinero.'));
  return data;
}

export async function desasignarFondo({ trabajadorId, moneda, montoCentavos, nota, idempotencyKey }) {
  if (!supabase) throw new Error('La conexión con el fondo no está configurada.');
  const { data, error } = await supabase.rpc('desasignar_fondo', {
    p_trabajador_id: trabajadorId,
    p_moneda: moneda,
    p_monto_centavos: montoCentavos,
    p_nota: nota?.trim() ? nota.trim() : null,
    p_idempotency_key: idempotencyKey || newUuid(),
  });
  if (error) throw new Error(rpcMessage(error, 'No se pudo desasignar el dinero.'));
  return data;
}
