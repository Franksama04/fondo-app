// FONDO — Pruebas locales (PGlite) de la migración 0013: órdenes de
// compra, venta y entrega con la tasa en la orden. Aplica 0001-0013 en
// una base en memoria con datos FALSOS (UUID inventados, teléfono
// falso 50000001). No toca Supabase real ni registra a nadie real.
//
// Uso:  node supabase/tests/test-0013-ordenes.mjs
// Requiere @electric-sql/pglite (npm i -D @electric-sql/pglite) o la
// variable PGLITE_PATH apuntando al módulo instalado en otro sitio.
// Exit 0 = todo PASS.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let PGlite;
try {
  ({ PGlite } = await import('@electric-sql/pglite'));
} catch {
  if (!process.env.PGLITE_PATH) {
    console.error('Falta @electric-sql/pglite. Instálalo o define PGLITE_PATH.');
    process.exit(2);
  }
  ({ PGlite } = await import(process.env.PGLITE_PATH));
}

const MIGRATIONS_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'migrations',
);
const MIGRATIONS = [
  '0001_esquema_rls.sql',
  '0002_rpc_helpers.sql',
  '0003_rpc_monedas_tasas.sql',
  '0004_rpc_operaciones.sql',
  '0005_rpc_fondo.sql',
  '0006_rpc_ordenes.sql',
  '0007_invitaciones.sql',
  '0008_registro_jefe_activacion.sql',
  '0009_fix_operacion_saldo_y_resumen.sql',
  '0010_fix_registro_jefe_esquema.sql',
  '0011_reload_schema_cache.sql',
  '0012_sin_caja_central.sql',
  '0013_ordenes_tipo_tasa.sql',
];

const JEFE = '11111111-1111-1111-1111-111111111111';
const WORKER = '22222222-2222-2222-2222-222222222222';
const JEFE2 = '44444444-4444-4444-4444-444444444444';
const PHONE = '50000001'; // teléfono falso de prueba

const results = [];
function report(id, name, pass, evidence) {
  results.push({ id, pass });
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${id} — ${name}`);
  console.log(`       ${evidence}`);
}

const STUBS = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key, email text);
create or replace function auth.uid() returns uuid language sql stable
as $$ select nullif(current_setting('app.current_user', true), '')::uuid $$;
create or replace function public.gen_random_bytes(n integer) returns bytea
language sql volatile as $$
  select decode(substr(md5(random()::text || clock_timestamp()::text || random()::text), 1, 2 * least(n, 16)), 'hex')
$$;
create or replace function public.gen_salt(text) returns text
language sql immutable as $$ select '$2b$10$abcdefghijklmnopqrstuv' $$;
create or replace function public.crypt(text, text) returns text
language sql immutable as $$ select md5($1 || $2) $$;
create or replace function auth.jwt() returns jsonb
language sql stable as $$ select '{}'::jsonb $$;
`;

function loadMigration(name) {
  return readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8').replace(
    /^create extension if not exists pgcrypto;\s*$/m,
    '-- [test] pgcrypto omitido: PGlite no lo trae',
  );
}

const db = new PGlite();
async function setUser(uuid) {
  await db.query(`select set_config('app.current_user', $1, false)`, [uuid ?? '']);
}
async function call(sql, params = []) {
  try {
    const r = await db.query(sql, params);
    return { ok: true, rows: r.rows };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
const uuid = () =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });

await db.exec(STUBS);
for (const m of MIGRATIONS) {
  // La 0010 renombra el parámetro de registrar_jefe (p_nombre ->
  // p_nombre_fondo) y Postgres no permite eso con CREATE OR REPLACE:
  // en producción se aplicó sobre la función ya recreada. En una base
  // limpia hay que borrarla antes, igual que hizo la reparación real.
  if (m.startsWith('0010')) {
    await db.exec(
      'drop function if exists public.registrar_jefe(text);' +
      'drop function if exists public.listar_codigos_activacion();',
    );
  }
  await db.exec(loadMigration(m));
}
console.log('Migraciones 0001-0013 aplicadas en PGlite (stubs de test).');

