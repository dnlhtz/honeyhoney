-- Gemeinsame Kosten. Beträge sind ganze Cent und immer positiv, die Richtung steckt in `kind`.
-- Jede Tabelle ist nur für Personen sichtbar, die in der Gruppe sind. Gruppen entstehen und Beitritte laufen über Funktionen.

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

create table public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 80),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.members (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 60),
  -- Leer, solange die Person kein eigenes Konto verbunden hat.
  user_id uuid references auth.users (id) on delete set null,
  -- Anteil, mit dem neue Ausgaben vorbelegt werden, etwa 60 und 40.
  weight integer not null default 1 check (weight between 0 and 1000),
  created_at timestamptz not null default now(),
  unique (group_id, user_id)
);
create index members_user on public.members (user_id);

create table public.invites (
  group_id uuid primary key references public.groups (id) on delete cascade,
  token text not null unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
);

create table public.entries (
  id uuid primary key,
  group_id uuid not null references public.groups (id) on delete cascade,
  kind text not null check (kind in ('ausgabe', 'einnahme', 'ausgleich')),
  title text not null check (length(trim(title)) between 1 and 120),
  amount integer not null check (amount > 0),
  date date not null,
  -- Wer bezahlt hat. Bei einer Einnahme: wer das Geld bekommen hat.
  payer_id uuid not null references public.members (id),
  mode text not null default 'anteile' check (mode in ('anteile', 'betraege')),
  -- [{ "member": uuid, "amount": Cent, "weight"?: Anteil }], die Summe ist genau `amount`.
  shares jsonb not null,
  -- Kennung einer Kategorie aus HoneyHoney.
  category text check (length(category) <= 40),
  note text check (length(note) <= 1000),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Gelöschtes bleibt als Markierung liegen, damit andere Geräte und HoneyHoney davon erfahren.
  deleted_at timestamptz
);
create index entries_group on public.entries (group_id, updated_at);
create index entries_payer on public.entries (payer_id);

create function private.in_group(g uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members where group_id = g and user_id = (select auth.uid()));
$$;

create function private.check_entry() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  total bigint;
  people integer;
begin
  if tg_op = 'UPDATE' then
    if new.group_id <> old.group_id then raise exception 'Ein Eintrag bleibt in seiner Gruppe.'; end if;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  else
    new.created_by := auth.uid();
    new.created_at := now();
  end if;
  new.updated_at := now();

  if jsonb_typeof(new.shares) <> 'array' or jsonb_array_length(new.shares) = 0 then
    raise exception 'Die Aufteilung fehlt.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(new.shares) s
    where jsonb_typeof(s) <> 'object' or coalesce(s ->> 'amount', '') !~ '^\d{1,10}$'
      or not exists (select 1 from public.members m where m.group_id = new.group_id and m.id::text = s ->> 'member')
  ) then raise exception 'Die Aufteilung ist ungültig.'; end if;
  select sum((s ->> 'amount')::bigint), count(distinct s ->> 'member') into total, people from jsonb_array_elements(new.shares) s;
  if total <> new.amount then raise exception 'Die Anteile ergeben nicht den Betrag.'; end if;
  if people <> jsonb_array_length(new.shares) then raise exception 'Eine Person kommt doppelt vor.'; end if;
  if not exists (select 1 from public.members m where m.group_id = new.group_id and m.id = new.payer_id) then
    raise exception 'Wer bezahlt hat, gehört nicht zur Gruppe.';
  end if;
  if new.kind = 'ausgleich' and (people <> 1 or new.shares -> 0 ->> 'member' = new.payer_id::text) then
    raise exception 'Ein Ausgleich geht an genau eine andere Person.';
  end if;
  return new;
end $$;
create trigger check_entry before insert or update on public.entries for each row execute function private.check_entry();

create function private.keep_used_member() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Wird die ganze Gruppe gelöscht, gibt es sie hier schon nicht mehr.
  if exists (select 1 from public.groups where id = old.group_id) and exists (
    select 1 from public.entries e where e.group_id = old.group_id and e.deleted_at is null
      and (e.payer_id = old.id or e.shares @> jsonb_build_array(jsonb_build_object('member', old.id)))
  ) then raise exception 'Diese Person kommt in Einträgen vor.'; end if;
  delete from public.entries e where e.group_id = old.group_id and e.deleted_at is not null and e.payer_id = old.id;
  return old;
end $$;
create trigger keep_used_member before delete on public.members for each row execute function private.keep_used_member();

