// MODO DE PRUEBA — todo local, todo de mentira, nada toca Supabase.
//
// Este módulo es el único sitio donde vive la prueba. Los datos se guardan
// en localStorage bajo la clave fondo.prueba.v1, separados de todo lo demás:
// - No lee ni escribe los saldos reales de Supabase.
// - No usa las claves locales de ejemplo (fondo.orders.v1, fondo.balances.v1).
// - No encola nada en la cola de sincronización: nada de aquí se envía
//   nunca a la nube, ni por RPC ni por REST.
// Por eso se puede repetir y limpiar sin borrar ningún dato real:
// "Limpiar prueba" borra solo fondo.prueba.v1 y vuelve a sembrar los
// datos de mentira. Salir del modo de prueba es solo cerrar la pantalla.
//
// Reglas que se practican aquí, iguales que en real:
// - El dinero sale de la caja del trabajador asignado al confirmar.
// - Sin comisiones, nunca.
// - La entrega necesita resumen; "No se pudo" necesita motivo; cancelar
//   necesita motivo y no mueve dinero.
// - Si no hay fondo al entregar, se pide fondo al jefe y el jefe lo
//   aprueba o lo rechaza. Frank hace los dos papeles en la prueba.

const PRUEBA_KEY = 'fondo.prueba.v1';

export const PRUEBA_RATE_CUP_PER_USD = 980;

