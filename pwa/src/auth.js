import { supabase } from './supabase.js';

export function phoneToEmail(phone) {
  return `t${phone}@fondo.local`;
}

export function phoneToPassword(pin) {
  return `Fondo-${pin}`;
}

function authError(error, fallback) {
  const code = String(error?.code || '').toLowerCase();
  const message = String(error?.message || '').toLowerCase();

  if (code === 'email_not_confirmed' || message.includes('email not confirmed')) {
    return 'Tu correo aún no está confirmado. Pídele a Frank que confirme la cuenta en Supabase.';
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

export async function signInBoss(email, password) {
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

  const profile = await fetchProfile(userId);

  if (!profile || profile.rol !== 'jefe') {
    await supabase.auth.signOut();
    throw new Error('Esta cuenta no es de jefe. Solo el jefe puede entrar aquí.');
  }

  if (profile.estado && profile.estado !== 'activo') {
    await supabase.auth.signOut();
    throw new Error('Tu perfil de jefe está inactivo. Pídele a Frank que lo active.');
  }

  return {
    kind: 'real',
    role: 'jefe',
    userId,
    orgId: profile.org_id,
    nombre: profile.nombre,
    email: email.trim(),
    phone: profile.telefono || '',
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
        'El registro público está desactivado en Supabase. Pídele a Frank que active "Allow new users to sign up" en Authentication > Providers > Email.',
      );
    }

    if (code === 'email_not_confirmed' || message.includes('email not confirmed')) {
      throw new Error(
        'La confirmación de correo está activada en Supabase. Pídele a Frank que la desactive en Authentication > Providers > Email para que puedas entrar directo.',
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

export async function signOutReal() {
  if (!supabase) return;
  try {
    await supabase.auth.signOut();
  } catch {
    // Cerrar la sesión local no debe romper la app aunque falle la red.
  }
}
