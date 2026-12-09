-- FONDO — Fase 1: esquema, secuencia de sincronización y RLS
-- Ejecutar en Supabase → SQL Editor, como propietario del proyecto.
-- Este archivo NO crea usuarios de Auth ni datos de ejemplo.
-- No contiene secretos. Es seguro versionarlo en el repositorio.

begin;

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Secuencia global de sincronización
-- ---------------------------------------------------------------------------

create sequence if not exists public.sync_seq;

create or replace function public.tg_sync_seq()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.seq := nextval('public.sync_seq');
  new.actualizado_en := now();
  return new;
end;
$$;

create or replace function public.tg_inmutable()
returns trigger
language plpgsql
as $$
begin
  raise exception 'REGISTRO_INMUTABLE' using errcode = 'P0001';
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Organizaciones y perfiles
-- ---------------------------------------------------------------------------

create table if not exists public.organizaciones (
  id uuid primary key default gen_random_uuid(),
  nombre text not null,
  slug text not null unique,
  estado text not null default 'activa'
    check (estado in ('activa', 'suspendida')),
  zona_horaria text not null default 'America/Havana',
  config jsonb not null default '{}'::jsonb,
  creada_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  seq bigint not null,
  constraint organizaciones_slug_formato
    check (slug ~ '^[a-z0-9-]{3,40}$')
);

create table if not exists public.perfiles (
  id uuid primary key references auth.users(id) on delete cascade,
  org_id uuid not null references public.organizaciones(id) on delete cascade,
  rol text not null check (rol in ('jefe', 'trabajador')),
  nombre text not null,
  telefono text,
  direccion text,
  estado text not null default 'activo'
    check (estado in ('activo', 'inactivo')),
  debe_cambiar_pin boolean not null default false,
  pin_intentos integer not null default 0 check (pin_intentos >= 0),
  pin_bloqueado_hasta timestamptz,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  seq bigint not null,
  constraint perfiles_trabajador_telefono
    check (rol = 'jefe' or telefono is not null)
);

create unique index if not exists perfiles_org_telefono_uidx
  on public.perfiles (org_id, telefono)
  where telefono is not null;

create index if not exists perfiles_org_idx
  on public.perfiles (org_id);

-- ---------------------------------------------------------------------------
-- 3. Monedas y tasas
-- ---------------------------------------------------------------------------

create table if not exists public.monedas (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizaciones(id) on delete cascade,
  codigo text not null,
  nombre text not null,
  simbolo text not null,
  decimales integer not null default 2 check (decimales between 0 and 4),
  es_base boolean not null default false,
  activa boolean not null default true,
  creada_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  seq bigint not null,
  unique (org_id, codigo),
  constraint monedas_codigo_formato check (codigo ~ '^[A-Z0-9]{2,8}$')
);

create unique index if not exists monedas_una_base_uidx
  on public.monedas (org_id)
  where es_base;

create table if not exists public.tasas_cambio (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizaciones(id) on delete cascade,
  moneda_id uuid not null references public.monedas(id) on delete restrict,
  tasa_compra numeric(18,6) not null check (tasa_compra > 0),
  tasa_venta numeric(18,6) not null check (tasa_venta > 0),
  vigente_desde timestamptz not null default now(),
  vigente_hasta timestamptz,
  creada_por uuid not null references public.perfiles(id) on delete restrict,
  creada_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  seq bigint not null,
  constraint tasas_vigencia_valida
    check (vigente_hasta is null or vigente_hasta > vigente_desde)
);

create unique index if not exists tasas_una_vigente_uidx
  on public.tasas_cambio (org_id, moneda_id)
  where vigente_hasta is null;

create index if not exists tasas_org_moneda_idx
  on public.tasas_cambio (org_id, moneda_id, vigente_desde desc);

-- ---------------------------------------------------------------------------
-- 4. Cuentas y libro de movimientos
-- ---------------------------------------------------------------------------

create table if not exists public.cuentas (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizaciones(id) on delete cascade,
  tipo text not null check (tipo in ('central', 'trabajador')),
  trabajador_id uuid references public.perfiles(id) on delete restrict,
  moneda_id uuid not null references public.monedas(id) on delete restrict,
  nombre text not null,
  activa boolean not null default true,
  creada_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  seq bigint not null,
  constraint cuentas_tipo_propietario
    check (
      (tipo = 'central' and trabajador_id is null)
      or (tipo = 'trabajador' and trabajador_id is not null)
    )
);

