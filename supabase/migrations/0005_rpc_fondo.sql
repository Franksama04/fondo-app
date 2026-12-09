-- FONDO — RPC Fase 2, parte 4: asignaciones, devoluciones, aportes, retiros y ajustes
-- Ejecutar después de 0004_rpc_operaciones.sql.

begin;

create or replace function public.asignar_fondo(
  p_id uuid,
  p_trabajador_id uuid,
  p_moneda_id uuid,
  p_monto bigint,
  p_nota text default null,
  p_ocurrio_en timestamptz default now(),
  p_device_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_actor uuid := auth.uid();
  v_moneda public.monedas;
  v_central uuid;
  v_destino uuid;
  v_saldo bigint;
  v_rows integer;
begin
  perform public.rpc_require_boss();

  if p_id is null or p_trabajador_id is null or p_moneda_id is null then
    raise exception 'DATOS_INCOMPLETOS' using errcode = 'P0001';
  end if;
  if p_monto is null or p_monto <= 0 then
    raise exception 'MONTO_INVALIDO' using errcode = 'P0001';
  end if;

  perform public.rpc_require_trabajador(v_org, p_trabajador_id);
  select * into v_moneda from public.rpc_moneda(v_org, p_moneda_id);
  if v_moneda.id is null then
    raise exception 'MONEDA_NO_EXISTE' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.operaciones where id = p_id) then
    if exists (select 1 from public.operaciones where id = p_id and org_id = v_org) then
      return public.rpc_resultado_operacion(p_id, v_org);
    end if;
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  v_central := public.rpc_cuenta(v_org, p_moneda_id, null);
  v_destino := public.rpc_cuenta(v_org, p_moneda_id, p_trabajador_id);

  perform public.rpc_lock_cuenta(v_central);
  perform public.rpc_lock_cuenta(v_destino);

  v_saldo := public.rpc_saldo(v_central);

  if v_saldo < p_monto then
    raise exception 'SALDO_CENTRAL_INSUFICIENTE' using errcode = 'P0001';
  end if;

  insert into public.operaciones (
    id, org_id, tipo, trabajador_id, moneda_id, monto, signo,
    nota, estado, ocurrio_en, creada_por, device_id
  ) values (
    p_id, v_org, 'asignacion_fondo', p_trabajador_id, p_moneda_id, p_monto, 1,
    p_nota, 'confirmada', coalesce(p_ocurrio_en, now()), v_actor, p_device_id
  )
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return public.rpc_resultado_operacion(p_id, v_org);
  end if;

  insert into public.movimientos (org_id, operacion_id, cuenta_id, moneda_id, monto)
  values
    (v_org, p_id, v_central, p_moneda_id, -p_monto),
    (v_org, p_id, v_destino, p_moneda_id, p_monto);

  perform public.rpc_auditar(
    v_org, v_actor, 'asignar_fondo', 'operaciones', p_id,
    jsonb_build_object('trabajador_id', p_trabajador_id, 'moneda_id', p_moneda_id, 'monto', p_monto)
  );

  return jsonb_build_object('ok', true, 'operacion_id', p_id, 'duplicada', false);
end;
$$;

create or replace function public.recibir_devolucion(
  p_id uuid,
  p_trabajador_id uuid,
  p_moneda_id uuid,
  p_monto bigint,
  p_nota text default null,
  p_ocurrio_en timestamptz default now(),
  p_device_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_actor uuid := auth.uid();
  v_moneda public.monedas;
  v_central uuid;
  v_origen uuid;
  v_saldo bigint;
  v_rows integer;
begin
  perform public.rpc_require_boss();

  if p_id is null or p_trabajador_id is null or p_moneda_id is null then
    raise exception 'DATOS_INCOMPLETOS' using errcode = 'P0001';
  end if;
  if p_monto is null or p_monto <= 0 then
    raise exception 'MONTO_INVALIDO' using errcode = 'P0001';
  end if;

  perform public.rpc_require_trabajador(v_org, p_trabajador_id);
  select * into v_moneda from public.rpc_moneda(v_org, p_moneda_id);
  if v_moneda.id is null then
    raise exception 'MONEDA_NO_EXISTE' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.operaciones where id = p_id) then
    if exists (select 1 from public.operaciones where id = p_id and org_id = v_org) then
      return public.rpc_resultado_operacion(p_id, v_org);
    end if;
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  v_central := public.rpc_cuenta(v_org, p_moneda_id, null);
  v_origen := public.rpc_cuenta(v_org, p_moneda_id, p_trabajador_id);

  perform public.rpc_lock_cuenta(v_central);
  perform public.rpc_lock_cuenta(v_origen);

  v_saldo := public.rpc_saldo(v_origen);

  if v_saldo < p_monto then
    raise exception 'SALDO_TRABAJADOR_INSUFICIENTE' using errcode = 'P0001';
  end if;

  insert into public.operaciones (
    id, org_id, tipo, trabajador_id, moneda_id, monto, signo,
    nota, estado, ocurrio_en, creada_por, device_id
  ) values (
    p_id, v_org, 'devolucion_fondo', p_trabajador_id, p_moneda_id, p_monto, 1,
    p_nota, 'confirmada', coalesce(p_ocurrio_en, now()), v_actor, p_device_id
  )
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return public.rpc_resultado_operacion(p_id, v_org);
  end if;

  insert into public.movimientos (org_id, operacion_id, cuenta_id, moneda_id, monto)
  values
    (v_org, p_id, v_origen, p_moneda_id, -p_monto),
    (v_org, p_id, v_central, p_moneda_id, p_monto);

  perform public.rpc_auditar(
    v_org, v_actor, 'recibir_devolucion', 'operaciones', p_id,
    jsonb_build_object('trabajador_id', p_trabajador_id, 'moneda_id', p_moneda_id, 'monto', p_monto)
  );

  return jsonb_build_object('ok', true, 'operacion_id', p_id, 'duplicada', false);
