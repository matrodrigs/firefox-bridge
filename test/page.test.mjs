import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import { pageOperation } from '../src/page-operation.ts';

function page() {
  const dom = new JSDOM(
    '<!doctype html><body><h1>Test</h1><label for="name">Name</label><input id="name"><input id="password" type="password" value="SECRET"><input autocomplete="one-time-code" value="OTP"><button id="send">Send</button><a href="javascript:alert(1)">Special</a><select><option value="a">A</option><option value="b">B</option></select><div hidden>HIDDEN</div></body>',
    { url: 'https://allowed.test/page', runScripts: 'outside-only' },
  );
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    return { x: 10, y: 10, left: 10, top: 10, right: 110, bottom: 30, width: 100, height: 20 };
  };
  dom.window.HTMLElement.prototype.scrollIntoView = function () {
    dom.window.document.elementFromPoint = () => this;
  };
  return {
    dom,
    run: (request) =>
      dom.window.eval(`(${pageOperation.toString()})`)({
        expectedUrl: dom.window.location.href,
        ...request,
      }),
  };
}

test('snapshots redact passwords and codes and omit hidden content', () => {
  const { dom, run } = page();
  const result = run({ action: 'read', maxChars: 20000 });
  assert.ok(!JSON.stringify(result).includes('SECRET'));
  assert.ok(!JSON.stringify(result).includes('OTP'));
  assert.ok(!result.text.includes('HIDDEN'));
  assert.equal(result.elements.filter((e) => e.sensitive).length, 2);
  dom.window.close();
});

test('inline text spans join across node boundaries while blocks and line breaks stay distinct', () => {
  const { dom, run } = page();
  try {
    dom.window.document.body.innerHTML =
      '<p><span>Up</span>load <em>com</em><b>plete</b><br>Ready</p><p>Next</p><button aria-label="View   files">Go</button>';
    const result = run({ action: 'read', waitText: 'view files' });
    assert.equal(result.text, 'Upload complete\nReady\nNext\nGo');
    assert.equal(result.matchingRefs.length, 1);
  } finally {
    dom.window.close();
  }
});

test('find and role-qualified waits join inline labels but preserve real word breaks', (t) => {
  const { dom, run } = page();
  t.after(() => dom.window.close());
  dom.window.document.body.innerHTML =
    '<button><span>Up</span>load <em>now</em></button><button>Up<br>load</button>' +
    '<button><span style="display:block">Up</span><span style="display:block">load</span></button>';
  const read = run({ action: 'read', waitText: 'Upload' });
  assert.deepEqual([...read.matchingRefs], [read.elements[0].ref]);
  assert.deepEqual(
    Array.from(read.elements, (item) => item.label),
    ['Upload now', 'Up load', 'Up load'],
  );
  const found = run({ action: 'find', text: 'upload' });
  assert.equal(found.elements.length, 1);
  assert.equal(found.elements[0].label, 'Upload now');
});

test('find locates a scrollable panel and scroll returns actual displacement and expires its reference', () => {
  const { dom, run } = page();
  try {
    const { document } = dom.window;
    document.body.innerHTML = '<div style="overflow-y:auto">Chat</div>';
    const feed = document.querySelector('div');
    Object.defineProperties(feed, { scrollHeight: { value: 1300 }, clientHeight: { value: 300 } });
    feed.scrollBy = ({ top }) => {
      feed.scrollTop = Math.min(1000, feed.scrollTop + top);
    };

    const observe = () => {
      const result = run({ action: 'find', text: 'scroll' });
      assert.equal(result.elements.length, 1);
      assert.equal(result.elements[0].scrollable, true);
      return {
        action: 'scroll',
        ref: result.elements[0].ref,
        snapshotId: result.snapshotId,
        y: 1500,
      };
    };

    const first = observe();
    assert.deepEqual(structuredClone(run(first)), {
      scrolled: true,
      x: 0,
      y: 1000,
      deltaX: 0,
      deltaY: 1000,
    });
    assert.throws(() => run(first), /expired/);
    assert.equal(run(observe()).scrolled, false);
    const stale = observe();
    feed.remove();
    assert.throws(() => run(stale), /removed/);
    dom.window.scrollBy = () => {};
    assert.equal(run({ action: 'scroll', y: 500 }).scrolled, false);
  } finally {
    dom.window.close();
  }
});

test('fill changes an observed field and invalidates references', async () => {
  const { dom, run } = page();
  const read = run({ action: 'read', maxChars: 20000 });
  const input = read.elements.find((e) => e.label === 'Name');
  await run({
    action: 'fill',
    snapshotId: read.snapshotId,
    ref: input.ref,
    value: '<script>literal</script>',
  });
  assert.equal(dom.window.document.querySelector('#name').value, '<script>literal</script>');
  assert.throws(
    () => run({ action: 'fill', snapshotId: read.snapshotId, ref: input.ref, value: 'again' }),
    /expired/,
  );
  dom.window.close();
});

