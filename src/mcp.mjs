import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer } from './mcp-server.mjs';
import { connectBroker } from './connection.mjs';

async function main() {
  let connection;
  async function rpc(name, args) {
    const pending = connection ??= connectBroker();
    try {
      const call = await pending;
      return await call(name, args);
    } catch (error) {
      if (connection === pending && (!error.details || error.details.code === 'VERSION_MISMATCH')) connection = undefined;
      throw error;
    }
  }
  await createMcpServer(rpc).connect(new StdioServerTransport());
}
main().catch(error => { process.stderr.write('Firefox Bridge: ' + error.message + '\n'); process.exitCode = 1; });
