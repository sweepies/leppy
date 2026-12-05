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
