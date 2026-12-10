import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

// Use Grafana's local MCP tools for both one-iteration validation and the measured runs.
export async function connectK6() {
  const server = spawn(process.env.K6_MCP_BIN || 'k6', ['x', 'mcp'], {
    cwd: fileURLToPath(new URL('../.local/', import.meta.url)),
    env: { ...process.env, K6_NO_USAGE_REPORT: 'true' },
    stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
  });
  const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
  let sequence = 0;
  server.on('error', error => server.stdout.destroy(error));
  const send = message => server.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  async function request(method, params) {
    const id = ++sequence;
    send({ id, method, params });
    while (true) {
      const line = await lines.next();
      if (line.done) throw new Error('k6 MCP closed before ' + method + ' returned');
      if (!line.value.startsWith('{')) continue;
      const response = JSON.parse(line.value);
      if (response.id !== id) continue;
      if (response.error) throw new Error(response.error.message);
      return response.result;
    }
  }
  const close = () => server.stdin.end();
  try {
    await request('initialize', { protocolVersion: '2025-03-26', capabilities: {},
      clientInfo: { name: 'opsdesk-local-benchmark', version: '1' } });
    send({ method: 'notifications/initialized' });
    async function tool(name, args = {}) {
      const reply = await request('tools/call', { name, arguments: args });
      const output = reply.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
      if (reply.isError) throw new Error(name + ': ' + output);
      return output;
    }
    return { close, tool, request };
  } catch (error) {
    close();
    throw error;
  }
}
