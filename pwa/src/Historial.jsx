import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatOrderMoney, formatTasa } from './realOrders.js';
import {
  TIPOS_HISTORIAL,
  PERIODOS_HISTORIAL,
  desdePeriodo,
  agruparPorDia,
  resumenTotales,
  cargarHistorial,
  cargarMasHistorial,
  cargarTrabajadoresHistorial,
} from './historial.js';

const ETIQUETAS = {
  compra: 'Compra',
  venta: 'Venta',
  entrega: 'Entrega',
  asignado: 'Asignado',
  desasignado: 'Desasignado',
};

const ICONOS = {
  compra: 'arrow-down',
  venta: 'arrow-up',
  entrega: 'package',
  asignado: 'wallet',
  desasignado: 'undo',
};


const SIMBOLOS = {
  'arrow-down': '\u2193', 'arrow-up': '\u2191', package: '\u2713', wallet: '+',
  undo: '\u2212', alert: '!', list: '\u2630', x: '\u00d7',
  'arrow-left': '\u2190', refresh: '\u21bb', search: '\u2315',
};

function Icono({ nombre }) {
  return <span aria-hidden="true" className="historial-simbolo">{SIMBOLOS[nombre] || '\u2022'}</span>;
}

function hora(fecha) {
  return new Intl.DateTimeFormat('es', { hour: 'numeric', minute: '2-digit' }).format(new Date(fecha));
}

function fechaHora(fecha) {
  return new Intl.DateTimeFormat('es', {
    day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit',
  }).format(new Date(fecha));
}

function estadoTexto(fila) {
  if (fila.estado === 'fallida') return 'No se pudo';
  if (fila.estado === 'cancelada') return 'Cancelada';
  return 'Confirmada';
}

function FilaHistorial({ fila, onAbrir }) {
  const fallida = fila.estado === 'fallida';
  const cancelada = fila.estado === 'cancelada';
  return (
    <button type="button" className="historial-row" onClick={() => onAbrir(fila)}>
      <span className={`historial-icono tipo-${fila.tipo}${fallida ? ' es-fallida' : ''}${cancelada ? ' es-cancelada' : ''}`}>
        <Icono nombre={fallida ? 'alert' : ICONOS[fila.tipo] || 'list'} />
      </span>
      <span className="historial-main">
        <span className="historial-linea">
          <strong>{ETIQUETAS[fila.tipo] || fila.tipo}</strong>
          {(fallida || cancelada) && <span className={`historial-estado ${fila.estado}`}>{estadoTexto(fila)}</span>}
          <span className="historial-hora">{hora(fila.fecha)}</span>
        </span>
        <span className="historial-cliente">{fila.cliente}</span>
        <span className="historial-sub">
          {fila.trabajador}
          {fila.origen === 'trabajador' && fila.tipo === 'compra'
            ? ' · Compra del trabajador'
            : ''}
          {(fila.tipo === 'compra' || fila.tipo === 'venta') && fila.tasa
            ? ` · Tasa ${formatTasa(fila.tasa)} · ${formatOrderMoney(fila.equivalente_cup_cents, 'CUP')}`
            : ''}
        </span>
        {fallida && fila.motivo && <span className="historial-motivo">{fila.motivo}</span>}
      </span>
      <span className="historial-monto">{formatOrderMoney(fila.monto_cents, fila.moneda)}</span>
    </button>
  );
}

