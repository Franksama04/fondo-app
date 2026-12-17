// FONDO — Pruebas locales (PGlite) de la migración 0014: panel del
// administrador (registros y códigos) y teléfono en el registro de
// jefe. Aplica 0001-0014 en memoria con datos FALSOS. No toca
// Supabase real ni registra a nadie real.
// Uso: node supabase/tests/test-0014-panel.mjs (requiere
// @electric-sql/pglite o PGLITE_PATH). Exit 0 = todo PASS.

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

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const MIGRATIONS = [
  '0001_esquema_rls.sql', '0002_rpc_helpers.sql', '0003_rpc_monedas_tasas.sql',
  '0004_rpc_operaciones.sql', '0005_rpc_fondo.sql', '0006_rpc_ordenes.sql',
  '0007_invitaciones.sql', '0008_registro_jefe_activacion.sql',
  '0009_fix_operacion_saldo_y_resumen.sql', '0010_fix_registro_jefe_esquema.sql',
  '0011_reload_schema_cache.sql', '0012_sin_caja_central.sql',
  '0013_ordenes_tipo_tasa.sql', '0014_panel_superadmin.sql',
];

const ADMIN = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const JEFE = '11111111-1111-1111-1111-111111111111';
const VIEJO = '33333333-3333-3333-3333-333333333333';
const MALO = '44444444-4444-4444-4444-444444444444';

const results = [];
function report(id, name, pass, evidence) {
  results.push({ id, pass });
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${id} — ${name}\n       ${evidence}`);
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

const db = new PGlite();
const setUser = (uuid) => db.query(`select set_config('app.current_user', $1, false)`, [uuid ?? '']);
async function call(sql, params = []) {
  try {
    const r = await db.query(sql, params);
    return { ok: true, rows: r.rows };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

await db.exec(STUBS);
for (const m of MIGRATIONS) {
  if (m.startsWith('0010')) {
    await db.exec(
      'drop function if exists public.registrar_jefe(text);' +
      'drop function if exists public.listar_codigos_activacion();',
    );
  }
  const sql = readFileSync(path.join(DIR, m), 'utf8').replace(
    /^create extension if not exists pgcrypto;\s*$/m,
    '-- [test] pgcrypto omitido',
  );
  await db.exec(sql);
}
console.log('Migraciones 0001-0014 aplicadas en PGlite (stubs de test).');

await db.query(
  `insert into auth.users (id, email) values ($1,$2),($3,$4),($5,$6),($7,$8)`,
  [ADMIN, 'admin-falso@example.com', JEFE, 'jefe-falso@example.com',
   VIEJO, 'viejo-falso@example.com', MALO, 'malo-falso@example.com'],
);
await db.query(`insert into public.platform_admins (user_id) values ($1)`, [ADMIN]);

// Cuenta vieja sin teléfono (como las anteriores a la 0014): registro
// solo con p_nombre, la llamada de la app vieja en caché.
await setUser(VIEJO);
const regViejo = await call(`select public.registrar_jefe(p_nombre => 'Jefe Viejo') as r`);
report('A1', 'Cuenta vieja sin teléfono registra (p_telefono opcional en BD)',
  regViejo.ok && regViejo.rows[0].r.activado === false,
  JSON.stringify(regViejo.rows?.[0]?.r ?? regViejo.error));

// Jefe nuevo con teléfono con +53 y espacios: se normaliza a 8 dígitos.
await setUser(JEFE);
const reg = await call(
  `select public.registrar_jefe(p_nombre => 'Miguelito Falso', p_telefono => '+53 5000 0002') as r`);
const perfil = await db.query(`select nombre, telefono from public.perfiles where id=$1`, [JEFE]);
report('A2', 'Jefe nuevo con teléfono: normaliza a 50000002 y guarda el nombre del registro',
  reg.ok && perfil.rows[0].telefono === '50000002' && perfil.rows[0].nombre === 'Miguelito Falso',
  JSON.stringify(perfil.rows[0]));

// Teléfono inválido se rechaza sin crear fondo.
await setUser(MALO);
const regMalo = await call(
  `select public.registrar_jefe(p_nombre => 'Malo Falso', p_telefono => '12345678') as r`);
const perfilMalo = await db.query(`select count(*)::int as n from public.perfiles where id=$1`, [MALO]);
report('A3', 'Teléfono inválido rechazado (TELEFONO_INVALIDO), sin perfil',
  !regMalo.ok && /TELEFONO_INVALIDO/.test(regMalo.error) && perfilMalo.rows[0].n === 0,
  regMalo.error || JSON.stringify(regMalo.rows));

// Idempotencia/recuperación: repetir registro devuelve el mismo fondo
// y completa el teléfono de la cuenta vieja.
await setUser(VIEJO);
const regViejo2 = await call(
  `select public.registrar_jefe(p_nombre => 'Jefe Viejo', p_telefono => '50000003') as r`);
const perfilViejo = await db.query(`select telefono from public.perfiles where id=$1`, [VIEJO]);
report('A4', 'Recuperación idempotente: mismo fondo y teléfono completado',
  regViejo2.ok && regViejo2.rows[0].r.ya_existia === true &&
  regViejo2.rows[0].r.org_id === regViejo.rows[0].r.org_id &&
  perfilViejo.rows[0].telefono === '50000003',
  JSON.stringify(regViejo2.rows?.[0]?.r ?? regViejo2.error));

// Panel: el admin ve pendientes con código, teléfono y días.
await setUser(ADMIN);
const lista = await call(`select * from public.listar_registros_jefe()`);
const miguelito = lista.rows?.find((r) => r.nombre === 'Miguelito Falso');
report('B1', 'Admin lista registros: pendiente con código, teléfono, correo y días',
  lista.ok && miguelito?.activado === false && /^[A-HJ-NP-Z2-9]{8}$/.test(miguelito.codigo) &&
  miguelito.telefono === '50000002' && miguelito.email === 'jefe-falso@example.com' &&
  miguelito.dias_restantes >= 6,
  JSON.stringify(miguelito));

// Jefe normal NO puede listar (no se exponen códigos).
await setUser(JEFE);
const listaNo = await call(`select * from public.listar_registros_jefe()`);
report('B2', 'Jefe normal NO puede listar registros/códigos',
  !listaNo.ok && /NO_AUTORIZADO/.test(listaNo.error),
  listaNo.error || JSON.stringify(listaNo.rows));

// Canjear el código: pasa a activado con fecha en el panel.
const canje = await call(`select public.canjear_codigo_activacion($1) as r`, [miguelito.codigo]);
await setUser(ADMIN);
const lista2 = await call(`select * from public.listar_registros_jefe()`);
const miguelito2 = lista2.rows?.find((r) => r.nombre === 'Miguelito Falso');
const viejo2 = lista2.rows?.find((r) => r.nombre === 'Jefe Viejo');
report('B3', 'Tras canjear: activado con fecha; el otro sigue pendiente',
  canje.ok && miguelito2?.activado === true && miguelito2.estado === 'activado' &&
  Boolean(miguelito2.activada_en) && miguelito2.dias_restantes === null &&
  viejo2?.activado === false && Boolean(viejo2.codigo),
  JSON.stringify({ miguelito2, viejo2 }));

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} PASS`);
process.exit(failed.length ? 1 : 0);
