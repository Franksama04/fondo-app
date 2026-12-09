const WORKERS_KEY = 'fondo.workers.v1';
const PHONE_PATTERN = /^\d{8}$/;
const PIN_PATTERN = /^\d{4}$/;
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const INVITE_LENGTH = 6;

export class WorkerError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WorkerError';
  }
}

function createId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  return `worker-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function randomInt(max) {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint32Array(1);
    crypto.getRandomValues(bytes);
    return bytes[0] % max;
  }

  return Math.floor(Math.random() * max);
}

function createSalt() {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

// Hash local simple (FNV-1a con sal). No es criptográfico: sirve para no guardar
// el PIN en texto plano en este almacenamiento de demostración.
function hashPin(pin, salt) {
  let hash = 2166136261;
  const input = `${salt}:${pin}`;

  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  return (hash >>> 0).toString(16).padStart(8, '0');
}

function createInviteCode(existingCodes) {
  let code = '';

  do {
    code = Array.from(
      { length: INVITE_LENGTH },
      () => INVITE_ALPHABET[randomInt(INVITE_ALPHABET.length)],
    ).join('');
  } while (existingCodes.has(code));

  return code;
}

function isWorker(value) {
  return (
    value &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    value.name.trim() !== '' &&
    typeof value.phone === 'string' &&
    PHONE_PATTERN.test(value.phone) &&
    typeof value.pinHash === 'string' &&
    value.pinHash !== '' &&
    typeof value.pinSalt === 'string' &&
    value.pinSalt !== ''
  );
}

export function loadWorkers() {
  try {
    const raw = localStorage.getItem(WORKERS_KEY);
    if (!raw) return [];

    const data = JSON.parse(raw);
    if (!Array.isArray(data)) return [];

    return data.filter(isWorker);
  } catch {
    return [];
  }
}

function saveWorkers(workers) {
  try {
    localStorage.setItem(WORKERS_KEY, JSON.stringify(workers));
  } catch {
    throw new WorkerError('No se pudieron guardar los trabajadores en este dispositivo.');
  }
}

export function createWorker({ name, phone, pin }) {
  const cleanName = (name || '').trim();
  const cleanPhone = (phone || '').trim();
  const cleanPin = (pin || '').trim();

  if (!cleanName) {
    throw new WorkerError('Ingresa el nombre del trabajador.');
  }

  if (!PHONE_PATTERN.test(cleanPhone)) {
    throw new WorkerError('El teléfono debe tener 8 dígitos.');
  }

  if (!PIN_PATTERN.test(cleanPin)) {
    throw new WorkerError('El PIN debe tener 4 dígitos.');
  }

  const workers = loadWorkers();

  if (workers.some((worker) => worker.phone === cleanPhone)) {
    throw new WorkerError('Ya existe un trabajador con ese teléfono.');
  }

  const salt = createSalt();
  const existingCodes = new Set(
    workers.map((worker) => worker.inviteCode).filter((code) => typeof code === 'string'),
  );
  const inviteCode = createInviteCode(existingCodes);

  const worker = {
    id: createId(),
    name: cleanName,
    phone: cleanPhone,
    pinSalt: salt,
    pinHash: hashPin(cleanPin, salt),
    inviteCode,
    inviteUsed: false,
    createdAt: new Date().toISOString(),
  };

  saveWorkers([...workers, worker]);

  return { worker, inviteCode };
}
