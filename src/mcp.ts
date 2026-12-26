import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { connectBroker } from './connection.ts';
import { errorInfo } from './errors.ts';
import { createMcpServer } from './mcp-server.ts';

async function main() {
  let connection: ReturnType<typeof connectBroker> | undefined;

  async function rpc(name: string, args: Record<string, unknown>) {
    const pending = (connection ??= connectBroker());
    try {
      const call = await pending;
      return await call(name, args);
    } catch (error) {
      const { details } = errorInfo(error);
      if (
        connection === pending &&
        (!details || ('code' in details && details.code === 'VERSION_MISMATCH'))
      ) {
        connection = undefined;
      }

      throw error;
    }
  }

  await createMcpServer(rpc).connect(new StdioServerTransport());
}

main().catch((error) => {
  process.stderr.write('Firefox Bridge: ' + error.message + '\n');
  process.exitCode = 1;
});
