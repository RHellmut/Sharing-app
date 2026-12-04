-- ============================================================
-- Kosten-Teilen App – Supabase Datenbankschema
--
-- Diese SQL bitte im Supabase SQL-Editor ausführen:
-- Dashboard → SQL Editor → New Query → einfügen → "Run"
-- ============================================================

-- Ausgaben-Tabelle
create table if not exists public.expenses (
  id            uuid          primary key default gen_random_uuid(),
  description   text          not null,
  amount        numeric(10,2) not null,
  category_id   text          not null,
  paid_by       text          not null,
  split_ratio   numeric(5,4)  not null,
  date          date          not null,
  receipt_path  text,          -- Pfad im Storage-Bucket "receipts"
  notes         text,
  created_at    timestamptz   not null default now()
);

-- Einstellungen-Tabelle (immer genau eine Zeile)
create table if not exists public.settings (
  id            smallint primary key default 1,
  person1_name  text not null default 'René',
  person2_name  text not null default 'Lisa',
  check (id = 1)
);

-- Kassensturz-Tabelle (ein Eintrag pro Kassensturz)
create table if not exists public.kassensturz (
  id         uuid        primary key default gen_random_uuid(),
  created_at timestamptz not null default now()
);

-- Standard-Einstellungen einfügen / auf René & Lisa aktualisieren
insert into public.settings (id, person1_name, person2_name)
values (1, 'René', 'Lisa')
on conflict (id) do update set person1_name = 'René', person2_name = 'Lisa';

-- Row Level Security aktivieren
alter table public.expenses enable row level security;
alter table public.settings enable row level security;
alter table public.kassensturz enable row level security;

-- Zugriffsrechte für den anon-Key (Ausgaben)
create policy "anon_select_expenses" on public.expenses
  for select to anon using (true);

create policy "anon_insert_expenses" on public.expenses
  for insert to anon with check (true);

create policy "anon_update_expenses" on public.expenses
  for update to anon using (true) with check (true);

create policy "anon_delete_expenses" on public.expenses
  for delete to anon using (true);

-- Zugriffsrechte für den anon-Key (Einstellungen)
create policy "anon_select_settings" on public.settings
  for select to anon using (true);

create policy "anon_update_settings" on public.settings
  for update to anon using (true) with check (true);

-- Zugriffsrechte für den anon-Key (Kassensturz)
create policy "anon_select_kassensturz" on public.kassensturz
  for select to anon using (true);

create policy "anon_insert_kassensturz" on public.kassensturz
  for insert to anon with check (true);

create policy "anon_delete_kassensturz" on public.kassensturz
  for delete to anon using (true);

-- Einkaufsliste-Tabelle
create table if not exists public.shopping_items (
  id         uuid        primary key default gen_random_uuid(),
  text       text        not null,
  checked    boolean     not null default false,
  created_at timestamptz not null default now()
);

alter table public.shopping_items enable row level security;

create policy "anon_select_shopping"  on public.shopping_items for select to anon using (true);
create policy "anon_insert_shopping"  on public.shopping_items for insert to anon with check (true);
create policy "anon_update_shopping"  on public.shopping_items for update to anon using (true) with check (true);
create policy "anon_delete_shopping"  on public.shopping_items for delete to anon using (true);

-- Fixkosten-Tabelle (monatliche Fixkosten, eine Zeile pro Kategorie)
create table if not exists public.fixkosten (
  key            text          primary key,   -- 'miete' | 'gez' | 'strom' | 'internet'
  person1_amount numeric(10,2) not null default 0,
  person2_amount numeric(10,2) not null default 0
);

-- Standardwerte einfügen
insert into public.fixkosten (key, person1_amount, person2_amount) values
  ('miete',    0, 0),
  ('gez',      0, 0),
  ('strom',    0, 0),
  ('internet', 0, 0)
on conflict (key) do nothing;

alter table public.fixkosten enable row level security;