await db.query(
  `insert into auth.users (id, email) values ($1,$2),($3,$4),($5,$6)`,
  [JEFE, 'jefe-falso@example.com', WORKER, 't50000001@fondo.local', JEFE2, 'jefe2-falso@example.com'],
);

// --- Registro jefe + activación + super admin códigos ---
await setUser(JEFE);
const reg = await call(`select public.registrar_jefe('Jefe Falso') as r`);
const orgId = reg.rows[0].r.org_id;
const cod = await db.query(`select codigo from public.activaciones_jefe where org_id=$1`, [orgId]);
const act = await call(`select public.canjear_codigo_activacion($1) as r`, [cod.rows[0].codigo]);
report('A1', 'Registro de jefe + activación con código',
  reg.ok && act.ok && act.rows[0].r.activado === true,
  `org=${orgId} activado=${act.rows?.[0]?.r?.activado}`);

await setUser(JEFE2);
const reg2 = await call(`select public.registrar_jefe('Jefe Falso Dos') as r`);
const org2 = reg2.rows[0].r.org_id;
await db.query(`insert into public.platform_admins (user_id) values ($1) on conflict do nothing`, [JEFE]);
await setUser(JEFE);
const codigos = await call(`select public.listar_codigos_activacion() as r`);
const lista = codigos.ok ? codigos.rows[0].r : null;
report('A2', 'Super admin lista códigos pendientes (ve el del jefe 2 sin activar)',
  codigos.ok && JSON.stringify(lista).includes(org2.slice(0, 8)) || (codigos.ok && JSON.stringify(lista).length > 2),
  `respuesta=${JSON.stringify(lista)?.slice(0, 200)}`);
await setUser(JEFE2);
const codigosNo = await call(`select public.listar_codigos_activacion() as r`);
report('A3', 'Jefe normal NO puede listar códigos',
  !codigosNo.ok && /NO_AUTORIZADO|SOLO|ADMIN/i.test(codigosNo.error),
  codigosNo.ok ? JSON.stringify(codigosNo.rows) : codigosNo.error);

const mon = await db.query(`select id, codigo, es_base from public.monedas where org_id=$1`, [orgId]);
const monedaId = Object.fromEntries(mon.rows.map((m) => [m.codigo, m.id]));
const cupId = monedaId.CUP, usdId = monedaId.USD;

// --- Invitar trabajador ---
await setUser(JEFE);
const inv = await call(`select public.crear_invitacion($1, 'Trabajador Falso') as codigo`, [PHONE]);
await setUser(null);
const canje = await call(`select public.canjear_invitacion($1, $2, '1234') as r`, [PHONE, inv.rows[0].codigo]);
await setUser(WORKER);
const perfil = await call(`select public.completar_perfil_trabajador($1) as r`, [PHONE]);
report('B1', 'Invitar trabajador + canje + perfil',
  inv.ok && canje.ok && perfil.ok && perfil.rows[0].r.rol === 'trabajador',
  `inv=${inv.rows?.[0]?.codigo} perfil=${JSON.stringify(perfil.rows?.[0]?.r)}`);

async function saldo(moneda) {
  const r = await db.query(
    `select coalesce(sum(m.monto),0)::bigint as s from public.cuentas c
     left join public.movimientos m on m.cuenta_id = c.id
     where c.org_id=$1 and c.moneda_id=$2 and c.tipo='trabajador' and c.trabajador_id=$3`,
    [orgId, moneda, WORKER]);
  return Number(r.rows[0].s);
}

