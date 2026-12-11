-- ============================================================
-- Catriver Cost – Datenbankschema für den eigenen Server
--
-- Der Server führt diese Datei bei jedem Start aus (server/datenbank.mjs).
-- Alles hier ist wiederholbar: "if not exists", "on conflict do nothing".
-- Neue Spalten kommen als idempotenter Block ans Ende, wie in
-- supabase-schema.sql. Solange beide Betriebsarten laufen, gehört jede
-- Schemaänderung in beide Dateien.
--
-- Unterschiede zu supabase-schema.sql:
-- - keine Zeilenregeln (RLS) und kein anon-Schlüssel: Zugriff gibt es nur
--   über die API nach der Anmeldung; welche Tabelle was darf, steht in
--   server/tabellen.mjs
-- - keine Storage-Buckets: Belege und Dokumente liegen als Dateien im Volume
-- - neu: konten (Anmeldung je Person); push_subscriptions gehören einem Konto
-- ============================================================

create table if not exists public.expenses (
  id            uuid          primary key default gen_random_uuid(),
  description   text          not null,
  amount        numeric(10,2) not null,
  category_id   text          not null,
  paid_by       text          not null,
  split_ratio   numeric(5,4)  not null,
  date          date          not null,
  receipt_path  text,          -- Pfad der Belegdatei: <expenseId>/<uuid>.<ext>
  notes         text,
  created_at    timestamptz   not null default now()
);

create table if not exists public.settings (
  id            smallint primary key default 1,
  person1_name  text not null default 'René',
  person2_name  text not null default 'Lisa',
  check (id = 1)
);
insert into public.settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.kassensturz (
  id         uuid        primary key default gen_random_uuid(),
  created_at timestamptz not null default now()
);

create table if not exists public.shopping_items (
  id         uuid        primary key default gen_random_uuid(),
  text       text        not null,
  checked    boolean     not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.fixkosten (
  key            text          primary key,
  person1_amount numeric(10,2) not null default 0,
  person2_amount numeric(10,2) not null default 0
);
insert into public.fixkosten (key) values ('miete'), ('gez'), ('strom'), ('internet')
on conflict (key) do nothing;

create table if not exists public.vertraege (
  key            text    primary key,   -- 'strom' | 'internet' | UUID eigener Verträge
  anbieter       text    not null default '',
  vertragsbeginn date,
  vertragsende   date,
  gekuendigt     boolean not null default false,
  neuer_anbieter text    not null default '',
  laeuft_ab      date,
  unbegrenzt     boolean not null default false,
  bezeichnung    text    not null default '',
  notizen        text    not null default '',
  created_at     timestamptz not null default now(),
  vertragsart    text    not null default 'allgemein' check (vertragsart in ('allgemein', 'telefon')),  -- nicht mehr genutzt
  laufzeit_monate         integer,
  kuendigungsfrist_monate integer,
  verlaengerung_ab        date,
  preis_monat             numeric(10,2),
  farbe                   text
);
insert into public.vertraege (key) values ('strom'), ('internet')
on conflict (key) do nothing;

create table if not exists public.visited_countries (
  country_code text primary key
);

create table if not exists public.calendar_events (
  id               uuid        primary key default gen_random_uuid(),
  title            text        not null,
  date             date        not null,
  date_end         date,
  time_start       time,
  time_end         time,
  person           text        not null check (person in ('person1', 'person2', 'both', 'abfall')),
  notes            text,
  created_at       timestamptz not null default now(),
  reminder_minutes int,         -- null = aus, 0 = zum Termin, sonst Minuten vorher
  reminder_at      text         -- "YYYY-MM-DD HH:MM" Ortszeit für eine feste Erinnerung
);

create table if not exists public.documents (
  id           uuid        primary key default gen_random_uuid(),
  name         text        not null,
  location     text        not null default 'stuttgart' check (location in ('stuttgart', 'fatschenbrunn')),
  category     text        not null check (category in ('vertraege', 'zaehlerstaende', 'sonstiges', 'fatschenbrunn')),
  mime_type    text        not null default '',
  size_bytes   integer     not null default 0,
  storage_path text        not null,
  created_at   timestamptz not null default now(),
  vertrag_key  text references public.vertraege(key) on delete cascade
);
create index if not exists documents_vertrag_key_idx on public.documents (vertrag_key);

-- Anmeldung: ein Konto je Person. Angelegt und gesperrt wird mit
-- server/konto.mjs, das Passwort ändert jede Person selbst in der App.
create table if not exists public.konten (
  id              uuid        primary key default gen_random_uuid(),
  name            text        not null unique,          -- Anmeldename, klein geschrieben
  person          text        not null check (person in ('person1', 'person2')),
  passwort_hash   text        not null,                 -- scrypt:<Salz>:<Hash>
  gesperrt        boolean     not null default false,
  servermeldungen boolean     not null default false,   -- bekommt Meldungen des Servers als Push
  sitzung_nr      integer     not null default 0,       -- steigt beim Sperren und Entsperren: alte Cookies gelten nicht mehr
  created_at      timestamptz not null default now()
);

create table if not exists public.push_subscriptions (
  endpoint   text        primary key,
  p256dh     text        not null,
  auth       text        not null,
  konto_id   uuid        references public.konten(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- Schon verschickte Erinnerungen (kein doppeltes Senden).
-- reminder_key: "m0"/"m30"/"m60"/"m120"/"m1440" oder "at" für die feste Zeit
create table if not exists public.sent_push_notifications (
  event_id     uuid not null,
  reminder_key text not null,
  sent_at      timestamptz not null default now(),
  primary key (event_id, reminder_key)
);
