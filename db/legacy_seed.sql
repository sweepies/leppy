-- FreshyMart legacy seed data: 12 stores in 3 regions.
--
-- Every date is relative to the day this file is loaded, in Vancouver time, so
-- load it on demo morning: 28 days of history end yesterday, and every store
-- has a delivery and a catering order due today.
--
-- Two formulas are repeated in leppy_seed.sql, which holds the matching
-- production logs. Change them in both places:
--   store factor  0.8 + 0.1 * (str_nbr % 5)
--   deli pars     the par_qty column of _dmd

create temp table _today as
select (now() at time zone 'America/Vancouver')::date as d;

insert into legacy.cd_lkup (cd_typ, cd_val, cd_desc) values
  ('RGN',       'W01', 'VANCOUVER WEST'),
  ('RGN',       'W02', 'VANCOUVER EAST'),
  ('RGN',       'W03', 'NORTH SHORE AND BURNABY'),
  ('UOM',       'EA',  'EACH'),
  ('UOM',       'LB',  'POUND'),
  ('VND_TYP',   'PR',  'PRODUCE SUPPLIER'),
  ('VND_TYP',   'IH',  'IN-HOUSE PRODUCTION'),
  ('PMT_TERMS', 'N30', 'NET 30 DAYS'),
  ('PMT_TERMS', 'N15', 'NET 15 DAYS'),
  ('PMT_TERMS', 'INT', 'INTERNAL TRANSFER'),
  ('ITM_STAT',  'A',   'ACTIVE'),
  ('ITM_STAT',  'D',   'DISCONTINUED'),
  ('PO_STAT',   'O',   'OPEN'),
  ('PO_STAT',   'R',   'RECEIVED'),
  ('PO_STAT',   'C',   'CLOSED'),
  ('CTRG_STAT', 'O',   'OPEN'),
  ('CTRG_STAT', 'P',   'PICKED UP'),
  ('CTRG_STAT', 'X',   'CANCELLED'),
  ('RSN',       'SP',  'SPOILAGE'),
  ('RSN',       'DM',  'DAMAGED'),
  ('RSN',       'EX',  'EXPIRED / UNSOLD');

insert into legacy.str_mstr (str_nbr, str_nm, rgn_cd, city_nm, st_cd, opn_dt) values
  (12, 'FRESHYMART KITSILANO',        'W01', 'VANCOUVER',       'BC', 20090314),
  (14, 'FRESHYMART POINT GREY',       'W01', 'VANCOUVER',       'BC', 20110502),
  (16, 'FRESHYMART KERRISDALE',       'W01', 'VANCOUVER',       'BC', 20121119),
  (19, 'FRESHYMART MARPOLE',          'W01', 'VANCOUVER',       'BC', 20150608),
  (18, 'FRESHYMART MOUNT PLEASANT',   'W02', 'VANCOUVER',       'BC', 20140822),
  (27, 'FRESHYMART COMMERCIAL DR',    'W02', 'VANCOUVER',       'BC', 20190605),
  (31, 'FRESHYMART HASTINGS SUNRISE', 'W02', 'VANCOUVER',       'BC', 20200914),
  (34, 'FRESHYMART FRASERVIEW',       'W02', 'VANCOUVER',       'BC', 20211101),
  (41, 'FRESHYMART LONSDALE',         'W03', 'NORTH VANCOUVER', 'BC', 20160307),
  (43, 'FRESHYMART AMBLESIDE',        'W03', 'WEST VANCOUVER',  'BC', 20170918),
  (46, 'FRESHYMART METROTOWN',        'W03', 'BURNABY',         'BC', 20180423),
  (48, 'FRESHYMART BRENTWOOD',        'W03', 'BURNABY',         'BC', 20220711);

insert into legacy.dept_mstr (dept_cd, dept_desc) values
  ('DLI', 'DELI'),
  ('PRD', 'PRODUCE');

insert into legacy.vnd_mstr (vnd_id, vnd_nm, vnd_typ_cd, pmt_terms_cd) values
  (400100, 'EARTHY BOYS PRODUCE',     'PR', 'N30'),
  (400200, 'FRASER VALLEY GROWERS',   'PR', 'N15'),
  (100001, 'FRESHYMART DELI KITCHEN', 'IH', 'INT');

