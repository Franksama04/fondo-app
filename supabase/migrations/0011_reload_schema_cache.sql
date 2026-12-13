-- 0011: alinear registrar_jefe con la app y refrescar la caché PostgREST.
-- Causa del fallo del 2026-12-12: la migración 0010 creó la función como
-- registrar_jefe(p_nombre_fondo text), pero la app la llama con p_nombre.
-- PostgREST resuelve por nombre de parámetro, así que respondía
-- "Could not find the function public.registrar_jefe(p_nombre) in the
-- schema cache" y el registro creaba la cuenta Auth pero no el fondo.
-- El nombre canónico es p_nombre, como en la 0008 y en la app.
-- Postgres no permite renombrar un parámetro con ALTER FUNCTION, así que
-- se recrea la función desde su definición vigente cambiando solo el
-- nombre del parámetro (y sus referencias en el cuerpo).
do $$
declare
  v_def text;
begin
  select replace(
           pg_get_functiondef('public.registrar_jefe(text)'::regprocedure),
           'p_nombre_fondo', 'p_nombre')
    into v_def;
  drop function public.registrar_jefe(text);
  execute v_def;
end $$;
revoke execute on function public.registrar_jefe(text) from public, anon;
grant execute on function public.registrar_jefe(text) to authenticated;

-- Regla desde ahora: TODA migración que cree o cambie funciones termina
-- con esta línea, para que la API vea el cambio de inmediato.
notify pgrst, 'reload schema';
