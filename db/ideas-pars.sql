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
