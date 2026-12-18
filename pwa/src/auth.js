import { supabase } from './supabase.js';
import { cachedReadData, isNetworkError } from './offlineCache.js';
import { loadActiveSession } from './session.js';
import { normalizeCubanPhone } from './registros.js';

export function phoneToEmail(phone) {
  return `t${phone}@fondo.local`;
}

export function phoneToPassword(pin) {
  return `Fondo-${pin}`;
}

function newUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function authError(error, fallback) {
  const code = String(error?.code || '').toLowerCase();
  const message = String(error?.message || '').toLowerCase();

  if (code === 'email_not_confirmed' || message.includes('email not confirmed')) {
    return 'Tu correo aún no está confirmado. Pide al administrador del sistema que confirme la cuenta en Supabase.';
  }

  if (
    code === 'invalid_credentials' ||
    code === 'invalid_grant' ||
    message.includes('invalid login credentials') ||
    message.includes('invalid credentials')
  ) {
    return 'Correo o contraseña incorrectos.';
  }

  if (message.includes('failed to fetch') || message.includes('network')) {
    return 'No se pudo conectar con Supabase. Revisa tu conexión e inténtalo de nuevo.';
  }

  return fallback;
}

function rpcError(error, fallback) {
  const message = String(error?.message || '');

  if (message.includes('INVITACION_INVALIDA')) {
    return 'La invitación no es válida: revisa el código o pide una nueva.';
  }
  if (message.includes('SOLO_JEFE')) {
    return 'Solo el jefe puede crear invitaciones.';
  }
  if (message.includes('NO_ACTIVADO')) {
    return 'Tu cuenta está en modo lectura: activa tu fondo con el código de activación para poder usarla.';
  }
  if (message.includes('TELEFONO_INVALIDO')) {
    return 'El teléfono debe tener 8 dígitos.';
  }
  if (message.includes('NOMBRE_REQUERIDO')) {
    return 'Ingresa el nombre del trabajador.';
  }
  if (message.includes('TELEFONO_YA_REGISTRADO')) {
    return 'Ya existe un trabajador con ese teléfono en la organización.';
  }
  if (message.includes('INVITACION_NO_USADA')) {
    return 'No hay una invitación activada para ese teléfono.';
  }
  if (message.includes('TELEFONO_NO_COINCIDE')) {
    return 'El teléfono no coincide con el correo de tu usuario.';
  }
  if (message.includes('SIN_ORGANIZACION')) {
    return 'Tu usuario no tiene una organización activa.';
  }
  if (message.includes('NO_SE_PUDO_GENERAR_CODIGO')) {
    return 'No se pudo generar el código. Inténtalo de nuevo.';
  }
  if (message.includes('CODIGO_INVALIDO')) {
    return 'Ese código de activación no es válido para tu cuenta. Revisa el código que te entregó el administrador del sistema.';
  }
  if (message.includes('YA_ACTIVADO')) {
    return 'Tu fondo ya está activado.';
  }
  if (message.includes('SOLO_ADMIN')) {
    return 'Solo el administrador del sistema puede ver los códigos de activación.';
  }
  if (message.includes('REGISTRO_ELIMINADO') || message.includes('REGISTRO_VENCIDO')) {
    return 'Tu registro fue eliminado por pasar más de una semana sin activar. Regístrate de nuevo si quieres usar FONDO.';
  }

  return message ? `${fallback} (${message})` : fallback;
}

export async function fetchProfile(userId) {
  if (!supabase) return null;

  const { data, error } = await supabase
    .from('perfiles')
    .select('id, org_id, rol, nombre, telefono, estado')
    .eq('id', userId)
    .maybeSingle();

  if (error) throw new Error(error.message || 'No se pudo leer el perfil.');
  return data;
}

// Estado de activación del fondo del usuario que llama. Devuelve
// { activado, creada_en, vence_en, dias_restantes, expirado, eliminado }.
// Si el fondo lleva más de 7 días sin activar, la propia RPC lo borra
// (organización + usuario Auth) y devuelve expirado/eliminado.
export async function fetchActivationState(scope) {
  const session = loadActiveSession();
  const resolvedScope = scope || (session?.userId ? { userId: session.userId, orgId: session.orgId || '' } : { userId: 'anon', orgId: 'none' });
  return cachedReadData({
    scope: resolvedScope,
    resource: 'activationState',
    timeoutMs: 8000,
    maxAgeMs: 0,
    fetcher: async () => {
      if (!supabase) {
        const err = new Error('Sin conexión a Supabase.');
        err.isOfflineCache = true;
        throw err;
      }
      const { data, error } = await supabase.rpc('mi_estado_activacion');
      if (error) {
        if (isNetworkError(error)) throw error;
        throw new Error(rpcError(error, 'No se pudo leer el estado de activación.'));
      }
      return data || { activado: false };
    },
  });
}

