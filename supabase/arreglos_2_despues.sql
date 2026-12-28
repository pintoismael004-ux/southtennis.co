-- ════════════════════════════════════════════════════════════════════
-- South Tennis — Arreglos de la revisión del 27/12/2026 · PARTE 2 DE 2 (permisos)
--
-- Ejecutar DESPUÉS de publicar la página nueva y ver que la tienda carga.
-- (Si se corre antes, la tienda y el catálogo viejos se quedan sin productos.)
-- Se puede correr más de una vez.
--
-- Resultado:
--   · Sin usuario nadie lee la tabla del inventario: la tienda y el catálogo usan catalogo_publico().
--   · Tener sesión ya no basta: hay que estar activo en la tabla "equipo".
--   · El vendedor registra ventas, pedidos, abonos y compras. No borra, no cambia precios,
--     saldo base, nómina, cierres ni los datos de pago de la tienda.
--
-- OJO: seguridad.sql, mejoras.sql, aliados.sql, tienda.sql y consultas.sql ponen los permisos viejos.
-- Si algún día vuelves a correr uno, corre ESTE archivo enseguida.
-- ════════════════════════════════════════════════════════════════════

do $$ begin
  if to_regprocedure('public.catalogo_publico()') is null or to_regclass('public.equipo') is null then
    raise exception 'Primero corre arreglos_1_antes.sql';
  end if;
  if not exists (select 1 from public.equipo where permiso = 'administrador' and activo) then
    raise exception 'No hay administrador activo en la tabla equipo. No se cambió nada.';
  end if;
end $$;

do $$
declare
  t record; p record;
  eq constant text := '(select public.es_equipo())';
  ad constant text := '(select public.es_admin())';
  c text; e text; b text;
begin
  for t in select tablename as n from pg_tables where schemaname = 'public'
           and tablename not in ('bot_eventos', 'novedades', 'equipo', 'historico', 'ventas_sync') loop
    -- por defecto: el equipo lee, crea y edita; solo el administrador borra
    c := eq; e := eq; b := ad;
    if t.n in ('config', 'nomina', 'cierres_mes', 'socios', 'stock_minimo', 'tienda_config') then c := ad; e := ad; end if;
    if t.n in ('ventas', 'comisiones', 'caja') then e := ad; end if;
    if t.n = 'empaques' then c := ad; end if;
    if t.n = 'movimientos_inv' then e := 'false'; b := 'false'; end if;   -- el historial no se toca
    if t.n = 'tareas' then b := ad || ' or usuario = (select public.mi_usuario())'; end if;
    if t.n = 'caja' then
      c := ad || ' or (' || eq || ' and (tipo in (''Venta'', ''Abono Pedido'', ''Cobro Pedido'', ''Cobro Crédito'')'
              || ' or (tipo = ''Gasto'' and descripcion like ''Compra: %'')))';
    end if;

    execute format('alter table public.%I enable row level security', t.n);
    for p in select policyname from pg_policies where schemaname = 'public' and tablename = t.n and roles <> '{anon}'::name[] loop
      execute format('drop policy %I on public.%I', p.policyname, t.n);
    end loop;
    execute format('create policy leer on public.%I for select to authenticated using (%s)', t.n, eq);
    execute format('create policy crear on public.%I for insert to authenticated with check (%s)', t.n, c);
    execute format('create policy editar on public.%I for update to authenticated using (%s) with check (%s)', t.n, e, e);
    execute format('create policy borrar on public.%I for delete to authenticated using (%s)', t.n, b);
  end loop;
end $$;

-- La tienda necesita leer los datos de pago y envío
do $$ begin
  if to_regclass('public.tienda_config') is not null then
    drop policy if exists "tienda lee config" on public.tienda_config;
    create policy "tienda lee config" on public.tienda_config for select to anon using (true);
    grant select on public.tienda_config to anon;
  end if;
end $$;

-- Inventario: cerrado para visitantes
drop policy if exists "catalogo publico lee inventario" on public.inventario;
revoke all on public.inventario from anon;

-- El vendedor mueve cantidades, pero no cambia precio de venta, referencia ni talla
create or replace function public.inventario_precio_admin() returns trigger
language plpgsql set search_path = public as $$
begin
  if coalesce(auth.jwt() ->> 'role', '') = 'authenticated' and not es_admin()
     and (new.precio, new.nombre, new.talla) is distinct from (old.precio, old.nombre, old.talla) then
    raise exception 'Solo el administrador puede cambiar precio, referencia o talla';
  end if;
  return new;
end $$;
drop trigger if exists inventario_precio_admin on public.inventario;
create trigger inventario_precio_admin before update on public.inventario
  for each row execute function public.inventario_precio_admin();

-- Fotos y comprobantes: solo el equipo activo
drop policy if exists "subir fotos catalogo" on storage.objects;
drop policy if exists "equipo sube fotos" on storage.objects;
create policy "equipo sube fotos" on storage.objects
  for insert to authenticated with check (bucket_id = 'ZAPATOS' and (select public.es_equipo()));
drop policy if exists "equipo sube comprobantes" on storage.objects;
create policy "equipo sube comprobantes" on storage.objects
  for insert to authenticated with check (bucket_id = 'comprobantes' and (select public.es_equipo()));
drop policy if exists "equipo ve comprobantes" on storage.objects;
create policy "equipo ve comprobantes" on storage.objects
  for select to authenticated using (bucket_id = 'comprobantes' and (select public.es_equipo()));

notify pgrst, 'reload schema';

-- Verificación: la lista de reglas por tabla
select tablename, policyname, roles, cmd from pg_policies where schemaname = 'public' order by 1, 2;
