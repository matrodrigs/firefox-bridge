import en from '../extension/_locales/en/messages.json' with { type: 'json' };
import ptBR from '../extension/_locales/pt_BR/messages.json' with { type: 'json' };

const catalogs = { en, 'pt-BR': ptBR };
type Language = keyof typeof catalogs;
type Preference = 'auto' | Language;
const automatic: Language = browser.i18n.getMessage('language') === 'pt-BR' ? 'pt-BR' : 'en';

export let language: Language = automatic;

export function t(key: string, ...values: (string | number)[]) {
  const messages: Record<string, { message: string }> = catalogs[language];
  const message = messages[key]?.message ?? '';
  return message.replace(/\{(\d+)\}/g, (_, index: string) => String(values[Number(index)]));
}

export class PanelError extends Error {
  readonly code: string;
  private readonly values: (string | number)[];
  private readonly detail?: string;

  constructor(code: string, values: (string | number)[] = [], detail?: string) {
    super(detail ?? t(code, ...values));
    this.code = code;
    this.values = values;
    this.detail = detail;
  }

  localizedMessage() {
    return (language === 'en' && this.detail) || t(this.code, ...this.values) || t('genericError');
  }
}

export function localizeSiteControl(select: HTMLSelectElement) {
  const { capability, origin, defaultDecision } = select.dataset;
  if (capability && origin) {
    select.setAttribute('aria-label', t('siteLabel', t(capability), origin));
  }
  for (const option of select.options) {
    option.textContent =
      option.value === 'inherit' && defaultDecision
        ? t('inherited', t(defaultDecision))
        : t(option.value);
  }
}

function localizePanel() {
  document.documentElement.lang = language;
  for (const element of document.querySelectorAll<HTMLElement>('[data-text]')) {
    if (element.dataset.text) {
      element.textContent = t(element.dataset.text);
    }
  }

  for (const element of document.querySelectorAll<HTMLElement>('[data-label]')) {
    if (element.dataset.label) {
      const label = t(element.dataset.label);
      element.setAttribute('aria-label', label);
      if (element.hasAttribute('title')) {
        element.title = label;
      }
    }
  }

  for (const select of document.querySelectorAll('select')) {
    localizeSiteControl(select);
  }
  for (const remove of document.querySelectorAll<HTMLButtonElement>('[data-remove-rule]')) {
    remove.setAttribute('aria-label', t('removeRule', remove.dataset.removeRule ?? ''));
  }
}

export async function setupLanguage(onLanguageChange: () => void) {
  const choices = document.querySelectorAll<HTMLInputElement>('input[name="panel-language"]');
  const error = document.querySelector<HTMLElement>('#language-error');
  let preference: Preference | undefined;
  let revision = 0;

  function apply(value: unknown) {
    const first = preference === undefined;
    const previous = language;
    preference = value === 'pt-BR' || value === 'en' ? value : 'auto';
    language = preference === 'auto' ? automatic : preference;
    for (const input of choices) {
      input.checked = input.value === preference;
    }
    if (error) {
      error.hidden = true;
    }

    if (first || previous !== language) {
      localizePanel();
      onLanguageChange();
    }
  }

  browser.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'local' && changes.panelLanguage) {
      revision++;
      apply(changes.panelLanguage.newValue);
    }
  });

  const stored = await browser.storage?.local.get('panelLanguage').catch(() => undefined);
  if (!preference) {
    apply(stored?.panelLanguage);
  }

  for (const input of choices) {
    input.addEventListener('change', async () => {
      if (!input.checked) {
        return;
      }
      const current = ++revision;
      try {
        await browser.storage?.local.set({ panelLanguage: input.value });
      } catch {
        if (current === revision) {
          apply(preference);
          if (error) {
            error.textContent = t('languageSaveError');
            error.hidden = false;
          }
        }
        return;
      }

      if (current === revision) {
        apply(input.value);
      }
    });
  }
}
