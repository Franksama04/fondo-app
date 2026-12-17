import assert from 'node:assert/strict';
import test from 'node:test';
import { filterRegistros, formatPhone, normalizeCubanPhone, splitRegistros } from './registros.js';

test('normalizeCubanPhone acepta +53, espacios y guiones', () => {
  assert.equal(normalizeCubanPhone('+53 5000 0002'), '50000002');
  assert.equal(normalizeCubanPhone('5000-0002'), '50000002');
  assert.equal(normalizeCubanPhone('5350000002'), '50000002');
});

test('normalizeCubanPhone rechaza lo que no es móvil cubano', () => {
  assert.equal(normalizeCubanPhone(''), '');
  assert.equal(normalizeCubanPhone('12345678'), '');
  assert.equal(normalizeCubanPhone('5000002'), '');
  assert.equal(normalizeCubanPhone(null), '');
});

test('formatPhone muestra +53 o sin teléfono', () => {
  assert.equal(formatPhone('50000002'), '+53 5000 0002');
  assert.equal(formatPhone(null), 'Sin teléfono');
});

const rows = [
  { nombre: 'Miguelito', telefono: '50000002', email: 'm@example.com', fondo: 'Miguelito', activado: false, dias_restantes: 3 },
  { nombre: 'Francito', telefono: '51234567', email: 'f@example.com', fondo: 'Francito', activado: false, dias_restantes: 1 },
  { nombre: 'Viejo', telefono: null, email: 'v@example.com', fondo: 'Fondo Principal', activado: true, activada_en: '2026-12-15T00:00:00Z' },
];

test('splitRegistros separa pendientes (menos días primero) y activados', () => {
  const { pendientes, activados } = splitRegistros(rows);
  assert.deepEqual(pendientes.map((r) => r.nombre), ['Francito', 'Miguelito']);
  assert.deepEqual(activados.map((r) => r.nombre), ['Viejo']);
});

test('filterRegistros busca por nombre, correo y dígitos del teléfono', () => {
  assert.equal(filterRegistros(rows, 'miguel').length, 1);
  assert.equal(filterRegistros(rows, '5000').length, 1);
  assert.equal(filterRegistros(rows, 'example.com').length, 3);
  assert.equal(filterRegistros(rows, '').length, 3);
});