function DetalleHistorial({ fila, onCerrar }) {
  if (!fila) return null;
  const esOrden = fila.id?.startsWith('orden:');
  const filas = [
    ['Tipo', ETIQUETAS[fila.tipo] || fila.tipo],
    ['Estado', estadoTexto(fila)],
    [fila.tipo === 'asignado' || fila.tipo === 'desasignado' ? 'Trabajador' : fila.tipo === 'compra' && fila.origen === 'trabajador' ? 'Vendedor' : 'Cliente', fila.cliente],
    ['Trabajador', fila.trabajador],
    ['Monto', formatOrderMoney(fila.monto_cents, fila.moneda)],
  ];
  if (fila.origen) {
    filas.push([
      'Origen',
      fila.origen === 'trabajador'
        ? 'Registrada por el trabajador'
        : 'Orden del jefe',
    ]);
  }
  if ((fila.tipo === 'compra' || fila.tipo === 'venta') && fila.tasa) {
    filas.push(['Tasa', formatTasa(fila.tasa)]);
    filas.push(['Equivalente', formatOrderMoney(fila.equivalente_cup_cents, 'CUP')]);
  }
  filas.push(['Fecha y hora', fechaHora(fila.fecha)]);
  if (fila.telefono) filas.push(['Teléfono', fila.telefono]);
  if (fila.direccion) filas.push(['Dirección', fila.direccion]);
  if (fila.codigo) filas.push(['Código de orden', fila.codigo]);
  if (fila.nota) filas.push(['Nota', fila.nota]); if (fila.resumen) filas.push(['Resumen de entrega', fila.resumen]);
  if (fila.motivo) filas.push([fila.estado === 'fallida' ? 'Motivo' : 'Motivo de cancelación', fila.motivo]);

  const resumen = fila.estado === 'completada'
    ? `${ETIQUETAS[fila.tipo]} confirmada de ${formatOrderMoney(fila.monto_cents, fila.moneda)} para ${fila.cliente}, registrada por ${fila.trabajador}.`
    : fila.estado === 'fallida'
      ? `No se pudo completar: ${fila.motivo || 'sin motivo registrado.'}`
      : `Orden cancelada${fila.motivo ? `: ${fila.motivo}` : '.'}`;

  return (
    <div className="historial-detalle-fondo" role="presentation" onClick={onCerrar}>
      <section className="historial-detalle" role="dialog" aria-modal="true" aria-label="Detalle del historial" onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>{ETIQUETAS[fila.tipo] || 'Detalle'}</h2>
          <button type="button" className="historial-cerrar" onClick={onCerrar} aria-label="Cerrar detalle">
            <Icono nombre="x" />
          </button>
        </header>
        <p className="historial-resumen">{resumen}</p>
        <dl>
          {filas.map(([clave, valor]) => (
            <div key={clave}>
              <dt>{clave}</dt>
              <dd>{valor}</dd>
            </div>
          ))}
        </dl>
        {esOrden && fila.estado === 'completada' && (
          <p className="historial-nota">Resumen de entrega: el trabajador confirmó esta operación y quedó registrada en el historial del fondo.</p>
        )}
      </section>
    </div>
  );
}