create unique index if not exists cuentas_central_uidx
  on public.cuentas (org_id, moneda_id)
  where tipo = 'central';

create unique index if not exists cuentas_trabajador_uidx
  on public.cuentas (org_id, moneda_id, trabajador_id)
  where tipo = 'trabajador';

create table if not exists public.operaciones (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizaciones(id) on delete cascade,
  tipo text not null check (tipo in (
    'venta_divisa',
    'compra_divisa',
    'pago_remesa',
    'asignacion_fondo',
    'devolucion_fondo',
    'aporte',
    'retiro',
    'ajuste',
    'gasto',
    'anulacion'
  )),
  trabajador_id uuid references public.perfiles(id) on delete restrict,
  moneda_id uuid not null references public.monedas(id) on delete restrict,
  monto bigint not null check (monto > 0),
  signo smallint not null default 1 check (signo in (-1, 1)),
  tasa_id uuid references public.tasas_cambio(id) on delete restrict,
  tasa_valor numeric(18,6) check (tasa_valor is null or tasa_valor > 0),
  total_cup bigint check (total_cup is null or total_cup > 0),
  nota text,
  estado text not null default 'confirmada'
    check (estado in ('confirmada', 'revisar', 'anulada')),
  motivo_revision text,
  ocurrio_en timestamptz not null,
  creada_por uuid not null references public.perfiles(id) on delete restrict,
  creada_en timestamptz not null default now(),
  sincronizada_en timestamptz not null default now(),
  device_id uuid,
  operacion_original_id uuid references public.operaciones(id) on delete restrict,
  anulada_en timestamptz,
  anulada_por uuid references public.perfiles(id) on delete restrict,
  motivo_anulacion text,
  actualizado_en timestamptz not null default now(),
  seq bigint not null,
  constraint operaciones_tasa_requerida
    check (
      tipo not in ('venta_divisa', 'compra_divisa')
      or (tasa_id is not null and tasa_valor is not null and total_cup is not null)
    ),
  constraint operaciones_anulacion_original
    check (
      (tipo = 'anulacion' and operacion_original_id is not null)
      or (tipo <> 'anulacion' and operacion_original_id is null)
    )
);

create index if not exists operaciones_org_fecha_idx
  on public.operaciones (org_id, ocurrio_en desc);

create index if not exists operaciones_trabajador_idx
  on public.operaciones (org_id, trabajador_id, ocurrio_en desc);

create table if not exists public.movimientos (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizaciones(id) on delete cascade,
  operacion_id uuid not null references public.operaciones(id) on delete restrict,
  cuenta_id uuid not null references public.cuentas(id) on delete restrict,
  moneda_id uuid not null references public.monedas(id) on delete restrict,
  monto bigint not null check (monto <> 0),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  seq bigint not null
);

create index if not exists movimientos_cuenta_idx
  on public.movimientos (cuenta_id, creado_en);

create index if not exists movimientos_operacion_idx
  on public.movimientos (operacion_id);

-- ---------------------------------------------------------------------------
-- 5. Órdenes de remesa
-- ---------------------------------------------------------------------------

create table if not exists public.ordenes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizaciones(id) on delete cascade,
  codigo text not null,
  creada_por uuid not null references public.perfiles(id) on delete restrict,
  trabajador_id uuid not null references public.perfiles(id) on delete restrict,
  beneficiario_nombre text not null,
  beneficiario_telefono text not null,
  beneficiario_direccion text not null,
  moneda_id uuid not null references public.monedas(id) on delete restrict,
  monto bigint not null check (monto > 0),
  nota text,
  estado text not null default 'pendiente'
    check (estado in ('pendiente', 'completada', 'fallida', 'cancelada')),
  ocurrio_en timestamptz not null,
  creada_en timestamptz not null default now(),
  completada_en timestamptz,
  completada_por uuid references public.perfiles(id) on delete restrict,
  motivo_fallo text,
  cancelada_en timestamptz,
  cancelada_por uuid references public.perfiles(id) on delete restrict,
  motivo_cancelacion text,
  operacion_id uuid references public.operaciones(id) on delete restrict,
  conflicto boolean not null default false,
  device_id uuid,
  actualizado_en timestamptz not null default now(),
  seq bigint not null,
  unique (org_id, codigo)
);

create unique index if not exists ordenes_operacion_uidx
  on public.ordenes (operacion_id)
  where operacion_id is not null;

