-- Cobranzas de FemWay: las facturas pendientes se cargan desde su PDF, con
-- vencimientos, notas de cada llamado y pagos cargados a mano. Reemplaza las
-- copias en papel donde se anotaba cada llamado.
--
-- No toca nada de lo que ya existe ni lee el sistema viejo: las facturas
-- entran solo por el PDF. Lo ven los admins que ven todo y los de FemWay; el
-- admin limitado a FEMAVI no. Los vendedores no ven nada.
-- Santiago dio el OK el 17/12/2026.

create or replace function public.cobranzas_puede()
returns boolean
language sql
stable
set search_path to 'public', 'pg_temp'
as $fn$
  select public.is_admin() and coalesce(public.admin_proyecto(), 'femway') = 'femway';
$fn$;
revoke all on function public.cobranzas_puede() from public, anon, authenticated;
grant execute on function public.cobranzas_puede() to authenticated;

create table if not exists public.cobranzas_facturas (
  id             bigint generated always as identity primary key,
  tipo           text not null default 'factura' check (tipo in ('factura', 'nota_debito')),
  letra          text not null default '',
  comprobante    text not null,                 -- 0003-00024811
  fecha          date not null,
  cliente_codigo text,                          -- 5 dígitos, como en la factura
  cliente_nombre text not null,
  cuit           text,
  telefono       text,
  domicilio      text,
  localidad      text,
  vendedor       text,                          -- como en la factura: 056
  pedido         text,
  condicion      text,
  total          numeric(14,2) not null check (total > 0),
  cae            text,
  pdf_path       text,                          -- en el bucket "cobranzas"
  cargada_at     timestamptz not null default now(),
  cargada_por    text default (auth.jwt() ->> 'email'),
  unique (tipo, letra, comprobante)
);

create table if not exists public.cobranzas_vencimientos (
  id         bigint generated always as identity primary key,
  factura_id bigint not null references public.cobranzas_facturas(id) on delete cascade,
  fecha      date not null,
  importe    numeric(14,2) not null check (importe > 0)
);
create index if not exists cobranzas_vencimientos_factura on public.cobranzas_vencimientos (factura_id);

-- Lo que antes se anotaba en el papel: cada llamado y qué dijo el cliente.
create table if not exists public.cobranzas_notas (
  id              bigint generated always as identity primary key,
  factura_id      bigint not null references public.cobranzas_facturas(id) on delete cascade,
  texto           text not null check (length(trim(texto)) > 0),
  volver_a_llamar date,
  creada_at       timestamptz not null default now(),
  creada_por      text default (auth.jwt() ->> 'email')
);
create index if not exists cobranzas_notas_factura on public.cobranzas_notas (factura_id);

create table if not exists public.cobranzas_pagos (
  id         bigint generated always as identity primary key,
  factura_id bigint not null references public.cobranzas_facturas(id) on delete cascade,
  fecha      date not null,
  importe    numeric(14,2) not null check (importe > 0),
  forma      text check (forma in ('transferencia', 'cheque', 'efectivo', 'otro')),
  nota       text,
  creado_at  timestamptz not null default now(),
  creado_por text default (auth.jwt() ->> 'email')
);
create index if not exists cobranzas_pagos_factura on public.cobranzas_pagos (factura_id);

do $$
declare t text;
begin
  foreach t in array array['cobranzas_facturas', 'cobranzas_vencimientos', 'cobranzas_notas', 'cobranzas_pagos'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_admin', t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (public.cobranzas_puede()) with check (public.cobranzas_puede())',
      t || '_admin', t);
  end loop;
end $$;

-- Los PDF: bucket privado, solo PDF de hasta 5 MB.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('cobranzas', 'cobranzas', false, 5242880, array['application/pdf'])
on conflict (id) do nothing;

drop policy if exists cobranzas_pdf_select on storage.objects;
drop policy if exists cobranzas_pdf_insert on storage.objects;
drop policy if exists cobranzas_pdf_delete on storage.objects;
create policy cobranzas_pdf_select on storage.objects for select to authenticated
  using (bucket_id = 'cobranzas' and public.cobranzas_puede());
create policy cobranzas_pdf_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'cobranzas' and public.cobranzas_puede());
create policy cobranzas_pdf_delete on storage.objects for delete to authenticated
  using (bucket_id = 'cobranzas' and public.cobranzas_puede());