create policy "anon_select_fixkosten" on public.fixkosten for select to anon using (true);
create policy "anon_insert_fixkosten" on public.fixkosten for insert to anon with check (true);
create policy "anon_update_fixkosten" on public.fixkosten for update to anon using (true) with check (true);

-- Verträge-Tabelle (Vertragsdaten für Strom und Internet)
create table if not exists public.vertraege (
  key            text    primary key,   -- 'strom' | 'internet'
  anbieter       text    not null default '',
  vertragsbeginn date,
  vertragsende   date,
  gekuendigt     boolean not null default false,
  neuer_anbieter text    not null default '',
  laeuft_ab      date,
  unbegrenzt     boolean not null default false,  -- Vertragsende unbegrenzt (vertragsende dann leer)
  bezeichnung    text    not null default '',     -- Name eigener Verträge (z.B. "Handyvertrag"); leer bei strom/internet
  notizen        text    not null default '',
  created_at     timestamptz not null default now(),
  vertragsart    text    not null default 'allgemein' check (vertragsart in ('allgemein', 'telefon')),  -- nicht mehr genutzt
  laufzeit_monate         integer,
  kuendigungsfrist_monate integer,
  verlaengerung_ab        date,
  preis_monat             numeric(10,2),         -- Preis pro Monat (nur Dokumentation)
  farbe                   text                   -- Kopfzeilenfarbe (#rrggbb); leer = automatische Abstufung
);

insert into public.vertraege (key) values ('strom'), ('internet')
on conflict (key) do nothing;

alter table public.vertraege enable row level security;

create policy "anon_select_vertraege" on public.vertraege for select to anon using (true);
create policy "anon_insert_vertraege" on public.vertraege for insert to anon with check (true);
create policy "anon_update_vertraege" on public.vertraege for update to anon using (true) with check (true);

-- Bereiste Länder-Tabelle (Lisl's World Travel)
create table if not exists public.visited_countries (
  country_code text primary key   -- ISO-3166 numeric (z.B. '276') oder Spezial-Code (z.B. 'x-kosovo')
);

alter table public.visited_countries enable row level security;

create policy "anon_select_visited" on public.visited_countries for select to anon using (true);
create policy "anon_insert_visited" on public.visited_countries for insert to anon with check (true);
create policy "anon_delete_visited" on public.visited_countries for delete to anon using (true);

-- Kalender-Tabelle
create table if not exists public.calendar_events (
  id         uuid        primary key default gen_random_uuid(),
  title      text        not null,
  date       date        not null,
  date_end   date,
  time_start time,
  time_end   time,
  person     text        not null check (person in ('person1', 'person2', 'both', 'abfall')),
  notes      text,
  created_at timestamptz not null default now()
);

-- Migration für bestehende Tabellen:
do $$ begin
  if exists (select 1 from information_schema.columns where table_name='calendar_events' and column_name='time') then
    alter table public.calendar_events rename column "time" to time_start;
  end if;
end $$;
alter table public.calendar_events add column if not exists time_end  time;
alter table public.calendar_events add column if not exists date_end  date;

-- Migration: 'both' und 'abfall' (grauer Import-Termin) als Person-Werte erlauben
do $$ begin
  alter table public.calendar_events drop constraint if exists calendar_events_person_check;
  alter table public.calendar_events add constraint calendar_events_person_check
    check (person in ('person1', 'person2', 'both', 'abfall'));
exception when others then null; end $$;

alter table public.calendar_events enable row level security;

create policy "anon_select_calendar" on public.calendar_events for select to anon using (true);
create policy "anon_insert_calendar" on public.calendar_events for insert to anon with check (true);
create policy "anon_update_calendar" on public.calendar_events for update to anon using (true) with check (true);
create policy "anon_delete_calendar" on public.calendar_events for delete to anon using (true);

-- Dokumentenablage-Tabelle
create table if not exists public.documents (
  id           uuid        primary key default gen_random_uuid(),
  name         text        not null,
  location     text        not null default 'stuttgart' check (location in ('stuttgart', 'fatschenbrunn')),
  category     text        not null check (category in ('vertraege', 'zaehlerstaende', 'sonstiges', 'fatschenbrunn')),
  mime_type    text        not null default '',
  size_bytes   integer     not null default 0,
  storage_path text        not null,
  created_at   timestamptz not null default now()
  -- vertrag_key (Vertragsunterlagen) kommt per Migration weiter unten dazu,
  -- weil die Spalte auf public.vertraege verweist
);

alter table public.documents enable row level security;
create policy "anon_select_documents" on public.documents for select to anon using (true);
create policy "anon_insert_documents" on public.documents for insert to anon with check (true);
create policy "anon_update_documents" on public.documents for update to anon using (true) with check (true);
create policy "anon_delete_documents" on public.documents for delete to anon using (true);

-- Storage-Bucket für Dokumente
insert into storage.buckets (id, name, public)
values ('documents', 'documents', false)
on conflict (id) do nothing;

create policy "anon_select_doc_objects" on storage.objects
  for select to anon using (bucket_id = 'documents');
create policy "anon_insert_doc_objects" on storage.objects
  for insert to anon with check (bucket_id = 'documents');
create policy "anon_delete_doc_objects" on storage.objects
  for delete to anon using (bucket_id = 'documents');

-- Realtime aktivieren (Sofort-Sync zwischen den Handys)
alter publication supabase_realtime add table public.expenses;
alter publication supabase_realtime add table public.settings;
alter publication supabase_realtime add table public.kassensturz;
alter publication supabase_realtime add table public.shopping_items;
alter publication supabase_realtime add table public.fixkosten;
alter publication supabase_realtime add table public.vertraege;
alter publication supabase_realtime add table public.visited_countries;
alter publication supabase_realtime add table public.calendar_events;
alter publication supabase_realtime add table public.documents;

-- Push Subscriptions
create table if not exists public.push_subscriptions (
  endpoint   text        primary key,
  p256dh     text        not null,
  auth       text        not null,
  created_at timestamptz not null default now()
);

alter table public.push_subscriptions enable row level security;
create policy "anon_all_push_subscriptions" on public.push_subscriptions
  for all to anon using (true) with check (true);

-- Dedup: track already-sent notifications to avoid double-sends
-- reminder_key: "m0"/"m30"/"m60"/"m120"/"m1440" for relative, "at" for custom absolute
create table if not exists public.sent_push_notifications (
  event_id     uuid not null,
  reminder_key text not null,
  sent_at      timestamptz not null default now(),
  primary key (event_id, reminder_key)
);

alter table public.sent_push_notifications enable row level security;
create policy "anon_all_sent_push" on public.sent_push_notifications
  for all to anon using (true) with check (true);

-- Configurable reminder columns on calendar_events
alter table public.calendar_events add column if not exists reminder_minutes int;  -- null=off, 0=at time, 30/60/120/1440=minutes before
alter table public.calendar_events add column if not exists reminder_at text;      -- "YYYY-MM-DD HH:MM" Vienna local for custom absolute time

-- Migrate old sent_push_notifications table if it has the old int key
-- (run this once to drop and recreate with text key)
do $$ begin
  if exists (
    select 1 from information_schema.columns
    where table_name='sent_push_notifications' and column_name='reminder_minutes'
  ) then
    drop table public.sent_push_notifications;
    create table public.sent_push_notifications (
      event_id     uuid not null,
      reminder_key text not null,
      sent_at      timestamptz not null default now(),
      primary key (event_id, reminder_key)
    );
    alter table public.sent_push_notifications enable row level security;
    create policy "anon_all_sent_push" on public.sent_push_notifications
      for all to anon using (true) with check (true);
  end if;
end $$;

-- ============================================================
-- Migration: Dokumenten-Kategorie "fatschenbrunn" + Umbenennen
-- (für bereits bestehende Datenbanken einmalig ausführen)
-- ============================================================

-- Neue Kategorie in der CHECK-Constraint erlauben.
-- Die alte Constraint wird dynamisch gesucht: bei inline deklarierten Checks
-- vergibt Postgres zwar den Namen "documents_category_check", das ist aber
-- nicht garantiert — ein übersehener Rest-Check würde 'fatschenbrunn' weiter
-- blockieren.
do $$
declare c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'public'
      and rel.relname = 'documents'
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) like '%vertraege%'
  loop
    execute format('alter table public.documents drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.documents add constraint documents_category_check
  check (category in ('vertraege', 'fatschenbrunn', 'sonstiges'));

-- UPDATE-Policy, damit Dokumente nachträglich umbenannt werden können
do $$ begin
  if not exists (
    select 1 from pg_policies
    where schemaname='public' and tablename='documents' and policyname='anon_update_documents'
  ) then
    create policy "anon_update_documents" on public.documents
      for update to anon using (true) with check (true);
  end if;
end $$;

-- ============================================================
-- Migration: Belege in den Supabase-Storage
-- (für bereits bestehende Datenbanken einmalig ausführen —
--  VOR dem Deploy der App-Version, die receipt_path liest)
-- ============================================================

alter table public.expenses add column if not exists receipt_path text;

-- Privater Bucket, wie bei den Dokumenten
insert into storage.buckets (id, name, public)
values ('receipts', 'receipts', false)
on conflict (id) do nothing;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname='storage' and tablename='objects'
                 and policyname='anon_select_receipt_objects') then
    create policy "anon_select_receipt_objects" on storage.objects
      for select to anon using (bucket_id = 'receipts');
  end if;
  if not exists (select 1 from pg_policies where schemaname='storage' and tablename='objects'
                 and policyname='anon_insert_receipt_objects') then
    create policy "anon_insert_receipt_objects" on storage.objects
      for insert to anon with check (bucket_id = 'receipts');
  end if;
  if not exists (select 1 from pg_policies where schemaname='storage' and tablename='objects'
                 and policyname='anon_delete_receipt_objects') then
    create policy "anon_delete_receipt_objects" on storage.objects
      for delete to anon using (bucket_id = 'receipts');
  end if;
end $$;

-- Die App verschiebt vorhandene Belege danach selbst im Hintergrund.
-- Fortschritt prüfen (0 = fertig):
--   select count(*) from public.expenses where receipt_image is not null;

-- ============================================================
-- Migration: Altspalte receipt_image entfernen
-- (erst NACH dem Deploy der App-Version ausführen, die die Spalte
--  nicht mehr liest — und nur, wenn alle Belege migriert sind)
-- ============================================================

do $$ begin
  if exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='expenses' and column_name='receipt_image') then
    if exists (select 1 from public.expenses where receipt_image is not null) then
      raise exception 'receipt_image enthält noch Belege – erst migrieren';
    end if;
    alter table public.expenses drop column receipt_image;
  end if;
