-- Store know-how and competitor price reports. Merge into db/leppy_schema.sql.
-- Every statement is safe to run again.

-- ---------------------------------------------------------------------------
-- Store know-how: durable tips about how one store works, kept against the
-- store and department so the next person in the role is told them.
-- ---------------------------------------------------------------------------

create table if not exists store_notes (
  id          bigint generated always as identity primary key,
  org_id      bigint not null references orgs,
  str_nbr     int not null,
  dept_cd     text check (dept_cd in ('PRD', 'DLI')),  -- null means store-wide
  topic       text not null,                   -- one word: cooler, receiving, vendor, ...
  note        text not null check (char_length(note) between 15 and 240),
  -- The note lower-cased with punctuation removed. Two notes with the same
  -- key at one store are the same note.
  note_key    text generated always as (btrim(regexp_replace(lower(note), '[^a-z0-9]+', ' ', 'g'))) stored,
  -- The author. Null for starter notes, and once the author's row is removed:
  -- the note outlives the person.
  added_by    bigint references users on delete set null,
  added_role  text not null,                   -- the author's job at the time: 'produce manager'
  added_at    timestamptz not null default now(),
  retired_at  timestamptz,
  retired_by  bigint references users on delete set null
);
-- One active copy of a note per store.
create unique index if not exists store_notes_active_key on store_notes (org_id, str_nbr, note_key) where retired_at is null;
create index if not exists store_notes_store on store_notes (org_id, str_nbr, added_at desc) where retired_at is null;
create index if not exists store_notes_author on store_notes (added_by, added_at);

-- ---------------------------------------------------------------------------
-- Competitor price reports: a store saw a competitor's price; the regional
-- manager decides whether to match it. The figures are kept as they were when
-- the report was made, because the legacy price can change later.
-- ---------------------------------------------------------------------------

create table if not exists price_reports (
  id              bigint generated always as identity primary key,
  org_id          bigint not null references orgs,
  rgn_cd          text not null,
  str_nbr         int not null,
  dept_cd         text not null,
  itm_nbr         int not null,
  itm_desc        text not null,               -- as in legacy.itm_mstr
  uom_cd          text not null,               -- selling unit: EA, LB
  competitor      text not null,               -- as the person wrote it
  competitor_key  text not null,               -- lower-cased, punctuation removed
  their_price     numeric(7,2) not null check (their_price > 0),
  previous_price  numeric(7,2),                -- their price before the last correction
  our_price       numeric(7,2) not null,       -- rtl_prc_amt at the time
  unit_cost       numeric(9,4) not null,       -- cs_cst_amt / cs_pk_qty at the time
  weekly_units    numeric(11,2) not null,      -- region average per week over the last 28 days
  photo_ref       text,                        -- attachment id of a shelf-tag photo, reference only
  reported_by     bigint not null references users on delete cascade,
  reported_role   text not null,               -- the reporter's job at the time
  reported_at     timestamptz not null default now(),
  updated_by      bigint references users on delete set null, -- who last corrected the price
  updated_at      timestamptz,
  status          text not null default 'open' check (status in ('open', 'matched', 'held')),
  decided_by      bigint references users on delete set null,
  decided_at      timestamptz,
  decision_note   text
);
-- One open report per store, item and competitor: a new price corrects it.
create unique index if not exists price_reports_open on price_reports (org_id, str_nbr, itm_nbr, competitor_key) where status = 'open';
create index if not exists price_reports_region on price_reports (org_id, rgn_cd, status, reported_at);
create index if not exists price_reports_store on price_reports (org_id, str_nbr, reported_at desc);

-- ---------------------------------------------------------------------------
-- Starter know-how, one note per store, so no store starts empty. added_by is
-- null and the role reads "manager", so each is told as "a previous manager".
-- Running it again adds nothing.
-- ---------------------------------------------------------------------------

insert into store_notes (org_id, str_nbr, dept_cd, topic, note, added_role)
select o.id, v.str_nbr, v.dept_cd, v.topic, v.note, 'manager'
from orgs o,
  (values
    (12, 'PRD', 'cooler',    'Keep romaine off the top shelf of cooler 2, it freezes up there overnight.'),
    (14, 'PRD', 'receiving', 'The Earthy Boys driver only uses the alley dock before 10, after that he has to unload at the front.'),
    (16, 'DLI', 'customers', 'The seniors'' home across the street orders sandwich platters most Thursdays, so check the order book first thing.'),
    (19, 'PRD', 'equipment', 'The misting line on the wet rack clogs about every two weeks; flush it or the lettuce end dries out.'),
    (18, 'DLI', 'equipment', 'Slicer 2 runs thick: set it one notch thinner than the chart says or the sandwich meat comes up short.'),
    (27, 'PRD', 'customers', 'Avocados sell twice as fast on weekends here because of the taco places on the Drive, so order up for Friday.'),
    (31, 'PRD', 'receiving', 'The back dock floods when it rains hard, so stack produce pallets on the raised side by the compactor.'),
    (34, 'DLI', 'cooler',    'The grab-and-go case runs warm on the left end, so put sushi on the right and wraps on the left.'),
    (41, 'PRD', 'vendor',    'Fraser Valley Growers often ships bananas a day early before a long weekend, so leave room in the banana room.'),
    (43, 'DLI', 'customers', 'The lunch rush here starts at 11:15 when the office tower breaks, so sandwiches need to be out by 11.'),
    (46, 'PRD', 'receiving', 'Mall security locks the freight elevator until 7, so nothing can be received before then whatever the truck says.'),
    (48, 'DLI', 'equipment', 'The rice cooker on the left trips its breaker if the warmer is on the same outlet; use the outlet by the sink.')
  ) as v (str_nbr, dept_cd, topic, note)
where o.name = 'FreshyMart'
on conflict (org_id, str_nbr, note_key) where retired_at is null do nothing;
