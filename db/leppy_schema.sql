-- leppy's own database (PostgreSQL), separate from any customer system.
--
-- Columns such as str_nbr, dept_cd, vnd_id, itm_nbr and po_nbr hold keys from
-- the customer's legacy database. They are plain values with no foreign key,
-- because that data lives in another database.

-- One row per customer company.
create table orgs (
  id          bigint generated always as identity primary key,
  name        text not null,
  ap_email    text,                            -- where approved claims go
  created_at  timestamptz not null default now()
);

-- The deck of roles handed out to people who join with the passphrase.
-- seq is the order they are dealt in.
create table slots (
  id       bigint generated always as identity primary key,
  org_id   bigint not null references orgs,
  seq      int not null,
  role     text not null check (role in ('dept_manager', 'store_manager', 'regional_manager')),
  rgn_cd   text not null,
  str_nbr  int,                                -- null for a regional manager
  dept_cd  text,                               -- null for a store manager only
  unique (org_id, seq)
);

create table users (
  id         bigint generated always as identity primary key,
  org_id     bigint not null references orgs,
  phone      text not null unique,             -- the iMessage identity
  name       text,                             -- null until they say
  role       text not null check (role in ('dept_manager', 'store_manager', 'regional_manager')),
  rgn_cd     text not null,
  str_nbr    int,                              -- null for a regional manager
  dept_cd    text,                             -- null for a store manager only: a regional manager has one department
  slot_id    bigint references slots,
  is_gm      boolean not null default false,   -- may run game-master commands
  is_bot     boolean not null default false,   -- seeded, never messaged
  timezone   text not null default 'America/Vancouver',
  joined_at  timestamptz not null default now(),
  last_seen_at timestamptz,                   -- last time they texted Leppy
  turns      int not null default 0           -- turns taken, for the demo's per-person limit
);

-- Anything sent down the chain: a task, a goal for a period, or a policy change.
-- Null audience columns mean "all" at that level. created_by is null when it
-- came from head office.
create table directives (
  id                bigint generated always as identity primary key,
  org_id            bigint not null references orgs,
  kind              text not null check (kind in ('task', 'goal', 'policy')),
  body              text not null,
  created_by        bigint references users,
  audience_rgn_cd   text,
  audience_str_nbr  int,
  audience_dept_cd  text,
  starts_on         date not null default current_date,
  due_on            date,
  urgent            boolean not null default false, -- sent at once, e.g. a recall
  cancelled_at      timestamptz,
  created_at        timestamptz not null default now()
);

-- A row exists once someone has responded. People join and swap roles during
-- the demo, so "who hasn't done it" is everyone in the audience right now
-- without a 'done' row.
create table directive_acks (
  directive_id  bigint not null references directives on delete cascade,
  user_id       bigint not null references users,
  status        text not null check (status in ('seen', 'done')),
  note          text,
  updated_at    timestamptz not null default now(),
  primary key (directive_id, user_id)
);

create table invoices (
  id            bigint generated always as identity primary key,
  org_id        bigint not null references orgs,
  str_nbr       int not null,
  vnd_id        int,
  po_nbr        int,
  invoice_nbr   text not null,
  invoice_date  date,
  total_amt     numeric(11,2),
  image_ref     text,                          -- where the photo is stored
  submitted_by  bigint not null references users,
  created_at    timestamptz not null default now(),
  -- The same invoice photographed twice is one invoice.
  unique (org_id, str_nbr, vnd_id, invoice_nbr)
);

create table invoice_lines (
  invoice_id    bigint not null references invoices on delete cascade,
  ln_nbr        int not null,
  itm_nbr       int,                           -- null if unmatched
  raw_desc      text not null,                 -- as printed on the invoice
  billed_qty    numeric(7) not null,
  received_qty  numeric(7),                    -- null until the manager says
  cs_cst_amt    numeric(9,2),
  primary key (invoice_id, ln_nbr)
);