export async function isPlatformAdmin() {
  if (!supabase) return false;
  try {
    const { data, error } = await supabase.rpc('is_platform_admin');
    if (error) return false;
    return data === true;
  } catch {
    return false;
  }
}

// Solo el administrador del sistema puede ver los códigos de activación pendientes.
export async function listActivationCodes(scope) {
  const session = loadActiveSession();
  const resolvedScope = scope || (session?.userId ? { userId: session.userId, orgId: session.orgId || '' } : { userId: 'anon', orgId: 'none' });
  return cachedReadData({
    scope: resolvedScope,
    resource: 'activationCodes',
    timeoutMs: 8000,
    maxAgeMs: 0,
    fetcher: async () => {
      if (!supabase) {
        const err = new Error('Sin conexión a Supabase.');
        err.isOfflineCache = true;
        throw err;
      }
      const { data, error } = await supabase.rpc('listar_codigos_activacion');
      if (error) {
        if (isNetworkError(error)) throw error;
        throw new Error(rpcError(error, 'No se pudieron leer los códigos de activación.'));
      }
      return Array.isArray(data) ? data : [];
    },
  });
}

// Panel del administrador del sistema: TODOS los jefes registrados con
// su teléfono, correo, fondo, código y estado activado/pendiente.
// La RPC rechaza a quien no sea platform_admin.
export async function listRegistrosJefe(scope) {
  const session = loadActiveSession();
  const resolvedScope = scope || (session?.userId ? { userId: session.userId, orgId: session.orgId || '' } : { userId: 'anon', orgId: 'none' });
  return cachedReadData({
    scope: resolvedScope,
    resource: 'registrosJefe',
    timeoutMs: 8000,
    maxAgeMs: 0,
    fetcher: async () => {
      if (!supabase) {
        const err = new Error('Sin conexión a Supabase.');
        err.isOfflineCache = true;
        throw err;
      }
      const { data, error } = await supabase.rpc('listar_registros_jefe');
      if (error) {
        if (isNetworkError(error)) throw error;
        throw new Error(rpcError(error, 'No se pudieron leer los registros de jefes.'));
      }
      return Array.isArray(data) ? data : [];
    },
  });
}

export async function redeemActivationCode(code) {
  if (!supabase) throw new Error('Sin conexión a Supabase.');

  const { data, error } = await supabase.rpc('canjear_codigo_activacion', {
    p_codigo: String(code || '').trim().toUpperCase(),
  });

  if (error) {
    throw new Error(rpcError(error, 'No se pudo activar tu fondo.'));
  }
  return data;
}

// Registro de un jefe nuevo: crea su cuenta Auth y, en la misma llamada,
// su organización/fondo con monedas CUP/USD/EUR.
// El código de activación se genera en el servidor y NO se devuelve aquí:
// solo el administrador del sistema lo ve. El jefe queda en modo lectura hasta activarlo.
export async function signUpBoss({ name, phone, email, password }) {
  if (!supabase) throw new Error('Sin conexión a Supabase.');

  const cleanEmail = String(email || '').trim();
  const cleanName = String(name || '').trim();
  const cleanPhone = normalizeCubanPhone(phone);

  const { data, error } = await supabase.auth.signUp({
    email: cleanEmail,
    password,
    options: { data: { nombre: cleanName, telefono: cleanPhone } },
  });

  if (error) {
    const code = String(error?.code || '').toLowerCase();
    const message = String(error?.message || '').toLowerCase();

    if (
      code === 'signup_disabled' ||
      message.includes('signups not allowed') ||
      message.includes('signup is disabled') ||
      message.includes('signup disabled')
    ) {
      throw new Error(
        'El registro público está desactivado en Supabase. Pide al administrador del sistema que active "Allow new users to sign up" en Authentication > Providers > Email.',
      );
    }

    if (code === 'email_not_confirmed' || message.includes('email not confirmed')) {
      throw new Error(
        'La confirmación de correo está activada en Supabase. Pide al administrador del sistema que la desactive en Authentication > Providers > Email.',
      );
    }

    if (
      code === 'user_already_exists' ||
      message.includes('user already registered') ||
      message.includes('already registered') ||
      message.includes('already exists')
    ) {
      // Ya existe: entra y, si su fondo quedó sin crear en un intento
      // anterior, signInBoss lo crea ahora (recuperación, idempotente).
      return signInBoss(cleanEmail, password, cleanName, cleanPhone);
    }

    throw new Error(
      authError(error, 'No se pudo crear tu cuenta de jefe. Inténtalo de nuevo.'),
    );
  }

  if (!data?.user?.id) {
    throw new Error('Supabase no devolvió el usuario al crear tu cuenta.');
  }

  // Crear organización + perfil de jefe + monedas + cajas + código.
  // Idempotente: si el perfil ya existe, devuelve el fondo existente.
  const { data: orgData, error: orgError } = await supabase.rpc('registrar_jefe', {
    p_nombre: cleanName,
    p_telefono: cleanPhone || null,
  });

  if (orgError) {
    throw new Error(
      rpcError(
        orgError,
        'Se creó tu cuenta pero no se pudo crear tu fondo. Toca Entrar con tu correo y contraseña y la app terminará de crear tu fondo.',
      ),
    );
  }

  // Si no hay sesión (confirmación por correo activada por error), avisar.
  if (!data?.session) {
    throw new Error(
      'Tu cuenta se creó pero Supabase no devolvió sesión. Revisa que la confirmación de correo esté desactivada.',
    );
  }

  const session = await signInBoss(cleanEmail, password);
  return { ...session, orgCreated: true, orgData: orgData || null };
}