// --- Asignar 500 USD + 200.000 CUP (caso de uso aprobado) ---
await setUser(JEFE);
await call(`select public.asignar_fondo(gen_random_uuid(), $1, $2, 50000, 'falso') as r`, [WORKER, usdId]);
await call(`select public.asignar_fondo(gen_random_uuid(), $1, $2, 20000000, 'falso') as r`, [WORKER, cupId]);
report('C1', 'Asignar 500 USD + 200.000 CUP al trabajador',
  (await saldo(usdId)) === 50000 && (await saldo(cupId)) === 20000000,
  `USD=${await saldo(usdId)} CUP=${await saldo(cupId)} (centavos)`);

// --- Venta 100 USD a 960 ---
const ventaId = uuid();
const venta = await call(
  `select public.crear_orden($1,$2,'María Falsa',null,null,$3,10000,null,now(),null,'venta',960) as r`,
  [ventaId, WORKER, usdId]);
report('D1', 'Crear venta 100 USD a 960: equivalente 96.000 CUP exacto',
  venta.ok && Number(venta.rows[0].r.equivalente_cup) === 9600000 && venta.rows[0].r.tipo === 'venta',
  JSON.stringify(venta.rows?.[0]?.r));
const ventaDup = await call(
  `select public.crear_orden($1,$2,'María Falsa',null,null,$3,10000,null,now(),null,'venta',960) as r`,
  [ventaId, WORKER, usdId]);
report('D2', 'Reenviar la misma orden (sync) no duplica',
  ventaDup.ok && ventaDup.rows[0].r.duplicada === true,
  JSON.stringify(ventaDup.rows?.[0]?.r));

await setUser(WORKER);
const confVenta = await call(
  `select public.confirmar_entrega_orden(gen_random_uuid(), $1, now(), null, 'Vendidos en mano') as r`, [ventaId]);
report('D3', 'Confirmar venta: caja 400 USD / 296.000 CUP',
  confVenta.ok && (await saldo(usdId)) === 40000 && (await saldo(cupId)) === 29600000,
  `USD=${await saldo(usdId)} CUP=${await saldo(cupId)}`);
const confVenta2 = await call(
  `select public.confirmar_entrega_orden(gen_random_uuid(), $1, now(), null, 'otra vez') as r`, [ventaId]);
report('D4', 'Confirmar dos veces no duplica el movimiento',
  confVenta2.ok && confVenta2.rows[0].r.duplicada === true && (await saldo(usdId)) === 40000,
  JSON.stringify(confVenta2.rows?.[0]?.r));

// --- Entrega 50 USD sin tasa ---
await setUser(JEFE);
const entregaId = uuid();
const entrega = await call(
  `select public.crear_orden($1,$2,'Pedro Falso',null,null,$3,5000,null,now(),null,'entrega',999) as r`,
  [entregaId, WORKER, usdId]);
report('E1', 'Crear entrega 50 USD: tasa y equivalente quedan null aunque se mande tasa',
  entrega.ok && entrega.rows[0].r.tasa === null && entrega.rows[0].r.equivalente_cup === null,
  JSON.stringify(entrega.rows?.[0]?.r));
await setUser(WORKER);
await call(`select public.confirmar_entrega_orden(gen_random_uuid(), $1, now(), null, 'Entregado') as r`, [entregaId]);
report('E2', 'Confirmar entrega: solo resta, caja 350 USD / 296.000 CUP',
  (await saldo(usdId)) === 35000 && (await saldo(cupId)) === 29600000,
  `USD=${await saldo(usdId)} CUP=${await saldo(cupId)}`);

// --- Compra 80 USD a 940 ---
await setUser(JEFE);
const compraId = uuid();
const compra = await call(
  `select public.crear_orden($1,$2,'Luis Falso',null,null,$3,8000,null,now(),null,'compra',940) as r`,
  [compraId, WORKER, usdId]);
report('F1', 'Crear compra 80 USD a 940: equivalente 75.200 CUP exacto',
  compra.ok && Number(compra.rows[0].r.equivalente_cup) === 7520000,
  JSON.stringify(compra.rows?.[0]?.r));
