import { supabase } from './supabase.js';
import { enqueueSyncItem } from './syncQueue.js';
import { isOnline } from './useOnline.js';
import { cachedReadData, isNetworkError as isCacheNetworkError } from './offlineCache.js';
import { loadActiveSession } from './session.js';

// Órdenes REALES (Supabase, migraciones 0006/0012/0013). Firmas
// leídas de las migraciones del repo, sin inventar parámetros:
//
// - crear_orden(p_id, p_trabajador_id, p_beneficiario_nombre,
//   p_beneficiario_telefono, p_beneficiario_direccion, p_moneda_id,
//   p_monto, p_nota, p_ocurrio_en, p_device_id, p_tipo, p_tasa)
//   Solo jefe. Tipo 'compra', 'venta' o 'entrega' (0013): la tasa la
//   escribe el jefe en la orden (obligatoria en compra/venta, null en
//   entrega) y la base calcula el equivalente en CUP. Devuelve codigo
//   ORD-YYMMDD-NNNN y estado pendiente. Idempotente por p_id: reenviar
//   el mismo id devuelve la orden sin duplicar. No comprueba el fondo
//   al crear; el fondo se comprueba al confirmar.
// - confirmar_entrega_orden(p_id, p_orden_id, p_ocurrio_en, p_device_id)
//   Solo el TRABAJADOR asignado (la RPC rechaza al jefe con
//   SOLO_TRABAJADOR_ASIGNADO). p_id es el id NUEVO de la operación
//   pago_remesa que descuenta el monto de la caja del trabajador.
//   OJO: en la migración 0006 esta RPC NO tiene parámetro de resumen.
//   La migración 0009 le añadió p_resumen opcional: el resumen de
//   entrega que pide la regla 5 viaja en el payload y queda guardado en
//   orden_eventos.nota, visible para el jefe; además se guarda una copia
//   local como comprobante (ver abajo).
//   Si 0009 aún no está aplicada, sendConfirmRpc reintenta sin
//   p_resumen (firma 0006): la primera llamada fallida nunca ejecuta
//   nada, así que el reintento no duplica; la entrega queda registrada
//   igual y el resumen queda como comprobante local.
// - marcar_orden_fallida(p_orden_id, p_motivo, p_ocurrio_en, p_device_id)
//   Solo el trabajador asignado. No mueve dinero.
// - cancelar_orden(p_orden_id, p_motivo, p_ocurrio_en, p_device_id)
//   Solo el jefe y solo si sigue pendiente. El motivo es obligatorio.
//   No mueve dinero.
// - registrar_compra_trabajador(p_id, p_operacion_id, p_vendedor_nombre,
//   p_vendedor_telefono, p_vendedor_direccion, p_moneda_id, p_monto,
//   p_tasa, p_nota, p_ocurrio_en)  (migración 0016)
//   Solo TRABAJADOR y solo COMPRA autónoma: pone vendedor, moneda no
//   CUP, monto y tasa; se ejecuta al momento en su caja (+moneda,
//   -CUP), sin aprobación del jefe y sin comisiones. Idempotente por
//   p_id/p_operacion_id. Sin CUP suficiente rechaza sin mover nada.
// - solicitar_fondo(p_id, p_moneda_id, p_monto, p_nota, p_ocurrio_en)
//   Solo trabajador. Idempotente por p_id.
// - resolver_solicitud_fondo(p_id, p_solicitud_id, p_aprobar, p_monto,
//   p_respuesta, p_ocurrio_en, p_device_id)
//   Solo jefe. Si aprueba, crea la asignación en la misma transacción.
//
// Sin conexión, cada envío queda en la cola (syncQueue) con su id y se
// reenvía solo cuando vuelve internet. Las RPC son idempotentes por id,
// así que reintentar nunca duplica.

const READ_TIMEOUT_MS = 8000;
// Una operación es como un mensaje: si en 8 s no hay respuesta, queda
// pendiente y se reintenta sola con espera creciente, sin duplicar.
const RPC_TIMEOUT_MS = 8000;