function createId(prefix) {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function nowIso() {
  return new Date().toISOString();
}

export class PruebaError extends Error {
  constructor(message, needsFund = false) {
    super(message);
    this.name = 'PruebaError';
    this.needsFund = needsFund;
  }
}

function seedDoc() {
  return {
    version: 1,
    rate: PRUEBA_RATE_CUP_PER_USD,
    central: { usdCents: 100000, cupCents: 9800000 },
    worker: { id: 'prueba-trabajador-1', nombre: 'Miguel (prueba)', telefono: '50000000' },
    workerFund: { usdCents: 50000, cupCents: 4900000 },
    orders: [],
    operations: [],
    solicitudes: [],
    arqueos: [],
    orderSeq: 0,
  };
}

function isDoc(value) {
  return (
    value &&
    typeof value === 'object' &&
    value.version === 1 &&
    value.worker &&
    typeof value.worker === 'object' &&
    value.workerFund &&
    typeof value.workerFund === 'object' &&
    Array.isArray(value.orders) &&
    Array.isArray(value.operations) &&
    Array.isArray(value.solicitudes) &&
    Array.isArray(value.arqueos)
  );
}

export function loadPrueba() {
  try {
    const raw = localStorage.getItem(PRUEBA_KEY);
    if (!raw) return seedDoc();
    const data = JSON.parse(raw);
    return isDoc(data) ? data : seedDoc();
  } catch {
    return seedDoc();
  }
}

function savePrueba(doc) {
  try {
    localStorage.setItem(PRUEBA_KEY, JSON.stringify(doc));
  } catch {
    throw new PruebaError('No se pudo guardar la prueba en este dispositivo.');
  }
  return doc;
}

export function resetPrueba() {
  const doc = seedDoc();
  savePrueba(doc);
  return doc;
}

export function clearPrueba() {
  try {
    localStorage.removeItem(PRUEBA_KEY);
  } catch {
    // Sin almacenamiento, no hay nada que borrar.
  }
}

const FIELD = { USD: 'usdCents', CUP: 'cupCents' };

function findPendingOrder(doc, orderId) {
  const order = doc.orders.find((item) => item.id === orderId);
  if (!order) throw new PruebaError('No se encontró la orden de prueba.');
  if (order.estado !== 'pendiente') throw new PruebaError('Esta orden ya no está pendiente.');
  return order;
}

export function createTestOrder({ beneficiario, telefono, direccion, moneda, montoCents, nota }) {
  const doc = loadPrueba();

  if (!String(beneficiario || '').trim()) throw new PruebaError('Ingresa el nombre del beneficiario.');
  if (!String(telefono || '').trim()) throw new PruebaError('Ingresa el teléfono del beneficiario.');
  if (!String(direccion || '').trim()) throw new PruebaError('Ingresa la dirección de entrega.');
  if (!FIELD[moneda]) throw new PruebaError('Selecciona la moneda (USD o CUP).');
  if (!Number.isSafeInteger(montoCents) || montoCents <= 0) {
    throw new PruebaError('El monto debe ser mayor que 0.');
  }

  doc.orderSeq += 1;
  const order = {
    id: createId('prb-orden'),
    codigo: `PRB-${String(doc.orderSeq).padStart(4, '0')}`,
    trabajadorId: doc.worker.id,
    trabajadorNombre: doc.worker.nombre,
    beneficiario: String(beneficiario).trim(),
    telefono: String(telefono).trim(),
    direccion: String(direccion).trim(),
    moneda,
    montoCents,
    nota: String(nota || '').trim(),
    estado: 'pendiente',
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };

  doc.orders.push(order);
  savePrueba(doc);
  return { doc, order };
}

export function confirmTestDelivery({ orderId, summary }) {
  const doc = loadPrueba();
  const order = findPendingOrder(doc, orderId);

  if (!String(summary || '').trim()) {
    throw new PruebaError('Escribe un resumen corto de la entrega.');
  }

  const field = FIELD[order.moneda];
  if (doc.workerFund[field] < order.montoCents) {
    throw new PruebaError(
      `El trabajador de prueba no tiene fondo suficiente en ${order.moneda}. Pide fondo al jefe.`,
      true,
    );
  }

  doc.workerFund[field] -= order.montoCents;
  doc.operations.push({
    id: createId('prb-op'),
    tipo: 'pago_remesa',
    moneda: order.moneda,
    montoCents: order.montoCents,
    nota: `Orden ${order.codigo}`,
    createdAt: nowIso(),
  });
  order.estado = 'completada';
  order.summary = String(summary).trim();
  order.deliveredAt = nowIso();
  order.updatedAt = nowIso();
  savePrueba(doc);
  return { doc, order };
}

export function failTestOrder({ orderId, motivo }) {
  const doc = loadPrueba();
  const order = findPendingOrder(doc, orderId);

  if (!String(motivo || '').trim()) {
    throw new PruebaError('Escribe el motivo por el que no se pudo entregar.');
  }

  order.estado = 'fallida';
  order.failureReason = String(motivo).trim();
  order.failedAt = nowIso();
  order.updatedAt = nowIso();
  savePrueba(doc);
  return { doc, order };
}

export function cancelTestOrder({ orderId, motivo }) {
  const doc = loadPrueba();
  const order = findPendingOrder(doc, orderId);

  if (!String(motivo || '').trim()) {
    throw new PruebaError('Escribe el motivo de la cancelación.');
  }

  order.estado = 'cancelada';
  order.cancelReason = String(motivo).trim();
  order.cancelledAt = nowIso();
  order.updatedAt = nowIso();
  savePrueba(doc);
  return { doc, order };
}

export function requestTestFund({ moneda, montoCents, nota }) {
  const doc = loadPrueba();

  if (!FIELD[moneda]) throw new PruebaError('Selecciona la moneda (USD o CUP).');
  if (!Number.isSafeInteger(montoCents) || montoCents <= 0) {
    throw new PruebaError('El monto debe ser mayor que 0.');
  }

  const solicitud = {
    id: createId('prb-sol'),
    moneda,
    montoCents,
    nota: String(nota || '').trim(),
    estado: 'pendiente',
    createdAt: nowIso(),
  };
  doc.solicitudes.push(solicitud);
  savePrueba(doc);
  return { doc, solicitud };
}

export function resolveTestFund({ solicitudId, aprobar, respuesta }) {
  const doc = loadPrueba();
  const solicitud = doc.solicitudes.find((item) => item.id === solicitudId);
  if (!solicitud) throw new PruebaError('No se encontró la solicitud.');
  if (solicitud.estado !== 'pendiente') throw new PruebaError('Esta solicitud ya fue resuelta.');

  if (aprobar) {
    const field = FIELD[solicitud.moneda];
    doc.workerFund[field] += solicitud.montoCents;
    doc.operations.push({
      id: createId('prb-op'),
      tipo: 'asignacion_fondo',
      moneda: solicitud.moneda,
      montoCents: solicitud.montoCents,
      nota: 'Fondo aprobado (prueba)',
      createdAt: nowIso(),
    });
    solicitud.estado = 'aprobada';
  } else {
    solicitud.estado = 'rechazada';
  }
  solicitud.respuesta = String(respuesta || '').trim();
  solicitud.resolvedAt = nowIso();
  savePrueba(doc);
  return { doc, solicitud };
}

export function submitTestOperation({ tipo, montoCents }) {
  const doc = loadPrueba();

  if (tipo !== 'venta_divisa' && tipo !== 'compra_divisa') {
    throw new PruebaError('Elige vender o comprar divisa.');
  }
  if (!Number.isSafeInteger(montoCents) || montoCents <= 0) {
    throw new PruebaError('El monto debe ser mayor que 0.');
  }

  // Solo USD en la prueba, a la tasa fija de mentira (980 CUP).
  const cupCents = Math.round((montoCents * doc.rate) / 100);

  if (tipo === 'venta_divisa') {
    if (doc.workerFund.usdCents < montoCents) {
      throw new PruebaError('El trabajador de prueba no tiene suficientes USD para vender.');
    }
    doc.workerFund.usdCents -= montoCents;
    doc.workerFund.cupCents += cupCents;
  } else {
    if (doc.workerFund.cupCents < cupCents) {
      throw new PruebaError('El trabajador de prueba no tiene suficientes CUP para comprar.');
    }
    doc.workerFund.cupCents -= cupCents;
    doc.workerFund.usdCents += montoCents;
  }

  doc.operations.push({
    id: createId('prb-op'),
    tipo,
    moneda: 'USD',
    montoCents,
    cupCents,
    nota: 'Operación de prueba',
    createdAt: nowIso(),
  });
  savePrueba(doc);
  return { doc, cupCents };
}

export function closeTestCaja({ countedUsdCents, countedCupCents, nota }) {
  const doc = loadPrueba();

  if (!Number.isSafeInteger(countedUsdCents) || countedUsdCents < 0) {
    throw new PruebaError('El efectivo contado en USD debe ser un monto válido.');
  }
  if (!Number.isSafeInteger(countedCupCents) || countedCupCents < 0) {
    throw new PruebaError('El efectivo contado en CUP debe ser un monto válido.');
  }

  const arqueo = {
    id: createId('prb-arq'),
    createdAt: nowIso(),
    expectedUsdCents: doc.workerFund.usdCents,
    expectedCupCents: doc.workerFund.cupCents,
    countedUsdCents,
    countedCupCents,
    differenceUsdCents: countedUsdCents - doc.workerFund.usdCents,
    differenceCupCents: countedCupCents - doc.workerFund.cupCents,
    note: String(nota || '').trim(),
  };
  doc.arqueos.push(arqueo);
  savePrueba(doc);
  return { doc, arqueo };
}

export function buildTestReport(doc) {
  const stats = {
    operationsCount: doc.operations.length,
    totalSoldUsdCents: 0,
    totalSoldCupCents: 0,
    deliveredCount: 0,
    failedCount: 0,
    cancelledCount: 0,
    totalDeliveredUsdCents: 0,
    totalDeliveredCupCents: 0,
    solicitudesPendientes: doc.solicitudes.filter((s) => s.estado === 'pendiente').length,
    solicitudesAprobadas: doc.solicitudes.filter((s) => s.estado === 'aprobada').length,
    arqueosCount: doc.arqueos.length,
  };

  doc.operations.forEach((operation) => {
    if (operation.tipo === 'venta_divisa') {
      stats.totalSoldUsdCents += operation.montoCents;
      stats.totalSoldCupCents += operation.cupCents || 0;
    }
  });

  doc.orders.forEach((order) => {
    if (order.estado === 'completada') {
      stats.deliveredCount += 1;
      if (order.moneda === 'CUP') stats.totalDeliveredCupCents += order.montoCents;
      else stats.totalDeliveredUsdCents += order.montoCents;
    } else if (order.estado === 'fallida') {
      stats.failedCount += 1;
    } else if (order.estado === 'cancelada') {
      stats.cancelledCount += 1;
    }
  });

  return stats;
}