create function public.create_group(group_name text, my_name text, others text[] default '{}') returns uuid
language plpgsql security definer set search_path = '' as $$
declare g uuid; n text;
begin
  if auth.uid() is null then raise exception 'Bitte zuerst anmelden.'; end if;
  if cardinality(others) > 30 then raise exception 'Zu viele Personen.'; end if;
  insert into public.groups (name) values (trim(group_name)) returning id into g;
  insert into public.members (group_id, name, user_id) values (g, trim(my_name), auth.uid());
  foreach n in array others loop
    if trim(n) <> '' then insert into public.members (group_id, name) values (g, trim(n)); end if;
  end loop;
  insert into public.invites (group_id) values (g);
  return g;
end $$;

-- Zeigt einer angemeldeten Person mit gültigem Einladungscode, worum es geht.
create function public.peek_invite(invite text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'group_id', g.id, 'name', g.name,
    'joined', exists (select 1 from public.members m where m.group_id = g.id and m.user_id = auth.uid()),
    'free', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name) order by m.created_at, m.name)
      from public.members m where m.group_id = g.id and m.user_id is null), '[]'::jsonb))
  from public.invites i join public.groups g on g.id = i.group_id
  where i.token = invite and auth.uid() is not null;
$$;

-- Tritt als vorhandene Person bei (`as_member`) oder als neue (`my_name`).
create function public.join_group(invite text, as_member uuid default null, my_name text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare g uuid;
begin
  if auth.uid() is null then raise exception 'Bitte zuerst anmelden.'; end if;
  select group_id into g from public.invites where token = invite;
  if g is null then raise exception 'Diese Einladung gilt nicht mehr.'; end if;
  if exists (select 1 from public.members where group_id = g and user_id = auth.uid()) then return g; end if;
  if as_member is not null then
    update public.members set user_id = auth.uid() where id = as_member and group_id = g and user_id is null;
    if not found then raise exception 'Diese Person ist schon vergeben.'; end if;
  else
    insert into public.members (group_id, name, user_id) values (g, trim(coalesce(my_name, '')), auth.uid());
  end if;
  return g;
end $$;

-- Trennt ein Konto von einer Person: sich selbst, oder jemand anderen durch den Gründer der Gruppe. Der Einladungslink wechselt.
create function public.unlink_member(member uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare g uuid; u uuid;
begin
  select group_id, user_id into g, u from public.members where id = member;
  if g is null or u is null or not private.in_group(g) then raise exception 'Diese Person gibt es nicht.'; end if;
  if u <> auth.uid() and not exists (select 1 from public.groups where id = g and created_by = auth.uid()) then
    raise exception 'Das darf nur, wer die Gruppe angelegt hat.';
  end if;
  update public.members set user_id = null where id = member;
  update public.invites set token = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') where group_id = g;
end $$;

alter table public.groups enable row level security;
alter table public.members enable row level security;
alter table public.invites enable row level security;
alter table public.entries enable row level security;

create policy "Gruppe lesen" on public.groups for select to authenticated using (private.in_group(id));
create policy "Gruppe umbenennen" on public.groups for update to authenticated using (private.in_group(id)) with check (private.in_group(id));
create policy "Eigene Gruppe löschen" on public.groups for delete to authenticated using (created_by = (select auth.uid()) and private.in_group(id));
create policy "Personen lesen" on public.members for select to authenticated using (private.in_group(group_id));
create policy "Person hinzufügen" on public.members for insert to authenticated with check (private.in_group(group_id) and user_id is null);
create policy "Person ändern" on public.members for update to authenticated using (private.in_group(group_id)) with check (private.in_group(group_id));
create policy "Person ohne Konto entfernen" on public.members for delete to authenticated using (private.in_group(group_id) and user_id is null);
create policy "Einladung lesen" on public.invites for select to authenticated using (private.in_group(group_id));
create policy "Einträge lesen" on public.entries for select to authenticated using (private.in_group(group_id));
create policy "Eintrag anlegen" on public.entries for insert to authenticated with check (private.in_group(group_id));
create policy "Eintrag ändern" on public.entries for update to authenticated using (private.in_group(group_id)) with check (private.in_group(group_id));

-- Rechte ausdrücklich vergeben, damit Voreinstellungen des Projekts keine Rolle spielen.
revoke all on public.groups, public.members, public.invites, public.entries from anon, authenticated;
grant select, delete, update (name) on public.groups to authenticated;
grant select, delete, insert (id, group_id, name, weight), update (name, weight) on public.members to authenticated;
grant select on public.invites to authenticated;
grant select, insert, update on public.entries to authenticated;

revoke all on all functions in schema private from public;
grant execute on function private.in_group(uuid) to authenticated;
revoke all on function public.create_group(text, text, text[]), public.peek_invite(text), public.join_group(text, uuid, text), public.unlink_member(uuid) from public, anon;
grant execute on function public.create_group(text, text, text[]), public.peek_invite(text), public.join_group(text, uuid, text), public.unlink_member(uuid) to authenticated;

-- Änderungen sofort an andere Geräte melden.
alter publication supabase_realtime add table public.groups, public.members, public.entries;
