-- leppy seed data for the FreshyMart demo: 12 stores in 3 regions.
--
-- Dates are relative to the day this file is loaded, in Vancouver time, to
-- match legacy_seed.sql. The store list here must match legacy.str_mstr.
--
-- Real people are not seeded. They join by passphrase and claim_slot() deals
-- them a role. The only seeded users are three bots, so that each region
-- already has a store that has been filing claims.

insert into orgs (name, ap_email) values ('FreshyMart', 'ap@freshymart.example');

create temp table _today as
select (now() at time zone 'America/Vancouver')::date as d;

-- pos is the store's position within its region, 1 to 4. The store at
-- position 4 in each region has a bot produce manager.
create temp table _str (str_nbr int, rgn_cd text, rgn_ord int, pos int);
insert into _str values
  (12, 'W01', 1, 1), (14, 'W01', 1, 2), (16, 'W01', 1, 3), (19, 'W01', 1, 4),
  (18, 'W02', 2, 1), (27, 'W02', 2, 2), (31, 'W02', 2, 3), (34, 'W02', 2, 4),
  (41, 'W03', 3, 1), (43, 'W03', 3, 2), (46, 'W03', 3, 3), (48, 'W03', 3, 4);

-- ---------------------------------------------------------------------------
-- The deck: 36 slots.
--
-- Dealt store by store across the three regions, produce then deli, with each
-- region's manager right after its first store. The first nine people make
-- three working regions: a produce manager, a deli manager and a regional
-- manager in each. Store managers are dealt last. After 36 people the deck
-- starts again and roles are shared.
--
-- Kitsilano produce is the first slot dealt.
-- ---------------------------------------------------------------------------

insert into slots (org_id, seq, role, rgn_cd, str_nbr, dept_cd)
select o.id, d.seq, d.role, d.rgn_cd, d.str_nbr, d.dept_cd
from orgs o, (
  select pos * 100 + rgn_ord * 10 + 1 as seq, 'dept_manager' as role, rgn_cd, str_nbr, 'PRD' as dept_cd
  from _str where pos < 4
  union all
  select pos * 100 + rgn_ord * 10 + 2, 'dept_manager', rgn_cd, str_nbr, 'DLI'
  from _str
  union all
  select 100 + rgn_ord * 10 + 3, 'regional_manager', rgn_cd, null, null
  from _str where pos = 1
  union all
  select 1000 + pos * 100 + rgn_ord * 10, 'store_manager', rgn_cd, str_nbr, null
  from _str
) d
where o.name = 'FreshyMart';

insert into users (org_id, phone, name, role, rgn_cd, str_nbr, dept_cd, is_bot)
select o.id, 'bot:' || s.str_nbr, v.name, 'dept_manager', s.rgn_cd, s.str_nbr, 'PRD', true
from orgs o, _str s
join (values (19, 'Dana'), (34, 'Marcus'), (48, 'Priya')) as v (str_nbr, name) using (str_nbr)
where o.name = 'FreshyMart';

-- ---------------------------------------------------------------------------
-- Production logs: 28 days of deli sheets at every store, made to par.
-- Pars and the store factor repeat legacy_seed.sql, so that
-- made = sold + shrink holds against the legacy sales and shrink tables.
-- ---------------------------------------------------------------------------

insert into production_logs (org_id, str_nbr, dept_cd, prod_date, itm_nbr, par_qty, made_qty)
select o.id, s.str_nbr, 'DLI', d::date, p.itm_nbr, x.par, x.par
from orgs o, _str s
cross join (values
  (20001001, 40),
  (20001002, 20),
  (20001003, 14),
  (20001004, 20),
  (20001005, 16)
) as p (itm_nbr, par_qty)
cross join lateral (select round(p.par_qty * (0.8 + 0.1 * mod(s.str_nbr, 5)))::int as par) x
cross join generate_series((select d from _today) - 28, (select d from _today) - 1, interval '1 day') as d
where o.name = 'FreshyMart';

-- ---------------------------------------------------------------------------
-- Claims already in each region, both from the bot store:
--   a romaine poor-quality claim, approved and sent four days ago. The first
--   real romaine claim in the region makes it two stores in a week.
--   a damaged strawberry claim waiting for approval, so a new regional
--   manager has something to decide the moment they join.
-- ---------------------------------------------------------------------------

with seeded as (
  insert into claims
    (org_id, rgn_cd, str_nbr, dept_cd, vnd_id, invoice_nbr, po_nbr,
     status, submitted_by, submitted_at, decided_at, sent_to_ap_at)
  select u.org_id, u.rgn_cd, u.str_nbr, 'PRD', 400100, v.invoice_nbr || u.str_nbr, 900300 + u.str_nbr,
         v.status, u.id, now() - v.age,
         case when v.status = 'sent' then now() - v.age + interval '3 hours' end,
         case when v.status = 'sent' then now() - v.age + interval '3 hours' end
  from users u
  cross join (values
    ('883', 'sent',       interval '4 days'),
    ('884', 'pending_rm', interval '2 hours')
  ) as v (invoice_nbr, status, age)
  where u.is_bot
  returning id, status
)
insert into claim_lines (claim_id, ln_nbr, reason_cd, itm_nbr, itm_desc, qty, price, note)
select s.id, 1, l.reason_cd, l.itm_nbr, l.itm_desc, l.qty, l.price, l.note
from seeded s
join (values
  ('sent',       'PQ', 40001001, 'ROMAINE HRTS 3CT', 3, 28.00, 'Brown and slimy at the core on arrival'),
  ('pending_rm', 'DA', 40001005, 'STRAWBERRY 1LB',   1, 22.00, 'One case crushed in transit')
) as l (status, reason_cd, itm_nbr, itm_desc, qty, price, note) using (status);

-- ---------------------------------------------------------------------------
-- One standing goal from head office, so every deli briefing has something
-- in it.
-- ---------------------------------------------------------------------------

insert into directives (org_id, kind, body, audience_dept_cd, starts_on, due_on)
select o.id, 'goal',
       'Deli: keep unsold sandwich shrink under 10% of what you make this week.',
       'DLI', t.d - 2, t.d + 4
from orgs o, _today t
where o.name = 'FreshyMart';

drop table _today, _str;
