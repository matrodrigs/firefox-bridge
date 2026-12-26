import { registerNativeHost, unregisterNativeHost } from '../src/native-registration.ts';
import { loadRuntime, BASE_URL } from '../src/runtime.ts';
import { VERSION, PROTOCOL_VERSION } from '../src/version.ts';

if (process.argv.includes('--remove')) {
  await unregisterNativeHost();
  process.stdout.write(
    'Native connection removed. You can also remove the Firefox extension and MCP client entry.\n',
  );
} else {
  const result = await registerNativeHost();
  const { token } = await loadRuntime();
  const headers = { Authorization: `Bearer ${token}` };
  try {
    const response = await fetch(`${BASE_URL}/health`, {
      headers,
      signal: AbortSignal.timeout(1000),
    });
    const status = await response.json();
    if (
      response.ok &&
      status.service === 'firefox-bridge' &&
      (status.version !== VERSION ||
        status.protocolVersion !== PROTOCOL_VERSION ||
        status.localUploads !== true)
    ) {
      await fetch(`${BASE_URL}/shutdown`, {
        method: 'POST',
        headers,
        signal: AbortSignal.timeout(2000),
      });
      process.stdout.write('Stopped an older local bridge. The new host starts automatically.\n');
    }
  } catch {}

  process.stdout.write(
    `Native connection installed for this user.\n${result.manifestPath}\n\nInstall Fox Bridge in Firefox and enable access. It connects automatically; no pairing key is needed. Keep this folder in place.\n`,
  );
}