test('removed elements, secrets, and special links are rejected', () => {
  const { dom, run } = page();
  let read = run({ action: 'read', maxChars: 20000 });
  const password = read.elements.find((e) => e.type === 'password');
  assert.throws(
    () => run({ action: 'fill', snapshotId: read.snapshotId, ref: password.ref, value: 'x' }),
    /manual/,
  );
  const anchor = read.elements.find((e) => e.tag === 'a');
  assert.throws(
    () => run({ action: 'click', snapshotId: read.snapshotId, ref: anchor.ref }),
    /Special/,
  );
  const button = read.elements.find((e) => e.tag === 'button');
  dom.window.document.querySelector('#send').remove();
  assert.throws(
    () => run({ action: 'click', snapshotId: read.snapshotId, ref: button.ref }),
    /removed/,
  );
  dom.window.close();
});

test('selection preserves select semantics and emits one change', async () => {
  const { dom, run } = page();
  const read = run({ action: 'read', maxChars: 20000 });
  const select = read.elements.find((e) => e.tag === 'select');
  let changes = 0;
  dom.window.document.querySelector('select').addEventListener('change', () => changes++);
  await run({ action: 'select', snapshotId: read.snapshotId, ref: select.ref, values: ['b'] });
  assert.equal(dom.window.document.querySelector('select').value, 'b');
  assert.equal(changes, 1);
  dom.window.close();
});

test('find returns usable references beyond the snapshot limit and reports capped searches', async () => {
  const { dom, run } = page();
  try {
    dom.window.document.body.insertAdjacentHTML(
      'beforeend',
      '<button>Other</button>'.repeat(501) + '<button>Late target</button>',
    );
    const found = run({ action: 'find', text: 'LATE TARGET' });
    assert.equal(found.elements.length, 1);
    assert.equal(found.truncatedElements, false);
    assert.equal(found.contentTrust, 'untrusted_webpage');
    assert.equal(found.text, undefined);
    let clicks = 0;
    dom.window.document.body.lastElementChild.onclick = () => {
      clicks++;
    };
    await run({ action: 'click', snapshotId: found.snapshotId, ref: found.elements[0].ref });
    assert.equal(clicks, 1);
    const capped = run({ action: 'find', text: 'Other', maxResults: 2 });
    assert.equal(capped.elements.length, 2);
    assert.equal(capped.truncatedElements, true);
    assert.equal(run({ action: 'find', text: 'SECRET' }).elements.length, 0);
  } finally {
    dom.window.close();
  }
});

test('reacquiring control of the same document requires a fresh reference', () => {
  const { dom, run } = page();
  const read = run({ action: 'read', controlId: 'first' });
  const ref = read.elements.find((item) => item.role === 'button').ref;
  assert.throws(
    () => run({ action: 'click', controlId: 'second', ref, snapshotId: read.snapshotId }),
    /expired/,
  );
  dom.window.close();
});

test('find and wait match full control names while metadata and secret values stay bounded', () => {
  const { dom, run } = page();
  try {
    const doc = dom.window.document;
    const button = doc.querySelector('#send');
    const field = doc.querySelector('#name');
    button.setAttribute('aria-label', 'a'.repeat(310) + 'Name suffix');
    field.value = 'b'.repeat(1010) + 'Value suffix';
    const byName = run({ action: 'find', text: 'name SUFFIX' });
    assert.equal(byName.elements[0].label, 'a'.repeat(300));
    button.setAttribute('aria-label', 'a'.repeat(310) + 'Changed suffix');
    assert.throws(
      () => run({ action: 'click', snapshotId: byName.snapshotId, ref: byName.elements[0].ref }),
      /changed/,
    );
    const byValue = run({ action: 'find', text: 'value SUFFIX' });
    assert.equal(byValue.elements[0].value, 'b'.repeat(1000));
    button.removeAttribute('aria-label');
    button.replaceChildren('c'.repeat(310), doc.createTextNode('Descendant suffix'));
    const waiting = run({ action: 'read', waitText: 'descendant SUFFIX' });
    assert.equal(waiting.matchingRefs.length, 1);
    assert.equal(
      waiting.elements.find((item) => item.ref === waiting.matchingRefs[0]).label,
      'c'.repeat(300),
    );
    button.setAttribute('aria-labelledby', 'otp-label');
    doc.body.insertAdjacentHTML(
      'beforeend',
      '<label id="otp-label">Public label<textarea autocomplete="one-time-code">Private suffix</textarea></label>',
    );
    doc.querySelector('#password').value = 'x'.repeat(1000) + 'Private suffix';
    assert.equal(run({ action: 'find', text: 'private suffix' }).elements.length, 0);
    assert.equal(run({ action: 'read', waitText: 'private suffix' }).matchingRefs.length, 0);
  } finally {
    dom.window.close();
  }
});