end $$;

-- ============================================================
-- Migration: Verträge mit unbegrenztem Vertragsende
-- (VOR dem Deploy der App-Version ausführen, die die Spalte schreibt)
-- ============================================================

alter table public.vertraege add column if not exists unbegrenzt boolean not null default false;

-- ============================================================
-- Migration: Dokumente nach Ort (Stuttgart / Fatschenbrunn) mit den
-- Unterkategorien Verträge, Zählerstände, Sonstige Dateien
-- (VOR dem Deploy der App-Version ausführen, die location liest)
-- ============================================================

alter table public.documents add column if not exists location text not null default 'stuttgart';

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'documents_location_check') then
    alter table public.documents add constraint documents_location_check
      check (location in ('stuttgart', 'fatschenbrunn'));
  end if;
end $$;

-- Kategorie-Check neu: 'zaehlerstaende' dazu. 'fatschenbrunn' bleibt vorerst
-- erlaubt, weil ältere App-Stände es noch schreiben können; die App liest es
-- als Ort Fatschenbrunn / Sonstige Dateien.
do $$
declare c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'public' and rel.relname = 'documents'
      and con.contype = 'c' and pg_get_constraintdef(con.oid) like '%vertraege%'
  loop
    execute format('alter table public.documents drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.documents add constraint documents_category_check
  check (category in ('vertraege', 'zaehlerstaende', 'sonstiges', 'fatschenbrunn'));

-- Bestand umziehen: alte Kategorie "fatschenbrunn" wird zum Ort; Zählerstände
-- (am Dateinamen erkannt; NFC, weil iOS Umlaute zerlegt speichern kann)
-- in die neue Unterkategorie
update public.documents
   set location = 'fatschenbrunn',
       category = case when normalize(name, NFC) ilike '%zählerstand%' then 'zaehlerstaende' else 'sonstiges' end
 where category = 'fatschenbrunn';

update public.documents
   set category = 'zaehlerstaende'
 where category = 'sonstiges' and normalize(name, NFC) ilike '%zählerstand%';

-- ============================================================
-- Migration: Weitere Verträge (nur zur Dokumentation, nicht in der
-- Kostenverteilung — die liegt in der Tabelle fixkosten)
-- (VOR dem Deploy der App-Version ausführen, die die Spalten schreibt)
-- ============================================================

alter table public.vertraege add column if not exists bezeichnung text not null default '';
alter table public.vertraege add column if not exists notizen     text not null default '';
alter table public.vertraege add column if not exists created_at  timestamptz not null default now();

-- Löschen nur für eigene Verträge; Strom und Internet bleiben immer bestehen
do $$ begin
  if not exists (
    select 1 from pg_policies
    where schemaname='public' and tablename='vertraege' and policyname='anon_delete_vertraege'
  ) then
    create policy "anon_delete_vertraege" on public.vertraege
      for delete to anon using (key not in ('strom', 'internet'));
  end if;
end $$;

-- ============================================================
-- Migration: Vertragsunterlagen (PDF/Foto direkt am Vertrag)
-- Dateien liegen wie alle Dokumente im Bucket "documents"; vertrag_key
-- verknüpft sie mit einem Vertrag. Solche Zeilen zeigt die Dokumentenablage
-- nicht an. Wird ein Vertrag gelöscht, löscht die Datenbank die Zeilen mit;
-- die Dateien im Bucket entfernt die App.
-- ============================================================
alter table public.documents
  add column if not exists vertrag_key text references public.vertraege(key) on delete cascade;
create index if not exists documents_vertrag_key_idx on public.documents (vertrag_key);

-- ============================================================
-- Migration: Vertragsart Telefonvertrag
-- Telefonverträge haben zusätzlich Laufzeit, Kündigungsfrist und
-- "Vertragsverlängerung möglich ab". vertragsende ist bei ihnen das Ende
-- der Mindestlaufzeit; den letzten Kündigungstermin berechnet die App
-- (Ende der Mindestlaufzeit minus Kündigungsfrist).
-- ============================================================
alter table public.vertraege add column if not exists vertragsart             text not null default 'allgemein';
alter table public.vertraege add column if not exists laufzeit_monate         integer;
alter table public.vertraege add column if not exists kuendigungsfrist_monate integer;
alter table public.vertraege add column if not exists verlaengerung_ab        date;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'vertraege_vertragsart_check') then
    alter table public.vertraege add constraint vertraege_vertragsart_check
      check (vertragsart in ('allgemein', 'telefon'));
  end if;
end $$;

-- ============================================================
-- Migration: Monatspreis für Verträge
-- Laufzeit, Kündigungsfrist und "Verlängerung möglich ab" gelten jetzt für
-- alle Verträge; die Spalte vertragsart wird von der App nicht mehr genutzt.
-- ============================================================
alter table public.vertraege add column if not exists preis_monat numeric(10,2);

-- ============================================================
-- Migration: Farbe der Vertragskarten
-- Hex-Farbe der Kopfzeile; leer = automatische Abstufung (Petrol).
-- ============================================================
alter table public.vertraege add column if not exists farbe text;
