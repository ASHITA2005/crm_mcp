import { z }         from 'zod'
import { supabase }  from '../db.js'

// Shared date range schema used by all analytics tools
const DateRange = {
  start_date: z.string().describe('Start date in ISO format, e.g. 2026-05-01'),
  end_date:   z.string().describe('End date in ISO format, e.g. 2026-05-31'),
}

// Helper: end of day timestamp
const eod = (d) => `${d}T23:59:59.999Z`

// Helper to calculate order revenue from the JSONB items array
function getOrderTotal(order) {
  if (!order.items || !Array.isArray(order.items)) return 0
  return order.items.reduce((sum, item) => sum + (Number(item.price ?? 0) * Number(item.quantity ?? 0)), 0)
}

// Helper to convert UTC date to IST date object for timezone accurate grouping
function toIstDate(dateStr) {
  const utcDate = new Date(dateStr)
  // Add 5 hours and 30 minutes to get Indian Standard Time (IST)
  return new Date(utcDate.getTime() + 5.5 * 60 * 60 * 1000)
}

export function registerAnalyticsTools(server) {

  // ── TOOL 1: Revenue Summary ──────────────────────────────────────────────
  server.tool(
    'get_revenue_summary',
    'Total revenue, order count, average order value, and completion rate for a date range. All amounts in INR.',
    DateRange,
    async ({ start_date, end_date }) => {
      const { data, error } = await supabase
        .from('brewboard_orders')
        .select('items, status, created_at')
        .gte('created_at', start_date)
        .lte('created_at', eod(end_date))

      if (error) throw new Error(`Supabase error: ${error.message}`)

      const total      = data.length
      const completed  = data.filter(o => o.status === 'complete')
      const revenue    = completed.reduce((s, o) => s + getOrderTotal(o), 0)
      const aov        = completed.length > 0 ? revenue / completed.length : 0

      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            date_range:              { start_date, end_date },
            total_orders:            total,
            completed_orders:        completed.length,
            pending_orders:          total - completed.length,
            total_revenue_inr:       Math.round(revenue * 100) / 100,
            average_order_value_inr: Math.round(aov * 100) / 100,
            completion_rate_pct:     total > 0 ? Math.round((completed.length / total) * 100) : 0,
          }, null, 2)
        }]
      }
    }
  )

  // ── TOOL 2: Peak Hours ───────────────────────────────────────────────────
  server.tool(
    'get_peak_hours',
    'Order count and revenue grouped by hour of day (0–23) for a date range. Useful for staffing decisions.',
    DateRange,
    async ({ start_date, end_date }) => {
      const { data, error } = await supabase
        .from('brewboard_orders')
        .select('created_at, items, status')
        .gte('created_at', start_date)
        .lte('created_at', eod(end_date))

      if (error) throw new Error(`Supabase error: ${error.message}`)

      // Group by hour of day (IST = UTC+5:30)
      const hours = Array.from({ length: 24 }, (_, h) => ({
        hour: h,
        label: `${String(h).padStart(2, '0')}:00`,
        order_count: 0,
        revenue_inr: 0,
      }))

      for (const order of data) {
        const istDate = toIstDate(order.created_at)
        const istHour = istDate.getUTCHours()
        
        hours[istHour].order_count++
        if (order.status === 'complete') {
          hours[istHour].revenue_inr += getOrderTotal(order)
        }
      }

      // Round revenue
      hours.forEach(h => { h.revenue_inr = Math.round(h.revenue_inr * 100) / 100 })

      // Sort by busiest hours
      const sorted = [...hours].sort((a, b) => b.order_count - a.order_count)

      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            date_range:   { start_date, end_date },
            timezone:     'IST (UTC+5:30)',
            peak_hour:    sorted[0]?.label,
            hours_ranked: sorted.slice(0, 10),
            all_hours:    hours,
          }, null, 2)
        }]
      }
    }
  )

  // ── TOOL 3: Orders by Table ──────────────────────────────────────────────
  server.tool(
    'get_orders_by_table',
    'Order count and revenue per table number for a date range. No customer names — table numbers only.',
    DateRange,
    async ({ start_date, end_date }) => {
      // Join brewboard_orders → brewboard_table_sessions to get table_number
      const { data, error } = await supabase
        .from('brewboard_orders')
        .select(`
          items,
          status,
          brewboard_table_sessions!inner(table_number)
        `)
        .gte('created_at', start_date)
        .lte('created_at', eod(end_date))

      if (error) throw new Error(`Supabase error: ${error.message}`)

      const byTable = {}
      for (const order of data) {
        const num = order.brewboard_table_sessions?.table_number ?? 'unknown'
        if (!byTable[num]) byTable[num] = { table_number: num, order_count: 0, revenue_inr: 0 }
        byTable[num].order_count++
        if (order.status === 'complete') {
          byTable[num].revenue_inr += getOrderTotal(order)
        }
      }

      const rows = Object.values(byTable)
        .map(r => ({ ...r, revenue_inr: Math.round(r.revenue_inr * 100) / 100 }))
        .sort((a, b) => b.revenue_inr - a.revenue_inr)

      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            date_range:   { start_date, end_date },
            table_count:  rows.length,
            tables:       rows,
          }, null, 2)
        }]
      }
    }
  )

  // ── TOOL 4: Most Ordered Items ───────────────────────────────────────────
  server.tool(
    'get_most_ordered_items',
    'Top menu items by quantity sold for a date range. Returns item name, category, quantity, and revenue.',
    {
      ...DateRange,
      limit: z.number().int().min(1).max(50).default(10).describe('Number of top items to return (default 10)'),
    },
    async ({ start_date, end_date, limit }) => {
      const { data: orders, error } = await supabase
        .from('brewboard_orders')
        .select('items, status, created_at')
        .gte('created_at', start_date)
        .lte('created_at', eod(end_date))

      if (error) throw new Error(`Supabase error: ${error.message}`)

      // Retrieve all menu items to create a name-to-category mapping
      const { data: menuItems, error: menuError } = await supabase
        .from('brewboard_menu_items')
        .select('name, category')

      if (menuError) throw new Error(`Supabase error: ${menuError.message}`)

      const categoryMap = {}
      if (menuItems) {
        for (const item of menuItems) {
          categoryMap[item.name] = item.category
        }
      }

      const byItem = {}
      for (const order of orders) {
        if (!order.items || !Array.isArray(order.items)) continue
        for (const item of order.items) {
          const name = item.name ?? 'unknown'
          const cat  = categoryMap[name] ?? 'unknown'
          const qty  = Number(item.quantity ?? 0)
          const price = Number(item.price ?? 0)

          if (!byItem[name]) {
            byItem[name] = { name, category: cat, total_quantity: 0, total_revenue_inr: 0 }
          }
          byItem[name].total_quantity += qty
          if (order.status === 'complete') {
            byItem[name].total_revenue_inr += qty * price
          }
        }
      }

      const rows = Object.values(byItem)
        .map(r => ({ ...r, total_revenue_inr: Math.round(r.total_revenue_inr * 100) / 100 }))
        .sort((a, b) => b.total_quantity - a.total_quantity)
        .slice(0, limit)

      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            date_range: { start_date, end_date },
            top_items:  rows,
          }, null, 2)
        }]
      }
    }
  )

  // ── TOOL 5: Busiest Days ─────────────────────────────────────────────────
  server.tool(
    'get_busiest_days',
    'Order count and revenue grouped by day of week (Monday–Sunday) for a date range.',
    DateRange,
    async ({ start_date, end_date }) => {
      const { data, error } = await supabase
        .from('brewboard_orders')
        .select('created_at, items, status')
        .gte('created_at', start_date)
        .lte('created_at', eod(end_date))

      if (error) throw new Error(`Supabase error: ${error.message}`)

      const dayNames = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']
      const days = dayNames.map(name => ({ day: name, order_count: 0, revenue_inr: 0 }))

      for (const order of data) {
        const istDate = toIstDate(order.created_at)
        const dow = istDate.getUTCDay()
        
        days[dow].order_count++
        if (order.status === 'complete') {
          days[dow].revenue_inr += getOrderTotal(order)
        }
      }

      days.forEach(d => { d.revenue_inr = Math.round(d.revenue_inr * 100) / 100 })

      const sorted = [...days].sort((a, b) => b.order_count - a.order_count)

      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            date_range:  { start_date, end_date },
            busiest_day: sorted[0]?.day,
            days_ranked: sorted,
          }, null, 2)
        }]
      }
    }
  )

  // ── TOOL 6: Table Turnover ───────────────────────────────────────────────
  server.tool(
    'get_table_turnover',
    'Average session duration in minutes per table number. Only counts closed sessions.',
    DateRange,
    async ({ start_date, end_date }) => {
      const { data, error } = await supabase
        .from('brewboard_table_sessions')
        .select('table_number, created_at, closed_at')
        .gte('created_at', start_date)
        .lte('created_at', eod(end_date))
        .eq('is_closed', true)
        .not('closed_at', 'is', null)

      if (error) throw new Error(`Supabase error: ${error.message}`)

      const byTable = {}
      for (const session of data) {
        const num      = session.table_number ?? 'unknown'
        const duration = (new Date(session.closed_at) - new Date(session.created_at)) / 60000
        if (!byTable[num]) byTable[num] = { table_number: num, session_count: 0, total_minutes: 0 }
        byTable[num].session_count++
        byTable[num].total_minutes += duration
      }

      const rows = Object.values(byTable).map(r => ({
        table_number:           r.table_number,
        session_count:          r.session_count,
        avg_duration_minutes:   Math.round((r.total_minutes / r.session_count) * 10) / 10,
      })).sort((a, b) => b.avg_duration_minutes - a.avg_duration_minutes)

      const allDurations = data.map(s =>
        (new Date(s.closed_at) - new Date(s.created_at)) / 60000
      )
      const globalAvg = allDurations.length > 0
        ? allDurations.reduce((a, b) => a + b, 0) / allDurations.length : 0

      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            date_range:               { start_date, end_date },
            total_closed_sessions:    data.length,
            global_avg_minutes:       Math.round(globalAvg * 10) / 10,
            by_table:                 rows,
          }, null, 2)
        }]
      }
    }
  )

  // ── TOOL 7: Average Order Value Trend ────────────────────────────────────
  server.tool(
    'get_average_order_value',
    'Daily average order value (AOV) trend for a date range. Shows how spend-per-order changes over time.',
    DateRange,
    async ({ start_date, end_date }) => {
      const { data, error } = await supabase
        .from('brewboard_orders')
        .select('created_at, items, status')
        .eq('status', 'complete')
        .gte('created_at', start_date)
        .lte('created_at', eod(end_date))
        .order('created_at', { ascending: true })

      if (error) throw new Error(`Supabase error: ${error.message}`)

      const byDay = {}
      for (const order of data) {
        const istDate = toIstDate(order.created_at)
        const day = istDate.toISOString().slice(0, 10)
        
        if (!byDay[day]) byDay[day] = { date: day, order_count: 0, total_revenue: 0 }
        byDay[day].order_count++
        byDay[day].total_revenue += getOrderTotal(order)
      }

      const trend = Object.values(byDay).map(d => ({
        date:                d.date,
        order_count:         d.order_count,
        total_revenue_inr:   Math.round(d.total_revenue * 100) / 100,
        aov_inr:             Math.round((d.total_revenue / d.order_count) * 100) / 100,
      }))

      const overallAOV = data.length > 0
        ? data.reduce((s, o) => s + getOrderTotal(o), 0) / data.length
        : 0

      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            date_range:          { start_date, end_date },
            overall_aov_inr:     Math.round(overallAOV * 100) / 100,
            total_orders:        data.length,
            daily_trend:         trend,
          }, null, 2)
        }]
      }
    }
  )

  // ── TOOL 8: Order Completion Time ────────────────────────────────────────
  server.tool(
    'get_order_completion_time',
    'Average time in minutes from order placed to status = complete. Measures kitchen efficiency.',
    DateRange,
    async ({ start_date, end_date }) => {
      const { data, error } = await supabase
        .from('brewboard_orders')
        .select('created_at, completed_at, status')
        .eq('status', 'complete')
        .not('completed_at', 'is', null)
        .gte('created_at', start_date)
        .lte('created_at', eod(end_date))

      if (error) throw new Error(`Supabase error: ${error.message}`)

      if (data.length === 0) {
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              date_range: { start_date, end_date },
              completed_orders: 0,
              message: 'No completed orders with completion timestamps in this range.',
            }, null, 2)
          }]
        }
      }

      const durations = data.map(o =>
        (new Date(o.completed_at) - new Date(o.created_at)) / 60000
      )

      durations.sort((a, b) => a - b)
      const avg    = durations.reduce((a, b) => a + b, 0) / durations.length
      const median = durations[Math.floor(durations.length / 2)]
      const p90    = durations[Math.floor(durations.length * 0.9)]

      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            date_range:             { start_date, end_date },
            completed_orders:       data.length,
            avg_minutes:            Math.round(avg * 10) / 10,
            median_minutes:         Math.round(median * 10) / 10,
            p90_minutes:            Math.round(p90 * 10) / 10,
            fastest_minutes:        Math.round(durations[0] * 10) / 10,
            slowest_minutes:        Math.round(durations[durations.length - 1] * 10) / 10,
          }, null, 2)
        }]
      }
    }
  )

} // end registerAnalyticsTools