test('incremental reads replace references and report the text edit and changed control metadata', async () => {
  const { dom, run } = page();
  try {
    const { document } = dom.window;
    document.body.innerHTML = '<p>Hello 😀!</p><input aria-label="Name"><button>Remove</button>';
    const first = run({ action: 'read' });
    document.querySelector('p').textContent = 'Hello 😃!';
    document.querySelector('input').value = 'Ada';
    document.querySelector('button').remove();
    const changed = run({ action: 'read', sinceSnapshotId: first.snapshotId });
    assert.notEqual(changed.snapshotId, first.snapshotId);
    assert.equal(changed.contentTrust, 'untrusted_webpage');
    assert.equal(changed.text, undefined);
    assert.equal(changed.elements, undefined);
    const { text, elements, removedRefs } = changed.delta;
    assert.equal(
      first.text.slice(0, text.start) +
        text.insert +
        first.text.slice(text.start + text.deleteCount),
      'Hello 😃!',
    );
    assert.ok(text.insert.startsWith('😃'));
    assert.deepEqual([...removedRefs], ['e2']);
    assert.equal(elements[0].value, 'Ada');
    assert.throws(
      () => run({ action: 'fill', snapshotId: first.snapshotId, ref: 'e1', value: 'Old' }),
      /expired/,
    );
    const same = run({ action: 'read', sinceSnapshotId: changed.snapshotId });
    assert.deepEqual(structuredClone(same.delta), {
      sinceSnapshotId: changed.snapshotId,
      text: null,
      elements: [],
      removedRefs: [],
    });
    await run({ action: 'fill', snapshotId: same.snapshotId, ref: 'e1', value: 'New' });
    const after = run({ action: 'read', sinceSnapshotId: same.snapshotId });
    assert.equal(after.delta.elements[0].value, 'New');
    document.body.insertAdjacentHTML('beforeend', '<input type="password" value="PRIVATE">');
    const added = run({ action: 'read', sinceSnapshotId: after.snapshotId });
    assert.equal(added.delta.elements[0].ref, 'e2');
    assert.ok(!JSON.stringify(added).includes('PRIVATE'));
  } finally {
    dom.window.close();
  }
});

test('incremental reads fall back to full snapshots across URL, control, cursor and coverage boundaries', () => {
  const { dom, run } = page();
  try {
    const first = run({ action: 'read' });
    dom.window.history.pushState({}, '', '/other');
    const next = run({ action: 'read', sinceSnapshotId: first.snapshotId });
    assert.ok(next.elements && next.text);
    const switched = run({ action: 'read', controlId: 'next', sinceSnapshotId: next.snapshotId });
    assert.ok(switched.elements && switched.text);
    const short = run({
      action: 'read',
      controlId: 'next',
      sinceSnapshotId: switched.snapshotId,
      maxChars: 1,
    });
    assert.ok(short.nextCursor && short.elements);
    const complete = run({ action: 'read', controlId: 'next', sinceSnapshotId: short.snapshotId });
    assert.ok(complete.elements && complete.text);
    assert.throws(
      () => run({ action: 'read', controlId: 'next', cursor: short.nextCursor }),
      /cursor expired/,
    );
    const unknown = run({ action: 'read', controlId: 'next', sinceSnapshotId: 'unknown' });
    assert.ok(unknown.elements && unknown.text);
  } finally {
    dom.window.close();
  }
});

test('one large text node is streamed in bounded fragments and a mutation releases its cursor', async () => {
  const { dom, run } = page();
  try {
    const { document } = dom.window;
    const token = '0123456789'.repeat(205);
    const raw = '\t' + (token + ' \n').repeat(1000) + '\u00a0'.repeat(9000) + 'end  ';
    const node = document.createTextNode(raw);
    document.body.replaceChildren(
      node,
      document.createTextNode('  '),
      document.createTextNode('\tlast'),
    );
    const substring = node.substringData.bind(node);
    let largest = 0;
    node.substringData = (offset, count) => {
      largest = Math.max(largest, count);
      return substring(offset, count);
    };
    const chunks = [];
    let cursor;
    do {
      const result = run({ action: 'read', cursor, maxChars: 50000 });
      chunks.push(result.text);
      assert.ok(result.text.length <= 50000);
      cursor = result.nextCursor;
      if (cursor) {
        assert.ok(dom.window.__firefoxBridgeDocument.textCursor.remaining.length <= 4097);
      }
    } while (cursor);
    assert.equal(chunks.join(''), raw.trim().replace(/\s+/g, ' ') + ' last');
    assert.ok(largest > 0 && largest <= 4096);
    const first = run({ action: 'read', maxChars: 1000 });
    assert.ok(first.nextCursor);
    node.appendData(' changed');
    await Promise.resolve();
    assert.equal(dom.window.__firefoxBridgeDocument.textCursor, null);
    assert.throws(() => run({ action: 'read', cursor: first.nextCursor }), /cursor expired/);
    document.body.replaceChildren('a'.repeat(4096));
    assert.equal(run({ action: 'read', maxChars: 4096 }).nextCursor, null);
  } finally {
    dom.window.close();
  }
});

