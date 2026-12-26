import assert from 'node:assert/strict';
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { readUploadFiles } from '../src/upload-files.ts';

const limit = 25 * 1024 * 1024;

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'bridge-upload-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('local uploads contain only the filename, MIME type and base64 payload in selection order', async (t) => {
  const dir = await fixture(t);
  const paths = ['report.PDF', 'café.png', 'notes.txt', 'binary.unknown'].map((name) =>
    join(dir, name),
  );
  await Promise.all(paths.map((path, index) => writeFile(path, Buffer.from([index, 255]))));
  assert.deepEqual(await readUploadFiles(paths), [
    { name: 'report.PDF', type: 'application/pdf', data: 'AP8=' },
    { name: 'café.png', type: 'image/png', data: 'Af8=' },
    { name: 'notes.txt', type: 'text/plain', data: 'Av8=' },
    { name: 'binary.unknown', type: 'application/octet-stream', data: 'A/8=' },
  ]);
});

test('local uploads reject invalid counts and non-local, special or ambiguous paths', async (t) => {
  const dir = await fixture(t);
  const invalid = [
    null,
    {},
    '',
    'relative.txt',
    'file:///a.txt',
    'https://localhost/file',
    'C:report.txt',
    '\\\\localhost\\share\\upload',
    '//localhost/share/file',
    '\\\\?\\C:\\upload',
    '\\\\.\\pipe\\local',
    join(dir, 'file\0.txt'),
    join(dir, 'file.txt:stream'),
    dir,
  ];
  if (process.platform === 'win32') {
    invalid.push('\\rooted.txt', join(dir, 'NUL.txt'), join(dir, 'com1'), join(dir, 'name.'));
  }
  for (const paths of [null, 'file', [], Array(11).fill(dir), ...invalid.map((path) => [path])]) {
    await assert.rejects(readUploadFiles(paths), { code: 'INVALID_FILE' });
  }
  await assert.rejects(readUploadFiles([join(dir, 'private-name.txt')]), (error) => {
    assert.equal(error.code, 'FILE_READ_FAILED');
    assert.doesNotMatch(error.message + JSON.stringify(error), /private-name|bridge-upload-/);
    return true;
  });
});

test('uploads reject final symbolic links and Windows junctions', async (t) => {
  const dir = await fixture(t);
  const path = join(dir, 'source.txt');
  await writeFile(path, 'test');
  const link = join(dir, 'link.txt');
  try {
    await symlink(path, link, 'file');
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') {
      throw error;
    }
    const folder = join(dir, 'folder');
    await mkdir(folder);
    await symlink(folder, link, 'junction');
  }

  await assert.rejects(readUploadFiles([link]), { code: 'INVALID_FILE' });
});

test('empty files count toward ten files and the aggregate byte limit is inclusive', async (t) => {
  const dir = await fixture(t);
  const paths = Array.from({ length: 10 }, (_, i) => join(dir, String(i)));
  await Promise.all(paths.map((path) => writeFile(path, '')));
  await truncate(paths[0], limit - 1);
  await writeFile(paths[1], 'a');
  const files = await readUploadFiles(paths);
  assert.equal(files.length, 10);
  assert.equal(Buffer.byteLength(files[0].data, 'base64'), limit - 1);
  assert.equal(files[9].data, '');
  await appendFile(paths[1], 'b');
  await assert.rejects(readUploadFiles(paths), { code: 'FILE_TOO_LARGE' });
  await truncate(paths[0], limit + 1);
  await assert.rejects(readUploadFiles([paths[0]]), { code: 'FILE_TOO_LARGE' });
});

test('files that grow or shrink while being read are rejected and closed', async (t) => {
  const path = join(await fixture(t), 'race.bin');
  await writeFile(path, 'bytes');
  const probe = await open(path);
  const prototype = Object.getPrototypeOf(probe);
  await probe.close();
  const read = prototype.read;
  for (const size of [limit + 1, 0]) {
    await writeFile(path, 'bytes');
    let handle;
    const mock = t.mock.method(
      prototype,
      'read',
      async function (...args) {
        handle = this;
        await truncate(path, size);
        return read.apply(this, args);
      },
      { times: 1 },
    );
    await assert.rejects(readUploadFiles([path]), { code: 'FILE_CHANGED' });
    assert.equal(handle.fd, -1);
    mock.mock.restore();
  }
});

test('cancellation before and during reads returns no paths, contents or custom abort reason', async (t) => {
  const path = join(await fixture(t), 'private.bin');
  await writeFile(path, 'data');
  const controller = new AbortController();
  const probe = await open(path);
  const prototype = Object.getPrototypeOf(probe);
  await probe.close();
  const read = prototype.read;
  let handle;
  t.mock.method(prototype, 'read', async function (...args) {
    handle = this;
    controller.abort(new Error(path));
    return read.apply(this, args);
  });
  for (let i = 0; i < 2; i++) {
    await assert.rejects(readUploadFiles([path], controller.signal), (error) => {
      assert.equal(error.code, 'REQUEST_CANCELLED');
      assert.doesNotMatch(error.message + JSON.stringify(error), /private|bridge-upload-/);
      return true;
    });
    assert.equal(handle.fd, -1);
  }
});