export default function Historial({ session, online, onBack }) {
  const [periodo, setPeriodo] = useState('mes');
  const [tipo, setTipo] = useState('todo');
  const [trabajadorId, setTrabajadorId] = useState('');
  const [busqueda, setBusqueda] = useState('');
  const [busquedaAplicada, setBusquedaAplicada] = useState('');
  const [trabajadores, setTrabajadores] = useState([]);
  const [filas, setFilas] = useState([]);
  const [totales, setTotales] = useState([]);
  const [totalFilas, setTotalFilas] = useState(0);
  const [hayMas, setHayMas] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [cargandoMas, setCargandoMas] = useState(false);
  const [error, setError] = useState('');
  const [desdeCopia, setDesdeCopia] = useState(false);
  const [detalle, setDetalle] = useState(null);
  const peticion = useRef(0);

  const filtros = useMemo(() => ({
    periodo,
    desde: desdePeriodo(periodo),
    tipo,
    trabajadorId,
    busqueda: busquedaAplicada,
  }), [periodo, tipo, trabajadorId, busquedaAplicada]);

  const cargar = useCallback(async () => {
    const id = ++peticion.current;
    setCargando(true);
    setError('');
    try {
      const resultado = await cargarHistorial(session, filtros);
      if (peticion.current !== id) return;
      setFilas(resultado.data.filas);
      setTotales(resultado.data.totales);
      setTotalFilas(resultado.data.totalFilas);
      setHayMas(resultado.data.hayMas);
      setDesdeCopia(Boolean(resultado.fromCache));
    } catch (e) {
      if (peticion.current !== id) return;
      setError(online
        ? 'No se pudo cargar el historial. Revisa tu conexión e inténtalo otra vez.'
        : 'Sin conexión y todavía no hay una copia guardada de este historial en el teléfono.');
    } finally {
      if (peticion.current === id) setCargando(false);
    }
  }, [session, filtros, online]);

  useEffect(() => { cargar(); }, [cargar]);

  useEffect(() => {
    let vigente = true;
    cargarTrabajadoresHistorial(session)
      .then((r) => { if (vigente) setTrabajadores(r.data || []); })
      .catch(() => {});
    return () => { vigente = false; };
  }, [session]);

  // Al volver la conexión, el historial se actualiza solo.
  const estabaOnline = useRef(online);
  useEffect(() => {
    if (online && !estabaOnline.current) cargar();
    estabaOnline.current = online;
  }, [online, cargar]);

  async function verMas() {
    const ultima = filas[filas.length - 1];
    if (!ultima || cargandoMas) return;
    setCargandoMas(true);
    setError('');
    try {
      const resultado = await cargarMasHistorial(filtros, { fecha: ultima.fecha, id: ultima.id });
      setFilas((previas) => {
        const ids = new Set(previas.map((f) => f.id));
        return [...previas, ...resultado.filas.filter((f) => !ids.has(f.id))];
      });
      setHayMas(resultado.hayMas);
    } catch {
      setError('No se pudieron cargar más operaciones. Revisa tu conexión e inténtalo otra vez.');
    } finally {
      setCargandoMas(false);
    }
  }

  const grupos = useMemo(() => agruparPorDia(filas), [filas]);
  const resumen = useMemo(() => resumenTotales(totales), [totales]);

  return (
    <main className="screen historial-screen">
      <header className="historial-header">
        <button type="button" className="historial-volver" onClick={onBack} aria-label="Volver">
          <Icono nombre="arrow-left" />
        </button>
        <div>
          <h1>Historial</h1>
          <p>Todas las operaciones de tu fondo</p>
        </div>
        <button type="button" className="historial-actualizar" onClick={cargar} disabled={cargando} aria-label="Actualizar historial">
          <Icono nombre="refresh" />
        </button>
      </header>

      {!online && (
        <p className="historial-aviso" role="status">
          Sin conexión. Estás viendo la última copia guardada en el teléfono.
        </p>
      )}
      {online && desdeCopia && (
        <p className="historial-aviso" role="status">Mostrando la copia guardada mientras se actualiza.</p>
      )}

      <section className="historial-totales" aria-label="Totales del periodo">
        {[['venta', 'Vendido'], ['compra', 'Comprado'], ['entrega', 'Entregado']].map(([clave, etiqueta]) => (
          <article key={clave} className={`historial-total tipo-${clave}`}>
            <span>{etiqueta}</span>
            {resumen[clave].length === 0
              ? <strong>{formatOrderMoney(0, 'USD')}</strong>
              : resumen[clave].map((t) => (
                <strong key={`${clave}-${t.moneda}`}>{formatOrderMoney(t.monto_cents, t.moneda)}</strong>
              ))}
          </article>
        ))}
      </section>

      <form
        className="historial-buscador"
        onSubmit={(e) => { e.preventDefault(); setBusquedaAplicada(busqueda); }}
      >
        <Icono nombre="search" />
        <input
          type="search"
          value={busqueda}
          onChange={(e) => setBusqueda(e.target.value)}
          placeholder="Buscar por cliente o beneficiario"
          aria-label="Buscar por cliente o beneficiario"
        />
        {busqueda && (
          <button type="button" onClick={() => { setBusqueda(''); setBusquedaAplicada(''); }} aria-label="Limpiar búsqueda">
            <Icono nombre="x" />
          </button>
        )}
        <button type="submit" className="historial-buscar">Buscar</button>
      </form>

      <div className="historial-chips" role="group" aria-label="Filtrar por tipo">
        {TIPOS_HISTORIAL.map((t) => (
          <button key={t.valor} type="button" className={tipo === t.valor ? 'activo' : ''} onClick={() => setTipo(t.valor)}>
            {t.etiqueta}
          </button>
        ))}
      </div>

      <div className="historial-filtros">
        <label>
          Periodo
          <select value={periodo} onChange={(e) => setPeriodo(e.target.value)} aria-label="Periodo">
            {PERIODOS_HISTORIAL.map((p) => <option key={p.valor} value={p.valor}>{p.etiqueta}</option>)}
          </select>
        </label>
        <label>
          Trabajador
          <select value={trabajadorId} onChange={(e) => setTrabajadorId(e.target.value)} aria-label="Trabajador">
            <option value="">Todos</option>
            {trabajadores.map((t) => <option key={t.id} value={t.id}>{t.nombre}</option>)}
          </select>
        </label>
      </div>

      {error && <p className="historial-error" role="alert">{error}</p>}

      {cargando && filas.length === 0 ? (
        <p className="historial-vacio">Cargando historial…</p>
      ) : filas.length === 0 ? (
        <div className="historial-vacio">
          <Icono nombre="list" />
          <strong>Sin operaciones en este periodo</strong>
          <span>Cuando se confirmen compras, ventas, entregas o asignaciones, aparecerán aquí.</span>
        </div>
      ) : (
        <>
          <p className="historial-conteo">
            {totalFilas} {totalFilas === 1 ? 'operación' : 'operaciones'} en el periodo y filtro elegidos
          </p>
          {grupos.map((grupo) => (
            <section key={grupo.etiqueta} className="historial-grupo">
              <h2>{grupo.etiqueta}</h2>
              <div className="historial-lista">
                {grupo.filas.map((fila) => (
                  <FilaHistorial key={fila.id} fila={fila} onAbrir={setDetalle} />
                ))}
              </div>
            </section>
          ))}
          {hayMas && (
            <button type="button" className="historial-ver-mas" onClick={verMas} disabled={cargandoMas || !online}>
              {cargandoMas ? 'Cargando…' : online ? 'Ver más' : 'Ver más (necesita conexión)'}
            </button>
          )}
        </>
      )}

      <DetalleHistorial fila={detalle} onCerrar={() => setDetalle(null)} />
    </main>
  );
}
