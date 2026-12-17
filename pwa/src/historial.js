import { supabase } from './supabase.js';
import { cachedRead } from './offlineCache.js';

// Historial del jefe: una sola llamada de solo lectura trae órdenes
// terminadas y operaciones sin orden, ya sin duplicar la misma acción.
// La última respuesta queda guardada en el teléfono: sin conexión la
// pantalla abre con esa copia y al volver internet se actualiza sola.

export const TIPOS_HISTORIAL = [
  { valor: 'todo', etiqueta: 'Todo' },
  { valor: 'compra', etiqueta: 'Compra' },
  { valor: 'venta', etiqueta: 'Venta' },
  { valor: 'entrega', etiqueta: 'Entrega' },
  { valor: 'asignado', etiqueta: 'Asignado' },
  { valor: 'desasignado', etiqueta: 'Desasignado' },
];

export const PERIODOS_HISTORIAL = [
  { valor: 'hoy', etiqueta: 'Hoy' },
  { valor: 'semana', etiqueta: 'Esta semana' },
  { valor: 'mes', etiqueta: 'Este mes' },
  { valor: 'todo', etiqueta: 'Todo' },
];

export const LIMITE_PAGINA = 50;

// Inicio del periodo en la hora del teléfono, como instante ISO.
export function desdePeriodo(periodo, ahora = new Date()) {
  const d = new Date(ahora);
  d.setHours(0, 0, 0, 0);
  if (periodo === 'hoy') return d.toISOString();
  if (periodo === 'semana') {
    const dia = (d.getDay() + 6) % 7; // lunes = 0
    d.setDate(d.getDate() - dia);
    return d.toISOString();
  }
  if (periodo === 'mes') {
    d.setDate(1);
    return d.toISOString();
  }
  return null;
}

function claveDia(fecha) {
  const d = new Date(fecha);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

export function etiquetaDia(fecha, ahora = new Date()) {
  const hoy = claveDia(ahora);
  const ayer = claveDia(new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate() - 1));
  const clave = claveDia(fecha);
  if (clave === hoy) return 'Hoy';
  if (clave === ayer) return 'Ayer';
  return new Intl.DateTimeFormat('es', { weekday: 'long', day: 'numeric', month: 'long' })
    .format(new Date(fecha));
}

// Agrupa filas ya ordenadas de la más reciente a la más antigua por día.
export function agruparPorDia(filas, ahora = new Date()) {
  const grupos = [];
  for (const fila of filas || []) {
    const etiqueta = etiquetaDia(fila.fecha, ahora);
    const ultimo = grupos[grupos.length - 1];
    if (ultimo && ultimo.etiqueta === etiqueta) ultimo.filas.push(fila);
    else grupos.push({ etiqueta, filas: [fila] });
  }
  return grupos;
}

// Totales visibles arriba: solo operaciones confirmadas de compra, venta y
// entrega, separadas por moneda. No se calcula ninguna ganancia.
export function resumenTotales(totales) {
  const porTipo = { venta: [], compra: [], entrega: [] };
  for (const t of totales || []) {
    if (porTipo[t.tipo]) porTipo[t.tipo].push(t);
  }
  return porTipo;
}

async function pedirHistorial({ desde, tipo, trabajadorId, busqueda, cursor }) {
  const { data, error } = await supabase.rpc('historial_jefe', {
    p_limite: LIMITE_PAGINA,
    p_desde: desde,
    p_tipo: tipo === 'todo' ? null : tipo,
    p_trabajador_id: trabajadorId || null,
    p_busqueda: busqueda?.trim() ? busqueda.trim() : null,
    p_cursor_fecha: cursor?.fecha || null,
    p_cursor_id: cursor?.id || null,
  });
  if (error) throw error;
  return {
    filas: data?.filas || [],
    hayMas: Boolean(data?.hay_mas),
    totales: data?.totales || [],
    totalFilas: Number(data?.total_filas || 0),
  };
}

// Primera página con copia guardada para abrir sin conexión. Las páginas
// siguientes («Ver más») van directas, porque solo se piden con conexión.
export function cargarHistorial(session, filtros) {
  return cachedRead({
    scope: { userId: session.userId, orgId: session.orgId },
    resource: 'historial-jefe',
    params: {
      periodo: filtros.periodo,
      tipo: filtros.tipo,
      trabajadorId: filtros.trabajadorId || '',
      busqueda: (filtros.busqueda || '').trim().toLowerCase(),
    },
    fetcher: () => pedirHistorial({ ...filtros, cursor: null }),
  });
}

export function cargarMasHistorial(filtros, cursor) {
  return pedirHistorial({ ...filtros, cursor });
}

// Trabajadores del fondo para el filtro. También queda guardado para
// poder filtrar sin conexión con la última copia.
export function cargarTrabajadoresHistorial(session) {
  return cachedRead({
    scope: { userId: session.userId, orgId: session.orgId },
    resource: 'historial-trabajadores',
    params: {},
    fetcher: async () => {
      const { data, error } = await supabase
        .from('perfiles')
        .select('id,nombre,rol,estado')
        .eq('org_id', session.orgId)
        .eq('rol', 'trabajador')
        .order('nombre');
      if (error) throw error;
      return data || [];
    },
  });
}