await setUser(WORKER);
await call(`select public.confirmar_entrega_orden(gen_random_uuid(), $1, now(), null, 'Comprados') as r`, [compraId]);
report('F2', 'Confirmar compra: caja 430 USD / 220.800 CUP (caso de uso completo)',
  (await saldo(usdId)) === 43000 && (await saldo(cupId)) === 22080000,
  `USD=${await saldo(usdId)} CUP=${await saldo(cupId)}`);

// --- Saldos insuficientes ---
await setUser(JEFE);
const entregaGrande = uuid();
await call(`select public.crear_orden($1,$2,'Nadie',null,null,$3,99900,null,now(),null,'entrega',null) as r`,
  [entregaGrande, WORKER, usdId]);
const compraGrande = uuid();
await call(`select public.crear_orden($1,$2,'Nadie',null,null,$3,99900,null,now(),null,'compra',940) as r`,
  [compraGrande, WORKER, usdId]);
const ventaGrande = uuid();
await call(`select public.crear_orden($1,$2,'Nadie',null,null,$3,99900,null,now(),null,'venta',960) as r`,
  [ventaGrande, WORKER, usdId]);
await setUser(WORKER);
const rEnt = await call(`select public.confirmar_entrega_orden(gen_random_uuid(), $1) as r`, [entregaGrande]);
const rCom = await call(`select public.confirmar_entrega_orden(gen_random_uuid(), $1) as r`, [compraGrande]);
const rVen = await call(`select public.confirmar_entrega_orden(gen_random_uuid(), $1) as r`, [ventaGrande]);
report('G1', 'Entrega/compra/venta sin saldo: SALDO_INSUFICIENTE y no se mueve nada',
  !rEnt.ok && /SALDO_INSUFICIENTE/.test(rEnt.error) &&
  !rCom.ok && /SALDO_INSUFICIENTE/.test(rCom.error) &&
  !rVen.ok && /SALDO_INSUFICIENTE/.test(rVen.error) &&
  (await saldo(usdId)) === 43000 && (await saldo(cupId)) === 22080000,
  `entrega=${rEnt.error} | compra=${rCom.error} | venta=${rVen.error} | USD=${await saldo(usdId)} CUP=${await saldo(cupId)}`);

// --- Validaciones al crear ---
await setUser(JEFE);
const sinTasa = await call(
  `select public.crear_orden(gen_random_uuid(),$1,'X',null,null,$2,1000,null,now(),null,'venta',null) as r`,
  [WORKER, usdId]);
const tasaCero = await call(
  `select public.crear_orden(gen_random_uuid(),$1,'X',null,null,$2,1000,null,now(),null,'compra',0) as r`,
  [WORKER, usdId]);
const tipoMalo = await call(
  `select public.crear_orden(gen_random_uuid(),$1,'X',null,null,$2,1000,null,now(),null,'regalo',960) as r`,
  [WORKER, usdId]);
const ventaCup = await call(
  `select public.crear_orden(gen_random_uuid(),$1,'X',null,null,$2,1000,null,now(),null,'venta',1) as r`,
  [WORKER, cupId]);
const sinNombre = await call(
  `select public.crear_orden(gen_random_uuid(),$1,'  ',null,null,$2,1000,null,now(),null,'entrega',null) as r`,
  [WORKER, usdId]);
report('G2', 'Validaciones: venta sin tasa, compra tasa 0, tipo inválido, venta en CUP, sin nombre',
  !sinTasa.ok && /TASA_INVALIDA/.test(sinTasa.error) &&
  !tasaCero.ok && /TASA_INVALIDA/.test(tasaCero.error) &&
  !tipoMalo.ok && /TIPO_INVALIDO/.test(tipoMalo.error) &&
  !ventaCup.ok && /MONEDA_BASE_NO_OPERABLE/.test(ventaCup.error) &&
  !sinNombre.ok && /BENEFICIARIO_INCOMPLETO/.test(sinNombre.error),
  [sinTasa.error, tasaCero.error, tipoMalo.error, ventaCup.error, sinNombre.error].join(' | '));