end;
$$;

create or replace function public.registrar_aporte(
  p_id uuid,
  p_moneda_id uuid,
  p_monto bigint,
  p_nota text default null,
  p_ocurrio_en timestamptz default now(),
  p_device_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_actor uuid := auth.uid();
  v_moneda public.monedas;
  v_central uuid;
  v_rows integer;
begin
  perform public.rpc_require_boss();

  if p_id is null or p_moneda_id is null then
    raise exception 'DATOS_INCOMPLETOS' using errcode = 'P0001';
  end if;
  if p_monto is null or p_monto <= 0 then
    raise exception 'MONTO_INVALIDO' using errcode = 'P0001';
  end if;

  select * into v_moneda from public.rpc_moneda(v_org, p_moneda_id);
  if v_moneda.id is null then
    raise exception 'MONEDA_NO_EXISTE' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.operaciones where id = p_id) then
    if exists (select 1 from public.operaciones where id = p_id and org_id = v_org) then
      return public.rpc_resultado_operacion(p_id, v_org);
    end if;
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  v_central := public.rpc_cuenta(v_org, p_moneda_id, null);
  perform public.rpc_lock_cuenta(v_central);

  insert into public.operaciones (
    id, org_id, tipo, moneda_id, monto, signo,
    nota, estado, ocurrio_en, creada_por, device_id
  ) values (
    p_id, v_org, 'aporte', p_moneda_id, p_monto, 1,
    p_nota, 'confirmada', coalesce(p_ocurrio_en, now()), v_actor, p_device_id
  )
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return public.rpc_resultado_operacion(p_id, v_org);
  end if;

  insert into public.movimientos (org_id, operacion_id, cuenta_id, moneda_id, monto)
  values (v_org, p_id, v_central, p_moneda_id, p_monto);

  perform public.rpc_auditar(
    v_org, v_actor, 'registrar_aporte', 'operaciones', p_id,
    jsonb_build_object('moneda_id', p_moneda_id, 'monto', p_monto)
  );

  return jsonb_build_object('ok', true, 'operacion_id', p_id, 'duplicada', false);
end;
$$;

create or replace function public.registrar_retiro(
  p_id uuid,
  p_moneda_id uuid,
  p_monto bigint,
  p_nota text default null,
  p_ocurrio_en timestamptz default now(),
  p_device_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_actor uuid := auth.uid();
  v_moneda public.monedas;
  v_central uuid;
  v_saldo bigint;
  v_rows integer;
begin
  perform public.rpc_require_boss();

  if p_id is null or p_moneda_id is null then
    raise exception 'DATOS_INCOMPLETOS' using errcode = 'P0001';
  end if;
  if p_monto is null or p_monto <= 0 then
    raise exception 'MONTO_INVALIDO' using errcode = 'P0001';
  end if;

  select * into v_moneda from public.rpc_moneda(v_org, p_moneda_id);
  if v_moneda.id is null then
    raise exception 'MONEDA_NO_EXISTE' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.operaciones where id = p_id) then
    if exists (select 1 from public.operaciones where id = p_id and org_id = v_org) then
      return public.rpc_resultado_operacion(p_id, v_org);
    end if;
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  v_central := public.rpc_cuenta(v_org, p_moneda_id, null);
  perform public.rpc_lock_cuenta(v_central);
  v_saldo := public.rpc_saldo(v_central);

  if v_saldo < p_monto then
    raise exception 'SALDO_CENTRAL_INSUFICIENTE' using errcode = 'P0001';
  end if;

  insert into public.operaciones (
    id, org_id, tipo, moneda_id, monto, signo,
    nota, estado, ocurrio_en, creada_por, device_id
  ) values (
    p_id, v_org, 'retiro', p_moneda_id, p_monto, -1,
    p_nota, 'confirmada', coalesce(p_ocurrio_en, now()), v_actor, p_device_id
  )
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return public.rpc_resultado_operacion(p_id, v_org);
  end if;

  insert into public.movimientos (org_id, operacion_id, cuenta_id, moneda_id, monto)
  values (v_org, p_id, v_central, p_moneda_id, -p_monto);

  perform public.rpc_auditar(
    v_org, v_actor, 'registrar_retiro', 'operaciones', p_id,
    jsonb_build_object('moneda_id', p_moneda_id, 'monto', p_monto)
  );

  return jsonb_build_object('ok', true, 'operacion_id', p_id, 'duplicada', false);