-- A claim is one credit request on one invoice, as on the paper claim form.
-- It goes to its department's regional manager first; approval emails the filled form to AP.
create table claims (
  id             bigint generated always as identity primary key,
  org_id         bigint not null references orgs,
  rgn_cd         text not null,
  str_nbr        int not null,
  dept_cd        text not null,
  vnd_id         int not null,
  invoice_nbr    text,                         -- as written on the form
  invoice_id     bigint references invoices,
  po_nbr         int,
  photo_refs     jsonb not null default '[]',
  form_ref       text,                         -- the filled claim form
  status         text not null default 'pending_rm'
                   check (status in ('pending_rm', 'sent', 'denied', 'credited')),
  submitted_by   bigint not null references users,
  submitted_at   timestamptz not null default now(),
  decided_by     bigint references users,
  decided_at     timestamptz,
  denial_reason  text,
  sent_to_ap_at  timestamptz,
  credited_at    timestamptz
);

-- Up to 10 lines fit on the form. Reason codes are the form's own:
--   PQ poor quality, DA damage, SS short shipped.
create table claim_lines (
  claim_id   bigint not null references claims on delete cascade,
  ln_nbr     int not null check (ln_nbr between 1 and 10),
  reason_cd  text not null check (reason_cd in ('PQ', 'DA', 'SS')),
  itm_nbr    int not null,
  itm_desc   text not null,
  qty        numeric(7) not null,              -- cases
  price      numeric(9,2) not null,            -- per case
  note       text,
  primary key (claim_id, ln_nbr)
);

-- One row per par sheet: a store's department for one week. The same sheet is
-- photographed again as the week fills in, so later photos update this row.
create table par_sheets (
  id            bigint generated always as identity primary key,
  org_id        bigint not null references orgs,
  str_nbr       int not null,
  dept_cd       text not null,
  week_of       date not null,                 -- the Monday
  submissions   int not null default 1,        -- how many photos have been read
  last_image    text,
  submitted_by  bigint references users,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (org_id, str_nbr, dept_cd, week_of)
);

-- End-of-day production sheets, read from a photo: how many of each item the
-- team was meant to make (par) and how many they made.
create table production_logs (
  id            bigint generated always as identity primary key,
  org_id        bigint not null references orgs,
  str_nbr       int not null,
  dept_cd       text not null,
  prod_date     date not null,
  itm_nbr       int not null,
  par_qty       int not null,
  made_qty      int not null,
  image_ref     text,
  sheet_id      bigint references par_sheets,
  submitted_by  bigint references users,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  -- One figure per store, day and item, however many times a sheet is sent.
  unique (org_id, str_nbr, prod_date, itm_nbr)
);

-- What a photo of paperwork said. A save names its reading by token, and the
-- same image is never read twice.
create table paperwork_reads (
  token       text primary key,
  org_id      bigint not null references orgs,
  kind        text not null check (kind in ('par_sheet', 'invoice')),
  image_sha   text not null,
  image_ref   text,
  reading     jsonb not null,
  read_by     bigint not null references users on delete cascade,
  created_at  timestamptz not null default now(),
  saved_at    timestamptz,
  saved_by    bigint references users on delete set null
);
create index paperwork_reads_image on paperwork_reads (org_id, kind, image_sha, created_at);

-- Queries leppy has worked out against the legacy schema and can reuse.
create table saved_queries (
  org_id       bigint not null references orgs,
  name         text not null,                  -- e.g. 'dept_sales_vs_last_year'
  description  text not null,
  sql          text not null,
  params       jsonb not null default '[]',    -- ordered parameter names
  created_by   bigint references users,
  created_at   timestamptz not null default now(),
  last_run_at  timestamptz,
  run_count    int not null default 0,
  primary key (org_id, name)
);

create table reminders (
  id          bigint generated always as identity primary key,
  user_id     bigint not null references users,
  due_at      timestamptz not null,
  body        text not null,
  source      text,                            -- e.g. 'po:900412', 'claim:7'
  sent_at     timestamptz,
  created_at  timestamptz not null default now()
);

