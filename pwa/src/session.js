const REAL_SESSION_KEY = 'fondo.realSession.v1';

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
      // Jefe nuevo sin activar: false. Jefe activo o trabajador: true.
      // Las sesiones viejas (sin este campo) se tratan como activadas.
      activado: data.activado !== false,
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
    activado: session.activado !== false,
  };

  localStorage.setItem(REAL_SESSION_KEY, JSON.stringify(stored));
  return stored;
}

export function loadActiveSession() {
  // Ya no hay modo Local: solo valen las sesiones reales de Supabase.
  return loadRealSession();
}

export function getSessionScope(session = loadRealSession()) {
  if (!session) return null;
  return { userId: session.userId || '', orgId: session.orgId || '' };
}

export function clearSession() {
  // También se borra la clave vieja del modo Local, por si algún teléfono
  // la tiene guardada de una versión anterior.
  localStorage.removeItem('fondo.session.v1');
  localStorage.removeItem(REAL_SESSION_KEY);
}