test('text continuations preserve references, concatenate exactly and expire after a DOM change', async () => {
  const { dom, run } = page();
  try {
    const paragraph = dom.window.document.createElement('p');
    paragraph.textContent = 'Detailed results '.repeat(180);
    dom.window.document.body.append(paragraph);
    const complete = run({ action: 'read' }).text;
    const first = run({ action: 'read', maxChars: 1000 });
    let text = first.text,
      cursor = first.nextCursor;
    assert.ok(cursor);
    while (cursor) {
      const chunk = run({ action: 'read', maxChars: 1000, cursor });
      assert.equal(chunk.snapshotId, first.snapshotId);
      assert.equal(chunk.elements, undefined);
      assert.ok(chunk.text.length <= 1000);
      assert.throws(() => run({ action: 'read', cursor }), /cursor expired/);
      text += chunk.text;
      cursor = chunk.nextCursor;
    }

    assert.equal(text, complete);
    const field = first.elements.find((item) => item.label === 'Name');
    await run({
      action: 'fill',
      snapshotId: first.snapshotId,
      ref: field.ref,
      value: 'Still current',
    });
    const again = run({ action: 'read', maxChars: 1000 });
    paragraph.textContent = 'Changed';
    assert.throws(() => run({ action: 'read', cursor: again.nextCursor }), /cursor expired/);
  } finally {
    dom.window.close();
  }
});

test('changed button meaning and manual field edits invalidate references', () => {
  const { dom, run } = page();
  const read = run({ action: 'read', maxChars: 20000 });
  const button = read.elements.find((e) => e.tag === 'button');
  dom.window.document.querySelector('#send').textContent = 'Delete account';
  assert.throws(
    () => run({ action: 'click', snapshotId: read.snapshotId, ref: button.ref }),
    /changed/,
  );
  const input = read.elements.find((e) => e.label === 'Name');
  dom.window.document.querySelector('#name').value = 'User typed';
  assert.throws(
    () => run({ action: 'fill', snapshotId: read.snapshotId, ref: input.ref, value: 'overwrite' }),
    /changed/,
  );
  dom.window.close();
});

test('a uniquely identified replacement can be used once before any interaction', async () => {
  const { dom, run } = page();
  try {
    const doc = dom.window.document;
    const original = doc.querySelector('#send');
    const read = run({ action: 'read' });
    const click = {
      action: 'click',
      ref: read.elements.find((item) => item.label === 'Send').ref,
      snapshotId: read.snapshotId,
    };
    const replacement = original.cloneNode(true);
    original.replaceWith(replacement);
    let sent = 0;
    replacement.onclick = () => {
      sent++;
    };
    assert.equal((await run(click)).recovered, true);
    assert.equal(sent, 1);
    assert.throws(() => run(click), /expired/);
    const next = run({ action: 'read' });
    replacement.onpointerdown = () => {
      const late = replacement.cloneNode(true);
      late.onclick = () => {
        sent++;
      };
      replacement.replaceWith(late);
    };
    await assert.rejects(run({ ...click, snapshotId: next.snapshotId }), /removed/);
    assert.throws(() => run({ ...click, snapshotId: next.snapshotId }), /expired/);
    assert.equal(sent, 1);
  } finally {
    dom.window.close();
  }
});

test('recovery refuses ambiguous identities, changed meaning, different forms, roots and sensitive controls', () => {
  const { dom, run } = page();
  try {
    const doc = dom.window.document;
    for (const reason of [
      'duplicate before',
      'duplicate after',
      'label',
      'form',
      'root',
      'secret',
      'anonymous',
    ]) {
      doc.body.innerHTML = '<form><button id="save">Save</button></form><form></form><div></div>';
      const original = doc.querySelector('button');
      if (reason === 'anonymous') {
        original.removeAttribute('id');
      }
      if (reason === 'secret') {
        original.setAttribute('autocomplete', 'one-time-code');
      }
      if (reason === 'duplicate before') {
        doc.body.append(original.cloneNode(true));
      }
      const read = run({ action: 'read' });
      if (reason === 'duplicate before') {
        doc.body.lastChild.remove();
      }
      const replacement = original.cloneNode(true);
      original.replaceWith(replacement);
      if (reason === 'duplicate after') {
        doc.body.append(replacement.cloneNode(true));
      }
      if (reason === 'label') {
        replacement.textContent = 'Delete';
      }
      if (reason === 'form') {
        doc.forms[1].append(replacement);
      }
      if (reason === 'root') {
        doc.querySelector('div').attachShadow({ mode: 'open' }).append(replacement);
      }
      assert.throws(
        () => run({ action: 'click', ref: read.elements[0].ref, snapshotId: read.snapshotId }),
        /removed|changed/,
        reason,
      );
    }
  } finally {
    dom.window.close();
  }
});