end;
$$;

create or replace function public.registrar_ajuste(
  p_id uuid,
  p_moneda_id uuid,
  p_monto bigint,
  p_signo integer,
  p_motivo text,
  p_ocurrio_en timestamptz default now(),
  p_device_id uuid default null,
  p_trabajador_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_actor uuid := auth.uid();
  v_moneda public.monedas;
  v_cuenta uuid;
  v_saldo bigint;
  v_estado text := 'confirmada';
  v_revision text;
  v_rows integer;
begin
  perform public.rpc_require_boss();

  if p_id is null or p_moneda_id is null then
    raise exception 'DATOS_INCOMPLETOS' using errcode = 'P0001';
  end if;
  if p_monto is null or p_monto <= 0 then
    raise exception 'MONTO_INVALIDO' using errcode = 'P0001';
  end if;
  if p_signo is null or p_signo not in (-1, 1) then
    raise exception 'SIGNO_INVALIDO' using errcode = 'P0001';
  end if;
  if p_motivo is null or trim(p_motivo) = '' then
    raise exception 'MOTIVO_REQUERIDO' using errcode = 'P0001';
  end if;

  select * into v_moneda from public.rpc_moneda(v_org, p_moneda_id);
  if v_moneda.id is null then
    raise exception 'MONEDA_NO_EXISTE' using errcode = 'P0001';
  end if;
  if p_trabajador_id is not null then
    perform public.rpc_require_trabajador(v_org, p_trabajador_id);
  end if;

  if exists (select 1 from public.operaciones where id = p_id) then
    if exists (select 1 from public.operaciones where id = p_id and org_id = v_org) then
      return public.rpc_resultado_operacion(p_id, v_org);
    end if;
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  v_cuenta := public.rpc_cuenta(v_org, p_moneda_id, p_trabajador_id);
  perform public.rpc_lock_cuenta(v_cuenta);
  v_saldo := public.rpc_saldo(v_cuenta);

  if p_signo = -1 and v_saldo < p_monto then
    v_estado := 'revisar';
    v_revision := 'AJUSTE_SOBREGIRO';
  end if;

  insert into public.operaciones (
    id, org_id, tipo, trabajador_id, moneda_id, monto, signo,
    nota, estado, motivo_revision, ocurrio_en, creada_por, device_id
  ) values (
    p_id, v_org, 'ajuste', p_trabajador_id, p_moneda_id, p_monto, p_signo,
    p_motivo, v_estado, v_revision, coalesce(p_ocurrio_en, now()), v_actor, p_device_id
  )
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return public.rpc_resultado_operacion(p_id, v_org);
  end if;

  insert into public.movimientos (org_id, operacion_id, cuenta_id, moneda_id, monto)
  values (v_org, p_id, v_cuenta, p_moneda_id, p_signo * p_monto);

  perform public.rpc_auditar(
    v_org, v_actor, 'registrar_ajuste', 'operaciones', p_id,
    jsonb_build_object(
      'moneda_id', p_moneda_id,
      'monto', p_monto,
      'signo', p_signo,
      'motivo', p_motivo,
      'estado', v_estado
    )
  );

  return jsonb_build_object(
    'ok', true,
    'operacion_id', p_id,
    'estado', v_estado,
    'motivo_revision', v_revision,
    'duplicada', false
  );
end;
$$;

revoke all on function public.asignar_fondo(uuid, uuid, uuid, bigint, text, timestamptz, uuid) from public, anon;
revoke all on function public.recibir_devolucion(uuid, uuid, uuid, bigint, text, timestamptz, uuid) from public, anon;
revoke all on function public.registrar_aporte(uuid, uuid, bigint, text, timestamptz, uuid) from public, anon;
revoke all on function public.registrar_retiro(uuid, uuid, bigint, text, timestamptz, uuid) from public, anon;
revoke all on function public.registrar_ajuste(uuid, uuid, bigint, integer, text, timestamptz, uuid, uuid) from public, anon;

grant execute on function public.asignar_fondo(uuid, uuid, uuid, bigint, text, timestamptz, uuid) to authenticated, service_role;
grant execute on function public.recibir_devolucion(uuid, uuid, uuid, bigint, text, timestamptz, uuid) to authenticated, service_role;
grant execute on function public.registrar_aporte(uuid, uuid, bigint, text, timestamptz, uuid) to authenticated, service_role;
grant execute on function public.registrar_retiro(uuid, uuid, bigint, text, timestamptz, uuid) to authenticated, service_role;
grant execute on function public.registrar_ajuste(uuid, uuid, bigint, integer, text, timestamptz, uuid, uuid) to authenticated, service_role;

commit;
