-- Novedades bajo pedido: fotos que manda el proveedor y se publican en la tienda web por 10 días.
--
-- Cómo se usa: en el celular, compartes la foto del canal de WhatsApp del proveedor al bot de
-- Telegram de South con un texto como "Jordan 4 negro · 38-42". El bot (functions/telegram)
-- guarda la foto en el bucket público "novedades" y una fila aquí. tienda.html las muestra en la
-- sección "Novedades bajo pedido" mientras no hayan vencido.
--
-- Ejecutar una vez en Supabase > SQL Editor.

create table if not exists public.novedades (
  id         bigserial primary key,
  created_at timestamptz not null default now(),
  grupo      text not null,                        -- fotos del mismo álbum = un solo producto
  nombre     text,                                 -- null mientras llega el texto del álbum
  tallas     int[] not null default '{}',
  foto       text not null,                        -- ruta dentro del bucket "novedades"
  vence      timestamptz not null default now() + interval '10 days',
  activo     boolean not null default true,
  tg         text unique,                          -- chat:mensaje, para no guardar dos veces el mismo
  quien      text
);
create index if not exists novedades_vence on public.novedades (vence);
create index if not exists novedades_grupo on public.novedades (grupo);

-- La tienda (anon) solo ve las vigentes y solo estas columnas. Solo el bot escribe (service role).
alter table public.novedades enable row level security;
revoke all on public.novedades from anon, authenticated;
grant select (id, created_at, grupo, nombre, tallas, foto, vence) on public.novedades to anon, authenticated;
drop policy if exists novedades_ver on public.novedades;
create policy novedades_ver on public.novedades for select to anon, authenticated
  using (activo and nombre is not null and vence > now());

-- Fotos: bucket público de solo lectura (nadie puede subir desde la página; el bot usa la clave de servicio)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('novedades', 'novedades', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