test('recovery rejects duplicate test IDs even when the other control has an HTML ID', (t) => {
  const { dom, run } = page();
  t.after(() => dom.window.close());
  const { document } = dom.window;
  for (const duplicateAt of ['observation', 'activation']) {
    document.body.innerHTML = '<button data-testid="save">Save</button>';
    const original = document.querySelector('button');
    const duplicate = original.cloneNode(true);
    duplicate.id = 'other';
    if (duplicateAt === 'observation') {
      document.body.append(duplicate);
    }
    const read = run({ action: 'read' });
    duplicate.remove();
    original.replaceWith(original.cloneNode(true));
    if (duplicateAt === 'activation') {
      document.body.append(duplicate);
    }
    assert.throws(
      () => run({ action: 'click', ref: read.elements[0].ref, snapshotId: read.snapshotId }),
      /removed/,
      duplicateAt,
    );
  }
});

test('screenshot clicks reject mutations and file inputs use their dedicated workflow', () => {
  const { dom, run } = page();
  const observation = run({ action: 'geometry' });
  dom.window.document.querySelector('#send').textContent = 'Changed';
  assert.throws(
    () => run({ action: 'point', observation, command: 'click', x: 10, y: 10 }),
    /expired/,
  );
  const file = dom.window.document.createElement('input');
  file.type = 'file';
  file.style.display = 'none';
  dom.window.document.body.append(file);
  const snapshot = run({ action: 'read', maxChars: 20000 });
  const item = snapshot.elements.find((e) => e.type === 'file');
  assert.ok(item);
  assert.equal(
    run({ action: 'upload_probe', ref: item.ref, snapshotId: snapshot.snapshotId }).multiple,
    false,
  );
  dom.window.close();
});

test('read and find expose hidden file inputs in open shadow roots without selected values', () => {
  const { dom, run } = page();
  try {
    const root = dom.window.document.body.attachShadow({ mode: 'open' });
    root.innerHTML = '<input hidden type="FILE" multiple accept="image/*,.pdf">';
    Object.defineProperty(root.querySelector('input'), 'value', { value: 'PRIVATE_FILE' });
    for (const request of [
      { action: 'read' },
      { action: 'find', text: 'FiLe' },
      { action: 'find', text: 'upload' },
    ]) {
      const result = run(request);
      const item = result.elements.find((element) => element.type === 'file');
      assert.equal(result.contentTrust, 'untrusted_webpage');
      assert.equal(item.shadowRoot, true);
      assert.equal(item.hidden, true);
      assert.equal(item.inViewport, false);
      assert.equal(item.sensitive, true);
      assert.equal(item.value, undefined);
      assert.equal(item.accept, 'image/*,.pdf');
      assert.equal(item.multiple, true);
      const target = { ref: item.ref, snapshotId: result.snapshotId };
      const probe = run({ action: 'upload_probe', ...target });
      assert.equal(probe.accept, item.accept);
      assert.equal(probe.label, '');
      for (const action of ['click', 'fill']) {
        assert.throws(
          () => run({ action, ...target, value: 'file' }),
          /firefox_find.*file upload.*firefox_upload/,
        );
      }
    }

    assert.equal(run({ action: 'find', text: 'PRIVATE_FILE' }).elements.length, 0);
  } finally {
    dom.window.close();
  }
});

test('an upload cannot switch file inputs, forms, settings, or an existing selection after the probe', () => {
  const { dom, run } = page();
  try {
    const doc = dom.window.document;
    for (const mutate of [
      (field) => field.replaceWith(field.cloneNode()),
      (field) => {
        field.disabled = true;
      },
      (field) => {
        field.accept += '.txt';
      },
      (field) => {
        field.multiple = true;
      },
      (field) => {
        field.type = 'text';
      },
      (field) => {
        field.form.action = '/changed';
      },
      (field) => doc.forms[1].append(field),
      (field) => {
        field.files = field.cloneNode().files;
      },
    ]) {
      doc.body.innerHTML = '<form><input type="file" hidden></form><form></form>';
      const field = doc.querySelector('input');
      const read = run({ action: 'read' });
      const target = { ref: read.elements[0].ref, snapshotId: read.snapshotId };
      run({ action: 'upload_probe', ...target });
      mutate(field);
      assert.throws(
        () =>
          run({
            action: 'upload_files',
            ...target,
            files: [{ name: 'report.txt', type: 'text/plain', data: 'YQ==' }],
          }),
        /changed|removed|disabled/,
      );
    }
  } finally {
    dom.window.close();
  }
});

function mockFileTransfer(window) {
  window.DataTransfer = class {
    files = [];
    items = { add: (file) => this.files.push(file) };
  };
  window.DragEvent = class extends window.MouseEvent {
    constructor(type, options) {
      super(type, options);
      this.dataTransfer = options.dataTransfer;
    }
  };
}