insert into legacy.itm_mstr
  (itm_nbr, itm_desc, dept_cd, vnd_id, uom_cd, cs_pk_qty, cs_cst_amt, rtl_prc_amt) values
  (40001001, 'ROMAINE HRTS 3CT',     'PRD', 400100, 'EA', 12, 28.00,  4.49),
  (40001002, 'ICEBERG LETTUCE',      'PRD', 400100, 'EA', 24, 30.00,  2.29),
  (40001003, 'TOMATO ROMA',          'PRD', 400100, 'LB', 25, 27.50,  1.99),
  (40001004, 'AVOCADO HASS',         'PRD', 400100, 'EA', 48, 52.00,  1.79),
  (40001005, 'STRAWBERRY 1LB',       'PRD', 400100, 'EA',  8, 22.00,  4.99),
  (40002001, 'BANANA',               'PRD', 400200, 'LB', 40, 18.00,  0.69),
  (40002002, 'APPLE GALA',           'PRD', 400200, 'LB', 40, 38.00,  1.89),
  (20001001, 'TURKEY CLUB SNDWCH',   'DLI', 100001, 'EA',  1,  3.10,  7.99),
  (20001002, 'ITALIAN SUB SNDWCH',   'DLI', 100001, 'EA',  1,  3.40,  8.49),
  (20001003, 'VEG WRAP',             'DLI', 100001, 'EA',  1,  2.60,  6.99),
  (20001004, 'CALIF ROLL 8PC',       'DLI', 100001, 'EA',  1,  3.80,  8.99),
  (20001005, 'SPCY TUNA ROLL 8PC',   'DLI', 100001, 'EA',  1,  4.30,  9.99),
  (20001010, 'SNDWCH PLTR LG',       'DLI', 100001, 'EA',  1, 21.00, 49.99),
  (20001011, 'SUSHI PLTR LG',        'DLI', 100001, 'EA',  1, 27.00, 59.99);

-- ---------------------------------------------------------------------------
-- Daily sales and shrink, generated.
--
-- base_qty is the typical daily demand at a store with factor 1.0 (Kitsilano).
-- par_qty is how many the deli makes each day (null for produce). Two pars are
-- deliberately wrong at every store so there is something to find:
--   turkey club   par 40 against demand of about 26: heavy daily shrink
--   italian sub   par 20 against demand of about 24: sells out, no shrink
-- ---------------------------------------------------------------------------

create temp table _dmd (itm_nbr numeric(8), base_qty numeric, par_qty numeric);
insert into _dmd values
  (40001001,  30, null),
  (40001002,  22, null),
  (40001003,  45, null),
  (40001004,  60, null),
  (40001005,  35, null),
  (40002001, 120, null),
  (40002002,  50, null),
  (20001001,  26, 40),
  (20001002,  24, 20),
  (20001003,  12, 14),
  (20001004,  18, 20),
  (20001005,  14, 16);

-- One row per store, day and item. Demand varies by weekday and by a noise
-- term that is a hash of the key, so reloading gives the same numbers.
create temp table _day as
select
  x.str_nbr, x.dt, x.itm_nbr, x.par, x.noise,
  least(x.demand, x.par) as sold                 -- least() ignores a null par
from (
  select
    f.str_nbr,
    d::date as dt,
    m.itm_nbr,
    round(m.par_qty * f.fct) as par,
    n.noise,
    round(
      m.base_qty * f.fct
      * case extract(dow from d) when 0 then 1.25 when 6 then 1.25 when 5 then 1.10 else 1.00 end
      * (0.85 + 0.30 * n.noise)
    ) as demand
  from (select str_nbr, 0.8 + 0.1 * mod(str_nbr, 5) as fct from legacy.str_mstr) f
  cross join generate_series((select d from _today) - 28, (select d from _today) - 1, interval '1 day') as d
  cross join _dmd m
  cross join lateral (
    select mod(abs(hashtext(concat_ws(':', f.str_nbr, d::date, m.itm_nbr))::bigint), 100) / 100.0 as noise
  ) n
) x;

insert into legacy.sls_dly_dtl (str_nbr, bus_dt, itm_nbr, unt_qty, sls_amt)
select d.str_nbr, to_char(d.dt, 'YYYYMMDD')::numeric, d.itm_nbr, d.sold,
       round(d.sold * i.rtl_prc_amt, 2)