create index if not exists ordenes_org_estado_idx
  on public.ordenes (org_id, estado, creada_en desc);

create index if not exists ordenes_trabajador_idx
  on public.ordenes (org_id, trabajador_id, estado, creada_en desc);

create table if not exists public.orden_eventos (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizaciones(id) on delete cascade,
  orden_id uuid not null references public.ordenes(id) on delete cascade,
  estado text not null
    check (estado in ('pendiente', 'completada', 'fallida', 'cancelada')),
  por uuid not null references public.perfiles(id) on delete restrict,
  nota text,
  ocurrio_en timestamptz not null default now(),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  seq bigint not null
);

create index if not exists orden_eventos_orden_idx
  on public.orden_eventos (orden_id, creado_en);

-- ---------------------------------------------------------------------------
-- 6. Solicitudes, arqueos, dispositivos y auditoría
-- ---------------------------------------------------------------------------

create table if not exists public.solicitudes_fondo (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizaciones(id) on delete cascade,
  trabajador_id uuid not null references public.perfiles(id) on delete restrict,
  moneda_id uuid not null references public.monedas(id) on delete restrict,
  monto bigint not null check (monto > 0),
  nota text,
  estado text not null default 'pendiente'
    check (estado in ('pendiente', 'aprobada', 'rechazada')),
  creada_en timestamptz not null default now(),
  resuelta_en timestamptz,
  resuelta_por uuid references public.perfiles(id) on delete restrict,
  respuesta text,
  actualizado_en timestamptz not null default now(),
  seq bigint not null
);

create index if not exists solicitudes_org_estado_idx
  on public.solicitudes_fondo (org_id, estado, creada_en desc);

create table if not exists public.arqueos (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizaciones(id) on delete cascade,
  trabajador_id uuid references public.perfiles(id) on delete restrict,
  moneda_id uuid not null references public.monedas(id) on delete restrict,
  monto_contado bigint not null check (monto_contado >= 0),
  monto_sistema bigint not null,
  diferencia bigint generated always as (monto_contado - monto_sistema) stored,
  nota text,
  ocurrio_en timestamptz not null default now(),
  creado_por uuid not null references public.perfiles(id) on delete restrict,
  creado_en timestamptz not null default now(),
  device_id uuid,
  actualizado_en timestamptz not null default now(),
  seq bigint not null
);

create index if not exists arqueos_org_fecha_idx
  on public.arqueos (org_id, ocurrio_en desc);

create table if not exists public.dispositivos (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizaciones(id) on delete cascade,
  perfil_id uuid not null references public.perfiles(id) on delete cascade,
  nombre text not null,
  clave_hash text not null,
  estado text not null default 'pendiente'
    check (estado in ('pendiente', 'aprobado', 'revocado')),
  ultimo_acceso timestamptz,
  creado_en timestamptz not null default now(),
  aprobado_en timestamptz,
  aprobado_por uuid references public.perfiles(id) on delete restrict,
  actualizado_en timestamptz not null default now(),
  seq bigint not null,
  unique (perfil_id, clave_hash)
);

create table if not exists public.auditoria (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizaciones(id) on delete cascade,
  actor_id uuid references public.perfiles(id) on delete restrict,
  accion text not null,
  entidad text not null,
  entidad_id uuid,
  datos jsonb not null default '{}'::jsonb,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  seq bigint not null
);

create index if not exists auditoria_org_fecha_idx
  on public.auditoria (org_id, creado_en desc);

-- ---------------------------------------------------------------------------
-- 7. Super administrador de la plataforma
-- ---------------------------------------------------------------------------
-- No tiene políticas RLS: solo se usa con service role o desde un panel
-- privado. La app de clientes no puede leer esta tabla.

create table if not exists public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  nombre text,
  creado_en timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 8. Sincronización e inmutabilidad
-- ---------------------------------------------------------------------------

create or replace trigger organizaciones_sync_seq
  before insert or update on public.organizaciones
  for each row execute function public.tg_sync_seq();

create or replace trigger perfiles_sync_seq
  before insert or update on public.perfiles
  for each row execute function public.tg_sync_seq();

create or replace trigger monedas_sync_seq
  before insert or update on public.monedas
  for each row execute function public.tg_sync_seq();

create or replace trigger tasas_cambio_sync_seq
  before insert or update on public.tasas_cambio
  for each row execute function public.tg_sync_seq();

