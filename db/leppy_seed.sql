-- leppy seed data for the FreshyMart demo: 12 stores in 3 regions.
--
-- Dates are relative to the day this file is loaded, in Vancouver time, to
-- match legacy_seed.sql. The store list here must match legacy.str_mstr.
--
-- Real people are not seeded. They join by passphrase and claim_slot() deals
-- them a role. The only seeded users are six bots, two stores in each region,
-- so that each region already has stores that have been filing claims.

insert into orgs (name, ap_email) values ('FreshyMart', 'ap@freshymart.example');

create temp table _today as
select (now() at time zone 'America/Vancouver')::date as d;

-- pos is the store's position within its region, 1 to 4. The stores at
-- positions 3 and 4 in each region have a bot produce manager.
create temp table _str (str_nbr int, rgn_cd text, rgn_ord int, pos int);
insert into _str values
  (12, 'W01', 1, 1), (14, 'W01', 1, 2), (16, 'W01', 1, 3), (19, 'W01', 1, 4),
  (18, 'W02', 2, 1), (27, 'W02', 2, 2), (31, 'W02', 2, 3), (34, 'W02', 2, 4),
  (41, 'W03', 3, 1), (43, 'W03', 3, 2), (46, 'W03', 3, 3), (48, 'W03', 3, 4);

-- ---------------------------------------------------------------------------
-- The deck: 39 slots.
--
-- Dealt one region at a time, so a small group all lands in the same region
-- and can work with each other: with five people there is already a produce
-- manager, a deli manager, their store manager and both of their regional
-- managers at Kitsilano. A big room fills all three regions. A regional
-- manager looks after one department across the region's stores, so each
-- region has two: produce and deli. Within a region the first store's two
-- department managers come first, then the produce regional manager, then
-- that store's manager, then the deli regional manager. The other stores
-- follow, each as produce, deli, store manager. After 39 people the deck
-- starts again and roles are shared.
--
-- Kitsilano produce is the first slot dealt.
-- ---------------------------------------------------------------------------

insert into slots (org_id, seq, role, rgn_cd, str_nbr, dept_cd)
select o.id, d.seq, d.role, d.rgn_cd, d.str_nbr, d.dept_cd
from orgs o, (
  select rgn_ord * 1000 + pos * 10 + 1 as seq, 'dept_manager' as role, rgn_cd, str_nbr, 'PRD' as dept_cd
  from _str where pos < 4
  union all
  select rgn_ord * 1000 + pos * 10 + 2, 'dept_manager', rgn_cd, str_nbr, 'DLI'
  from _str
  union all
  select rgn_ord * 1000 + 13, 'regional_manager', rgn_cd, null, 'PRD'
  from _str where pos = 1
  union all
  select rgn_ord * 1000 + 15, 'regional_manager', rgn_cd, null, 'DLI'
  from _str where pos = 1
  union all
  select rgn_ord * 1000 + pos * 10 + 4, 'store_manager', rgn_cd, str_nbr, null
  from _str
) d
where o.name = 'FreshyMart';

insert into users (org_id, phone, name, role, rgn_cd, str_nbr, dept_cd, is_bot)
select o.id, 'bot:' || s.str_nbr, v.name, 'dept_manager', s.rgn_cd, s.str_nbr, 'PRD', true
from orgs o, _str s
join (values (19, 'Dana'), (34, 'Marcus'), (48, 'Priya'), (16, 'Wen'), (31, 'Tomas'), (46, 'Aisha')) as v (str_nbr, name) using (str_nbr)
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
-- Claims already in each region, from its two bot stores:
--   at the store in position 4, a romaine poor-quality claim, approved and
--   sent four days ago, and a damaged strawberry claim waiting for approval;
--   at the store in position 3, a romaine poor-quality claim from yesterday's
--   delivery, filed forty minutes ago and still waiting.
-- So a regional manager who joins has two claims to decide, and romaine from
-- Earthy Boys is already a pattern across two stores before anyone else files.
-- ---------------------------------------------------------------------------

with seeded as (
  insert into claims
    (org_id, rgn_cd, str_nbr, dept_cd, vnd_id, invoice_nbr, po_nbr,
     status, submitted_by, submitted_at, decided_at, sent_to_ap_at)
  select u.org_id, u.rgn_cd, u.str_nbr, 'PRD', 400100, v.invoice_nbr || u.str_nbr, v.po_base + u.str_nbr,
         v.status, u.id, now() - v.age,
         case when v.status = 'sent' then now() - v.age + interval '3 hours' end,
         case when v.status = 'sent' then now() - v.age + interval '3 hours' end
  from users u
  join _str s on s.str_nbr = u.str_nbr
  join (values
    (4, '883', 900300, 'sent',       interval '4 days'),
    (4, '884', 900300, 'pending_rm', interval '2 hours'),
    (3, '882', 900200, 'pending_rm', interval '40 minutes')
  ) as v (pos, invoice_nbr, po_base, status, age) on v.pos = s.pos
  where u.is_bot
  returning id, left(invoice_nbr, 3) as kind
)
insert into claim_lines (claim_id, ln_nbr, reason_cd, itm_nbr, itm_desc, qty, price, note)
select s.id, 1, l.reason_cd, l.itm_nbr, l.itm_desc, l.qty, l.price, l.note
from seeded s
join (values
  ('883', 'PQ', 40001001, 'ROMAINE HRTS 3CT', 3, 28.00, 'Brown and slimy at the core on arrival'),
  ('884', 'DA', 40001005, 'STRAWBERRY 1LB',   1, 22.00, 'One case crushed in transit'),
  ('882', 'PQ', 40001001, 'ROMAINE HRTS 3CT', 2, 28.00, 'Outer leaves brown and wet, two cases not sellable')
) as l (kind, reason_cd, itm_nbr, itm_desc, qty, price, note) using (kind);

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