from _day d
join legacy.itm_mstr i using (itm_nbr);

insert into legacy.sls_dly_hdr (str_nbr, bus_dt, dept_cd, sls_amt, txn_cnt, ly_sls_amt, bdgt_amt)
select d.str_nbr, to_char(d.dt, 'YYYYMMDD')::numeric, i.dept_cd,
       sum(d.sold * i.rtl_prc_amt),
       round(sum(d.sold) * 0.7),
       round(sum(d.sold * i.rtl_prc_amt) * (0.92 + 0.10 * avg(d.noise)), 2),
       round(sum(d.sold * i.rtl_prc_amt) * (0.97 + 0.10 * min(d.noise)))
from _day d
join legacy.itm_mstr i using (itm_nbr)
group by d.str_nbr, d.dt, i.dept_cd;

-- Deli shrink: whatever was made to par and not sold.
insert into legacy.shrk_dly (str_nbr, bus_dt, itm_nbr, rsn_cd, shrk_qty, shrk_amt)
select d.str_nbr, to_char(d.dt, 'YYYYMMDD')::numeric, d.itm_nbr, 'EX',
       g.logged,
       round(g.logged * i.cs_cst_amt / i.cs_pk_qty, 2)
from _day d
join legacy.itm_mstr i using (itm_nbr)
-- Kerrisdale (store 16) only logs about half the turkey clubs it throws out.
-- The par sheets say 36 made, the tills say about 25 sold, and the waste log
-- accounts for 5 of the other 11. Only someone holding both can see it.
cross join lateral (
  select case when d.str_nbr = 16 and d.itm_nbr = 20001001 then round((d.par - d.sold) * 0.45) else d.par - d.sold end as logged
) g
where d.par > d.sold and g.logged > 0;

-- Produce shrink: 4% spoilage normally. Earthy Boys romaine jumps to 15% at
-- every store for the last 7 days, which is the cross-store pattern.
insert into legacy.shrk_dly (str_nbr, bus_dt, itm_nbr, rsn_cd, shrk_qty, shrk_amt)
select s.str_nbr, to_char(s.dt, 'YYYYMMDD')::numeric, s.itm_nbr, 'SP',
       s.qty,
       round(s.qty * s.cs_cst_amt / s.cs_pk_qty, 2)
from (
  select d.str_nbr, d.dt, d.itm_nbr, i.cs_cst_amt, i.cs_pk_qty,
         round(d.sold * case
                 when d.itm_nbr = 40001001 and d.dt >= (select d from _today) - 7 then 0.15
                 else 0.04
               end) as qty
  from _day d
  join legacy.itm_mstr i using (itm_nbr)
  where d.par is null
) s
where s.qty > 0;

-- Cases on hand this morning, before today's delivery: about a day and a half
-- of sales. One store in each region is sitting on far more romaine than it
-- sells (Point Grey, Commercial Drive, Ambleside), which is what a store that
-- was shorted can borrow from.
insert into legacy.inv_oh (str_nbr, itm_nbr, oh_cs_qty, lst_cnt_dt)
select d.str_nbr, d.itm_nbr,
       round(avg(d.sold) / i.cs_pk_qty * case when d.itm_nbr = 40001001 and d.str_nbr in (14, 27, 43) then 5.0 else 1.5 end, 1),
       to_char((select d from _today) - 1, 'YYYYMMDD')::numeric
from _day d
join legacy.itm_mstr i using (itm_nbr)
where i.dept_cd = 'PRD'
group by d.str_nbr, d.itm_nbr, i.cs_pk_qty;

drop table _day, _dmd;

-- ---------------------------------------------------------------------------
-- Purchase orders. The number encodes the store so they are easy to find:
--   9004xx  Earthy Boys, due today at 10:00, at every store. This is the
--           delivery in every produce manager's mission. Kitsilano is 900412.
--   9005xx  Fraser Valley Growers, due tomorrow, at every store: gives the
--           reminder something to find.
--   9003xx  Earthy Boys, received four days ago at stores 19, 34 and 48: the
--           romaine their seeded credit requests are about.
-- ---------------------------------------------------------------------------

