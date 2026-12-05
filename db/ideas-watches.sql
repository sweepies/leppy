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