export async function signInBoss(email, password, nombreRegistro = '', telefonoRegistro = '') {
  if (!supabase) throw new Error('Sin conexión a Supabase.');

  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password,
  });

  if (error) {
    throw new Error(authError(error, 'No se pudo entrar como jefe.'));
  }

  const userId = data?.user?.id;
  if (!userId) throw new Error('Supabase no devolvió el usuario.');

  let profile = await fetchProfile(userId);

  // Recuperación: la cuenta existe pero el fondo no se creó en el registro
  // (por ejemplo, la caché de funciones de Supabase estaba desactualizada).
  // registrar_jefe es idempotente: crea organización, perfil, monedas,
  // cajas y código solo si faltan. Las cuentas sintéticas de trabajador
  // (@fondo.local) nunca se convierten en jefe por esta vía.
  if (!profile && !email.trim().toLowerCase().endsWith('@fondo.local')) {
    const nombre =
      String(nombreRegistro || '').trim() ||
      String(data?.user?.user_metadata?.nombre || '').trim() ||
      email.trim().split('@')[0];
    const telefono =
      normalizeCubanPhone(telefonoRegistro) ||
      normalizeCubanPhone(data?.user?.user_metadata?.telefono);
    const { error: orgError } = await supabase.rpc('registrar_jefe', {
      p_nombre: nombre,
      p_telefono: telefono || null,
    });
    if (orgError) {
      await supabase.auth.signOut();
      throw new Error(
        rpcError(orgError, 'Tu cuenta existe pero no se pudo crear tu fondo. Inténtalo de nuevo en unos minutos.'),
      );
    }
    profile = await fetchProfile(userId);
  }

  if (!profile || profile.rol !== 'jefe') {
    await supabase.auth.signOut();
    throw new Error('Esta cuenta no es de jefe. Solo el jefe puede entrar aquí.');
  }

  if (profile.estado && profile.estado !== 'activo') {
    await supabase.auth.signOut();
    throw new Error('Tu perfil de jefe está inactivo. Pide al administrador del sistema que lo active.');
  }

  // Modo lectura o vencido: se lee el estado de activación del fondo.
  let activado = true;
  try {
    const state = await fetchActivationState();
    if (state?.expirado || state?.eliminado) {
      await supabase.auth.signOut();
      throw new Error(
        'Tu registro fue eliminado por pasar más de una semana sin activar. Regístrate de nuevo si quieres usar FONDO.',
      );
    }
    activado = state?.activado !== false;
  } catch (stateError) {
    // Si la migración 0008 aún no está aplicada, la RPC no existe: no bloquear
    // al administrador del sistema (su fondo ya existía antes). Los jefes nuevos no llegan aquí
    // sin la migración, porque registrar_jefe tampoco existiría.
    if (String(stateError?.message || '').includes('no se pudo leer el estado')) {
      activado = true;
    } else {
      throw stateError;
    }
  }

  return {
    kind: 'real',
    role: 'jefe',
    userId,
    orgId: profile.org_id,
    nombre: profile.nombre,
    email: email.trim(),
    phone: profile.telefono || '',
    activado,
  };
}

