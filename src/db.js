import './config.js'
import { createClient } from '@supabase/supabase-js'
import ws from 'ws'

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY) {
  console.error('Environment variables check failed!')
  console.error('Available env keys:', Object.keys(process.env).filter(k => !/key|secret|pass|token/i.test(k)))
  throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY are required environment variables.')
}

export const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY,
  { 
    auth: { persistSession: false },
    realtime: { transport: ws }
  }
)