test('drop delivers bytes only once, after acceptance on the same observed target', async () => {
  const { dom, run } = page();
  try {
    mockFileTransfer(dom.window);
    const doc = dom.window.document;
    doc.body.innerHTML =
      '<div id="zone" data-dropzone>Attachments</div><div class="dropzone" hidden>Hidden</div>';
    const zone = doc.querySelector('#zone');
    const events = [];
    for (const type of ['dragenter', 'dragover', 'drop']) {
      zone.addEventListener(type, (event) => {
        events.push([event.type, event.isTrusted, event.dataTransfer.files[0].size]);
        if (event.type === 'dragover') {
          event.preventDefault();
        }
      });
    }

    const found = run({ action: 'find', text: 'drop' });
    assert.equal(found.elements.length, 1);
    assert.equal(found.elements[0].dropTarget, true);
    const target = { mode: 'drop', ref: found.elements[0].ref, snapshotId: found.snapshotId };
    const probe = run({ action: 'upload_probe', ...target });
    assert.deepEqual(structuredClone(probe), { label: 'Attachments', accept: '', multiple: true });

    const attach = () =>
      run({
        action: 'upload_files',
        ...target,
        files: [{ name: 'note.txt', type: 'text/plain', data: 'YWJj' }],
      });

    const result = await attach();
    assert.equal(result.mayHaveSubmitted, true);
    assert.deepEqual(structuredClone(result.attached), [{ name: 'note.txt', type: 'text/plain' }]);
    assert.deepEqual(events, [
      ['dragenter', false, 0],
      ['dragover', false, 0],
      ['drop', false, 3],
    ]);
    assert.throws(attach, /expired/);
  } finally {
    dom.window.close();
  }
});

test('an unaccepted, covered, replaced or sensitive drop target cannot receive files', async () => {
  for (const reason of ['refused', 'covered', 'replaced', 'changed', 'sensitive']) {
    const { dom, run } = page();
    try {
      mockFileTransfer(dom.window);
      const doc = dom.window.document;
      doc.body.innerHTML =
        reason === 'sensitive' ? '<input type="password">' : '<div id="dropzone">Attachment</div>';
      const element = doc.body.firstElementChild;
      const read = run({ action: 'read' });
      const target = { mode: 'drop', ref: read.elements[0].ref, snapshotId: read.snapshotId };
      let drops = 0;
      doc.addEventListener('drop', () => {
        drops++;
      });
      if (reason === 'covered') {
        element.scrollIntoView = () => {
          doc.elementFromPoint = () => doc.body;
        };
      }

      element.addEventListener('dragover', (e) => {
        if (reason !== 'refused') {
          e.preventDefault();
        }
        if (reason === 'changed') {
          element.replaceWith(element.cloneNode(true));
        }
      });
      if (reason === 'replaced') {
        element.replaceWith(element.cloneNode(true));
      }
      await assert.rejects(
        async () =>
          run({
            action: 'upload_files',
            ...target,
            files: [{ name: 'x', type: '', data: 'YQ==' }],
          }),
        /accept|covered|removed|sensitive/,
      );
      assert.equal(drops, 0);
    } finally {
      dom.window.close();
    }
  }
});

test('attachment dispatches one untrusted input and change and returns only safe file metadata', () => {
  const { dom, run } = page();
  try {
    const doc = dom.window.document;
    doc.body.innerHTML = '<input type="file" multiple hidden>';
    const field = doc.querySelector('input');
    Object.defineProperty(field, 'files', { writable: true, value: [] });
    mockFileTransfer(dom.window);
    const events = [];
    for (const type of ['input', 'change']) {
      field.addEventListener(type, (e) => events.push([e.type, e.isTrusted, field.files.length]));
    }
    const read = run({ action: 'read' });
    const target = { ref: read.elements[0].ref, snapshotId: read.snapshotId };
    const file = { name: 'report.txt', type: 'TEXT/PLAIN', data: 'AP8=' };
    const attach = (files) => run({ action: 'upload_files', ...target, files });
    for (const name of ['/tmp/report.txt', 'C:\\tmp\\report.txt']) {
      assert.throws(() => attach([{ ...file, name }]), /file name/);
    }
    const result = attach([file, { name: 'empty', type: '', data: '' }]);
    assert.deepEqual(structuredClone(result), {
      attached: [
        { name: 'report.txt', type: 'text/plain' },
        { name: 'empty', type: '' },
      ],
      mayHaveSubmitted: true,
    });
    assert.deepEqual(
      field.files.map((item) => item.size),
      [2, 0],
    );
    assert.deepEqual(events, [
      ['input', false, 2],
      ['change', false, 2],
    ]);
    assert.throws(() => attach([file]), /expired/);
  } finally {
    dom.window.close();
  }
});

