// SQL for the KPI snapshots, run read-only against Snowflake ANALYTICS (Sage 100 MAM, Samsara).
// Ported from the Claude "Mama Lycha Controller KPIs" dashboard (2026-12). The fixed queries are unchanged;
// the dashboard's drill-window queries (accounts, items, fill by account) are restated per month here, so any
// window can be summed from one snapshot. Region: AR divisions 10–17 Dallas, 03 Austin/San Antonio, else Houston.

const REGION = (col: string) =>
  `case when ${col} in ('10','11','12','13','14','15','16','17') then 'Dallas' when ${col} = '03' then 'Austin/San Antonio' else 'Houston' end`;

export const QUERIES = {
  gl_pl: `select to_char(date_trunc('month', p.posting_date), 'YYYY-MM-DD') as month,
  case split_part(b.account, '-', 2) when '001' then 'Houston' when '005' then 'Houston' when '002' then 'Dallas' else 'Corporate/Other' end as region,
  b.ml_level_l2 as l2,
  b.ml_level_l3 as l3,
  case
    when b.ml_level_l3 = 'Direct labor' then 'Warehouse labor'
    when b.ml_level_l3 = 'Payroll & benefits' and b.account_desc ilike 'Sales%' then 'Sales payroll'
    when b.ml_level_l3 = 'Payroll & benefits' and b.account_desc ilike 'Admin%' then 'Admin payroll'
    when b.ml_level_l3 = 'Payroll & benefits' and b.account_desc ilike 'Operations%' then 'Operations payroll'
    when b.ml_level_l3 = 'Payroll & benefits' then 'Benefits & other payroll'
    when b.main_account_code = '50311' and split_part(b.account, '-', 2) = '005' then 'Distributor delivery freight'
    when b.ml_level_l3 = 'Freight costs' then 'Freight out (carriers)'
    when b.ml_level_l3 = 'Auto expenses' or b.ml_level_l4 in ('Maint - Fleet', 'INS - Auto') then 'Fleet (fuel, tolls, maint., insurance)'
    when b.ml_level_l3 = 'Rent and utilities' then 'Facilities (rent & utilities)'
    else 'Other'
  end as cost_pool,
  round(sum(coalesce(p.credit_amount, 0) - coalesce(p.debit_amount, 0)), 2) as amount
from ANALYTICS.ANALYTICS_STAGING.STG_GL_DETAIL_POSTING p
join ANALYTICS.ANALYTICS_CORE.DIM_GL_ACCOUNT_BUCKET b on b.account_key = p.account_key
where coalesce(p._fivetran_deleted, false) = false
  and b.ml_level_l0 = 'PL'
  and p.posting_date >= dateadd(month, -37, date_trunc('month', current_date()))
group by 1, 2, 3, 4, 5
order by 1, 2, 3, 4, 5`,

  gl_bs: `with mo as (
  select date_trunc('month', p.posting_date) as m, b.ml_level_l1 as l1, b.ml_level_l2 as l2, b.ml_level_l3 as l3,
    sum(coalesce(p.debit_amount, 0)) as dr, sum(coalesce(p.credit_amount, 0)) as cr
  from ANALYTICS.ANALYTICS_STAGING.STG_GL_DETAIL_POSTING p
  join ANALYTICS.ANALYTICS_CORE.DIM_GL_ACCOUNT_BUCKET b on b.account_key = p.account_key
  where coalesce(p._fivetran_deleted, false) = false and b.ml_level_l0 = 'BS'
  group by 1, 2, 3, 4
), cal as (
  select dateadd(month, row_number() over (order by seq4()) - 1, '2019-12-01'::date) as m
  from table(generator(rowcount => 120))
), keys as (select distinct l1, l2, l3 from mo),
grid as (
  select c.m, k.l1, k.l2, k.l3, coalesce(mo.dr, 0) as dr, coalesce(mo.cr, 0) as cr
  from cal c cross join keys k
  left join mo on mo.m = c.m and mo.l1 = k.l1 and mo.l2 = k.l2 and mo.l3 = k.l3
  where c.m <= date_trunc('month', current_date())
)
select to_char(m, 'YYYY-MM-DD') as month, l1, l2, l3,
  round(sum(dr - cr) over (partition by l1, l2, l3 order by m rows between unbounded preceding and current row), 2) as balance,
  round(dr, 2) as debits, round(cr, 2) as credits
from grid
qualify m >= dateadd(month, -37, date_trunc('month', current_date()))
order by 1, 2, 3, 4`,

  ar_aging: `with o as (
  select i.ar_division_no, i.customer_no, i.balance,
    datediff(day, coalesce(i.invoice_due_date, i.invoice_date), current_date()) as dpd
  from ANALYTICS.ANALYTICS_STAGING.STG_AR_OPEN_INVOICE i
  where coalesce(i._fivetran_deleted, false) = false and i.balance <> 0
)
select o.ar_division_no || '-' || o.customer_no as customer_key,
  max(c.customer_name) as customer_name,
  coalesce(nullif(max(c.customer_rollup), ''), max(c.customer_name)) as account,
  coalesce(nullif(max(c.customer_segment), ''), 'Unassigned') as segment,
  max(d.ar_division_desc) as division,
  max(c.salesperson_name) as salesperson,
  max(c.terms_code) as terms,
  round(sum(o.balance), 2) as total,
  round(sum(iff(o.dpd <= 0, o.balance, 0)), 2) as current_amt,
  round(sum(iff(o.dpd between 1 and 30, o.balance, 0)), 2) as d1_30,
  round(sum(iff(o.dpd between 31 and 60, o.balance, 0)), 2) as d31_60,
  round(sum(iff(o.dpd between 61 and 90, o.balance, 0)), 2) as d61_90,
  round(sum(iff(o.dpd > 90, o.balance, 0)), 2) as d90_plus,
  count(*) as open_docs,
  max(o.dpd) as oldest_dpd
from o
left join ANALYTICS.ANALYTICS_CORE.DIM_CUSTOMER_V2 c on c.ar_division_no = o.ar_division_no and c.customer_no = o.customer_no
left join ANALYTICS.ANALYTICS_CORE.DIM_AR_DIVISION d on d.ar_division_no = o.ar_division_no
group by 1
order by total desc`,

  ap_aging: `with o as (
  select i.ap_division_no, i.vendor_no, i.balance, i.hold_payment,
    datediff(day, coalesce(i.invoice_due_date, i.invoice_date), current_date()) as dpd
  from ANALYTICS.ANALYTICS_STAGING.STG_AP_OPEN_INVOICE i
  where coalesce(i._fivetran_deleted, false) = false and i.balance <> 0
)
select o.ap_division_no || '-' || o.vendor_no as vendor_key,
  coalesce(max(v.vendor_name), o.ap_division_no || '-' || o.vendor_no) as vendor_name,
  round(sum(o.balance), 2) as total,
  round(sum(iff(o.dpd <= 0, o.balance, 0)), 2) as current_amt,
  round(sum(iff(o.dpd between 1 and 30, o.balance, 0)), 2) as d1_30,
  round(sum(iff(o.dpd between 31 and 60, o.balance, 0)), 2) as d31_60,
  round(sum(iff(o.dpd between 61 and 90, o.balance, 0)), 2) as d61_90,
  round(sum(iff(o.dpd > 90, o.balance, 0)), 2) as d90_plus,
  round(sum(iff(o.hold_payment = 'Y', o.balance, 0)), 2) as on_hold,
  count(*) as open_docs,
  max(o.dpd) as oldest_dpd
from o
left join ANALYTICS.ANALYTICS_CORE.DIM_VENDOR v on v.ap_division_no = o.ap_division_no and v.vendor_no = o.vendor_no
group by o.ap_division_no, o.vendor_no
order by total desc`,

  fulfillment: `with f as (
  select date_trunc('month', order_date) as m,
    ${REGION('ar_division_no')} as region,
    case when ship_via ilike 'DELIVERY%' then 'DSD delivery' when ship_via ilike 'PICKUP%' then 'Customer pickup' else 'Carrier / other' end as channel,
    greatest(coalesce(promise_date, order_date), order_date) as due0,
    first_invoice_date, is_complete_fill, quantity_ordered_revised_cases as ord_cs, quantity_shipped_cases as shp_cs, cases_shorted_vs_revised as short_cs, short_cause
  from ANALYTICS.ANALYTICS_CORE.FCT_ORDER_FULFILLMENT
  where is_countable_for_fill
    and order_date >= dateadd(month, -37, date_trunc('month', current_date()))
    and order_date < current_date()
), g as (
  select *, case dayname(dateadd(day, 1, due0)) when 'Sat' then dateadd(day, 3, due0) when 'Sun' then dateadd(day, 2, due0) else dateadd(day, 1, due0) end as due
  from f
)
select to_char(m, 'YYYY-MM-DD') as month, region, channel,
  count(*) as lines,
  sum(iff(is_complete_fill, 1, 0)) as lines_complete,
  sum(iff(first_invoice_date is not null and first_invoice_date <= due, 1, 0)) as lines_on_time,
  sum(iff(is_complete_fill and first_invoice_date is not null and first_invoice_date <= due, 1, 0)) as lines_otif,
  round(sum(ord_cs), 1) as cases_ordered,
  round(sum(shp_cs), 1) as cases_shipped,
  round(sum(iff(short_cause = 'stockout', short_cs, 0)), 1) as cases_short_stockout,
  round(sum(short_cs), 1) as cases_short
from g
group by 1, 2, 3
order by 1, 2, 3`,

  ship_daily: `with s as (
  select transaction_date as d,
    ${REGION('ar_division_no')} as region,
    count(*) as lines, count(distinct invoice_no) as invoices, sum(quantity_shipped_cases) as cases, sum(net_revenue_line) as revenue
  from ANALYTICS.ANALYTICS_CORE.MART_REVENUE_DAILY
  where invoice_type = 'IN' and revenue_component = 'MERCHANDISE' and is_real_sku = 1
    and transaction_date >= dateadd(month, -37, date_trunc('month', current_date())) and transaction_date <= current_date()
  group by 1, 2
), r as (
  select return_date as d,
    ${REGION('ar_division_no')} as region,
    count(*) as return_lines, sum(returned_cases_abs) as returned_cases, sum(return_amount_abs) as returned_amount
  from ANALYTICS.ANALYTICS_CORE.FCT_CUSTOMER_RETURNS
  where is_product_return and return_date >= dateadd(month, -37, date_trunc('month', current_date())) and return_date <= current_date()
  group by 1, 2
)
select to_char(coalesce(s.d, r.d), 'YYYY-MM-DD') as day, coalesce(s.region, r.region) as region,
  coalesce(s.lines, 0) as lines, coalesce(s.invoices, 0) as invoices, round(coalesce(s.cases, 0), 1) as cases, round(coalesce(s.revenue, 0), 2) as revenue,
  coalesce(r.return_lines, 0) as return_lines, round(coalesce(r.returned_cases, 0), 1) as returned_cases, round(coalesce(r.returned_amount, 0), 2) as returned_amount
from s full outer join r on r.d = s.d and r.region = s.region
order by 1, 2`,

  inv_adjust: `with ip as (
  select date_trunc('month', transaction_date) as m, warehouse_code, item_code, sum(extended_cost) as net_cost, count(*) as lines
  from ANALYTICS.ANALYTICS_STAGING.STG_IM_ITEM_TRANSACTION_HISTORY
  where coalesce(_fivetran_deleted, false) = false and transaction_code = 'IP'
    and transaction_date >= dateadd(month, -37, date_trunc('month', current_date())) and transaction_date <= current_date()
  group by 1, 2, 3
), iss as (
  select date_trunc('month', transaction_date) as m, warehouse_code,
    case when transaction_code = 'II' and im_transaction_entry_comment ilike any ('%sample%', '%muestra%', '%training%', '%trip%', '%POG%', '%event%', '%donat%', '%promo%') then 'Samples & marketing'
         when transaction_code = 'II' then 'Write-off' else 'Other adjustment' end as category,
    count(*) as lines, sum(extended_cost) as net_cost
  from ANALYTICS.ANALYTICS_STAGING.STG_IM_ITEM_TRANSACTION_HISTORY
  where coalesce(_fivetran_deleted, false) = false and transaction_code in ('II', 'IA')
    and transaction_date >= dateadd(month, -37, date_trunc('month', current_date())) and transaction_date <= current_date()
  group by 1, 2, 3
), u as (
  select m, warehouse_code, category, lines, net_cost, 0 as items_counted, 0 as items_accurate, 0 as abs_count_variance from iss
  union all
  select m, warehouse_code, 'Count variance', sum(lines), sum(net_cost), count(*), sum(iff(abs(net_cost) <= 50, 1, 0)), sum(abs(net_cost)) from ip group by 1, 2
)
select to_char(m, 'YYYY-MM-DD') as month, warehouse_code,
  case when warehouse_code in ('100','901','998') then 'Dallas' else 'Houston' end as region,
  category, sum(lines) as lines, round(sum(net_cost), 2) as net_cost,
  sum(items_counted) as items_counted, sum(items_accurate) as items_within_50, round(sum(abs_count_variance), 2) as abs_count_variance
from u group by 1, 2, 3, 4 order by 1, 2, 4`,

  inv_health: `with last_day as (
  select date_trunc('month', snapshot_date) as m, max(snapshot_date) as d
  from ANALYTICS.ANALYTICS_CORE.MART_INVENTORY_HEALTH_DAILY group by 1
), h as (
  select l.m, h.warehouse_code, h.item_code, h.inventory_value, h.lot_qty_on_hand, h.avg_daily_usage, h.days_inventory_on_hand,
    h.at_risk_value, h.value_expiring_90, h.value_already_expired
  from ANALYTICS.ANALYTICS_CORE.MART_INVENTORY_HEALTH_DAILY h join last_day l on l.d = h.snapshot_date
)
select to_char(h.m, 'YYYY-MM-DD') as month, h.warehouse_code, coalesce(w.warehouse_name, h.warehouse_code) as warehouse_name,
  case when h.warehouse_code in ('100','901','998') then 'Dallas' else 'Houston' end as region,
  count(*) as skus,
  round(sum(h.inventory_value), 2) as inventory_value,
  round(sum(h.lot_qty_on_hand), 1) as qty_on_hand,
  round(sum(h.avg_daily_usage * coalesce(h.inventory_value / nullif(h.lot_qty_on_hand, 0), 0)), 2) as daily_usage_value,
  round(sum(iff(h.days_inventory_on_hand > 90 or (coalesce(h.avg_daily_usage, 0) = 0 and h.inventory_value > 0), h.inventory_value, 0)), 2) as value_doh_over_90,
  round(sum(iff(h.days_inventory_on_hand between 61 and 90, h.inventory_value, 0)), 2) as value_doh_61_90,
  round(sum(h.at_risk_value), 2) as at_risk_value,
  round(sum(h.value_expiring_90), 2) as value_expiring_90,
  round(sum(h.value_already_expired), 2) as value_expired
from h left join ANALYTICS.ANALYTICS_CORE.DIM_WAREHOUSE w on w.warehouse_code = h.warehouse_code
where h.inventory_value <> 0 or h.lot_qty_on_hand <> 0
group by 1, 2, 3, 4
order by 1, 2`,

  inv_items: `select h.item_code, max(i.udf_mlycha_description) as description, max(coalesce(nullif(i.product_category_desc, ''), 'Unassigned')) as category,
  h.warehouse_code, max(coalesce(w.warehouse_name, h.warehouse_code)) as warehouse_name,
  round(sum(h.inventory_value), 2) as inventory_value, round(sum(h.lot_qty_on_hand), 1) as qty_on_hand,
  round(max(h.avg_daily_usage), 3) as avg_daily_usage, round(max(h.days_inventory_on_hand), 1) as days_on_hand,
  round(sum(h.at_risk_value), 2) as at_risk_value, round(sum(h.value_expiring_90), 2) as value_expiring_90, round(sum(h.value_already_expired), 2) as value_expired,
  to_char(max(h.snapshot_date), 'YYYY-MM-DD') as snapshot_date
from ANALYTICS.ANALYTICS_CORE.MART_INVENTORY_HEALTH_DAILY h
left join ANALYTICS.ANALYTICS_CORE.DIM_ITEM_V2 i on i.item_code = h.item_code
left join ANALYTICS.ANALYTICS_CORE.DIM_WAREHOUSE w on w.warehouse_code = h.warehouse_code
where h.snapshot_date = (select max(snapshot_date) from ANALYTICS.ANALYTICS_CORE.MART_INVENTORY_HEALTH_DAILY)
  and (h.inventory_value <> 0 or h.lot_qty_on_hand <> 0)
group by h.item_code, h.warehouse_code
order by inventory_value desc
limit 800`,

  deliveries: `select to_char(date_trunc('month', ro.route_date), 'YYYY-MM-DD') as month,
  count(distinct ro.route_id) as routes,
  count(distinct ro.route_date) as route_days,
  sum(iff(coalesce(rs.stop_state, '') not in ('skipped', 'unassigned'), 1, 0)) as stops,
  sum(iff(rs.stop_state = 'skipped', 1, 0)) as skipped_stops,
  round(sum(coalesce(rs.actual_miles_to_stop, rs.planned_miles_to_stop, 0)), 0) as miles,
  round(sum(coalesce(rs.dwell_minutes, 0)), 0) as dwell_minutes
from ANALYTICS.ANALYTICS_STAGING.STG_SAMSARA_ROUTES ro
join ANALYTICS.ANALYTICS_STAGING.STG_SAMSARA_ROUTE_STOPS rs on rs.route_id = ro.route_id
where ro.route_date >= dateadd(month, -37, date_trunc('month', current_date())) and ro.route_date <= current_date()
group by 1 order by 1`,

  sales_monthly: `with l as (
  select date_trunc('month', m.transaction_date) as mth,
    ${REGION('m.ar_division_no')} as region,
    coalesce(nullif(c.customer_segment, ''), 'Unassigned') as segment,
    m.net_revenue, m.gm_reported, m.gm_pre_alloc, r.quantity_shipped_cases as cases
  from ANALYTICS.ANALYTICS_CORE.MART_MARGIN_DAILY m
  left join ANALYTICS.ANALYTICS_CORE.MART_REVENUE_DAILY r on r.invoice_line_sk = m.invoice_line_sk and r.revenue_component = 'MERCHANDISE'
  left join ANALYTICS.ANALYTICS_CORE.DIM_CUSTOMER_V2 c on c.ar_division_no = m.ar_division_no and c.customer_no = m.customer_no
  where m.transaction_date >= dateadd(month, -37, date_trunc('month', current_date())) and m.transaction_date <= current_date()
)
select to_char(mth, 'YYYY-MM-DD') as month, region, segment,
  round(sum(net_revenue), 2) as revenue, round(sum(gm_reported), 2) as gm, round(sum(gm_pre_alloc), 2) as gm_pre_alloc,
  round(sum(coalesce(cases, 0)), 1) as cases, count(*) as lines
from l group by 1, 2, 3 order by 1, 2, 3`,

  sales_cat: `with l as (
  select date_trunc('month', m.transaction_date) as mth,
    ${REGION('m.ar_division_no')} as region,
    coalesce(nullif(i.product_category_desc, ''), 'Unassigned') as category,
    m.net_revenue, m.gm_reported, m.gm_pre_alloc, r.quantity_shipped_cases as cases
  from ANALYTICS.ANALYTICS_CORE.MART_MARGIN_DAILY m
  left join ANALYTICS.ANALYTICS_CORE.MART_REVENUE_DAILY r on r.invoice_line_sk = m.invoice_line_sk and r.revenue_component = 'MERCHANDISE'
  left join ANALYTICS.ANALYTICS_CORE.DIM_ITEM_V2 i on i.item_code = m.item_code
  where m.transaction_date >= dateadd(month, -37, date_trunc('month', current_date())) and m.transaction_date <= current_date()
)
select to_char(mth, 'YYYY-MM-DD') as month, region, category,
  round(sum(net_revenue), 2) as revenue, round(sum(gm_reported), 2) as gm, round(sum(gm_pre_alloc), 2) as gm_pre_alloc,
  round(sum(coalesce(cases, 0)), 1) as cases, count(*) as lines
from l group by 1, 2, 3 order by 1, 2, 3`,

  sales_counts: `with l as (
  select date_trunc('month', m.transaction_date) as mth,
    ${REGION('m.ar_division_no')} as region,
    coalesce(nullif(c.customer_segment, ''), 'Unassigned') as segment,
    coalesce(nullif(c.customer_rollup, ''), c.customer_name, m.customer_no) as account,
    m.ar_division_no || '-' || m.customer_no as customer_key, m.invoice_no, m.item_code
  from ANALYTICS.ANALYTICS_CORE.MART_MARGIN_DAILY m
  left join ANALYTICS.ANALYTICS_CORE.DIM_CUSTOMER_V2 c on c.ar_division_no = m.ar_division_no and c.customer_no = m.customer_no
  where m.transaction_date >= dateadd(month, -37, date_trunc('month', current_date())) and m.transaction_date <= current_date()
    and m.invoice_type = 'IN' and m.net_revenue > 0
)
select to_char(mth, 'YYYY-MM-DD') as month,
  iff(grouping(region) = 1, 'All', region) as region,
  iff(grouping(segment) = 1, 'All', segment) as segment,
  count(distinct account) as active_accounts,
  count(distinct customer_key) as active_customers,
  count(distinct invoice_no) as invoices,
  count(distinct item_code) as active_skus
from l
group by grouping sets ((mth, region, segment), (mth, region), (mth, segment), (mth))
order by 1, 2, 3`,

  price_sens: `with mth as (
  select m.item_code, date_trunc('month', m.transaction_date) as mth, sum(m.net_revenue) as rev, sum(r.quantity_shipped_cases) as cases
  from ANALYTICS.ANALYTICS_CORE.MART_MARGIN_DAILY m
  join ANALYTICS.ANALYTICS_CORE.MART_REVENUE_DAILY r on r.invoice_line_sk = m.invoice_line_sk and r.revenue_component = 'MERCHANDISE'
  where m.invoice_type = 'IN' and m.transaction_date >= dateadd(month, -24, date_trunc('month', current_date())) and m.transaction_date < date_trunc('month', current_date())
  group by 1, 2
  having sum(r.quantity_shipped_cases) > 0 and sum(m.net_revenue) > 0
), x as (
  select item_code, mth, rev, cases, rev / cases as price, ln(rev / cases) as lp, ln(cases) as lq,
    iff(mth >= dateadd(month, -12, date_trunc('month', current_date())), 1, 0) as is_l12
  from mth
)
select x.item_code, max(i.udf_mlycha_description) as description, max(coalesce(nullif(i.product_category_desc, ''), 'Unassigned')) as category,
  count(*) as months,
  round(sum(rev), 2) as revenue_24m,
  round(sum(iff(is_l12 = 1, rev, 0)) / nullif(sum(iff(is_l12 = 1, cases, 0)), 0), 4) as price_l12m,
  round(sum(iff(is_l12 = 0, rev, 0)) / nullif(sum(iff(is_l12 = 0, cases, 0)), 0), 4) as price_p12m,
  round(sum(iff(is_l12 = 1, cases, 0)), 1) as cases_l12m,
  round(sum(iff(is_l12 = 0, cases, 0)), 1) as cases_p12m,
  round(regr_slope(lq, lp), 3) as elasticity,
  round(regr_r2(lq, lp), 3) as r2,
  round(stddev(lp), 4) as price_volatility
from x left join ANALYTICS.ANALYTICS_CORE.DIM_ITEM_V2 i on i.item_code = x.item_code
group by x.item_code
having count(*) >= 12
order by revenue_24m desc
limit 300`,

  // Per account per month. Stores and orders are distinct within a month; a multi-month window sums orders
  // and takes the largest monthly store count (distinct stores across months are not additive).
  accounts_monthly: `with cust as (
  select ar_division_no, customer_no, ar_division_no || '-' || customer_no as customer_key,
    coalesce(nullif(customer_rollup, ''), customer_name, customer_no) as account,
    coalesce(nullif(customer_segment, ''), 'Unassigned') as segment, salesperson_name
  from ANALYTICS.ANALYTICS_CORE.DIM_CUSTOMER_V2
), s as (
  select c.account, date_trunc('month', m.transaction_date) as mth,
    sum(m.net_revenue) as revenue, sum(m.gm_reported) as gm, sum(m.gm_pre_alloc) as gm_pre_alloc,
    sum(coalesce(r.quantity_shipped_cases, 0)) as cases,
    count(distinct iff(m.invoice_type = 'IN', m.invoice_no, null)) as invoices,
    count(distinct iff(m.invoice_type = 'IN', m.ar_division_no || '-' || m.customer_no, null)) as ship_tos,
    max(iff(m.invoice_type = 'IN', m.transaction_date, null)) as last_invoice_date,
    mode(c.segment) as segment, mode(c.salesperson_name) as salesperson,
    mode(${REGION('m.ar_division_no')}) as region
  from ANALYTICS.ANALYTICS_CORE.MART_MARGIN_DAILY m
  left join ANALYTICS.ANALYTICS_CORE.MART_REVENUE_DAILY r on r.invoice_line_sk = m.invoice_line_sk and r.revenue_component = 'MERCHANDISE'
  join cust c on c.ar_division_no = m.ar_division_no and c.customer_no = m.customer_no
  where m.transaction_date >= /*start*/dateadd(month, -37, date_trunc('month', current_date())) and m.transaction_date <= /*end*/current_date()
  group by 1, 2
), f as (
  select c.account, date_trunc('month', fp.ar_invoice_date) as mth,
    sum(fp.customer_freight_charge) as freight_billed, sum(fp.actual_vendor_freight_out) as freight_cost
  from ANALYTICS.ANALYTICS_CORE.MART_FREIGHT_PROFITABILITY fp
  join cust c on c.ar_division_no = fp.ar_division_no and c.customer_no = fp.customer_no
  where fp.ar_invoice_date >= /*start*/dateadd(month, -37, date_trunc('month', current_date())) and fp.ar_invoice_date <= /*end*/current_date()
  group by 1, 2
), st as (
  select c.account, date_trunc('month', ro.route_date) as mth, count(*) as stops, sum(coalesce(rs.dwell_minutes, 0)) as dwell_minutes
  from ANALYTICS.ANALYTICS_STAGING.STG_SAMSARA_ROUTE_STOPS rs
  join ANALYTICS.ANALYTICS_STAGING.STG_SAMSARA_ROUTES ro on ro.route_id = rs.route_id
  join ANALYTICS.ANALYTICS_CORE.INT_SAMSARA_PLACE_CUSTOMER_MATCH pm on pm.place_id = rs.place_id and pm.confidence in ('HIGH', 'MEDIUM') and not coalesce(pm.is_duplicate_to_remove, false)
  join cust c on c.customer_key = pm.sage_customer_key
  where ro.route_date >= /*start*/dateadd(month, -37, date_trunc('month', current_date())) and ro.route_date <= /*end*/current_date() and coalesce(rs.stop_state, '') not in ('skipped', 'unassigned')
  group by 1, 2
)
select left(md5(s.account), 12) as account_id, s.account, to_char(s.mth, 'YYYY-MM-DD') as month,
  s.segment, s.region, s.salesperson,
  round(s.revenue, 2) as revenue, round(s.gm, 2) as gm, round(s.gm_pre_alloc, 2) as gm_pre_alloc, round(s.cases, 1) as cases,
  s.invoices, s.ship_tos, to_char(s.last_invoice_date, 'YYYY-MM-DD') as last_invoice_date,
  round(coalesce(f.freight_billed, 0), 2) as freight_billed, round(coalesce(f.freight_cost, 0), 2) as freight_cost,
  coalesce(st.stops, 0) as stops, round(coalesce(st.dwell_minutes, 0), 0) as dwell_minutes
from s left join f on f.account = s.account and f.mth = s.mth left join st on st.account = s.account and st.mth = s.mth
where s.revenue <> 0 or coalesce(st.stops, 0) <> 0
order by 3, 7 desc`,

  // Per item per month. "Stores" = ship-tos buying the item in the month.
  items_monthly: `select m.item_code, to_char(date_trunc('month', m.transaction_date), 'YYYY-MM-DD') as month,
  max(i.udf_mlycha_description) as description, max(coalesce(nullif(i.product_category_desc, ''), 'Unassigned')) as category,
  round(sum(m.net_revenue), 2) as revenue, round(sum(m.gm_reported), 2) as gm,
  round(sum(coalesce(r.quantity_shipped_cases, 0)), 1) as cases,
  count(distinct iff(m.invoice_type = 'IN' and coalesce(r.quantity_shipped_cases, 0) > 0, m.ar_division_no || '-' || m.customer_no, null)) as stores
from ANALYTICS.ANALYTICS_CORE.MART_MARGIN_DAILY m
left join ANALYTICS.ANALYTICS_CORE.MART_REVENUE_DAILY r on r.invoice_line_sk = m.invoice_line_sk and r.revenue_component = 'MERCHANDISE'
left join ANALYTICS.ANALYTICS_CORE.DIM_ITEM_V2 i on i.item_code = m.item_code
where m.transaction_date >= /*start*/dateadd(month, -37, date_trunc('month', current_date())) and m.transaction_date <= /*end*/current_date()
group by 1, 2
having sum(m.net_revenue) <> 0
order by 2, 5 desc`,

  // Fill, on time and OTIF per account per month (accounts with at least 5 countable lines in the month).
  fill_accounts_monthly: `with f as (
  select coalesce(nullif(c.customer_rollup, ''), c.customer_name, o.customer_no) as account,
    coalesce(nullif(c.customer_segment, ''), 'Unassigned') as segment,
    date_trunc('month', o.order_date) as mth,
    greatest(coalesce(o.promise_date, o.order_date), o.order_date) as due0,
    o.first_invoice_date, o.is_complete_fill, o.quantity_ordered_revised_cases as ord_cs, o.quantity_shipped_cases as shp_cs, o.short_cause
  from ANALYTICS.ANALYTICS_CORE.FCT_ORDER_FULFILLMENT o
  left join ANALYTICS.ANALYTICS_CORE.DIM_CUSTOMER_V2 c on c.ar_division_no = o.ar_division_no and c.customer_no = o.customer_no
  where o.is_countable_for_fill and o.order_date >= /*start*/dateadd(month, -37, date_trunc('month', current_date())) and o.order_date < /*end*/current_date()
), g as (
  select *, case dayname(dateadd(day, 1, due0)) when 'Sat' then dateadd(day, 3, due0) when 'Sun' then dateadd(day, 2, due0) else dateadd(day, 1, due0) end as due from f
)
select account, to_char(mth, 'YYYY-MM-DD') as month, mode(segment) as segment, count(*) as lines,
  sum(iff(is_complete_fill, 1, 0)) as lines_complete,
  sum(iff(first_invoice_date is not null and first_invoice_date <= due, 1, 0)) as lines_on_time,
  sum(iff(is_complete_fill and first_invoice_date is not null and first_invoice_date <= due, 1, 0)) as lines_otif,
  round(sum(ord_cs), 1) as cases_ordered, round(sum(shp_cs), 1) as cases_shipped,
  round(sum(iff(short_cause = 'stockout', ord_cs - shp_cs, 0)), 1) as cases_short_stockout
from g group by account, mth having count(*) >= 5 order by 2, 4 desc`,
} as const;

export type SnowflakeDataset = keyof typeof QUERIES;
export const SNOWFLAKE_DATASETS = Object.keys(QUERIES) as SnowflakeDataset[];
