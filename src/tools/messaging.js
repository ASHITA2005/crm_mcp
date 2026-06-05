import { z }        from 'zod'
import { supabase } from '../db.js'

export function registerMessagingTools(server) {

  // ── TOOL 9: Send Revisit Message (SIMULATED) ─────────────────────────────
  server.tool(
    'send_revisit_message',
    [
      'Simulate a post-visit message to a customer who previously visited a specific table.',
      'Looks up the most recent closed session for the given table number on or before the visit date.',
      'Writes the message to the crm_messages table. Does NOT send a real email or SMS.',
      'PRIVACY: Returns only a confirmation — never returns the customer user_id, email, or name.',
    ].join(' '),
    {
      table_number: z.string().describe('Physical table number e.g. "5"'),
      visit_date:   z.string().describe('Date of the visit in ISO format e.g. 2026-06-01'),
      message_body: z.string().min(1).max(500).describe('The message to send to the customer'),
      subject:      z.string().max(100).optional().describe('Optional subject line'),
    },
    async ({ table_number, visit_date, message_body, subject }) => {
      // Step 1: Find the most recent closed session for this table on this date
      const dayStart = `${visit_date}T00:00:00.000Z`
      const dayEnd   = `${visit_date}T23:59:59.999Z`

      const { data: sessions, error: sessionError } = await supabase
        .from('brewboard_table_sessions')
        .select('id, created_at, closed_at')
        .eq('table_number', table_number)
        .gte('created_at', dayStart)
        .lte('created_at', dayEnd)
        .eq('is_closed', true)
        .not('closed_at', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1)

      if (sessionError) throw new Error(`Supabase error: ${sessionError.message}`)

      if (!sessions || sessions.length === 0) {
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              status:  'not_found',
              message: `No closed session found for table ${table_number} on ${visit_date}. The session may still be open or may not exist.`,
            }, null, 2)
          }]
        }
      }

      const session = sessions[0]

      // Step 2: Find one user who was part of this session using brewboard_user_sessions
      const { data: userSessions, error: userSessionError } = await supabase
        .from('brewboard_user_sessions')
        .select('user_id')
        .eq('table_session_id', session.id)
        .order('created_at', { ascending: true })
        .limit(1)

      if (userSessionError) throw new Error(`Supabase error: ${userSessionError.message}`)

      if (!userSessions || userSessions.length === 0) {
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              status:  'no_user',
              message: `Session found for table ${table_number} on ${visit_date} but no user registration was found in brewboard_user_sessions. Cannot send message.`,
            }, null, 2)
          }]
        }
      }

      const userId = userSessions[0].user_id

      // Step 3: Insert into crm_messages (user_id stored internally, never returned)
      const { data: msg, error: insertError } = await supabase
        .from('crm_messages')
        .insert({
          user_id:      userId,
          channel:      'simulated',
          subject:      subject ?? null,
          body:         message_body,
          triggered_by: 'mcp-crm',
        })
        .select('id, sent_at')
        .single()

      if (insertError) throw new Error(`Supabase error: ${insertError.message}`)

      // Step 4: Return confirmation — NO PII
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            status:        'simulated',
            message_id:    msg.id,
            sent_at:       msg.sent_at,
            table_number,
            visit_date,
            channel:       'simulated (no real delivery in v1)',
            note:          'Message stored in crm_messages table. Delivery channel not yet implemented.',
          }, null, 2)
        }]
      }
    }
  )

  // ── TOOL 10: Get Outreach History ─────────────────────────────────────────
  server.tool(
    'get_outreach_history',
    'Retrieve historical records of outreach messages dispatched to customers.',
    {
      start_date: z.string().optional().describe('Filter messages sent on or after this date (ISO format)'),
      end_date:   z.string().optional().describe('Filter messages sent on or before this date (ISO format)'),
      limit:      z.number().int().min(1).max(100).default(50).describe('Limit the number of records returned (default 50)'),
    },
    async ({ start_date, end_date, limit }) => {
      let query = supabase
        .from('crm_messages')
        .select('id, user_id, channel, subject, body, sent_at, triggered_by')

      if (start_date) {
        query = query.gte('sent_at', start_date)
      }
      if (end_date) {
        const eod = (d) => `${d}T23:59:59.999Z`
        query = query.lte('sent_at', eod(end_date))
      }

      const { data, error } = await query
        .order('sent_at', { ascending: false })
        .limit(limit)

      if (error) throw new Error(`Supabase error: ${error.message}`)

      return {
        content: [{
          type: 'text',
          text: JSON.stringify(data || [], null, 2)
        }]
      }
    }
  )

} // end registerMessagingTools
