import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

test('personal installer stages only runtime files and repairs a same-version cache', async (t) => {
  const cli =
    process.env.CODEX_CLI_PATH ||
    (process.platform === 'win32' &&
      spawnSync('where.exe', ['codex.exe'], { encoding: 'utf8' }).stdout?.split(/\r?\n/)[0]);
  if (!cli) {
    return t.skip('Windows Codex CLI unavailable');
  }
  const profile = await mkdtemp(join(tmpdir(), 'firefox-bridge-install-'));
  const cleanupRoot = resolve(tmpdir());
  t.after(async () => {
    if (dirname(profile) === cleanupRoot) {
      await rm(profile, { recursive: true, force: true });
    }
  });
  const env = {
    ...process.env,
    USERPROFILE: profile,
    HOME: profile,
    CODEX_CLI_PATH: cli,
    CODEX_HOME: join(profile, '.codex'),
    LOCALAPPDATA: join(profile, 'local'),
    APPDATA: join(profile, 'roaming'),
  };
  const plugins = join(profile, '.agents', 'plugins');
  for (const dir of [
    plugins,
    env.CODEX_HOME,
    env.LOCALAPPDATA,
    env.APPDATA,
    join(profile, 'dist'),
  ]) {
    await mkdir(dir, { recursive: true });
  }

  for (const file of ['plugin.json', 'mcp.json']) {
    await copyFile(file, join(profile, file));
  }
  for (const file of ['broker.cjs', 'mcp.cjs']) {
    await writeFile(join(profile, 'dist', file), 'void 0;\n');
  }
  await writeFile(join(profile, 'private-profile-fixture.txt'), 'outside the plugin');
  const marketplace = join(plugins, 'marketplace.json');
  const unrelated = { name: 'unrelated', source: { source: 'local', path: './unrelated' } };
  await writeFile(
    marketplace,
    JSON.stringify({
      name: 'personal',
      interface: { displayName: 'Isolated test' },
      plugins: [unrelated, { name: 'firefox-bridge', source: { source: 'local', path: './' } }],
    }),
  );

  const run = (exe, args) => {
    const result = spawnSync(exe, args, {
      cwd: profile,
      env,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    });
    assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
    return result.stdout;
  };

  const marketplaces = JSON.parse(
    run(cli, ['plugin', 'marketplace', 'list', '--json']),
  ).marketplaces;
  assert.deepEqual(
    marketplaces.filter((item) => item.name === 'personal').map((item) => resolve(item.root)),
    [profile],
  );
  const install = () => run(process.execPath, [resolve('scripts/install-plugin.mjs')]);
  install();
  const entries = JSON.parse(await readFile(marketplace, 'utf8')).plugins;
  assert.deepEqual(entries[0], unrelated);
  const source = resolve(profile, entries[1].source.path);
  assert.equal(dirname(source), join(plugins, 'firefox-bridge-builds'));
  const { version } = JSON.parse(await readFile('plugin.json', 'utf8'));
  const cache = join(env.CODEX_HOME, 'plugins', 'cache', 'personal', 'firefox-bridge', version);
  for (const dir of [source, cache]) {
    assert.deepEqual((await readdir(dir)).sort(), ['dist', 'mcp.json', 'plugin.json']);
    assert.deepEqual((await readdir(join(dir, 'dist'))).sort(), ['broker.cjs', 'mcp.cjs']);
  }
  assert.match(install(), /already installed/);
  await writeFile(join(cache, 'legacy-extra.txt'), 'synthetic stale file');
  install();
  assert.deepEqual((await readdir(cache)).sort(), ['dist', 'mcp.json', 'plugin.json']);
  await writeFile(join(profile, 'dist', 'mcp.cjs'), 'void 1;\n');
  install();
  assert.equal(await readFile(join(cache, 'dist', 'mcp.cjs'), 'utf8'), 'void 1;\n');
  assert.equal(
    await readFile(join(profile, 'private-profile-fixture.txt'), 'utf8'),
    'outside the plugin',
  );
});
