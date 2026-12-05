-- FreshyMart legacy database (the "Oracle" mock, on PostgreSQL).
--
-- This is the customer's system. leppy connects with a read-only role and
-- keeps none of its own state here.
--
-- Conventions the agent has to work out for itself:
--   *_DT   numeric(8) as YYYYMMDD        *_TM   numeric(4) as HHMM
--   *_FLG  'Y' / 'N'                     *_CD   code, decoded in CD_LKUP
--   *_AMT  dollars                       *_QTY  units or cases, see UOM_CD

create schema legacy;

-- Decodes the *_CD columns. STAT_CD means something different per table, so
-- CD_TYP names the table too: ITM_STAT, PO_STAT, CTRG_STAT.
create table legacy.cd_lkup (
  cd_typ   varchar(12) not null,
  cd_val   varchar(6)  not null,
  cd_desc  varchar(40) not null,
  primary key (cd_typ, cd_val)
);

create table legacy.str_mstr (
  str_nbr   numeric(4)  primary key,
  str_nm    varchar(30) not null,
  rgn_cd    char(3)     not null,
  city_nm   varchar(25),
  st_cd     char(2),
  opn_dt    numeric(8),
  actv_flg  char(1)     not null default 'Y'
);

create table legacy.dept_mstr (
  dept_cd    char(3)     primary key,
  dept_desc  varchar(20) not null
);

create table legacy.vnd_mstr (
  vnd_id        numeric(6)  primary key,
  vnd_nm        varchar(30) not null,
  vnd_typ_cd    char(2),
  pmt_terms_cd  char(3),
  actv_flg      char(1)     not null default 'Y'
);

create table legacy.itm_mstr (
  itm_nbr      numeric(8)   primary key,
  itm_desc     varchar(24)  not null,          -- e.g. 'ROMAINE HRTS 3CT'
  dept_cd      char(3)      not null references legacy.dept_mstr,
  vnd_id       numeric(6)   not null references legacy.vnd_mstr,
  uom_cd       char(2)      not null,          -- selling unit: EA, LB
  cs_pk_qty    numeric(4)   not null,          -- selling units per case
  cs_cst_amt   numeric(9,2) not null,          -- cost per case
  rtl_prc_amt  numeric(7,2) not null,          -- retail per selling unit
  stat_cd      char(1)      not null default 'A'
);

-- Department totals per store per day. Feeds the briefing sales lines.
create table legacy.sls_dly_hdr (
  str_nbr     numeric(4)    not null references legacy.str_mstr,
  bus_dt      numeric(8)    not null,
  dept_cd     char(3)       not null references legacy.dept_mstr,
  sls_amt     numeric(11,2) not null,
  txn_cnt     numeric(7)    not null,
  ly_sls_amt  numeric(11,2),                   -- same day last year
  bdgt_amt    numeric(11,2),                   -- budget for the day
  primary key (str_nbr, bus_dt, dept_cd)
);

-- Item movement per store per day.
create table legacy.sls_dly_dtl (
  str_nbr  numeric(4)    not null references legacy.str_mstr,
  bus_dt   numeric(8)    not null,
  itm_nbr  numeric(8)    not null references legacy.itm_mstr,
  unt_qty  numeric(9,2)  not null,
  sls_amt  numeric(11,2) not null,
  primary key (str_nbr, bus_dt, itm_nbr)
);

-- Shrink (spoilage, damage, unsold made-in-store product) per store per day.
create table legacy.shrk_dly (
  str_nbr   numeric(4)   not null references legacy.str_mstr,
  bus_dt    numeric(8)   not null,
  itm_nbr   numeric(8)   not null references legacy.itm_mstr,
  rsn_cd    char(2)      not null,
  shrk_qty  numeric(9,2) not null,
  shrk_amt  numeric(9,2) not null,
  primary key (str_nbr, bus_dt, itm_nbr, rsn_cd)
);

create table legacy.po_hdr (
  po_nbr       numeric(9) primary key,
  str_nbr      numeric(4) not null references legacy.str_mstr,
  vnd_id       numeric(6) not null references legacy.vnd_mstr,
  ord_dt       numeric(8) not null,
  exp_dlvr_dt  numeric(8) not null,
  exp_dlvr_tm  numeric(4),
  stat_cd      char(1)    not null default 'O'
);

create table legacy.po_dtl (
  po_nbr      numeric(9)   not null references legacy.po_hdr,
  ln_nbr      numeric(3)   not null,
  itm_nbr     numeric(8)   not null references legacy.itm_mstr,
  ord_qty     numeric(7)   not null,           -- cases
  cs_cst_amt  numeric(9,2) not null,
  primary key (po_nbr, ln_nbr)
);

-- Cases on hand per store and item, from the last count.
create table legacy.inv_oh (
  str_nbr     numeric(4)   not null references legacy.str_mstr,
  itm_nbr     numeric(8)   not null references legacy.itm_mstr,
  oh_cs_qty   numeric(7,1) not null,           -- cases on hand
  lst_cnt_dt  numeric(8)   not null,           -- date of the count
  primary key (str_nbr, itm_nbr)
);

create table legacy.ctrg_ord (
  ord_nbr   numeric(9)   primary key,
  str_nbr   numeric(4)   not null references legacy.str_mstr,
  dept_cd   char(3)      not null references legacy.dept_mstr,
  cust_nm   varchar(30)  not null,
  pkup_dt   numeric(8)   not null,
  pkup_tm   numeric(4)   not null,
  ord_desc  varchar(60)  not null,
  ord_amt   numeric(9,2) not null,
  stat_cd   char(1)      not null default 'O'
);

create index sls_dly_hdr_dt on legacy.sls_dly_hdr (bus_dt);
create index shrk_dly_itm   on legacy.shrk_dly (itm_nbr, bus_dt);
create index po_hdr_dlvr    on legacy.po_hdr (str_nbr, exp_dlvr_dt);
create index ctrg_ord_pkup  on legacy.ctrg_ord (str_nbr, pkup_dt);

-- The role Leppy connects as. `mise run db:setup` creates it and sets its
-- password before this file runs.
grant usage on schema legacy to leppy_ro;
grant select on all tables in schema legacy to leppy_ro;
