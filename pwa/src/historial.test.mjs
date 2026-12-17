import assert from 'node:assert/strict';
import { desdePeriodo, etiquetaDia, agruparPorDia, resumenTotales } from './historial.js';

const ahora = new Date(2026, 11, 17, 12, 0, 0); // jueves
assert.equal(new Date(desdePeriodo('hoy', ahora)).getDate(), 17);
assert.equal(new Date(desdePeriodo('semana', ahora)).getDate(), 14); // lunes
assert.equal(new Date(desdePeriodo('mes', ahora)).getDate(), 1);
assert.equal(desdePeriodo('todo', ahora), null);
assert.equal(etiquetaDia(new Date(2026, 11, 17, 9), ahora), 'Hoy');
assert.equal(etiquetaDia(new Date(2026, 11, 16, 9), ahora), 'Ayer');
const grupos = agruparPorDia([
  { id: '1', fecha: new Date(2026, 11, 17, 10).toISOString() },
  { id: '2', fecha: new Date(2026, 11, 17, 9).toISOString() },
  { id: '3', fecha: new Date(2026, 11, 16, 9).toISOString() },
], ahora);
assert.deepEqual(grupos.map((g) => [g.etiqueta, g.filas.length]), [['Hoy', 2], ['Ayer', 1]]);
const resumen = resumenTotales([
  { tipo: 'venta', moneda: 'USD', monto_cents: 10000 },
  { tipo: 'compra', moneda: 'USD', monto_cents: 5000 },
  { tipo: 'entrega', moneda: 'EUR', monto_cents: 7000 },
  { tipo: 'asignado', moneda: 'USD', monto_cents: 99900 },
]);
assert.equal(resumen.venta[0].monto_cents, 10000);
assert.equal(resumen.compra[0].monto_cents, 5000);
assert.equal(resumen.entrega[0].moneda, 'EUR');
console.log('historial.test.mjs OK');