create or replace trigger cuentas_sync_seq
  before insert or update on public.cuentas
  for each row execute function public.tg_sync_seq();

create or replace trigger operaciones_sync_seq
  before insert or update on public.operaciones
  for each row execute function public.tg_sync_seq();

create or replace trigger movimientos_sync_seq
  before insert or update on public.movimientos
  for each row execute function public.tg_sync_seq();

create or replace trigger ordenes_sync_seq
  before insert or update on public.ordenes
  for each row execute function public.tg_sync_seq();

create or replace trigger orden_eventos_sync_seq
  before insert or update on public.orden_eventos
  for each row execute function public.tg_sync_seq();

create or replace trigger solicitudes_fondo_sync_seq
  before insert or update on public.solicitudes_fondo
  for each row execute function public.tg_sync_seq();

create or replace trigger arqueos_sync_seq
  before insert or update on public.arqueos
  for each row execute function public.tg_sync_seq();

create or replace trigger dispositivos_sync_seq
  before insert or update on public.dispositivos
  for each row execute function public.tg_sync_seq();

create or replace trigger auditoria_sync_seq
  before insert or update on public.auditoria
  for each row execute function public.tg_sync_seq();

create or replace trigger movimientos_inmutables
  before update or delete on public.movimientos
  for each row execute function public.tg_inmutable();

create or replace trigger orden_eventos_inmutables
  before update or delete on public.orden_eventos
  for each row execute function public.tg_inmutable();

create or replace trigger auditoria_inmutable
  before update or delete on public.auditoria
  for each row execute function public.tg_inmutable();

-- ---------------------------------------------------------------------------
-- 9. Funciones auxiliares de permisos
-- ---------------------------------------------------------------------------

create or replace function public.current_org_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.org_id
  from public.perfiles p
  where p.id = auth.uid()
    and p.estado = 'activo'
  limit 1;
$$;

create or replace function public.mi_rol()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.rol
  from public.perfiles p
  where p.id = auth.uid()
    and p.estado = 'activo'
  limit 1;
$$;

create or replace function public.is_boss()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(public.mi_rol() = 'jefe', false);
$$;

create or replace function public.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.platform_admins a
    where a.user_id = auth.uid()
  );
$$;

create or replace function public.puede_ver_cuenta(p_cuenta_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.cuentas c
    where c.id = p_cuenta_id
      and c.org_id = public.current_org_id()
      and (
        public.is_boss()
        or c.trabajador_id = auth.uid()
      )
  );
$$;

revoke all on function public.tg_sync_seq() from public, anon, authenticated;
revoke all on function public.tg_inmutable() from public, anon, authenticated;

revoke all on sequence public.sync_seq from anon, authenticated;

revoke all on function public.current_org_id() from public, anon;
revoke all on function public.mi_rol() from public, anon;
revoke all on function public.is_boss() from public, anon;
revoke all on function public.is_platform_admin() from public, anon;
revoke all on function public.puede_ver_cuenta(uuid) from public, anon;