-- Everything Leppy needs to tell someone without being asked. A row is the
-- truth; the text message is a best effort, because Keiki refuses more than
-- three sends to a person between their replies. Unseen rows are read out on
-- the person's next turn.
create table notifications (
  id          bigint generated always as identity primary key,
  user_id     bigint not null references users,
  kind        text not null,                   -- 'claim_pending', 'claim_decided', 'directive', ...
  ref         text,                            -- e.g. 'claim:7', 'directive:3'
  body        text not null,                   -- the message, ready to send
  urgent      boolean not null default false,
  created_at  timestamptz not null default now(),
  sent_at     timestamptz,                     -- when a text was actually sent
  seen_at     timestamptz                      -- when the person next heard about it
);
create index notifications_unseen on notifications (user_id) where seen_at is null;

create index users_slot       on users (slot_id) where not is_bot;
-- One open claim per invoice: a second report adds lines to it.
create unique index claims_open_invoice on claims (org_id, str_nbr, vnd_id, invoice_nbr) where status = 'pending_rm' and invoice_nbr is not null;
create index claims_status    on claims (org_id, rgn_cd, status);
create index claims_vendor    on claims (org_id, vnd_id, submitted_at);
create index claim_lines_item on claim_lines (itm_nbr, reason_cd);
create index production_item  on production_logs (org_id, str_nbr, itm_nbr, prod_date);
create index reminders_due    on reminders (due_at) where sent_at is null;

-- ---------------------------------------------------------------------------
-- Claims, directives and game master: additions.
-- ---------------------------------------------------------------------------

-- Switches the game master sets during the demo. 'texts_paused' = true stops
-- proactive texts; notifications are still recorded and read out on the
-- person's next turn. updated_by is a users.id, kept as a plain value.
create table if not exists settings (
  org_id      bigint not null references orgs,
  key         text not null,
  value       jsonb not null,
  updated_by  bigint,
  updated_at  timestamptz not null default now(),
  primary key (org_id, key)
);

-- A directive for a department normally reaches that department's managers
-- only. When this is true it also reaches the store managers (a recall).
alter table directives add column if not exists audience_store_managers boolean not null default false;

