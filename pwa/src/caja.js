import { supabase } from './supabase.js';
import { cachedRead } from './offlineCache.js';
import { loadRealSession } from './session.js';

// Caja del trabajador (Supabase, jefe y trabajador). El jefe asigna dinero
// a la caja de un trabajador con asignar_fondo; la caja del trabajador baja
// sola cuando compra y sube cuando vende; el jefe desasigna (recoge) lo que
// sobra. Los saldos NUNCA se editan directo: cada movimiento es una fila en
// caja_movimientos escrita por la RPC (migración 0010).
//
// A diferencia de las órdenes (que se encolan sin conexión), asignar y
// desasignar son acciones del jefe y EXIGEN conexión: mueven dinero entre
// cajas y la RPC comprueba el saldo real en el servidor. Sin red se avisa
// y no se encola nada (nada de saldos fantasma).

// Convierte "120,50" o "120.50" a centavos (12050). null si no es un monto
// válido mayor que cero (máximo 2 decimales, sin separadores de miles).
export function parseMoneyToCents(input) {
  const texto = String(input ?? '').trim().replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(texto)) return null;
  const [entero, decimales = ''] = texto.split('.');
  const centavos = Number(entero) * 100 + Number(decimales.padEnd(2, '0'));
  return centavos > 0 ? centavos : null;
}

function rpcMessage(error, fallback) {
  const message = String(error?.message || '');
  if (message.includes('SALDO_TRABAJADOR_INSUFICIENTE')) {
    return 'El trabajador no tiene suficiente dinero en esa moneda para desasignar ese monto.';
  }
  if (message.includes('MONTO_INVALIDO')) return 'El monto debe ser mayor que 0.';
  if (message.includes('MONEDA_NO_EXISTE')) return 'Esa moneda no existe en tu fondo.';
  if (message.includes('SOLO_JEFE')) return 'Solo el jefe puede asignar o desasignar dinero.';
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

// Trabajadores del fondo del jefe (para elegir a quién asignar).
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

// Asignar dinero a la caja del trabajador (id = clave de idempotencia que
// genera el cliente; reenviar el mismo id no duplica el movimiento).
export async function asignarDineroTrabajador({ id, trabajadorId, monedaId, montoCentavos }) {
  if (!supabase) throw new Error('La conexión con el fondo no está configurada.');
  const { data, error } = await supabase.rpc('asignar_fondo', {
    p_id: id,
    p_trabajador_id: trabajadorId,
    p_moneda_id: monedaId,
    p_monto: montoCentavos,
  });
  if (error) throw new Error(rpcMessage(error, 'No se pudo asignar el dinero.'));
  return data;
}

// Desasignar (recoger) dinero de la caja del trabajador.
export async function desasignarDineroTrabajador({ id, trabajadorId, monedaId, montoCentavos }) {
  if (!supabase) throw new Error('La conexión con el fondo no está configurada.');
  const { data, error } = await supabase.rpc('desasignar_fondo', {
    p_id: id,
    p_trabajador_id: trabajadorId,
    p_moneda_id: monedaId,
    p_monto: montoCentavos,
  });
  if (error) throw new Error(rpcMessage(error, 'No se pudo desasignar el dinero.'));
  return data;
}