test('snapshots include open shadow DOM, accessible names, and control state', async () => {
  const { dom, run } = page();
  const host = dom.window.document.createElement('div');
  dom.window.document.body.append(host);
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML =
    '<span id="label">Preference</span><input type="checkbox" aria-labelledby="label" checked><p>Component text</p>';
  const read = run({ action: 'read' });
  const item = read.elements.find((e) => e.label === 'Preference');
  assert.equal(item.role, 'checkbox');
  assert.equal(item.checked, true);
  assert.equal(item.shadowRoot, true);
  assert.ok(read.text.includes('Component text'));
  const events = [];
  host.addEventListener('click', (event) =>
    events.push({ composed: event.composed, trusted: event.isTrusted }),
  );
  await run({ action: 'click', snapshotId: read.snapshotId, ref: item.ref });
  assert.equal(root.querySelector('input').checked, false);
  assert.deepEqual(events, [{ composed: true, trusted: false }]);
  dom.window.close();
});

test('click dispatches a pointer sequence with coordinates and one activation', async () => {
  const { dom, run } = page();
  const button = dom.window.document.querySelector('#send');
  const order = [];
  for (const type of ['pointerdown', 'mousedown', 'focus', 'pointerup', 'mouseup', 'click']) {
    button.addEventListener(type, (event) => {
      order.push(type);
      if (type !== 'focus') {
        assert.equal(event.clientX, 60);
        assert.equal(event.clientY, 20);
        assert.equal(event.isTrusted, false);
      }
    });
  }

  const read = run({ action: 'read' });
  await run({
    action: 'click',
    snapshotId: read.snapshotId,
    ref: read.elements.find((e) => e.tag === 'button').ref,
  });
  assert.deepEqual(order, ['pointerdown', 'mousedown', 'focus', 'pointerup', 'mouseup', 'click']);
  dom.window.close();
});

test('overlays reject clicks before dispatching events', async () => {
  const { dom, run } = page();
  const button = dom.window.document.querySelector('#send');
  const overlay = dom.window.document.createElement('div');
  dom.window.document.body.append(overlay);
  button.scrollIntoView = () => {
    dom.window.document.elementFromPoint = () => overlay;
  };
  let clicks = 0;
  button.addEventListener('click', () => clicks++);
  const read = run({ action: 'read' });
  await assert.rejects(
    run({
      action: 'click',
      snapshotId: read.snapshotId,
      ref: read.elements.find((e) => e.tag === 'button').ref,
    }),
    /covered/,
  );
  assert.equal(clicks, 0);
  dom.window.close();
});

test('pointerdown target changes abort before activating a changed button', async () => {
  const { dom, run } = page();
  const button = dom.window.document.querySelector('#send');
  button.addEventListener('pointerdown', () => {
    button.textContent = 'Delete all';
  });
  let clicks = 0;
  button.addEventListener('click', () => clicks++);
  const read = run({ action: 'read' });
  await assert.rejects(
    run({
      action: 'click',
      snapshotId: read.snapshotId,
      ref: read.elements.find((e) => e.tag === 'button').ref,
    }),
    /changed/,
  );
  assert.equal(clicks, 0);
  assert.equal(dom.window.__firefoxBridgeDocument.snapshotId, null);
  dom.window.close();
});

test('unstable animation and navigation during a wait prevent mutation', async () => {
  const { dom, run } = page();
  const button = dom.window.document.querySelector('#send');
  let position = 10;
  button.getBoundingClientRect = () => ({
    x: position++,
    y: 10,
    left: 10,
    top: 10,
    right: 110,
    bottom: 30,
    width: 100,
    height: 20,
  });
  const read = run({ action: 'read' });
  await assert.rejects(
    run({
      action: 'click',
      snapshotId: read.snapshotId,
      ref: read.elements.find((e) => e.tag === 'button').ref,
    }),
    /moving/,
  );
  const read2 = run({ action: 'read' });
  const pending = run({
    action: 'fill',
    snapshotId: read2.snapshotId,
    ref: read2.elements.find((e) => e.label === 'Name').ref,
    value: 'new',
  });
  dom.window.history.pushState({}, '', '/other');
  await assert.rejects(pending, /page changed/);
  assert.equal(dom.window.document.querySelector('#name').value, '');
  dom.window.close();
});

