-- Recordatorio de aprobados sin imprimir (17/12/2026): de lunes a viernes a
-- las 9 (12 UTC; pedido de Santiago, antes era a las 17) la función recordatorio-imprimir manda un solo mail a
-- ventas@ y santiago@ con lo que nadie marcó como impreso. Si no hay nada, no
-- manda.
--
-- avisos_programados guarda cuándo salió cada aviso, para que la función no
-- se pueda usar para llenar de mails las casillas. Solo la lee y escribe la
-- función (service role): RLS sin políticas.

create table if not exists public.avisos_programados (
  clave text primary key,
  ultimo_at timestamptz not null
);
alter table public.avisos_programados enable row level security;
revoke all on public.avisos_programados from anon, authenticated;

-- La llamada copia el encabezado del cron del blog (clave pública), así la
-- clave no queda escrita en el repo.
select cron.unschedule('recordatorio-imprimir')
 where exists (select 1 from cron.job where jobname = 'recordatorio-imprimir');
select cron.schedule(
  'recordatorio-imprimir',
  '0 12 * * 1-5',
  (select replace(command, 'weekly-blog-post', 'recordatorio-imprimir')
     from cron.job where jobname = 'weekly-blog-post')
);