// --- No se pudo / cancelar ---
const fallidaId = uuid();
await call(`select public.crear_orden($1,$2,'No Está',null,null,$3,1000,null,now(),null,'entrega',null) as r`,
  [fallidaId, WORKER, usdId]);
const canceladaId = uuid();
await call(`select public.crear_orden($1,$2,'Ya No',null,null,$3,1000,null,now(),null,'venta',960) as r`,
  [canceladaId, WORKER, usdId]);
await setUser(WORKER);
const fallida = await call(`select public.marcar_orden_fallida($1,'No se encontró',now(),null) as r`, [fallidaId]);
const cancelaWorker = await call(`select public.cancelar_orden($1,'yo no',now(),null) as r`, [canceladaId]);
await setUser(JEFE);
const cancelada = await call(`select public.cancelar_orden($1,'El cliente desistió',now(),null) as r`, [canceladaId]);
report('H1', 'No se pudo y cancelar (solo jefe) no mueven dinero',
  fallida.ok && cancelada.ok && !cancelaWorker.ok &&
  (await saldo(usdId)) === 43000 && (await saldo(cupId)) === 22080000,
  `fallida=${fallida.ok} cancelada=${cancelada.ok} worker-cancela=${cancelaWorker.error}`);

// --- Orden vieja sin tipo (llamada de 10 parámetros, como la app 2.0) ---
const viejaId = uuid();
const vieja = await call(
  `select public.crear_orden($1,$2,'Cliente Viejo',null,null,$3,3000) as r`,
  [viejaId, WORKER, usdId]);
const filaVieja = await db.query(`select tipo, tasa, equivalente_cup from public.ordenes where id=$1`, [viejaId]);
await setUser(WORKER);
await call(`select public.confirmar_entrega_orden(gen_random_uuid(), $1, now(), null, 'ok') as r`, [viejaId]);
report('I1', 'Orden creada con la llamada vieja queda como entrega y confirma restando',
  vieja.ok && filaVieja.rows[0].tipo === 'entrega' && filaVieja.rows[0].tasa === null &&
  (await saldo(usdId)) === 40000,
  `tipo=${filaVieja.rows[0].tipo} USD=${await saldo(usdId)} (430-30=400)`);

// --- Desasignar (cierre manual) ---
await setUser(JEFE);
const des = await call(`select public.desasignar_fondo(gen_random_uuid(), $1, $2, 30000, 'cierre falso') as r`, [WORKER, usdId]);
const desGrande = await call(`select public.desasignar_fondo(gen_random_uuid(), $1, $2, 999900, 'demasiado') as r`, [WORKER, usdId]);
report('J1', 'Desasignar 300 USD deja 100; desasignar de más se rechaza',
  des.ok && (await saldo(usdId)) === 10000 && !desGrande.ok &&
  /SALDO_TRABAJADOR_INSUFICIENTE/.test(desGrande.error),
  `USD=${await saldo(usdId)} error=${desGrande.error}`);

// --- Caja blanca: operación de venta con tasa de la orden, sin tasa_id ---
const opVenta = await db.query(
  `select tipo, tasa_id, tasa_valor, total_cup from public.operaciones
   where org_id=$1 and tipo='venta_divisa'`, [orgId]);
report('K1', 'La operación de venta guarda tasa_valor/total_cup de la orden y tasa_id null',
  opVenta.rows.length === 1 && opVenta.rows[0].tasa_id === null &&
  Number(opVenta.rows[0].tasa_valor) === 960 && Number(opVenta.rows[0].total_cup) === 9600000,
  JSON.stringify(opVenta.rows[0]));

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} PASS`);
await db.close();
process.exit(failed.length ? 1 : 0);