export async function signUpWorker(phone, pin) {
  if (!supabase) throw new Error('Sin conexión a Supabase.');

  const { data, error } = await supabase.auth.signUp({
    email: phoneToEmail(phone),
    password: phoneToPassword(pin),
  });

  if (error) {
    const code = String(error?.code || '').toLowerCase();
    const message = String(error?.message || '').toLowerCase();

    if (
      code === 'signup_disabled' ||
      message.includes('signups not allowed') ||
      message.includes('signup is disabled') ||
      message.includes('signup disabled')
    ) {
      throw new Error(
        'El registro público está desactivado en Supabase. Pide al administrador del sistema que active "Allow new users to sign up" en Authentication > Providers > Email.',
      );
    }

    if (code === 'email_not_confirmed' || message.includes('email not confirmed')) {
      throw new Error(
        'La confirmación de correo está activada en Supabase. Pide al administrador del sistema que la desactive en Authentication > Providers > Email para que puedas entrar directo.',
      );
    }

    if (
      code === 'user_already_exists' ||
      message.includes('user already registered') ||
      message.includes('already registered') ||
      message.includes('already exists')
    ) {
      return signInWorker(phone, pin);
    }

    throw new Error(
      authError(
        error,
        'No se pudo crear tu cuenta. Revisa los ajustes de Supabase e inténtalo de nuevo.',
      ),
    );
  }

  if (!data?.session) {
    throw new Error(
      'Supabase no devolvió una sesión al crear tu cuenta. Revisa que el registro público esté activo y la confirmación de correo desactivada.',
    );
  }

  return data.session;
}

export async function signInWorker(phone, pin) {
  if (!supabase) throw new Error('Sin conexión a Supabase.');

  const { data, error } = await supabase.auth.signInWithPassword({
    email: phoneToEmail(phone),
    password: phoneToPassword(pin),
  });

  if (error) {
    const code = String(error?.code || '').toLowerCase();
    const message = String(error?.message || '').toLowerCase();

    if (
      code === 'invalid_credentials' ||
      code === 'invalid_grant' ||
      message.includes('invalid login credentials') ||
      message.includes('invalid credentials')
    ) {
      throw new Error(
        'Teléfono o PIN incorrectos, o tu cuenta aún no está creada. Revisa el PIN o vuelve a activar tu invitación.',
      );
    }

    throw new Error(authError(error, 'No se pudo entrar como trabajador.'));
  }

  const userId = data?.user?.id;
  if (!userId) throw new Error('Supabase no devolvió el usuario.');

  let profile = await fetchProfile(userId);

  if (!profile) {
    const { error: completionError } = await supabase.rpc(
      'completar_perfil_trabajador',
      { p_telefono: phone },
    );

    if (completionError) {
      await supabase.auth.signOut();
      throw new Error(
        rpcError(completionError, 'No se pudo completar tu perfil de trabajador.'),
      );
    }

    profile = await fetchProfile(userId);
  }

  if (!profile) {
    await supabase.auth.signOut();
    throw new Error('No se pudo crear tu perfil de trabajador.');
  }

  if (profile.rol !== 'trabajador') {
    await supabase.auth.signOut();
    throw new Error('Esta cuenta no es de trabajador.');
  }

  return {
    kind: 'real',
    role: 'trabajador',
    userId,
    orgId: profile.org_id,
    nombre: profile.nombre,
    email: phoneToEmail(phone),
    phone: profile.telefono || phone,
    activado: true,
  };
}

export async function createInvitation({ name, phone }) {
  if (!supabase) throw new Error('Sin conexión a Supabase.');

  const { data, error } = await supabase.rpc('crear_invitacion', {
    p_telefono: phone,
    p_nombre: name.trim(),
  });

  if (error) {
    throw new Error(rpcError(error, 'No se pudo crear la invitación.'));
  }

  const code = typeof data === 'string' ? data : data?.codigo;
  if (!code) throw new Error('No se pudo obtener el código de invitación.');

  return code;
}

export async function redeemInvitation({ phone, code, pin }) {
  if (!supabase) throw new Error('Sin conexión a Supabase.');

  const { data, error } = await supabase.rpc('canjear_invitacion', {
    p_telefono: phone,
    p_codigo: code.trim().toUpperCase(),
    p_pin: pin,
  });

  if (error) {
    throw new Error(rpcError(error, 'No se pudo canjear la invitación.'));
  }

  return {
    ok: true,
    nombre: typeof data?.nombre === 'string' ? data.nombre : '',
  };
}

export function createOperationId() {
  return newUuid();
}

export async function signOutReal() {
  if (!supabase) return;
  try {
    await supabase.auth.signOut();
  } catch {
    // Cerrar la sesión local no debe romper la app aunque falle la red.
  }
}
