const SESSION_KEY = 'fondo.session.v1';
const REAL_SESSION_KEY = 'fondo.realSession.v1';

function createLocalToken() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;

    const data = JSON.parse(raw);
    if (
      !data ||
      typeof data.phone !== 'string' ||
      !/^\d{8}$/.test(data.phone) ||
      typeof data.token !== 'string' ||
      !data.token
    ) {
      return null;
    }

    return { phone: data.phone, token: data.token };
  } catch {
    return null;
  }
}

export function createSession(phone) {
  // La sesión local de prueba solo guarda el teléfono y un token. El PIN nunca se guarda.
  const session = { phone, token: createLocalToken() };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  return session;
}

function isRealSession(data) {
  return (
    data &&
    data.kind === 'real' &&
    (data.role === 'jefe' || data.role === 'trabajador') &&
    typeof data.userId === 'string' &&
    data.userId !== '' &&
    typeof data.orgId === 'string' &&
    data.orgId !== '' &&
    typeof data.nombre === 'string' &&
    data.nombre !== '' &&
    typeof data.email === 'string' &&
    typeof data.phone === 'string' &&
    (data.role !== 'trabajador' || /^\d{8}$/.test(data.phone))
  );
}

export function loadRealSession() {
  try {
    const raw = localStorage.getItem(REAL_SESSION_KEY);
    if (!raw) return null;

    const data = JSON.parse(raw);
    if (!isRealSession(data)) return null;

    // Solo se guardan datos de presentación. Ni el PIN ni la contraseña se
    // almacenan aquí; la sesión de Supabase la gestiona su propio cliente.
    return {
      kind: 'real',
      role: data.role,
      userId: data.userId,
      orgId: data.orgId,
      nombre: data.nombre,
      email: data.email,
      phone: data.phone,
    };
  } catch {
    return null;
  }
}

export function createRealSession(session) {
  const stored = {
    kind: 'real',
    role: session.role,
    userId: session.userId,
    orgId: session.orgId,
    nombre: session.nombre,
    email: session.email,
    phone: session.phone,
  };

  localStorage.setItem(REAL_SESSION_KEY, JSON.stringify(stored));
  return stored;
}

export function loadActiveSession() {
  return loadRealSession() || loadSession();
}

export function clearSession() {
  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(REAL_SESSION_KEY);
}