insert into legacy.po_hdr (po_nbr, str_nbr, vnd_id, ord_dt, exp_dlvr_dt, exp_dlvr_tm, stat_cd)
select 900400 + s.str_nbr, s.str_nbr, 400100,
       to_char(t.d - 2, 'YYYYMMDD')::numeric, to_char(t.d, 'YYYYMMDD')::numeric, 1000, 'O'
from legacy.str_mstr s, _today t
union all
select 900500 + s.str_nbr, s.str_nbr, 400200,
       to_char(t.d - 1, 'YYYYMMDD')::numeric, to_char(t.d + 1, 'YYYYMMDD')::numeric, 800, 'O'
from legacy.str_mstr s, _today t
union all
select 900300 + s.str_nbr, s.str_nbr, 400100,
       to_char(t.d - 6, 'YYYYMMDD')::numeric, to_char(t.d - 4, 'YYYYMMDD')::numeric, 930, 'R'
from legacy.str_mstr s, _today t
where s.str_nbr in (19, 34, 48);

insert into legacy.po_dtl (po_nbr, ln_nbr, itm_nbr, ord_qty, cs_cst_amt)
select h.po_nbr, l.ln_nbr, l.itm_nbr, l.ord_qty, i.cs_cst_amt
from legacy.po_hdr h
join (values
  (4, 1, 40001001, 15),
  (4, 2, 40001003,  6),
  (4, 3, 40001004,  4),
  (4, 4, 40001005,  8),
  (5, 1, 40002001, 10),
  (5, 2, 40002002,  6),
  (3, 1, 40001001, 12),
  (3, 2, 40001005,  6)
) as l (series, ln_nbr, itm_nbr, ord_qty) on l.series = mod(trunc(h.po_nbr / 100), 10)
join legacy.itm_mstr i using (itm_nbr);

-- ---------------------------------------------------------------------------
-- Catering: three large sandwich platters at every store today, pickup 11:30,
-- plus a few orders on other days.
-- ---------------------------------------------------------------------------

insert into legacy.ctrg_ord (ord_nbr, str_nbr, dept_cd, cust_nm, pkup_dt, pkup_tm, ord_desc, ord_amt, stat_cd)
select 77000 + c.str_nbr, c.str_nbr, 'DLI', c.cust_nm,
       to_char(t.d, 'YYYYMMDD')::numeric, 1130, 'SNDWCH PLTR LG X3', 149.97, 'O'
from _today t, (values
  (12, 'KITSILANO ELEM PAC'),
  (14, 'UBC ROWING CLUB'),
  (16, 'KERRISDALE LIONS CLUB'),
  (19, 'MARPOLE CURLING CLUB'),
  (18, 'MAIN ST DESIGN STUDIO'),
  (27, 'EAST VAN BREWING CO'),
  (31, 'HASTINGS COMMUNITY ASSN'),
  (34, 'FRASERVIEW GOLF LEAGUE'),
  (41, 'LONSDALE QUAY MERCHANTS'),
  (43, 'AMBLESIDE SAILING CLUB'),
  (46, 'METROTOWN DENTAL GROUP'),
  (48, 'BRENTWOOD STRATA COUNCIL')
) as c (str_nbr, cust_nm);

insert into legacy.ctrg_ord (ord_nbr, str_nbr, dept_cd, cust_nm, pkup_dt, pkup_tm, ord_desc, ord_amt, stat_cd)
select v.ord_nbr, v.str_nbr, 'DLI', v.cust_nm,
       to_char(t.d + v.day_offset, 'YYYYMMDD')::numeric, v.pkup_tm, v.ord_desc, v.ord_amt, v.stat_cd
from _today t, (values
  (78001, 12,  1, 'WEST 4TH DENTAL',     1200, 'SUSHI PLTR LG X2',                119.98, 'O'),
  (78002, 27,  2, 'COMMERCIAL DR YOGA',  1700, 'SUSHI PLTR LG X4 SNDWCH PLTR X2', 339.94, 'O'),
  (78003, 41,  1, 'SEABUS COMMUTERS AA', 0900, 'SNDWCH PLTR LG X2',                99.98, 'O'),
  (76990, 12, -3, 'KITS POINT ROWING',   1100, 'SNDWCH PLTR LG X2',                99.98, 'P')
) as v (ord_nbr, str_nbr, day_offset, cust_nm, pkup_tm, ord_desc, ord_amt, stat_cd);

drop table _today;
