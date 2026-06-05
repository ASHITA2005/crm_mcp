import './config.js'
import http                           from 'node:http'
import { McpServer }                  from '@modelcontextprotocol/sdk/server/mcp.js'
import { SSEServerTransport }         from '@modelcontextprotocol/sdk/server/sse.js'
import { verifyApiKey }               from './auth.js'
import { registerAnalyticsTools }     from './tools/analytics.js'
import { registerMessagingTools }     from './tools/messaging.js'

if (!process.env.MCP_API_KEY) {
  console.error('Environment variables check failed!')
  console.error('Available env keys:', Object.keys(process.env).filter(k => !/key|secret|pass|token/i.test(k)))
  throw new Error('MCP_API_KEY is a required environment variable.')
}

const server = new McpServer({
  name: 'brewboard-crm',
  version: '1.0.0',
})

registerAnalyticsTools(server)
registerMessagingTools(server)

// Keep track of active SSE transports keyed by session
const transports = {}

const httpServer = http.createServer(async (req, res) => {
  // Health check — no auth required (Railway uses this)
  if (req.url === '/health' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ status: 'ok', service: 'brewboard-crm-mcp' }))
  }

  // All other routes require API key
  if (!verifyApiKey(req)) {
    res.writeHead(401, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ error: 'Unauthorized' }))
  }

  // SSE connection — Gemini or other MCP clients connect here
  if (req.url === '/sse' && req.method === 'GET') {
    const transport = new SSEServerTransport('/message', res)
    transports[transport.sessionId] = transport
    res.on('close', () => { delete transports[transport.sessionId] })
    await server.connect(transport)
    return
  }

  // POST message endpoint — tool calls come in here
  if (req.url?.startsWith('/message') && req.method === 'POST') {
    const sessionId = new URL(req.url, 'http://localhost').searchParams.get('sessionId')
    const transport = transports[sessionId]
    if (!transport) {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ error: 'Session not found' }))
    }
    await transport.handlePostMessage(req, res)
    return
  }

  res.writeHead(404, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ error: 'Not found' }))
})

const port = process.env.PORT ?? 3000
httpServer.listen(port, () => {
  console.log(`brewboard-crm-mcp listening on port ${port}`)
  console.log(`SSE endpoint: http://localhost:${port}/sse`)
  console.log(`Health check: http://localhost:${port}/health`)
})
