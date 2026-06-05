import { timingSafeEqual } from 'node:crypto'

export function verifyApiKey(req) {
  const header = req.headers['authorization'] ?? ''
  const token  = header.startsWith('Bearer ') ? header.slice(7) : ''
  const key    = process.env.MCP_API_KEY ?? ''
  if (!token || !key) return false
  if (token.length !== key.length) return false
  return timingSafeEqual(Buffer.from(token), Buffer.from(key))
}