-- Standing rules a manager set in plain words ("if italian subs sell out 3
-- days in a row, tell me"). kind names one of the fixed checks in
-- agent/lib/watches.ts and params holds its numbers; no SQL is stored here.
-- The store a watch reads is decided from the owner's role each time it is
-- checked, so params only names a store when a regional manager pinned one.
create table if not exists watches (
  id                 bigint generated always as identity primary key,
  org_id             bigint not null references orgs,
  owner_id           bigint not null references users on delete cascade,
  kind               text not null check (kind in ('sold_out_streak', 'thrown_out_over', 'thrown_out_up', 'dept_sales_below_last_year')),
  params             jsonb not null,
  label              text not null,
  created_at         timestamptz not null default now(),
  last_checked_at    timestamptz,
  -- Last time the owner was told this watch was triggering.
  last_triggered_at  timestamptz,
  active             boolean not null default true
);

-- One active watch per person for the same check and numbers.
create unique index if not exists watches_one_per_check on watches (owner_id, kind, params) where active;
create index if not exists watches_owner on watches (owner_id) where active;

-- ---------------------------------------------------------------------------
-- Store-to-store transfers.
-- ---------------------------------------------------------------------------

-- One row per request from a store that is short of an item to a store in the
-- same region that has spare. The legacy on-hand count is never changed: cases
-- in 'agreed' rows are what a giving store has promised and not yet handed over.
--   asked      waiting for the giving store's yes or no
--   agreed     the giving store said yes; waiting to be picked up
--   declined   the giving store said no (note holds the reason)
--   cancelled  the requesting store withdrew it before an answer
--   done       the requesting store picked the cases up
create table if not exists transfers (
  id                  bigint generated always as identity primary key,
  org_id              bigint not null references orgs,
  rgn_cd              text not null,
  requesting_str_nbr  int not null,
  giving_str_nbr      int not null,
  dept_cd             text not null,              -- the item's department
  itm_nbr             int not null,
  itm_desc            text not null,
  cases               int not null check (cases >= 1),   -- agreed figure once answered
  cases_asked         int not null check (cases_asked >= 1),
  status              text not null default 'asked'
                        check (status in ('asked', 'agreed', 'declined', 'cancelled', 'done')),
  reason              text,                       -- why the store is short
  note                text,                       -- what the answering manager added
  asked_by            bigint not null references users on delete cascade,
  asked_at            timestamptz not null default now(),
  answered_by         bigint references users on delete set null,
  answered_at         timestamptz,
  closed_by           bigint references users on delete set null,  -- who cancelled it or marked it picked up
  closed_at           timestamptz,
  check (requesting_str_nbr <> giving_str_nbr)
);

-- One unanswered request per pair of stores and item: asking again returns it.
create unique index if not exists transfers_one_open on transfers (org_id, requesting_str_nbr, giving_str_nbr, itm_nbr) where status = 'asked';
create index if not exists transfers_requesting on transfers (org_id, requesting_str_nbr, status);
create index if not exists transfers_giving     on transfers (org_id, giving_str_nbr, status);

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
-- manager for the item's department decides whether to match it. The figures are kept as they were when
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

-- The par a store has set for a deli item: how many to make each day. A row
-- per change, so the latest row is the current par and the history shows who
-- changed it. A store with no row for an item is still on the par printed on
-- its sheets. The department manager owns the par; the deli regional manager
-- steps in when a store leaves an expensive one alone.
create table if not exists store_pars (
  id          bigint generated always as identity primary key,
  org_id      bigint not null references orgs,
  str_nbr     int not null,
  itm_nbr     int not null,
  par_qty     int not null check (par_qty between 0 and 500),
  was_qty     int,                              -- the par it replaced
  set_by      bigint references users on delete set null,
  set_as      text not null,                    -- the setter's job at the time, in words
  stepped_in  boolean not null default false,   -- set by the regional manager over the store
  reason      text,
  set_at      timestamptz not null default now()
);
create index if not exists store_pars_latest on store_pars (org_id, str_nbr, itm_nbr, set_at desc);

-- A regional manager's request that a store change a par. It goes to the
-- store's deli manager and, if they do not act, to the store manager.
create table if not exists par_requests (
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs,
  rgn_cd       text not null,
  str_nbr      int not null,
  itm_nbr      int not null,
  itm_name     text not null,
  from_par     int not null,
  to_par       int not null,
  reason       text,
  status       text not null default 'asked' check (status in ('asked', 'escalated', 'done', 'declined')),
  asked_by     bigint not null references users on delete cascade,
  answered_by  bigint references users on delete set null,
  answer_note  text,
  created_at   timestamptz not null default now(),
  escalated_at timestamptz,
  answered_at  timestamptz
);
-- One open request per store and item.
create unique index if not exists par_requests_open on par_requests (org_id, str_nbr, itm_nbr) where status in ('asked', 'escalated');

-- One department at a store asking the other for product: the deli needing
-- cases of romaine from produce for a catering order, say. The other
-- department's manager answers yes or no.
create table if not exists dept_requests (
  id            bigint generated always as identity primary key,
  org_id        bigint not null references orgs,
  str_nbr       int not null,
  itm_nbr       int not null,
  itm_name      text not null,
  cases         int not null check (cases between 1 and 200),
  needed_for    text,
  from_dept     text not null,                  -- the department asking
  to_dept       text not null,                  -- the department that holds the item
  status        text not null default 'asked' check (status in ('asked', 'agreed', 'declined')),
  agreed_cases  int,
  asked_by      bigint not null references users on delete cascade,
  answered_by   bigint references users on delete set null,
  answer_note   text,
  created_at    timestamptz not null default now(),
  answered_at   timestamptz
);
-- One open request per store, item and asking department.
create unique index if not exists dept_requests_open on dept_requests (org_id, str_nbr, itm_nbr, from_dept) where status = 'asked';

-- ---------------------------------------------------------------------------
-- claim_slot: deal a role to a phone number.
--
-- Call it after the passphrase has been checked in code. A new phone gets the
-- emptiest slot, earliest in the deck. A phone that already has a role is
-- swapped to a different kind of role: a kind is a role and a department, so
-- the produce and the deli regional manager are different kinds, as the two
-- department managers are. p_role and p_dept_cd ask for a specific one ("make
-- me a regional manager" is either department's, "the deli regional manager"
-- gives both).
--
-- The lock makes simultaneous joins take turns, so two people texting in the
-- same second do not get the same empty slot.
-- ---------------------------------------------------------------------------

create function claim_slot(
  p_org_id   bigint,
  p_phone    text,
  p_role     text default null,
  p_dept_cd  text default null
) returns users
language plpgsql as $$
declare
  u users;
  s slots;
begin
  perform pg_advisory_xact_lock(hashtext('leppy.claim_slot'));

  select * into u from users where phone = p_phone;

  select sl.* into s
  from slots sl
  left join users x on x.slot_id = sl.id and not x.is_bot and x.phone <> p_phone
  where sl.org_id = p_org_id
    and (p_role is null or sl.role = p_role)
    and (p_dept_cd is null or sl.dept_cd = p_dept_cd)
    and (
      u.id is null or p_role is not null
      or (sl.role, coalesce(sl.dept_cd, '')) <> (u.role, coalesce(u.dept_cd, ''))
    )
  group by sl.id
  order by count(x.id), sl.seq
  limit 1;

  if s.id is null then
    raise exception 'no slot matches role % dept %', p_role, p_dept_cd;
  end if;

  if u.id is null then
    insert into users (org_id, phone, role, rgn_cd, str_nbr, dept_cd, slot_id)
    values (p_org_id, p_phone, s.role, s.rgn_cd, s.str_nbr, s.dept_cd, s.id)
    returning * into u;
  else
    update users
    set role = s.role, rgn_cd = s.rgn_cd, str_nbr = s.str_nbr, dept_cd = s.dept_cd, slot_id = s.id
    where id = u.id
    returning * into u;
  end if;

  return u;
end;
$$;

-- reminders
-- Reminders: additions to the existing `reminders` table.
--
-- A reminder is a timer ("in 10 minutes") or is tied to a delivery or a
-- catering pickup in the customer's data. `body` (already there) is the
-- finished text the clock sends, `source` (already there) names the event
-- ('po:900412', 'catering:77012') and is null for a timer, and `sent_at`
-- (already there) is set when the clock claims the row.

alter table reminders add column if not exists cancelled_at   timestamptz;
-- 'timer', 'delivery_today', 'delivery_tomorrow' or 'catering_pickup'.
alter table reminders add column if not exists kind           text not null default 'timer';
-- What the person asked to be reminded of, and the same words lower-cased
-- with punctuation removed, which is how a repeat is recognised.
alter table reminders add column if not exists what           text;
alter table reminders add column if not exists what_key       text;
-- Event reminders: how long before the event, in story minutes, the event in
-- words ("the 10:00 Earthy Boys Produce delivery") and its date in the story.
alter table reminders add column if not exists minutes_before integer;
alter table reminders add column if not exists event_label    text;
alter table reminders add column if not exists event_date     date;

-- What one person has waiting.
create index if not exists reminders_pending on reminders (user_id) where sent_at is null and cancelled_at is null;
-- One waiting reminder per person for the same event and lead time.
create unique index if not exists reminders_one_per_event on reminders (user_id, source, minutes_before) where sent_at is null and cancelled_at is null and source is not null;

-- policies
-- The handbook itself lives in policies/*.md and is bundled into the agent.
-- These tables hold what happens around it.

-- Every handbook lookup, so head office can see what the floor is asking and
-- where the handbook is silent or unclear. A row says which seat asked (role,
-- department, store, region) and never who: no phone, name or user id.
create table if not exists policy_questions (
  id           bigint generated always as identity primary key,
  org_id       bigint not null references orgs,
  role         text not null,
  dept_cd      text,
  str_nbr      integer,
  rgn_cd       text,
  keywords     text not null,                  -- the question's key words, as the model extracted them
  policy_slug  text,                           -- the best section found, or null when nothing matched
  section      text,                           -- e.g. '2.5'
  covered      boolean not null,               -- false when nothing matched, or the section found did not answer it
  asked_at     timestamptz not null default now()
);
create index if not exists policy_questions_recent on policy_questions (org_id, asked_at);

-- A change to a policy, announced by a regional manager to their own
-- department's stores (rgn_cd set) or by head office to every region (rgn_cd
-- null). Who it applies to is worked out when asked, never stored.
create table if not exists policy_changes (
  id              bigint generated always as identity primary key,
  org_id          bigint not null references orgs,
  created_by      bigint references users on delete set null,
  from_head_office boolean not null default false,
  rgn_cd          text,
  dept_cds        text[] not null,             -- departments whose managers it applies to; store managers always get it
  policy_slug     text not null,
  section         text,                        -- e.g. '2.5', or null for the policy as a whole
  body            text not null,               -- the change, as the people it applies to read it
  check_question  text,                        -- one question asked a few minutes after a person acknowledges
  check_answer    text,                        -- the correct answer in a few words
  created_at      timestamptz not null default now(),
  check ((check_question is null) = (check_answer is null))
);
create index if not exists policy_changes_recent on policy_changes (org_id, created_at);

-- One row per person per change, created when they reply "got it". The check
-- question is asked once and answered once; the person's own words are kept
-- beside the judgement of whether they matched.
create table if not exists policy_acks (
  change_id          bigint not null references policy_changes on delete cascade,
  user_id            bigint not null references users on delete cascade,
  acked_at           timestamptz not null default now(),
  check_asked_at     timestamptz,
  check_shown_at     timestamptz,              -- when the correct answer was given to the model to compare
  check_reply        text,
  check_matches      boolean,
  check_answered_at  timestamptz,
  primary key (change_id, user_id)
);
create index if not exists policy_acks_to_ask on policy_acks (acked_at) where check_asked_at is null;

-- voice
-- Voice notes. One row per distinct clip Leppy has transcribed, so the same
-- clip sent again is answered from here without a second model call.
-- paperwork_reads cannot hold these: its `kind` allows only par sheets and
-- invoices, and its `reading` is the structured data read from a photo.
create table if not exists voice_transcripts (
  org_id      bigint not null references orgs,
  audio_sha   text not null,                  -- sha-256 of the clip exactly as it was sent
  transcript  text not null,
  seconds     int,                            -- how long the clip plays, when the file says
  audio_ref   text,                           -- the Keiki attachment id it first came from
  model       text not null,
  heard_from  bigint not null references users on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (org_id, audio_sha)
);

-- board
-- The board: the web view Leppy texts a link to. A link is a single-use token
-- good for 15 minutes; opening it sets a cookie naming a session good for 12
-- hours. Only hashes are stored, so a copy of these tables opens nothing.
-- Both rows hold the phone number and nothing about the job: every request
-- reads `users`, so a job swap by text re-scopes the board at once.
create table if not exists board_links (
  token_hash  text primary key,               -- sha-256 of the token in the link
  phone       text not null,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  used_at     timestamptz                     -- set once, by the POST that redeems it
);
create index if not exists board_links_phone on board_links (phone, created_at);

create table if not exists board_sessions (
  id_hash     text primary key,               -- sha-256 of the id in the cookie
  phone       text not null,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index if not exists board_sessions_phone on board_sessions (phone);
