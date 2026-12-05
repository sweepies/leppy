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