grant execute on function public.current_org_id() to authenticated;
grant execute on function public.mi_rol() to authenticated;
grant execute on function public.is_boss() to authenticated;
grant execute on function public.is_platform_admin() to authenticated;
grant execute on function public.puede_ver_cuenta(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 10. Row Level Security
-- ---------------------------------------------------------------------------
-- Regla general:
--   - El jefe ve todo su negocio.
--   - El trabajador ve solo su perfil, su caja, sus movimientos,
--     sus operaciones y sus órdenes.
--   - Ningún cliente escribe directamente en las tablas.
--     Las escrituras se harán por funciones RPC controladas (Fase 2).

alter table public.organizaciones enable row level security;
alter table public.perfiles enable row level security;
alter table public.monedas enable row level security;
alter table public.tasas_cambio enable row level security;
alter table public.cuentas enable row level security;
alter table public.operaciones enable row level security;
alter table public.movimientos enable row level security;
alter table public.ordenes enable row level security;
alter table public.orden_eventos enable row level security;
alter table public.solicitudes_fondo enable row level security;
alter table public.arqueos enable row level security;
alter table public.dispositivos enable row level security;
alter table public.auditoria enable row level security;
alter table public.platform_admins enable row level security;

-- Organizaciones
drop policy if exists organizaciones_select on public.organizaciones;
create policy organizaciones_select on public.organizaciones
  for select to authenticated
  using (id = public.current_org_id());

-- Perfiles
drop policy if exists perfiles_select on public.perfiles;
create policy perfiles_select on public.perfiles
  for select to authenticated
  using (
    id = auth.uid()
    or (
      org_id = public.current_org_id()
      and public.is_boss()
    )
  );

-- Monedas
drop policy if exists monedas_select on public.monedas;
create policy monedas_select on public.monedas
  for select to authenticated
  using (org_id = public.current_org_id());

-- Tasas
drop policy if exists tasas_cambio_select on public.tasas_cambio;
create policy tasas_cambio_select on public.tasas_cambio
  for select to authenticated
  using (org_id = public.current_org_id());

-- Cuentas
drop policy if exists cuentas_select on public.cuentas;
create policy cuentas_select on public.cuentas
  for select to authenticated
  using (
    org_id = public.current_org_id()
    and (
      public.is_boss()
      or trabajador_id = auth.uid()
    )
  );

-- Operaciones
drop policy if exists operaciones_select on public.operaciones;
create policy operaciones_select on public.operaciones
  for select to authenticated
  using (
    org_id = public.current_org_id()
    and (
      public.is_boss()
      or trabajador_id = auth.uid()
    )
  );

-- Movimientos
drop policy if exists movimientos_select on public.movimientos;
create policy movimientos_select on public.movimientos
  for select to authenticated
  using (
    org_id = public.current_org_id()
    and public.puede_ver_cuenta(cuenta_id)
  );

-- Órdenes
drop policy if exists ordenes_select on public.ordenes;
create policy ordenes_select on public.ordenes
  for select to authenticated
  using (
    org_id = public.current_org_id()
    and (
      public.is_boss()
      or trabajador_id = auth.uid()
    )
  );

-- Eventos de órdenes
drop policy if exists orden_eventos_select on public.orden_eventos;
create policy orden_eventos_select on public.orden_eventos
  for select to authenticated
  using (
    org_id = public.current_org_id()
    and exists (
      select 1
      from public.ordenes o
      where o.id = orden_eventos.orden_id
        and (
          public.is_boss()
          or o.trabajador_id = auth.uid()
        )
    )
  );

-- Solicitudes de fondo
drop policy if exists solicitudes_fondo_select on public.solicitudes_fondo;
create policy solicitudes_fondo_select on public.solicitudes_fondo
  for select to authenticated
  using (
    org_id = public.current_org_id()
    and (
      public.is_boss()
      or trabajador_id = auth.uid()
    )
  );

-- Arqueos
drop policy if exists arqueos_select on public.arqueos;
create policy arqueos_select on public.arqueos
  for select to authenticated
  using (
    org_id = public.current_org_id()
    and (
      public.is_boss()
      or trabajador_id = auth.uid()
    )
  );

-- Dispositivos
drop policy if exists dispositivos_select on public.dispositivos;
create policy dispositivos_select on public.dispositivos
  for select to authenticated
  using (
    org_id = public.current_org_id()
    and (
      public.is_boss()
      or perfil_id = auth.uid()
    )
  );

-- Auditoría: solo el jefe
drop policy if exists auditoria_select on public.auditoria;
create policy auditoria_select on public.auditoria
  for select to authenticated
  using (
    org_id = public.current_org_id()
    and public.is_boss()
  );

-- platform_admins: sin políticas para clientes.
-- Solo service role (que ignora RLS) puede leer/escribir.

-- ---------------------------------------------------------------------------
-- 11. Privilegios
-- ---------------------------------------------------------------------------

revoke all on all tables in schema public from anon, authenticated;

grant select on public.organizaciones to authenticated;
grant select on public.perfiles to authenticated;
grant select on public.monedas to authenticated;
grant select on public.tasas_cambio to authenticated;
grant select on public.cuentas to authenticated;
grant select on public.operaciones to authenticated;
grant select on public.movimientos to authenticated;
grant select on public.ordenes to authenticated;
grant select on public.orden_eventos to authenticated;
grant select on public.solicitudes_fondo to authenticated;
grant select on public.arqueos to authenticated;
grant select on public.dispositivos to authenticated;
grant select on public.auditoria to authenticated;

-- La app de clientes no lee platform_admins.
-- El service role no necesita grants explícitos.

alter default privileges in schema public
  revoke all on tables from anon, authenticated;

alter default privileges in schema public
  revoke all on sequences from anon, authenticated;

alter default privileges in schema public
  revoke all on functions from anon, authenticated;

commit;
