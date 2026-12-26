import { $, node } from './panel-dom.ts';
import { t } from './panel-language.ts';

function shortcutFor(event: KeyboardEvent) {
  const key = event.key.toUpperCase();
  if (['BACKSPACE', 'DELETE'].includes(key)) {
    return '';
  }
  const modifiers = [
    event.ctrlKey && 'Ctrl',
    event.altKey && 'Alt',
    event.metaKey && 'Command',
  ].filter(Boolean);
  if (!/^F([1-9]|1[0-2])$/.test(key) && (!modifiers.length || !/^[A-Z0-9]$/.test(key))) {
    return null;
  }
  if (event.shiftKey) {
    modifiers.push('Shift');
  }
  return [...modifiers, key].join('+');
}

export async function setupShortcuts() {
  const help = $('#shortcut-help');
  const status = $('#shortcut-status');
  const rows = new Map<
    string,
    {
      row: HTMLDivElement;
      control: HTMLButtonElement;
      label: HTMLSpanElement;
      reset: HTMLButtonElement;
      key: string;
      shortcut?: string;
    }
  >();
  const commands = browser.commands;
  let editing: HTMLButtonElement | null = null;
  let saving = false;
  let statusKey = '';

  function feedback(key = '') {
    statusKey = key;
    status.textContent = key ? t(key) : '';
  }

  function edit(target: HTMLButtonElement | null) {
    editing = target;
    for (const { control, shortcut, key } of rows.values()) {
      control.setAttribute('aria-pressed', String(control === editing));
      control.textContent = control === editing ? t('shortcutPrompt') : shortcut || t('unassigned');
      control.setAttribute('aria-label', t('editShortcut', t(key)) + ' · ' + control.textContent);
    }
  }

  function relocalize() {
    for (const { label, reset, key } of rows.values()) {
      label.textContent = t(key);
      reset.textContent = t('reset');
      reset.setAttribute('aria-label', t('resetShortcut', t(key)));
    }
    feedback(statusKey);
    edit(editing);
  }

  async function load() {
    const list = await commands.getAll();
    for (const [name, row] of rows) {
      const command = list.find((item) => item.name === name);
      if (!command) {
        throw new Error(t('shortcutsUnavailable'));
      }
      row.shortcut = command.shortcut;
    }

    edit(null);
  }

  async function save(name: string, shortcut?: string) {
    if (saving) {
      return;
    }
    const requested =
      shortcut ?? browser.runtime.getManifest().commands?.[name]?.suggested_key?.default;
    if (requested && [...rows].some(([key, row]) => key !== name && row.shortcut === requested)) {
      feedback('shortcutConflict');
      return;
    }
    saving = true;
    edit(null);
    try {
      if (shortcut === undefined) {
        await commands.reset(name);
      } else {
        await commands.update({ name, shortcut });
      }

      await load();
      feedback(shortcut === undefined ? 'shortcutReset' : 'shortcutSaved');
    } catch {
      feedback('shortcutUnavailable');
    } finally {
      saving = false;
    }
  }

  for (const [name, key] of [
    ['_execute_sidebar_action', 'sidebar'],
    ['_execute_browser_action', 'popup'],
  ] as const) {
    const label = node('span');
    const row = node('div', undefined, 'shortcut-row');
    const control = node('button', undefined, 'secondary');
    const reset = node('button', undefined, 'quiet');
    control.type = reset.type = 'button';
    control.setAttribute('aria-describedby', 'shortcut-help');
    reset.addEventListener('click', () => void save(name));
    control.addEventListener('click', () => {
      if (saving) {
        return;
      }
      feedback();
      control.focus();
      edit(control === editing ? null : control);
    });
    control.addEventListener('blur', () => {
      if (editing === control) {
        edit(null);
      }
    });
    control.addEventListener('keydown', (event) => {
      if (editing !== control || event.key === 'Tab') {
        return;
      }
      event.preventDefault();
      if (event.key === 'Escape') {
        edit(null);
        feedback();
        return;
      }

      if (event.repeat || ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) {
        return;
      }
      const shortcut = shortcutFor(event);
      if (shortcut === null) {
        feedback('shortcutInvalid');
      } else {
        void save(name, shortcut);
      }
    });
    row.append(label, control, reset);
    rows.set(name, { row, control, label, reset, key });
  }

  try {
    await load();
    relocalize();
    for (const { row } of rows.values()) {
      help.before(row);
    }
    commands.onChanged?.addListener(({ name, newShortcut }) => {
      const row = rows.get(name);
      if (!row) {
        return;
      }
      row.shortcut = newShortcut;
      edit(editing);
    });
  } catch {
    help.dataset.text = 'shortcutsUnavailable';
    help.textContent = t('shortcutsUnavailable');
  }

  return relocalize;
}
