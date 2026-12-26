import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve, join, relative, dirname } from 'node:path';

const root = resolve('.');
const userRoot = process.env.USERPROFILE;

if (!userRoot) {
  throw new Error('Could not identify the current Windows user profile.');
}

let codex = process.env.CODEX_CLI_PATH;

if (!codex || !existsSync(codex)) {
  codex = spawnSync('where.exe', ['codex.exe'], { encoding: 'utf8', windowsHide: true })
    .stdout?.trim()
    .split(/\r?\n/)[0];
}

if (!codex || !existsSync(codex)) {
  throw new Error('Codex CLI was not found in this user environment.');
}

const remove = process.argv.includes('--remove');

if (remove) {
  const result = spawnSync(codex, ['plugin', 'remove', 'firefox-bridge@personal'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || 'Failed to remove the plugin.');
  }
  process.stdout.write(result.stdout);
  process.exit(0);
}

const payload = new Map();
const hash = createHash('sha256');

for (const file of ['plugin.json', 'mcp.json', 'dist/mcp.cjs', 'dist/broker.cjs']) {
  const bytes = await readFile(join(root, file));
  payload.set(file, bytes);
  hash.update(createHash('sha256').update(bytes).digest());
}

const manifest = JSON.parse(payload.get('plugin.json'));

if (
  manifest.name !== 'firefox-bridge' ||
  !/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.+-]+)?$/.test(manifest.version)
) {
  throw new Error('Invalid Firefox Bridge plugin manifest.');
}

async function matchesPayload(folder) {
  try {
    if (!(await lstat(folder)).isDirectory()) {
      return false;
    }
    let matched = 0;
    for (const dir of ['', 'dist']) {
      const entries = await readdir(join(folder, dir), { withFileTypes: true });
      for (const entry of entries) {
        if (!dir && entry.name === 'dist' && entry.isDirectory()) {
          continue;
        }
        const file = dir ? dir + '/' + entry.name : entry.name;
        if (
          !entry.isFile() ||
          !payload.has(file) ||
          !payload.get(file).equals(await readFile(join(folder, file)))
        ) {
          return false;
        }

        matched++;
      }
    }

    return matched === payload.size;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) {
      return false;
    }
    throw error;
  }
}

const marketplaceFile = join(userRoot, '.agents', 'plugins', 'marketplace.json');
await mkdir(dirname(marketplaceFile), { recursive: true });
let marketplace;

try {
  marketplace = JSON.parse(await readFile(marketplaceFile, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') {
    throw error;
  }
  marketplace = { name: 'personal', interface: { displayName: 'Personal' }, plugins: [] };
}

if (marketplace.name !== 'personal' || !Array.isArray(marketplace.plugins)) {
  throw new Error('The personal marketplace has an unsupported format; the file was preserved.');
}

const entry = marketplace.plugins.find((x) => x.name === 'firefox-bridge');

if (entry && entry.source?.source !== 'local') {
  throw new Error(
    'An external plugin source already uses this name. Remove that registration before installing this local build.',
  );
}

const sources = join(dirname(marketplaceFile), 'firefox-bridge-builds');
const source = join(sources, hash.digest('hex'));

if (!(await matchesPayload(source))) {
  await mkdir(sources, { recursive: true });
  const staging = await mkdtemp(join(sources, 'staging-'));
  try {
    await mkdir(join(staging, 'dist'));
    for (const [file, bytes] of payload) {
      await writeFile(join(staging, file), bytes);
    }
    try {
      await rename(staging, source);
    } catch (error) {
      if (!(await matchesPayload(source))) {
        throw error;
      }
    }
  } finally {
    if (dirname(staging) === sources) {
      await rm(staging, { recursive: true, force: true });
    }
  }
}

const path = './' + relative(userRoot, source).replaceAll('\\', '/');

if (entry?.source?.path !== path) {
  if (entry) {
    entry.source = { source: 'local', path };
  } else {
    marketplace.plugins.push({
      name: 'firefox-bridge',
      source: { source: 'local', path },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
      category: 'Productivity',
    });
  }

  const registration = marketplaceFile + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(registration, JSON.stringify(marketplace, null, 2) + '\n');
    await rename(registration, marketplaceFile);
  } finally {
    await rm(registration, { force: true });
  }
}

const cache = join(
  process.env.CODEX_HOME || join(userRoot, '.codex'),
  'plugins',
  'cache',
  'personal',
  'firefox-bridge',
  manifest.version,
);

const listed = spawnSync(codex, ['plugin', 'list', '--marketplace', 'personal', '--json'], {
  encoding: 'utf8',
  windowsHide: true,
});

if (
  listed.status === 0 &&
  JSON.parse(listed.stdout).installed?.some(
    (plugin) =>
      plugin.pluginId === 'firefox-bridge@personal' &&
      plugin.version === manifest.version &&
      plugin.enabled,
  )
) {
  if (await matchesPayload(cache)) {
    process.stdout.write(
      `Firefox Bridge ${manifest.version} is already installed and enabled in Codex.\nSelect the plugin and open Fox Bridge in Firefox.\n`,
    );
    process.exit(0);
  }
}

const result = spawnSync(codex, ['plugin', 'add', 'firefox-bridge@personal', '--json'], {
  encoding: 'utf8',
  windowsHide: true,
});

if (result.status !== 0) {
  throw new Error(result.stderr || result.stdout || 'Failed to install the local plugin.');
}

if (!(await matchesPayload(cache))) {
  throw new Error(
    'Codex did not install the expected four plugin files. Check the active personal marketplace and plugin cache.',
  );
}

process.stdout.write(result.stdout + '\n');

const old = spawnSync(codex, ['mcp', 'get', 'firefox-bridge', '--json'], {
  encoding: 'utf8',
  windowsHide: true,
});

if (old.status === 0) {
  const config = JSON.parse(old.stdout);
  if (config.transport?.args?.some((arg) => resolve(arg) === join(root, 'dist', 'mcp.cjs'))) {
    const removed = spawnSync(codex, ['mcp', 'remove', 'firefox-bridge'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (removed.status !== 0) {
      throw new Error('The plugin is installed, but the previous MCP entry could not be removed.');
    }
  }
}

process.stdout.write(
  'Firefox Bridge is installed as a personal plugin. Select it in Codex.\nUpdate Fox Bridge after updating the local bridge and keep this folder in place.\n',
);
