-- FONDO — RPC Fase 2, parte 2: monedas y tasas
-- Ejecutar después de 0002_rpc_helpers.sql.

begin;

create or replace function public.crear_moneda(
  p_id uuid,
  p_codigo text,
  p_nombre text,
  p_simbolo text,
  p_decimales integer default 2,
  p_es_base boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_codigo text := upper(trim(coalesce(p_codigo, '')));
  v_decimales integer := coalesce(p_decimales, 2);
  v_es_base boolean := coalesce(p_es_base, false);
  v_rows integer;
begin
  perform public.rpc_require_boss();

  if p_id is null then
    raise exception 'ID_REQUERIDO' using errcode = 'P0001';
  end if;
  if v_codigo !~ '^[A-Z0-9]{2,8}$' then
    raise exception 'CODIGO_INVALIDO' using errcode = 'P0001';
  end if;
  if p_nombre is null or trim(p_nombre) = '' then
    raise exception 'NOMBRE_REQUERIDO' using errcode = 'P0001';
  end if;
  if v_decimales < 0 or v_decimales > 4 then
    raise exception 'DECIMALES_INVALIDOS' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.monedas where id = p_id and org_id = v_org) then
    return jsonb_build_object('ok', true, 'moneda_id', p_id, 'duplicada', true);
  end if;
  if exists (select 1 from public.monedas where id = p_id) then
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.monedas where org_id = v_org and codigo = v_codigo) then
    raise exception 'MONEDA_YA_EXISTE' using errcode = 'P0001';
  end if;
  if v_es_base and exists (select 1 from public.monedas where org_id = v_org and es_base) then
    raise exception 'YA_HAY_MONEDA_BASE' using errcode = 'P0001';
  end if;

  insert into public.monedas
    (id, org_id, codigo, nombre, simbolo, decimales, es_base)
  values
    (p_id, v_org, v_codigo, trim(p_nombre), coalesce(p_simbolo, v_codigo), v_decimales, v_es_base)
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return jsonb_build_object('ok', true, 'moneda_id', p_id, 'duplicada', true);
  end if;

  insert into public.cuentas (org_id, tipo, moneda_id, nombre)
  values (v_org, 'central', p_id, 'Caja central ' || v_codigo)
  on conflict do nothing;

  insert into public.cuentas (org_id, tipo, trabajador_id, moneda_id, nombre)
  select v_org, 'trabajador', p.id, p_id, p.nombre || ' / ' || v_codigo
  from public.perfiles p
  where p.org_id = v_org
    and p.rol = 'trabajador'
    and p.estado = 'activo'
  on conflict do nothing;

  perform public.rpc_auditar(
    v_org, auth.uid(), 'crear_moneda', 'monedas', p_id,
    jsonb_build_object('codigo', v_codigo, 'es_base', v_es_base)
  );

  return jsonb_build_object('ok', true, 'moneda_id', p_id, 'duplicada', false);
end;
$$;

create or replace function public.definir_tasa(
  p_id uuid,
  p_moneda_id uuid,
  p_tasa_compra numeric,
  p_tasa_venta numeric,
  p_vigente_desde timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_moneda public.monedas;
  v_inicio timestamptz := least(coalesce(p_vigente_desde, now()), now());
  v_ultima timestamptz;
  v_rows integer;
begin
  perform public.rpc_require_boss();

  if p_id is null then
    raise exception 'ID_REQUERIDO' using errcode = 'P0001';
  end if;
  if p_tasa_compra is null or p_tasa_compra <= 0
     or p_tasa_venta is null or p_tasa_venta <= 0 then
    raise exception 'TASA_INVALIDA' using errcode = 'P0001';
  end if;

  select * into v_moneda
  from public.rpc_moneda(v_org, p_moneda_id);
  if v_moneda.id is null then
    raise exception 'MONEDA_NO_EXISTE' using errcode = 'P0001';
  end if;
  if v_moneda.es_base then
    raise exception 'MONEDA_BASE_SIN_TASA' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.tasas_cambio where id = p_id and org_id = v_org) then
    return jsonb_build_object('ok', true, 'tasa_id', p_id, 'duplicada', true);
  end if;
  if exists (select 1 from public.tasas_cambio where id = p_id) then
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  select max(t.vigente_desde) into v_ultima
  from public.tasas_cambio t
  where t.org_id = v_org and t.moneda_id = p_moneda_id;

  if v_ultima is not null and v_inicio <= v_ultima then
    raise exception 'TASA_MAS_NUEVA_EXISTE' using errcode = 'P0001';
  end if;

  update public.tasas_cambio
  set vigente_hasta = v_inicio
  where org_id = v_org
    and moneda_id = p_moneda_id
    and vigente_hasta is null;

  insert into public.tasas_cambio
    (id, org_id, moneda_id, tasa_compra, tasa_venta, vigente_desde, vigente_hasta, creada_por)
  values
    (p_id, v_org, p_moneda_id, p_tasa_compra, p_tasa_venta, v_inicio, null, auth.uid())
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return jsonb_build_object('ok', true, 'tasa_id', p_id, 'duplicada', true);
  end if;

  perform public.rpc_auditar(
    v_org, auth.uid(), 'definir_tasa', 'tasas_cambio', p_id,
    jsonb_build_object(
      'moneda_id', p_moneda_id,
      'compra', p_tasa_compra,
      'venta', p_tasa_venta,
      'vigente_desde', v_inicio
    )
  );

  return jsonb_build_object(
    'ok', true,
    'tasa_id', p_id,
    'duplicada', false,
    'vigente_desde', v_inicio
  );
end;
$$;

revoke all on function public.crear_moneda(uuid, text, text, text, integer, boolean) from public, anon;
revoke all on function public.definir_tasa(uuid, uuid, numeric, numeric, timestamptz) from public, anon;

grant execute on function public.crear_moneda(uuid, text, text, text, integer, boolean) to authenticated, service_role;
grant execute on function public.definir_tasa(uuid, uuid, numeric, numeric, timestamptz) to authenticated, service_role;

commit;
