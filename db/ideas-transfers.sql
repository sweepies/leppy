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