-- ---------------------------------------------------------------------------
-- Saved queries: the starter set, so Leppy answers the common questions
-- without working out the legacy schema again. run_saved_query runs them.
--
-- Table names carry no schema: the runner puts each legacy table in front of
-- the query already limited to the stores the person may see. Parameters
-- named str_nbr and rgn_cd are held to the person's own scope, and `today` is
-- filled with the story's date as YYYYMMDD.
-- ---------------------------------------------------------------------------

insert into saved_queries (org_id, name, description, sql, params)
select o.id, v.name, v.description, v.sql, v.params::jsonb
from orgs o, (values
  (
    'dept_sales_yesterday',
    'Yesterday''s sales for each department at one store, against the same day last year and against budget, with percent differences.',
    $q$with w as (select to_char(to_date($2::numeric::text, 'YYYYMMDD') - 1, 'YYYYMMDD')::numeric as yday)
select h.bus_dt, h.dept_cd, d.dept_desc, h.sls_amt, h.ly_sls_amt,
       round(100 * (h.sls_amt - h.ly_sls_amt) / nullif(h.ly_sls_amt, 0), 1) as vs_ly_pct,
       h.bdgt_amt,
       round(100 * (h.sls_amt - h.bdgt_amt) / nullif(h.bdgt_amt, 0), 1) as vs_bdgt_pct,
       h.txn_cnt
from sls_dly_hdr h
join w on h.bus_dt = w.yday
join dept_mstr d using (dept_cd)
where h.str_nbr = $1
order by h.dept_cd$q$,
    '["str_nbr", "today"]'
  ),
  (
    'today_deliveries_and_catering',
    'Everything arriving or going out at one store today: each line of every purchase order due today (kind DELIVERY, cases and dollars) and every catering order for pickup today (kind CATERING). tm is HHMM.',
    $q$with w as (select $2::numeric as today)
select 'DELIVERY' as kind, h.po_nbr as ref_nbr, v.vnd_nm as who, h.exp_dlvr_tm as tm, c.cd_desc as status,
       d.ln_nbr, i.itm_desc as descr, d.ord_qty as cases, round(d.ord_qty * d.cs_cst_amt, 2) as amt
from po_hdr h
join w on h.exp_dlvr_dt = w.today
join vnd_mstr v using (vnd_id)
join po_dtl d using (po_nbr)
join itm_mstr i using (itm_nbr)
left join cd_lkup c on c.cd_typ = 'PO_STAT' and c.cd_val = h.stat_cd
where h.str_nbr = $1
union all
select 'CATERING', o.ord_nbr, o.cust_nm, o.pkup_tm, c.cd_desc, null::numeric, o.ord_desc, null::numeric, o.ord_amt
from ctrg_ord o
join w on o.pkup_dt = w.today
left join cd_lkup c on c.cd_typ = 'CTRG_STAT' and c.cd_val = o.stat_cd
where o.str_nbr = $1
order by kind desc, tm, ref_nbr, ln_nbr$q$,
    '["str_nbr", "today"]'
  ),
  (
    'item_spoilage_by_store',
    'Spoilage of one item at every store in a region: the last 7 days against a normal week from the 3 weeks before, in units, dollars and percent of units sold. times_normal above 2 means something changed. itm_nbr defaults to romaine hearts (40001001).',
    $q$with w as (
  select $3::numeric as today,
         to_char(to_date($3::numeric::text, 'YYYYMMDD') - 7, 'YYYYMMDD')::numeric as d7,
         to_char(to_date($3::numeric::text, 'YYYYMMDD') - 28, 'YYYYMMDD')::numeric as d28,
         coalesce($2::numeric, 40001001) as itm
), sp as (
  select k.str_nbr,
         sum(k.shrk_qty) filter (where k.bus_dt >= w.d7) as q7, sum(k.shrk_amt) filter (where k.bus_dt >= w.d7) as a7,
         sum(k.shrk_qty) filter (where k.bus_dt < w.d7) as q21, sum(k.shrk_amt) filter (where k.bus_dt < w.d7) as a21
  from shrk_dly k, w
  where k.itm_nbr = w.itm and k.rsn_cd = 'SP' and k.bus_dt >= w.d28 and k.bus_dt < w.today
  group by k.str_nbr
), sl as (
  select d.str_nbr,
         sum(d.unt_qty) filter (where d.bus_dt >= w.d7) as u7, sum(d.unt_qty) filter (where d.bus_dt < w.d7) as u21
  from sls_dly_dtl d, w
  where d.itm_nbr = w.itm and d.bus_dt >= w.d28 and d.bus_dt < w.today
  group by d.str_nbr
)
select s.str_nbr, s.str_nm, i.itm_desc, v.vnd_nm,
       coalesce(sp.q7, 0) as spoiled_units_last_7d,
       coalesce(sp.a7, 0) as spoiled_dollars_last_7d,
       round(100 * coalesce(sp.q7, 0) / nullif(sl.u7, 0), 1) as pct_of_sold_last_7d,
       round(coalesce(sp.q21, 0) / 3, 1) as spoiled_units_normal_week,
       round(coalesce(sp.a21, 0) / 3, 2) as spoiled_dollars_normal_week,
       round(100 * coalesce(sp.q21, 0) / nullif(sl.u21, 0), 1) as pct_of_sold_normal,
       round(coalesce(sp.a7, 0) / nullif(sp.a21 / 3, 0), 1) as times_normal
from str_mstr s
cross join w
join itm_mstr i on i.itm_nbr = w.itm
join vnd_mstr v using (vnd_id)
left join sp using (str_nbr)
left join sl using (str_nbr)
where s.rgn_cd = $1
order by spoiled_dollars_last_7d desc$q$,
    '["rgn_cd", "itm_nbr", "today"]'
  ),
  (
    'deli_sold_and_thrown_out',
    'Each deli item at one store over the last 28 days: units sold and thrown out per day, and dollars thrown out per day and per month. The legacy half only: par_advice adds what was made and a suggested par.',
    $q$with w as (
  select $2::numeric as today,
         to_char(to_date($2::numeric::text, 'YYYYMMDD') - 28, 'YYYYMMDD')::numeric as d28
), sl as (
  select d.itm_nbr, sum(d.unt_qty) as sold
  from sls_dly_dtl d, w
  where d.str_nbr = $1 and d.bus_dt >= w.d28 and d.bus_dt < w.today
  group by d.itm_nbr
), sh as (
  select k.itm_nbr, sum(k.shrk_qty) as qty, sum(k.shrk_amt) as amt
  from shrk_dly k, w
  where k.str_nbr = $1 and k.bus_dt >= w.d28 and k.bus_dt < w.today
  group by k.itm_nbr
)
select i.itm_nbr, i.itm_desc,
       sl.sold as sold_units_28d,
       round(sl.sold / 28, 1) as sold_per_day,
       coalesce(sh.qty, 0) as thrown_out_units_28d,
       round(coalesce(sh.qty, 0) / 28, 1) as thrown_out_per_day,
       round(coalesce(sh.amt, 0) / 28, 2) as thrown_out_dollars_per_day,
       round(coalesce(sh.amt, 0) / 28 * 30) as thrown_out_dollars_per_month,
       round(100 * coalesce(sh.qty, 0) / nullif(sl.sold + coalesce(sh.qty, 0), 0), 1) as thrown_out_pct_of_sold_plus_thrown
from itm_mstr i
join sl using (itm_nbr)
left join sh using (itm_nbr)
where i.dept_cd = 'DLI'
order by thrown_out_dollars_per_month desc, i.itm_nbr$q$,
    '["str_nbr", "today"]'
  ),
  (
    'po_lines',
    'The lines of a purchase order at one store: items, cases, cost per case and line total. Give po_nbr for one order, or leave po_nbr out for every order due at the store today.',
    $q$select h.po_nbr, v.vnd_nm, h.ord_dt, h.exp_dlvr_dt, h.exp_dlvr_tm, c.cd_desc as status,
       d.ln_nbr, d.itm_nbr, i.itm_desc, d.ord_qty as cases, d.cs_cst_amt,
       round(d.ord_qty * d.cs_cst_amt, 2) as ln_amt,
       d.ord_qty * i.cs_pk_qty as units, i.uom_cd
from po_hdr h
join vnd_mstr v using (vnd_id)
join po_dtl d using (po_nbr)
join itm_mstr i using (itm_nbr)
left join cd_lkup c on c.cd_typ = 'PO_STAT' and c.cd_val = h.stat_cd
where h.str_nbr = $1
  and (h.po_nbr = $2::numeric or ($2::numeric is null and h.exp_dlvr_dt = $3::numeric))
order by h.po_nbr, d.ln_nbr$q$,
    '["str_nbr", "po_nbr", "today"]'
  )
) as v (name, description, sql, params)
where o.name = 'FreshyMart'
on conflict (org_id, name) do update
  set description = excluded.description, sql = excluded.sql, params = excluded.params;

-- ---------------------------------------------------------------------------
-- Starter store tips, so no store begins with nothing.
-- ---------------------------------------------------------------------------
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