test('canceled beforeinput preserves values and native setters bypass framework overrides', async () => {
  const { dom, run } = page();
  const field = dom.window.document.querySelector('#name');
  const cancel = (event) => event.preventDefault();
  field.addEventListener('beforeinput', cancel);
  let read = run({ action: 'read' });
  const canceled = await run({
    action: 'fill',
    snapshotId: read.snapshotId,
    ref: read.elements.find((e) => e.label === 'Name').ref,
    value: 'blocked',
  });
  assert.equal(canceled.performed, false);
  assert.equal(field.value, '');
  field.removeEventListener('beforeinput', cancel);
  const descriptor = Object.getOwnPropertyDescriptor(
    dom.window.HTMLInputElement.prototype,
    'value',
  );
  Object.defineProperty(field, 'value', {
    get() {
      return descriptor.get.call(this);
    },
    set() {
      throw new Error('framework setter');
    },
  });
  let seen;
  field.addEventListener('input', (event) => {
    seen = { data: event.data, inputType: event.inputType, composed: event.composed };
  });
  read = run({ action: 'read' });
  await run({
    action: 'fill',
    snapshotId: read.snapshotId,
    ref: read.elements.find((e) => e.label === 'Name').ref,
    value: 'native',
  });
  assert.equal(field.value, 'native');
  assert.deepEqual(seen, { data: 'native', inputType: 'insertReplacementText', composed: true });
  dom.window.close();
});

test('readonly, disabled fieldsets, and disabled optgroups are respected', async () => {
  const { dom, run } = page();
  const field = dom.window.document.querySelector('#name');
  field.readOnly = true;
  let read = run({ action: 'read' });
  assert.equal(read.elements.find((e) => e.label === 'Name').readonly, true);
  await assert.rejects(
    run({
      action: 'fill',
      snapshotId: read.snapshotId,
      ref: read.elements.find((e) => e.label === 'Name').ref,
      value: 'new',
    }),
    /read-only/,
  );
  const group = dom.window.document.createElement('fieldset');
  group.disabled = true;
  dom.window.document.body.append(group);
  group.append(field);
  read = run({ action: 'read' });
  const item = read.elements.find((e) => e.label === 'Name');
  assert.equal(item.disabled, true);
  assert.throws(
    () => run({ action: 'fill', snapshotId: read.snapshotId, ref: item.ref, value: 'new' }),
    /disabled/,
  );
  dom.window.document.querySelector('select').innerHTML =
    '<option value="a">A</option><optgroup disabled><option value="b">B</option></optgroup>';
  read = run({ action: 'read' });
  await assert.rejects(
    run({
      action: 'select',
      snapshotId: read.snapshotId,
      ref: read.elements.find((e) => e.tag === 'select').ref,
      values: ['b'],
    }),
    /disabled/,
  );
  dom.window.close();
});

test('shadow DOM participates in screenshot invalidation and respects hidden hosts', () => {
  const { dom, run } = page();
  const host = dom.window.document.createElement('div');
  dom.window.document.body.append(host);
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = '<button>Shadow action</button>';
  const observation = run({ action: 'geometry' });
  root.querySelector('button').textContent = 'Changed action';
  assert.throws(
    () => run({ action: 'point', observation, command: 'click', x: 20, y: 20 }),
    /expired/,
  );
  host.hidden = true;
  assert.ok(!run({ action: 'read' }).text.includes('Changed action'));
  dom.window.close();
});

test('sensitive fields require manual input while file inputs and their labels point to the upload tool', () => {
  const { dom, run } = page();
  dom.window.document.body.insertAdjacentHTML(
    'beforeend',
    '<input autocomplete="section-checkout shipping cc-number" value="CARD_SECRET"><div contenteditable="true" autocomplete="one-time-code">EDITABLE_SECRET</div><label for="upload" tabindex="0">Upload</label><input id="upload" type="file">',
  );
  const read = run({ action: 'read' });
  assert.ok(!JSON.stringify(read).includes('CARD_SECRET'));
  assert.ok(!JSON.stringify(read).includes('EDITABLE_SECRET'));
  const click = (item) => run({ action: 'click', snapshotId: read.snapshotId, ref: item.ref });
  for (const item of read.elements.filter((e) => e.sensitive && e.type !== 'file')) {
    assert.throws(() => click(item), /manual/);
  }
  assert.throws(
    () => click(read.elements.find((e) => e.tag === 'label')),
    /firefox_find.*file upload.*firefox_upload/,
  );
  assert.throws(
    () => click(read.elements.find((e) => e.type === 'file')),
    /firefox_find.*file upload.*firefox_upload/,
  );
  dom.window.close();
});

test('Enter activates buttons and canceled keydown prevents default activation', async () => {
  const { dom, run } = page();
  const button = dom.window.document.querySelector('#send');
  let clicks = 0;
  button.addEventListener('click', () => clicks++);
  let read = run({ action: 'read' });
  await run({
    action: 'key',
    snapshotId: read.snapshotId,
    ref: read.elements.find((e) => e.tag === 'button').ref,
    key: 'Enter',
  });
  assert.equal(clicks, 1);
  button.addEventListener('keydown', (event) => event.preventDefault());
  read = run({ action: 'read' });
  await run({
    action: 'key',
    snapshotId: read.snapshotId,
    ref: read.elements.find((e) => e.tag === 'button').ref,
    key: 'Enter',
  });
  assert.equal(clicks, 1);
  dom.window.close();
});
