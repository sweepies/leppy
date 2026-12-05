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
