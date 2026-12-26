import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, cp, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { basename, resolve, join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { createBroker } from '../src/broker.ts';
import { TOOLS } from '../src/contract.mjs';
import { registerNativeHost, unregisterNativeHost } from '../src/native-registration.ts';
import { startFirefox, stopFirefox, testDirectory } from './test-support.mjs';

const work = await testDirectory();
await mkdir(work, { recursive: true });
const runDir = await mkdtemp(join(work, 'e2e-'));
const dir = join(runDir, 'extension');
await cp('extension', dir, { recursive: true });
const token = randomBytes(32).toString('hex');
await writeFile(join(runDir, 'connection-key'), token);
const filePaths = [join(runDir, 'note.txt'), join(runDir, 'fixture.bin')];
const note = 'SYNTHETIC_UPLOAD_TEXT';
const binary = Buffer.alloc(6 * 1024 * 1024 + 37);

for (let i = 0; i < binary.length; i++) {
  binary[i] = i % 251;
}

await writeFile(filePaths[0], note);
await writeFile(filePaths[1], binary);
let chartPng;

const fixture = http.createServer((req, res) => {
  if (req.url === '/chart.png' && chartPng) {
    res.setHeader('Content-Type', 'image/png');
    return res.end(chartPng);
  }
  res.setHeader('Content-Type', 'text/html');
  if (req.url === '/upload') {
    return res.end(`<!doctype html><html lang="en"><body>
      <input type="file" hidden multiple aria-label="Attachments"><output>Waiting</output>
      <script>
        const input = document.querySelector('input');
        let events = '';
        input.oninput = () => { events += 'input'; };
        input.onchange = async () => {
          events += 'change';
          const [text, data] = input.files;
          const valid = input.files.length === 2 && text.name === 'note.txt' && text.type === 'text/plain' && text.size === ${note.length} &&
            data.name === 'fixture.bin' && data.type === 'application/octet-stream' && data.size === ${binary.length} &&
            await text.text() === '${note}' && new Uint8Array(await data.arrayBuffer()).every((byte, i) => byte === i % 251);
          document.querySelector('output').textContent = valid && events === 'inputchange' ? 'Upload verified' : 'Upload failed';
        };
      </script></body></html>`);
  }

  if (req.url === '/verify-chart') {
    return res.end(`<!doctype html><html lang="en"><body><script type="module">
      const image = new Image();
      image.src = '/chart.png';
      await image.decode();
      const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d');
      ctx.drawImage(image, 0, 0);
      const { data } = ctx.getImageData(0, 0, image.width, image.height);
      const colors = new Map([[0xd46939, 0], [0x31735d, 0], [0x497ba5, 0]]);
      for (let i = 0; i < data.length; i += 4) {
        const rgb = data[i] * 65536 + data[i + 1] * 256 + data[i + 2];
        if (colors.has(rgb)) colors.set(rgb, colors.get(rgb) + 1);
      }
      const [mon, tue, wed] = colors.values();
      document.body.append(tue > wed && wed > mon && mon > 100 ? 'Verified chart pixels' : 'Wrong chart pixels');
    </script></body></html>`);
  }

  if (req.url === '/chart') {
    return res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Activity chart</title>
      <style>body { margin: 32px; color: #172c35; font: 18px system-ui; } canvas { display: block; }</style>
      <h1>Daily activity</h1><canvas width="360" height="180"></canvas><script>
        const ctx = document.querySelector('canvas').getContext('2d');
        const bars = [[48, 70, '#d46939'], [148, 142, '#31735d'], [248, 96, '#497ba5']];
        ctx.font = '15px sans-serif';
        for (const [i, [x, height, color]] of bars.entries()) {
          ctx.fillStyle = color;
          ctx.fillRect(x, 152 - height, 56, height);
          ctx.fillStyle = '#172c35';
          ctx.fillText(['Mon', 'Tue', 'Wed'][i], x + 12, 174);
        }
      </script></html>`);
  }

  res.end(`<!doctype html><html lang="en"><head><title>Firefox MCP workflow</title></head><body><h1>Complete workflow</h1><label for="name">Name</label><input id="name"><button onclick="document.querySelector('h1').textContent='Confirmed'">Confirm</button>
    <input aria-label="${'a'.repeat(310)} accessible suffix" value="${'b'.repeat(1010)} field suffix">
    <p>${'Long page '.repeat(120)}End of text</p></body></html>`);
});

await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${fixture.address().port}`;
let broker = createBroker({ token, port: 0 });
const address = await broker.start();
const brokerOrigin = `http://127.0.0.1:${address.port}`;
const hostName = `io.github.matrodrigs.firefox_bridge_test_${randomBytes(6).toString('hex')}`;

await registerNativeHost({
  name: hostName,
  environment: { FIREFOX_BRIDGE_PORT: String(address.port), FIREFOX_BRIDGE_DATA_DIR: runDir },
});

const config = {
  policy: {
    enabled: true,
    defaultBrowse: 'ask',
    rules: { [origin]: { read: 'allow', interact: 'allow', navigate: 'allow', capture: 'allow' } },
  },
};

const original = (await readFile(join(dir, 'background.js'), 'utf8')).replaceAll(
  'io.github.matrodrigs.firefox_bridge',
  hostName,
);

await writeFile(
  join(dir, 'background.js'),
  `(async()=>{await browser.storage.local.set(${JSON.stringify(config)});\n${original}\n})();`,
);

const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));

manifest.content_security_policy = manifest.content_security_policy.replace(
  'http://127.0.0.1:39281',
  brokerOrigin,
);

await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
const child = startFirefox(dir);
let logs = '';

child.stdout.on('data', (data) => {
  logs += data;
});

child.stderr.on('data', (data) => {
  logs += data;
});

const client = new Client({ name: 'firefox-bridge-e2e', version: '1.0.0' });
const report = { checks: [] };

const call = async (name, args = {}) => {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) {
    throw new Error(JSON.stringify(result));
  }
  return result;
};

try {
  let connected = false;
  for (let i = 0; i < 100; i++) {
    const health = await (
      await fetch(`${brokerOrigin}/health`, { headers: { Authorization: `Bearer ${token}` } })
    ).json();
    if (health.extensionOnline) {
      connected = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  if (!connected) {
    throw new Error('The test extension did not connect to the broker.');
  }
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve('dist/mcp.cjs')],
      env: {
        ...process.env,
        FIREFOX_BRIDGE_DATA_DIR: runDir,
        FIREFOX_BRIDGE_PORT: String(address.port),
      },
      stderr: 'pipe',
    }),
  );
  const tools = await client.listTools();
  report.checks.push({ name: 'MCP discovers tools', ok: tools.tools.length === TOOLS.length });
  const status = JSON.parse((await call('firefox_status')).content[0].text);
  report.checks.push({
    name: 'Real extension preserves saved browsing rules and inherits debugging and upload defaults',
    ok:
      status.enabled === true &&
      status.defaultBrowse === 'ask' &&
      status.defaultDebug === 'allow' &&
      status.defaultUpload === 'allow',
  });
  const foreground = JSON.parse(
    (await call('firefox_open_tab', { url: `${origin}/foreground` })).content[0].text,
  );
  const tab = JSON.parse(
    (await call('firefox_open_tab', { url: `${origin}/page`, active: false })).content[0].text,
  );
  const resources = await client.listResources();
  const resource = resources.resources.find((item) => item.uri === `firefox://tab/${tab.id}`);
  const resourceRead = resource && (await client.readResource({ uri: resource.uri }));
  report.checks.push({
    name: 'Authorized tabs exposed and read as MCP resources',
    ok: Boolean(resourceRead?.contents[0]?.text.includes('Complete workflow')),
  });
  const read = JSON.parse(
    (await call('firefox_read_page', { tabId: tab.id, maxChars: 1000 })).content[0].text,
  );
  const more = JSON.parse(
    (await call('firefox_read_page', { tabId: tab.id, cursor: read.nextCursor })).content[0].text,
  );
  report.checks.push({
    name: 'Text continuation reaches the end and preserves the snapshot',
    ok:
      more.snapshotId === read.snapshotId &&
      more.text.endsWith('End of text') &&
      !more.nextCursor &&
      !more.elements,
  });
  const input = read.elements.find((x) => x.label === 'Name');
  await call('firefox_fill', {
    tabId: tab.id,
    snapshotId: read.snapshotId,
    ref: input.ref,
    value: 'Through MCP',
  });
  const second = JSON.parse((await call('firefox_read_page', { tabId: tab.id })).content[0].text);
  report.checks.push({
    name: 'Fill passes through MCP and native host',
    ok: second.elements.some((x) => x.value === 'Through MCP'),
  });
  const byValue = JSON.parse(
    (await call('firefox_find', { tabId: tab.id, text: 'field suffix' })).content[0].text,
  );
  const condition = { tabId: tab.id, text: 'accessible suffix', role: 'textbox', timeoutMs: 0 };
  const byLabel = JSON.parse((await call('firefox_wait', condition)).content[0].text);
  const absent = await client.callTool({
    name: 'firefox_wait',
    arguments: { ...condition, state: 'absent' },
  });
  report.checks.push({
    name: 'Find and wait match past metadata limits and reject false absence',
    ok:
      byValue.elements[0]?.value.length === 1000 &&
      byLabel.matches[0]?.label.length === 300 &&
      absent.isError &&
      JSON.stringify(absent).includes('WAIT_TIMEOUT'),
  });
  const found = JSON.parse(
    (await call('firefox_find', { tabId: tab.id, text: 'Confirm', maxResults: 1 })).content[0].text,
  );
  const button = found.elements.find((x) => x.label === 'Confirm');
  await call('firefox_release_tab', { tabId: tab.id });
  const released = await client.callTool({
    name: 'firefox_click',
    arguments: { tabId: tab.id, snapshotId: found.snapshotId, ref: button.ref },
  });
  report.checks.push({
    name: 'Handoff invalidates previous references in the live document',
    ok: released.isError && JSON.stringify(released).includes('Snapshot expired'),
  });
  const fresh = JSON.parse(
    (await call('firefox_find', { tabId: tab.id, text: 'Confirm' })).content[0].text,
  );
  await call('firefox_click', {
    tabId: tab.id,
    snapshotId: fresh.snapshotId,
    ref: fresh.elements[0].ref,
  });
  const third = JSON.parse((await call('firefox_read_page', { tabId: tab.id })).content[0].text);
  report.checks.push({
    name: 'Click confirmed by subsequent page read',
    ok: third.text.includes('Confirmed'),
  });
  const consoleCall = async (action) =>
    JSON.parse((await call('firefox_console', { tabId: tab.id, action })).content[0].text);
  const capture = await consoleCall('start');
  const reload = JSON.parse(
    (await call('firefox_tab_action', { tabId: tab.id, action: 'reload', bypassCache: true }))
      .content[0].text,
  );
  let logs;
  for (let i = 0; i < 50; i++) {
    logs = await consoleCall('read');
    if (!logs.pendingReload) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  const timing = JSON.parse((await call('firefox_performance', { tabId: tab.id })).content[0].text);
  const stopped = await consoleCall('stop');
  report.checks.push({
    name: 'MCP reload bypasses cache and resumes the page console within the original deadline',
    ok:
      capture.recording &&
      reload.reloading &&
      logs.recording &&
      logs.expires === capture.expires &&
      timing.navigation?.type === 'reload' &&
      !stopped.recording,
  });
  await call('firefox_navigate', { tabId: tab.id, url: `${origin}/upload` });

  const upload = (snapshot) =>
    client.callTool({
      name: 'firefox_upload',
      arguments: {
        tabId: tab.id,
        snapshotId: snapshot.snapshotId,
        ref: snapshot.elements.find((e) => e.type === 'file').ref,
        filePaths,
      },
    });

  const stale = JSON.parse((await call('firefox_read_page', { tabId: tab.id })).content[0].text);
  const current = JSON.parse(
    (await call('firefox_find', { tabId: tab.id, text: 'file upload' })).content[0].text,
  );
  report.checks.push({
    name: 'MCP finds a hidden multi-file input',
    ok: current.elements.some(
      (e) => e.type === 'file' && e.hidden === true && e.multiple === true && !('value' in e),
    ),
  });
  const rejected = await upload(stale);
  const result = await upload(current);
  const responses = JSON.stringify([rejected, result]);
  const safe = ![
    basename(runDir),
    note,
    Buffer.from(note).toString('base64'),
    binary.subarray(0, 30).toString('base64'),
  ].some((value) => responses.includes(value));
  report.checks.push({
    name: 'MCP rejects a stale upload reference before attachment',
    ok: rejected.isError && rejected.content[0].text.includes('Snapshot expired'),
  });
  const receipt = JSON.parse(result.content[0].text);
  const verified =
    !result.isError &&
    (await call('firefox_wait', { tabId: tab.id, text: 'Upload verified', timeoutMs: 5000 }));
  report.checks.push({
    name: 'MCP attaches two files over 6 MiB through native messaging once, preserving every byte and returning only metadata',
    ok:
      safe &&
      !result.isError &&
      receipt.status === 'attached' &&
      receipt.mayHaveSubmitted === true &&
      receipt.attached.length === 2 &&
      receipt.attached[0].name === 'note.txt' &&
      receipt.attached[0].type === 'text/plain' &&
      receipt.attached[1].name === 'fixture.bin' &&
      receipt.attached[1].type === 'application/octet-stream' &&
      JSON.parse(verified.content[0].text).conditionMet,
  });
  const chart = JSON.parse(
    (await call('firefox_open_tab', { url: `${origin}/chart`, active: false })).content[0].text,
  );
  const chartText = JSON.parse(
    (await call('firefox_read_page', { tabId: chart.id })).content[0].text,
  );
  const image = await call('firefox_screenshot', { tabId: chart.id });
  const metadata = JSON.parse(image.content.find((item) => item.type === 'text').text);
  const png = image.content.find((item) => item.type === 'image' && item.mimeType === 'image/png');
  report.checks.push({
    name: 'Canvas chart reaches MCP as a PNG while the text observation contains only its title',
    ok:
      chartText.text === 'Daily activity' &&
      png?.data.startsWith('iVBORw0KGgo') &&
      metadata.tabId === chart.id &&
      metadata.contentTrust === 'untrusted_webpage' &&
      typeof metadata.screenshotId === 'string' &&
      metadata.width > 0,
  });
  if (png) {
    chartPng = Buffer.from(png.data, 'base64');
    await writeFile(join(runDir, 'chart.png'), chartPng);
    await call('firefox_navigate', { tabId: chart.id, url: `${origin}/verify-chart` });
    const checked = JSON.parse(
      (await call('firefox_wait', { tabId: chart.id, text: 'chart pixels' })).content[0].text,
    );
    report.checks.push({
      name: 'MCP screenshot pixels preserve the chart colors and bar heights',
      ok: checked.text === 'Verified chart pixels',
    });
  }

  const denied = await client.callTool({
    name: 'firefox_open_tab',
    arguments: { url: 'https://unapproved.invalid/' },
  });
  const { tabs } = JSON.parse((await call('firefox_list_tabs')).content[0].text);
  const visible = JSON.parse(
    (await call('firefox_read_page', { tabId: foreground.id })).content[0].text,
  );
  report.checks.push({
    name: 'Background reads, input, clicks, navigation and screenshots leave the foreground tab selected and unchanged',
    ok:
      foreground.active &&
      !tab.active &&
      !chart.active &&
      tabs.find((t) => t.id === foreground.id)?.active &&
      visible.url === foreground.url &&
      visible.text.includes('Complete workflow') &&
      visible.elements.some((e) => e.label === 'Name' && e.value === ''),
  });
  report.checks.push({
    name: 'Unapproved origin rejected through MCP',
    ok: denied.isError && JSON.stringify(denied).includes('APPROVAL_REQUIRED'),
  });
  await broker.close();
  broker = createBroker({ token, port: address.port });
  await broker.start();
  let recovered = false;
  for (let i = 0; i < 100; i++) {
    try {
      const health = await (
        await fetch(`${brokerOrigin}/health`, { headers: { Authorization: `Bearer ${token}` } })
      ).json();
      if (health.extensionOnline) {
        recovered = true;
        break;
      }
    } catch {}

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  report.checks.push({
    name: 'Native connection recovers automatically after broker restart',
    ok: recovered && !(await call('firefox_status')).isError,
  });
  if (report.checks.some((x) => !x.ok)) {
    throw new Error('An end-to-end check failed.');
  }
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
} finally {
  await client.close();
  await stopFirefox(child);
  await broker.close();
  await unregisterNativeHost({ name: hostName });
  await new Promise((resolve) => fixture.close(resolve));
  await writeFile(join(runDir, 'report.json'), JSON.stringify(report, null, 2));
  await writeFile(join(runDir, 'web-ext.log'), logs);
}

process.stdout.write(JSON.stringify({ runDir, ...report }, null, 2) + '\n');