function rpcWithTimeout(builder) {
  if (typeof AbortController === 'undefined' || !builder?.abortSignal) return builder;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
  const signalled = builder.abortSignal(controller.signal);
  Promise.resolve(signalled).finally(() => clearTimeout(timer)).catch(() => {});
  return signalled;
}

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

const numberFormatter = new Intl.NumberFormat('es-ES', {
  useGrouping: false,
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatOrderMoney(cents, currency) {
  const value = typeof cents === 'number' ? cents : Number(cents);
  if (!Number.isFinite(value)) return `${currency || ''} —`;
  return `${currency || ''} ${numberFormatter.format(value / 100)}`;
}

function rpcMessage(error, fallback) {
  const message = String(error?.message || '');
  if (isNetworkError(error) || message.includes('Failed to fetch') || message.includes('NetworkError')) {
    return 'No se pudo conectar. Revisa tu conexión a internet e inténtalo de nuevo.';
  }
  if (message.includes('SALDO_INSUFICIENTE')) {
    return 'No hay fondo suficiente en tu caja para esta operación. Pide fondo al jefe.';
  }
  if (message.includes('TASA_INVALIDA')) {
    return 'La tasa de la orden debe ser mayor que 0.';
  }
  if (message.includes('TIPO_INVALIDO')) {
    return 'El tipo de orden debe ser compra, venta o entrega.';
  }
  if (message.includes('MONEDA_BASE_NO_OPERABLE')) {
    return 'La compra y la venta van en una divisa (USD, EUR…), no en CUP. Para entregar pesos usa una orden de entrega.';
  }
  if (message.includes('SOLO_TRABAJADOR_ASIGNADO')) {
    return 'Solo el trabajador asignado a esta orden puede hacer esto.';
  }
  if (message.includes('SOLO_JEFE')) return 'Solo el jefe puede hacer esto.';
  if (message.includes('SOLO_TRABAJADOR')) return 'Solo un trabajador puede hacer esto en su caja.';
  if (message.includes('VENDEDOR_INCOMPLETO')) {
    return 'Falta el nombre de quien te vende la moneda. El teléfono y la dirección son opcionales.';
  }
  if (message.includes('ORDEN_NO_PENDIENTE')) return 'Esta orden ya no está pendiente.';
  if (message.includes('ORDEN_CANCELADA')) return 'Esta orden fue cancelada.';
  if (message.includes('ORDEN_NO_EXISTE')) return 'No se encontró la orden.';
  if (message.includes('SOLICITUD_NO_EXISTE')) return 'No se encontró la solicitud de fondo.';
  if (message.includes('MOTIVO_REQUERIDO')) return 'Escribe el motivo.';
  if (message.includes('MONTO_INVALIDO')) return 'El monto debe ser mayor que 0.';
  if (message.includes('MONEDA_NO_EXISTE')) return 'Esa moneda no existe en tu fondo.';
  if (message.includes('BENEFICIARIO_INCOMPLETO')) {
    return 'Falta el nombre de quien recibe el dinero. El teléfono y la dirección son opcionales.';
  }
  if (message.includes('DATOS_INCOMPLETOS')) return 'Faltan datos para completar esto.';
  if (message.includes('NO_ACTIVADO')) {
    return 'Tu cuenta está en modo lectura: activa tu fondo con el código de activación para poder usarla.';
  }
  return message ? `${fallback} (${message})` : fallback;
}

function isNetworkError(error) {
  const message = String(error?.message || '');
  return (
    message.includes('Failed to fetch') ||
    message.includes('NetworkError') ||
    message.includes('Sin conexión') ||
    message.includes('sin conexión') ||
    message.includes('TimeoutError') ||
    message.includes('Tiempo de espera agotado') ||
    isCacheNetworkError(error)
  );
}

// ---------------------------------------------------------------------------
// Lecturas reales (RLS: el jefe ve las de su fondo; el trabajador solo las
// suyas). Nunca se escribe directo en las tablas.
// ---------------------------------------------------------------------------

export async function fetchRealOrders(session, scope) {
  const resolvedScope = getScope(scope, session);
  return cachedReadData({
    scope: resolvedScope,
    resource: 'orders',
    params: { role: session?.role, userId: session?.userId || null },
    timeoutMs: READ_TIMEOUT_MS,
    fetcher: async () => {
      requireSupabase();
      let query = supabase
        .from('ordenes')
        .select(
          'id, codigo, creada_por, trabajador_id, beneficiario_nombre, beneficiario_telefono, ' +
            'beneficiario_direccion, moneda_id, monto, tipo, tasa, equivalente_cup, nota, estado, creada_en, ' +
            'completada_en, motivo_fallo, motivo_cancelacion, operacion_id, conflicto, ' +
            'monedas(codigo)',
        )
        .order('creada_en', { ascending: false })
        .limit(30);

      if (session?.role === 'trabajador') query = query.eq('trabajador_id', session.userId);

      const { data, error } = await query;
      if (error) throwIfReal(error, 'No se pudieron leer las órdenes.');
      return Array.isArray(data) ? data : [];
    },
  });
}

export async function fetchRealWorkers(session, scope) {
  const resolvedScope = getScope(scope, session);
  return cachedReadData({
    scope: resolvedScope,
    resource: 'workers',
    params: { orgId: session?.orgId || null },
    timeoutMs: READ_TIMEOUT_MS,
    fetcher: async () => {
      requireSupabase();
      const { data, error } = await supabase
        .from('perfiles')
        .select('id, nombre, telefono, rol, estado')
        .eq('org_id', session.orgId)
        .eq('rol', 'trabajador')
        .order('nombre', { ascending: true });

      if (error) throwIfReal(error, 'No se pudieron leer los trabajadores.');
      return Array.isArray(data) ? data : [];
    },
  });
}

export async function fetchSolicitudes(session, scope) {
  const resolvedScope = getScope(scope, session);
  return cachedReadData({
    scope: resolvedScope,
    resource: 'solicitudes',
    params: { role: session?.role, userId: session?.userId || null },
    timeoutMs: READ_TIMEOUT_MS,
    fetcher: async () => {
      requireSupabase();
      let query = supabase
        .from('solicitudes_fondo')
        .select(
          'id, trabajador_id, moneda_id, monto, nota, estado, creada_en, respuesta, ' +
            'monedas(codigo)',
        )
        .order('creada_en', { ascending: false })
        .limit(20);

      if (session?.role === 'trabajador') query = query.eq('trabajador_id', session.userId);

      const { data, error } = await query;
      if (error) throwIfReal(error, 'No se pudieron leer las solicitudes de fondo.');
      return Array.isArray(data) ? data : [];
    },
  });
}

// ---------------------------------------------------------------------------
// Envíos por RPC (con cola offline). La "etiqueta" solo sirve para mostrar
// el pendiente en Sincronización; nunca se envía a la RPC.
// ---------------------------------------------------------------------------

export const ORDER_TYPES = ['venta', 'compra', 'entrega'];

export const ORDER_TYPE_LABELS = {
  venta: 'Venta',
  compra: 'Compra',
  entrega: 'Entrega',
};

// Tasa escrita por el jefe: CUP por unidad, mayor que 0, hasta dos
// decimales (ej. 960 o 960,50). Se parsea a centavos de CUP por unidad
// para calcular el equivalente con enteros, sin flotantes.
export function parseTasaToCents(input) {
  const normalized = String(input ?? '')
    .trim()
    .replace(',', '.');
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const [wholePart, fractionPart = ''] = normalized.split('.');
  const cents = Number(wholePart) * 100 + Number(fractionPart.padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

// Equivalente en centavos de CUP: montoCentavos * tasa. Con la tasa en
// centavos: round(montoCentavos * tasaCentavos / 100). Ejemplos exactos:
// 100 USD (10000) a 960 -> 9.600.000 centavos = 96.000 CUP;
// 80 USD (8000) a 940 -> 7.520.000 centavos = 75.200 CUP. La base hace
// el cálculo autoritativo al crear la orden; esto es la vista previa y
// el dato que viaja en el pendiente offline para mostrarlo.
export function equivalenteCupCents(montoCents, tasaCents) {
  if (!Number.isSafeInteger(montoCents) || !Number.isSafeInteger(tasaCents)) return null;
  return Math.floor((montoCents * tasaCents + 50) / 100);
}

export function formatTasa(tasa) {
  const value = typeof tasa === 'number' ? tasa : Number(tasa);
  if (!Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 }).format(value);
}

export function buildCreateOrderPayload({
  trabajadorId,
  monedaId,
  montoCents,
  beneficiario,
  telefono,
  direccion,
  nota,
  monedaCodigo,
  tipo,
  tasaCents,
}) {
  const id = newUuid();
  const tipoOrden = ORDER_TYPES.includes(tipo) ? tipo : 'entrega';
  const conTasa = tipoOrden === 'compra' || tipoOrden === 'venta';
  return {
    id,
    trabajador_id: trabajadorId,
    beneficiario_nombre: String(beneficiario || '').trim(),
    // Teléfono y dirección son opcionales: vacío viaja como null.
    beneficiario_telefono: String(telefono || '').trim() || null,
    beneficiario_direccion: String(direccion || '').trim() || null,
    moneda_id: monedaId,
    moneda_codigo: monedaCodigo || '',
    monto: montoCents,
    tipo: tipoOrden,
    // La tasa viaja como número CUP por unidad (960 o 960.5); la base la
    // guarda en numeric. En entrega va null: no se pide ni se guarda.
    tasa: conTasa && tasaCents ? tasaCents / 100 : null,
    equivalente_cup: conTasa && tasaCents ? equivalenteCupCents(montoCents, tasaCents) : null,
    nota: String(nota || '').trim() || null,
    ocurrio_en: new Date().toISOString(),
    etiqueta:
      `${ORDER_TYPE_LABELS[tipoOrden]} · ${String(beneficiario || '').trim()} · ` +
      formatOrderMoney(montoCents, monedaCodigo || ''),
  };
}

export function buildConfirmPayload({ ordenId, etiqueta, resumen }) {
  return {
    id: newUuid(),
    orden_id: ordenId,
    ocurrio_en: new Date().toISOString(),
    etiqueta: etiqueta || 'Confirmar entrega',
    // El resumen viaja en el payload: la RPC (migración 0009) lo guarda
    // en orden_eventos.nota, visible para el jefe. Sin él, el comprobante
    // quedaba solo en este teléfono.
    resumen: String(resumen || '').trim() || null,
  };
}

export function buildFailPayload({ ordenId, motivo, etiqueta }) {
  return {
    id: ordenId,
    orden_id: ordenId,
    motivo: String(motivo || '').trim(),
    ocurrio_en: new Date().toISOString(),
    etiqueta: etiqueta || 'No se pudo',
  };
}

export function buildCancelPayload({ ordenId, motivo, etiqueta }) {
  return {
    id: ordenId,
    orden_id: ordenId,
    motivo: String(motivo || '').trim(),
    ocurrio_en: new Date().toISOString(),
    etiqueta: etiqueta || 'Cancelar orden',
  };
}

export function buildCompraTrabajadorPayload({
  vendedor,
  telefono,
  direccion,
  monedaId,
  monedaCodigo,
  montoCents,
  tasaCents,
  nota,
}) {
  return {
    id: newUuid(),
    operacion_id: newUuid(),
    vendedor_nombre: String(vendedor || '').trim(),
    vendedor_telefono: String(telefono || '').trim() || null,
    vendedor_direccion: String(direccion || '').trim() || null,
    moneda_id: monedaId,
    moneda_codigo: monedaCodigo || '',
    monto: montoCents,
    tasa: tasaCents ? tasaCents / 100 : null,
    equivalente_cup: tasaCents ? equivalenteCupCents(montoCents, tasaCents) : null,
    nota: String(nota || '').trim() || null,
    ocurrio_en: new Date().toISOString(),
    etiqueta:
      `Compra · ${String(vendedor || '').trim()} · ` +
      formatOrderMoney(montoCents, monedaCodigo || ''),
  };
}

export function buildSolicitudPayload({ monedaId, montoCents, nota, etiqueta }) {
  return {
    id: newUuid(),
    moneda_id: monedaId,
    monto: montoCents,
    nota: String(nota || '').trim() || null,
    ocurrio_en: new Date().toISOString(),
    etiqueta: etiqueta || 'Solicitar fondo',
  };
}

export function buildResolverPayload({ solicitudId, aprobar, montoCents, respuesta, etiqueta }) {
  return {
    id: newUuid(),
    solicitud_id: solicitudId,
    aprobar: Boolean(aprobar),
    monto: montoCents || null,
    respuesta: String(respuesta || '').trim() || null,
    ocurrio_en: new Date().toISOString(),
    etiqueta: etiqueta || (aprobar ? 'Aprobar fondo' : 'Rechazar fondo'),
  };
}

export async function sendCreateOrderRpc(payload) {
  if (!supabase) throw new Error('Sin conexión a Supabase.');
  const { data, error } = await rpcWithTimeout(supabase.rpc('crear_orden', {
    p_id: payload.id,
    p_trabajador_id: payload.trabajador_id,
    p_beneficiario_nombre: payload.beneficiario_nombre,
    p_beneficiario_telefono: payload.beneficiario_telefono,
    p_beneficiario_direccion: payload.beneficiario_direccion,
    p_moneda_id: payload.moneda_id,
    p_monto: payload.monto,
    p_nota: payload.nota,
    p_ocurrio_en: payload.ocurrio_en,
    // Órdenes viejas encoladas sin tipo: la base las crea como entrega.
    p_tipo: payload.tipo || 'entrega',
    p_tasa: payload.tasa ?? null,
  }));
  if (error) throw new Error(rpcMessage(error, 'No se pudo crear la orden.'));
  return data;
}

export async function sendConfirmRpc(payload) {
  if (!supabase) throw new Error('Sin conexión a Supabase.');

  // Con p_resumen si la base ya lo conoce (migración 0009); si aún no,
  // PostgREST rechaza la llamada antes de ejecutar nada y se reintenta
  // con la firma de la migración 0006. La entrega queda registrada
  // igual; solo el resumen queda como comprobante local.
  let { data, error } = await rpcWithTimeout(supabase.rpc('confirmar_entrega_orden', {
    p_id: payload.id,
    p_orden_id: payload.orden_id,
    p_ocurrio_en: payload.ocurrio_en,
    p_resumen: payload.resumen || null,
  }));

  if (error && isUnknownResumenParam(error)) {
    ({ data, error } = await rpcWithTimeout(supabase.rpc('confirmar_entrega_orden', {
      p_id: payload.id,
      p_orden_id: payload.orden_id,
      p_ocurrio_en: payload.ocurrio_en,
    })));
  }

  if (error) throw new Error(rpcMessage(error, 'No se pudo confirmar la entrega.'));
  return data;
}

function isUnknownResumenParam(error) {
  const message = String(error?.message || '');
  const code = String(error?.code || '');
  return (
    code === 'PGRST202' ||
    message.includes('Could not find the function') ||
    message.includes('p_resumen')
  );
}

export async function sendFailRpc(payload) {
  if (!supabase) throw new Error('Sin conexión a Supabase.');
  const { data, error } = await rpcWithTimeout(supabase.rpc('marcar_orden_fallida', {
    p_orden_id: payload.orden_id,
    p_motivo: payload.motivo,
    p_ocurrio_en: payload.ocurrio_en,
  }));
  if (error) throw new Error(rpcMessage(error, 'No se pudo marcar "No se pudo".'));
  return data;
}

export async function sendCancelRpc(payload) {
  if (!supabase) throw new Error('Sin conexión a Supabase.');
  const { data, error } = await rpcWithTimeout(supabase.rpc('cancelar_orden', {
    p_orden_id: payload.orden_id,
    p_motivo: payload.motivo,
    p_ocurrio_en: payload.ocurrio_en,
  }));
  if (error) throw new Error(rpcMessage(error, 'No se pudo cancelar la orden.'));
  return data;
}

export async function sendCompraTrabajadorRpc(payload) {
  if (!supabase) throw new Error('Sin conexión a Supabase.');
  const { data, error } = await rpcWithTimeout(supabase.rpc('registrar_compra_trabajador', {
    p_id: payload.id,
    p_operacion_id: payload.operacion_id,
    p_vendedor_nombre: payload.vendedor_nombre,
    p_vendedor_telefono: payload.vendedor_telefono,
    p_vendedor_direccion: payload.vendedor_direccion,
    p_moneda_id: payload.moneda_id,
    p_monto: payload.monto,
    p_tasa: payload.tasa,
    p_nota: payload.nota,
    p_ocurrio_en: payload.ocurrio_en,
  }));
  if (error) throw new Error(rpcMessage(error, 'No se pudo registrar la compra.'));
  return data;
}

export async function sendSolicitudRpc(payload) {
  if (!supabase) throw new Error('Sin conexión a Supabase.');
  const { data, error } = await rpcWithTimeout(supabase.rpc('solicitar_fondo', {
    p_id: payload.id,
    p_moneda_id: payload.moneda_id,
    p_monto: payload.monto,
    p_nota: payload.nota,
    p_ocurrio_en: payload.ocurrio_en,
  }));
  if (error) throw new Error(rpcMessage(error, 'No se pudo solicitar fondo.'));
  return data;
}

export async function sendResolverRpc(payload) {
  if (!supabase) throw new Error('Sin conexión a Supabase.');
  const { data, error } = await rpcWithTimeout(supabase.rpc('resolver_solicitud_fondo', {
    p_id: payload.id,
    p_solicitud_id: payload.solicitud_id,
    p_aprobar: payload.aprobar,
    p_monto: payload.monto,
    p_respuesta: payload.respuesta,
    p_ocurrio_en: payload.ocurrio_en,
  }));
  if (error) throw new Error(rpcMessage(error, 'No se pudo resolver la solicitud.'));
  return data;
}

// Local-first, como mandar un mensaje: la acción se guarda PRIMERO en
// la cola del teléfono y la pantalla responde al instante; la red va
// detrás (sincronización automática) con reintentos y espera creciente.
// Las RPC son idempotentes por id, así que reintentar nunca duplica.
// Si el servidor rechaza por negocio (p. ej. sin fondo), el pendiente
// queda visible con su error en Sincronización, sin mover dinero.
// Solo si no se pudo guardar en el equipo se intenta envío directo.
async function submitWithQueue(type, payload, sendRpc) {
  const item = enqueueSyncItem(type, payload);
  if (item) {
    return { enviado: false, pendiente: true, optimista: true, payload };
  }
  const resultado = await sendRpc(payload);
  return { enviado: true, pendiente: false, resultado, payload };
}

export function submitCreateOrder(payload) {
  return submitWithQueue('orden_crear', payload, sendCreateOrderRpc);
}

export function submitConfirmOrder(payload) {
  return submitWithQueue('orden_confirmar', payload, sendConfirmRpc);
}

export function submitFailOrder(payload) {
  return submitWithQueue('orden_fallida', payload, sendFailRpc);
}

export function submitCancelOrder(payload) {
  return submitWithQueue('orden_cancelar', payload, sendCancelRpc);
}

export function submitCompraTrabajador(payload) {
  return submitWithQueue('compra_trabajador', payload, sendCompraTrabajadorRpc);
}

export function submitSolicitudFondo(payload) {
  return submitWithQueue('solicitud_fondo', payload, sendSolicitudRpc);
}

export function submitResolverFondo(payload) {
  return submitWithQueue('resolver_fondo', payload, sendResolverRpc);
}

// Reenvío desde la cola de sincronización. Las RPC son idempotentes por
// id (o devuelven duplicada:true), así que reintentar nunca duplica.
export async function replayPendingOrderItem(item) {
  if (!item?.data) throw new Error('Pendiente sin datos para reenviar.');

  switch (item.type) {
    case 'orden_crear':
      return sendCreateOrderRpc(item.data);
    case 'orden_confirmar':
      return sendConfirmRpc(item.data);
    case 'orden_fallida':
      return sendFailRpc(item.data);
    case 'orden_cancelar':
      return sendCancelRpc(item.data);
    case 'compra_trabajador':
      return sendCompraTrabajadorRpc(item.data);
    case 'solicitud_fondo':
      return sendSolicitudRpc(item.data);
    case 'resolver_fondo':
      return sendResolverRpc(item.data);
    default:
      throw new Error('Este pendiente no es una orden real y no se puede reenviar.');
  }
}

// ---------------------------------------------------------------------------
// Comprobante de entrega (solo local, copia del resumen). La RPC de
// confirmar (migración 0009, p_resumen) guarda el resumen en
// orden_eventos.nota en Supabase, visible para el jefe; esto de aquí es
// solo la copia en este teléfono. No es dinero ni cambia ningún saldo:
// solo es el texto que el trabajador escribió al entregar.
// ---------------------------------------------------------------------------

const RECEIPTS_KEY = 'fondo.entregas.v1';

export function saveDeliveryReceipt(orderId, summary) {
  try {
    const raw = localStorage.getItem(RECEIPTS_KEY);
    const receipts = raw ? JSON.parse(raw) : {};
    receipts[orderId] = { summary: String(summary || '').trim(), at: new Date().toISOString() };
    localStorage.setItem(RECEIPTS_KEY, JSON.stringify(receipts));
  } catch {
    // Sin almacenamiento, el comprobante no se guarda; la entrega ya quedó.
  }
}

export function loadDeliveryReceipts() {
  try {
    const raw = localStorage.getItem(RECEIPTS_KEY);
    if (!raw) return {};
    const data = JSON.parse(raw);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

// Saldos optimistas: lo que ya se hizo en el teléfono pero aún viaja
// en la cola se refleja AL INSTANTE en la caja mostrada, como el
// mensaje que ya salió de tu pantalla aunque la red vaya detrás.
// Cuando el servidor confirma, la copia fresca ya trae el efecto y
// el pendiente desaparece de la cola: nunca se cuenta dos veces.
export function applyPendingBalanceEffects(balances, queue, orders, userId) {
  const rows = (balances || []).map((b) => ({ ...b }));
  const byKey = new Map(rows.map((b) => [`${b.trabajador_id}|${b.moneda_codigo}`, b]));
  function adjust(trabajadorId, monedaCodigo, delta) {
    if (!trabajadorId || !monedaCodigo || !delta) return;
    const key = `${trabajadorId}|${monedaCodigo}`;
    let row = byKey.get(key);
    if (!row) {
      row = {
        cuenta_id: `pendiente-${key}`,
        tipo: 'trabajador',
        trabajador_id: trabajadorId,
        moneda_codigo: monedaCodigo,
        nombre: 'Trabajador',
        saldo: 0,
      };
      byKey.set(key, row);
      rows.push(row);
    }
    row.saldo = Number(row.saldo || 0) + delta;
  }

  for (const item of queue || []) {
    if (item.status !== 'pendiente') continue;
    const d = item.data || {};
    if (item.type === 'compra_trabajador') {
      adjust(userId, d.moneda_codigo, Number(d.monto || 0));
      adjust(userId, 'CUP', -Number(d.equivalente_cup || 0));
    } else if (item.type === 'orden_confirmar') {
      const order = (orders || []).find((o) => o.id === d.orden_id);
      if (!order || order.estado !== 'pendiente') continue;
      const codigo = order.monedas?.codigo || order.monedas?.[0]?.codigo || '';
      if (order.tipo === 'venta') {
        adjust(order.trabajador_id, codigo, -Number(order.monto || 0));
        adjust(order.trabajador_id, 'CUP', Number(order.equivalente_cup || 0));
      } else if (order.tipo === 'compra') {
        adjust(order.trabajador_id, codigo, Number(order.monto || 0));
        adjust(order.trabajador_id, 'CUP', -Number(order.equivalente_cup || 0));
      } else {
        adjust(order.trabajador_id, codigo, -Number(order.monto || 0));
      }
    }
  }
  return rows;
}
