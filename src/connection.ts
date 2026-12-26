import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';

import { loadRuntime, BASE_URL } from './runtime.ts';
import { VERSION, PROTOCOL_VERSION } from './version.ts';

export async function connectBroker() {
  const { token } = await loadRuntime();

  async function health() {
    let data;
    try {
      const response = await fetch(`${BASE_URL}/health`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(1000),
      });
      if (!response.ok) {
        return false;
      }
      data = await response.json();
    } catch {
      return false;
    }

    if (data?.service !== 'firefox-bridge') {
      return false;
    }

    if (data.version !== VERSION || data.protocolVersion !== PROTOCOL_VERSION) {
      throw Object.assign(
        new Error(
          'Run setup from the matching release, reload the extension and restart the MCP client.',
        ),
        { code: 'VERSION_MISMATCH' },
      );
    }

    return true;
  }

  if (!(await health())) {
    const entry = process.argv[1];
    if (!entry) {
      throw new Error('Missing bridge entry point.');
    }
    const child = spawn(process.execPath, [join(dirname(entry), 'broker.cjs')], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: process.env,
    });
    child.unref();
    let online = false;
    for (let i = 0; i < 40; i++) {
      if (await health()) {
        online = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    if (!online) {
      throw new Error(
        `Could not start the bridge at ${BASE_URL}. Check the port or restart the bridge after updating.`,
      );
    }
  }

  return async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    let response, data;
    try {
      response = await fetch(`${BASE_URL}/rpc`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-Firefox-Protocol': String(PROTOCOL_VERSION),
          'X-Firefox-Version': VERSION,
        },
        body: JSON.stringify({ name, args }),
        signal: AbortSignal.timeout(50000),
      });
      data = await response.json();
      if (
        !data ||
        (data.ok !== true && !data.error) ||
        (data.ok === true && !Object.hasOwn(data, 'result'))
      ) {
        throw new Error('Incomplete RPC response.');
      }
    } catch {
      throw Object.assign(
        new Error(
          'The broker response was lost or incomplete. Inspect the tab before repeating an action.',
        ),
        { code: 'OUTCOME_UNKNOWN' },
      );
    }

    if (!response.ok || data.ok === false) {
      throw Object.assign(new Error(data.error?.message ?? data.message ?? String(data.error)), {
        details:
          typeof data.error === 'object' ? data.error : { code: data.error, message: data.message },
      });
    }

    return data.result;
  };
}
