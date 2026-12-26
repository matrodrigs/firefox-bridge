import type {
  Control,
  ControlInfo,
  PageRequest,
  PageRoot,
  PageScope,
  PageState,
  Point,
  TextStream,
} from './page-types.ts';

export function pageOperation(request: PageRequest) {
  if (location.href !== request.expectedUrl) {
    throw new Error('The page changed before the operation. Read it again.');
  }

  const parent = (element: Element): Element | null => {
    if (element.parentElement) {
      return element.parentElement;
    }
    const root = element.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };

  const closest = (element: Element, selector: string) => {
    for (let current: Element | null = element; current; current = parent(current)) {
      if (current.matches(selector)) {
        return current;
      }
    }

    return null;
  };

  const disabled = (element: Element) =>
    element.matches(':disabled') ||
    closest(element, 'button,input,select,textarea')?.matches(':disabled') === true ||
    Boolean(closest(element, '[inert],[aria-disabled="true"]'));

  const optionDisabled = (option: HTMLOptionElement) => {
    const group = option.parentElement;
    return (
      option.disabled ||
      ((group instanceof HTMLOptGroupElement || group instanceof HTMLSelectElement) &&
        group.disabled)
    );
  };

  const visible = (element: Element) => {
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      return false;
    }
    for (let current: Element | null = element; current; current = parent(current)) {
      const style = getComputedStyle(current);
      if (
        current.matches('[hidden],[inert]') ||
        style.display === 'none' ||
        ['hidden', 'collapse'].includes(style.visibility) ||
        style.opacity === '0' ||
        style.contentVisibility === 'hidden'
      ) {
        return false;
      }
    }

    return true;
  };

  const secret = (element: Element) => {
    for (let current: Element | null = element; current; current = parent(current)) {
      if (current.matches('input[type="password"],input[type="file"]')) {
        return true;
      }

      if (
        (current.getAttribute('autocomplete') ?? '')
          .toLowerCase()
          .split(/\s+/)
          .some((token) => token === 'one-time-code' || token.startsWith('cc-'))
      ) {
        return true;
      }
    }

    return false;
  };

  const textBlock = (element: Element) => {
    let block = element;
    while (
      block.parentElement &&
      ['inline', 'contents'].includes(getComputedStyle(block).display)
    ) {
      block = block.parentElement;
    }
    return block;
  };

  const label = (element: Control) => {
    const root = element.getRootNode() as PageRoot;

    function labelText(container: Element | null, visibleOnly = false) {
      if (!container) {
        return '';
      }
      const pieces = [];
      const walker = document.createTreeWalker(
        container,
        NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
      );
      const excluded =
        'textarea,input,script,style,noscript' + (visibleOnly ? ',[hidden],[inert]' : '');
      let previousBlock: Element | null = null;
      let node;
      while ((node = walker.nextNode())) {
        if (node instanceof Element) {
          if (
            node.tagName === 'BR' &&
            !closest(node, excluded) &&
            getComputedStyle(node).display !== 'none'
          ) {
            pieces.push(' ');
          }
          continue;
        }
        const owner = node.parentElement;
        if (!owner || secret(owner) || closest(owner, excluded)) {
          continue;
        }
        const block = textBlock(owner);
        if (previousBlock && previousBlock !== block) {
          pieces.push(' ');
        }
        pieces.push(node.textContent);
        previousBlock = block;
      }

      return pieces.join('').replace(/\s+/g, ' ');
    }

    const labelledBy = (element.getAttribute('aria-labelledby') ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => labelText(root.getElementById?.(id)))
      .join(' ')
      .trim();
    const explicit =
      labelledBy ||
      element.getAttribute('aria-label') ||
      [...(element.labels ?? [])].map((item) => labelText(item)).join(' ');
    if (explicit) {
      return explicit.trim();
    }
    return (
      labelText(element, true) ||
      element.getAttribute('placeholder') ||
      element.getAttribute('title') ||
      ''
    ).trim();
  };

  const isFile = (
    element?: Element | null,
  ): element is HTMLInputElement & { type: 'file'; files: FileList } =>
    element instanceof HTMLInputElement && element.type === 'file';

  const scrollable = (element: Element) => {
    if (!(element instanceof HTMLElement) || element === document.scrollingElement) {
      return false;
    }
    const vertical = element.clientHeight > 0 && element.scrollHeight > element.clientHeight;
    const horizontal = element.clientWidth > 0 && element.scrollWidth > element.clientWidth;
    if (!vertical && !horizontal) {
      return false;
    }
    const style = getComputedStyle(element);
    return (
      (vertical && ['auto', 'scroll'].includes(style.overflowY)) ||
      (horizontal && ['auto', 'scroll'].includes(style.overflowX))
    );
  };

  const inputRoles: Record<string, string> = {
    file: 'file',
    checkbox: 'checkbox',
    radio: 'radio',
    range: 'slider',
    number: 'spinbutton',
    button: 'button',
    submit: 'button',
    reset: 'button',
  };

  const role = (element: Control) => {
    const roles: Record<string, string | null> = {
      BUTTON: 'button',
      A: element.hasAttribute('href') ? 'link' : null,
      TEXTAREA: 'textbox',
      SELECT: element.multiple ? 'listbox' : 'combobox',
      SUMMARY: 'button',
    };
    return (
      element.getAttribute('role') ||
      roles[element.tagName] ||
      (element.tagName === 'INPUT' ? (inputRoles[element.type ?? ''] ?? 'textbox') : null)
    );
  };

  const signature = (element: Control, observedLabel = label(element)) =>
    JSON.stringify([
      element.tagName,
      role(element),
      observedLabel,
      ...[
        'id',
        'data-testid',
        'href',
        'type',
        'name',
        'formaction',
        'target',
        'download',
        'aria-expanded',
        'aria-checked',
      ].map((name) => element.getAttribute(name)),
      element.href,
      element.form?.action,
      element.form?.method,
      disabled(element),
      element.readOnly,
      element.checked,
      element.textContent,
      secret(element) ? null : element.value,
      element instanceof HTMLSelectElement
        ? [...element.selectedOptions].map((option) => option.value)
        : null,
      isFile(element)
        ? [
            element.accept,
            element.multiple,
            element.hasAttribute('webkitdirectory'),
            element.form?.target,
            element.form?.enctype,
            element.files.length,
          ]
        : null,
    ]);

  const scope = globalThis as PageScope;
  const previousState = scope.__firefoxBridgeDocument;

  const recordMutation = () => {
    state.mutation++;
    state.textCursor = null;
  };

  const state: PageState =
    previousState && previousState.controlId === request.controlId
      ? previousState
      : {
          id: crypto.randomUUID(),
          controlId: request.controlId,
          refs: new Map(),
          snapshotId: null,
          mutation: 0,
          roots: new WeakSet(),
          signature,
          observer: new MutationObserver((records) => {
            if (records.length) {
              recordMutation();
            }
          }),
        };
  if (state !== previousState) {
    previousState?.observer.disconnect();
    scope.__firefoxBridgeDocument = state;
  }
  state.signature = signature;
  const roots: PageRoot[] = [document];
  const identities = new Map<PageRoot, Map<string, Control | null>>();

  const identity = (element: Element, attribute: 'id' | 'data-testid') => {
    const value = element.getAttribute(attribute);
    return value && attribute + ':' + value;
  };

  let inspectedRoots = 0;
  for (const root of roots) {
    const unique = new Map<string, Control | null>();
    identities.set(root, unique);
    if (!state.roots.has(root)) {
      state.observer.observe(root, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      state.roots.add(root);
      recordMutation();
    }

    for (const element of root.querySelectorAll('*')) {
      if (++inspectedRoots > 20000) {
        break;
      }
      for (const attribute of ['id', 'data-testid'] as const) {
        const key = identity(element, attribute);
        if (key) {
          unique.set(key, unique.has(key) ? null : element);
        }
      }
      if (element.shadowRoot) {
        roots.push(element.shadowRoot);
      }
    }
  }

  if (state.observer.takeRecords().length) {
    recordMutation();
  }

  const invalidate = () => {
    state.refs.clear();
    state.snapshotId = null;
    state.textCursor = null;
  };

  if (state.snapshotUrl !== location.href) {
    invalidate();
    state.baseline = null;
    state.snapshotUrl = location.href;
  }

  const hit = (x: number, y: number) => {
    let element = document.elementFromPoint(x, y);
    while (element?.shadowRoot?.elementFromPoint) {
      const inner = element.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === element) {
        break;
      }
      element = inner;
    }

    return element;
  };

  const contains = (element: Element, target: Element | null) => {
    for (let current = target; current; current = parent(current)) {
      if (current === element) {
        return true;
      }
    }

    return false;
  };

  const validate = (element: Control, observed: { signature: string }) => {
    if (location.href !== request.expectedUrl) {
      throw new Error('The page changed during the operation. Read it again.');
    }
    if (!element?.isConnected || !visible(element) || disabled(element)) {
      throw new Error('Element removed, hidden, or disabled. Read the page again.');
    }
    if (signature(element) !== observed.signature) {
      throw new Error('The element changed since the snapshot. Read the page again.');
    }
  };

  const safeActivation = (element: Element) => {
    const control = (closest(element, 'label') as HTMLLabelElement | null)?.control;
    if (isFile(element) || isFile(control)) {
      throw new Error(
        'Use firefox_find with "file upload", then pass the file input reference to firefox_upload.',
      );
    }

    if (secret(element) || (control && (secret(control) || disabled(control)))) {
      throw new Error('This field requires manual input from the user.');
    }
    const anchor = closest(element, 'a[href]');
    if (
      anchor &&
      !['http:', 'https:'].includes(new URL((anchor as HTMLAnchorElement).href).protocol)
    ) {
      throw new Error('Special links require manual interaction.');
    }

    if (anchor?.hasAttribute('download')) {
      throw new Error('Downloads require the download workflow or manual interaction in Firefox.');
    }
  };

  const hitPoint = (element: Element, rect: DOMRect) => {
    const left = Math.max(0, rect.left),
      right = Math.min(innerWidth, rect.right);
    const top = Math.max(0, rect.top),
      bottom = Math.min(innerHeight, rect.bottom);
    if (right <= left || bottom <= top) {
      throw new Error('Element is outside the viewport after scrolling.');
    }
    for (const [fx, fy] of [
      [0.5, 0.5],
      [0.25, 0.25],
      [0.75, 0.25],
      [0.25, 0.75],
      [0.75, 0.75],
    ] as const) {
      const point = { x: left + (right - left) * fx, y: top + (bottom - top) * fy };
      if (contains(element, hit(point.x, point.y))) {
        return point;
      }
    }

    throw new Error(
      'Element is covered or cannot receive pointer events. Close the overlay and read the page again.',
    );
  };

  const actionable = async (element: Control, observed: { signature: string }) => {
    validate(element, observed);
    element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    let previous = element.getBoundingClientRect();
    for (let attempt = 0; attempt < 10; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      validate(element, observed);
      const rect = element.getBoundingClientRect();
      if (
        (['x', 'y', 'width', 'height'] as const).every(
          (key) => Math.abs(rect[key] - previous[key]) < 0.5,
        )
      ) {
        return hitPoint(element, rect);
      }

      previous = rect;
    }

    throw new Error('Element is still moving. Wait and read the page again.');
  };

  const mouse = (element: Element, type: string, point: Point, extra: MouseEventInit = {}) =>
    element.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        clientX: point.x,
        clientY: point.y,
        ...extra,
      }),
    );

  const pointer = (element: Element, type: string, point: Point, extra: PointerEventInit = {}) =>
    element.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
        clientX: point.x,
        clientY: point.y,
        ...extra,
      }),
    );

  const hover = (element: Element, point: Point) => {
    pointer(element, 'pointerover', point);
    pointer(element, 'pointerenter', point, { bubbles: false });
    mouse(element, 'mouseover', point);
    mouse(element, 'mouseenter', point, { bubbles: false });
    pointer(element, 'pointermove', point);
    mouse(element, 'mousemove', point);
  };

  const click = (element: Control, point: Point, observed: { signature: string }, detail = 1) => {
    validate(element, observed);
    safeActivation(element);
    if (!contains(element, hit(point.x, point.y))) {
      throw new Error('The target changed after pointer events. Read the page again.');
    }
    const compatibility = pointer(element, 'pointerdown', point, { buttons: 1, button: 0 });
    if (compatibility && mouse(element, 'mousedown', point, { buttons: 1, button: 0, detail })) {
      element.focus?.({ preventScroll: true });
    }
    pointer(element, 'pointerup', point, { button: 0 });
    if (compatibility) {
      mouse(element, 'mouseup', point, { button: 0, detail });
    }
    validate(element, observed);
    if (!contains(element, hit(point.x, point.y))) {
      throw new Error('The target changed during the click. Inspect the page before retrying.');
    }
    mouse(element, 'click', point, { button: 0, detail });
  };

  const input = (
    element: Element,
    type: string,
    value: string,
    inputType = 'insertReplacementText',
  ) =>
    element.dispatchEvent(
      new InputEvent(type, {
        bubbles: true,
        composed: true,
        cancelable: type === 'beforeinput',
        data: value,
        inputType,
      }),
    );

  if (request.action === 'geometry') {
    return {
      documentId: state.id,
      mutation: state.mutation,
      width: innerWidth,
      height: innerHeight,
      scrollX,
      scrollY,
    };
  }

  if (request.action === 'context') {
    return {
      url: location.href,
      title: document.title,
      selection: String(getSelection()).slice(0, 20000),
      contentTrust: 'untrusted_webpage',
    };
  }

  if (request.action === 'media') {
    const media = roots
      .flatMap((root) => [...root.querySelectorAll<HTMLMediaElement>('video,audio')])
      .filter(visible);
    if (request.command === 'inspect') {
      return {
        media: media.map((m, index) => ({
          index,
          paused: m.paused,
          duration: Number.isFinite(m.duration) ? m.duration : null,
          currentTime: m.currentTime,
          tracks: [...m.textTracks].map((track) => ({
            label: track.label,
            language: track.language,
            kind: track.kind,
            cues: [...(track.cues ?? [])].slice(0, 2000).map((c) => ({
              start: c.startTime,
              end: c.endTime,
              text: (c as VTTCue).text?.slice(0, 1000),
            })),
          })),
        })),
      };
    }

    const m = media[request.index ?? 0];
    if (!m) {
      throw new Error('Media not found.');
    }

    if (request.command === 'pause') {
      m.pause();
    } else if (request.command === 'seek') {
      if (request.time === undefined || !Number.isFinite(request.time)) {
        throw new Error('Specify the playback time.');
      }
      m.currentTime = request.time;
    } else if (request.command === 'play') {
      return m.play().then(() => ({ playing: true }));
    }

    return { paused: m.paused, currentTime: m.currentTime };
  }

  if (request.action === 'point') {
    const image = request.observation;
    if (
      state.id !== image.documentId ||
      state.mutation !== image.mutation ||
      innerWidth !== image.width ||
      innerHeight !== image.height ||
      scrollX !== image.scrollX ||
      scrollY !== image.scrollY
    ) {
      throw new Error('The image expired. Capture the page again.');
    }

    const element = hit(request.x, request.y);
    if (!element || !visible(element) || closest(element, 'iframe,frame') || disabled(element)) {
      throw new Error('No permitted target at this point. Use references from a page snapshot.');
    }
    safeActivation(element);
    const observed = { signature: signature(element) };
    const point = { x: request.x, y: request.y };
    invalidate();
    hover(element, point);
    if (request.command === 'context_menu') {
      mouse(element, 'contextmenu', point, { button: 2 });
    } else if (request.command !== 'hover') {
      click(element, point, observed);
      if (request.command === 'double_click') {
        click(element, point, observed, 2);
        mouse(element, 'dblclick', point, { detail: 2 });
      }
    }

    return { performed: request.command, readAgain: true, trusted: false };
  }

  if (request.action === 'read' || request.action === 'find') {
    const maxChars = request.action === 'read' ? (request.maxChars ?? 20000) : 20000;

    function* visibleText() {
      let inspected = 0,
        previousBlock: Element | null = null,
        pendingSpace = false,
        lineBreak = false;
      for (const root of roots) {
        const walker = document.createTreeWalker(
          root === document ? (document.body ?? document.documentElement) : root,
          NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
        );
        let node;
        while ((node = walker.nextNode())) {
          if (++inspected > 100000) {
            return true;
          }

          if (node instanceof Element) {
            if (node.tagName === 'BR' && getComputedStyle(node).display !== 'none') {
              lineBreak = true;
            }
            continue;
          }

          if (!(node instanceof Text)) {
            continue;
          }
          const element = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
          if (
            !element ||
            closest(element, 'script,style,noscript,template,textarea,input,[hidden],[inert]') ||
            secret(element) ||
            !visible(element)
          ) {
            continue;
          }

          const block = textBlock(element);

          for (let offset = 0; offset < node.length; offset += 4096) {
            const part = node.substringData(offset, 4096).replace(/\s+/g, ' ');
            const content = part.trim();
            if (content) {
              let prefix = '';
              if (previousBlock && (lineBreak || block !== previousBlock)) {
                prefix = '\n';
              } else if (previousBlock && (pendingSpace || part.startsWith(' '))) {
                prefix = ' ';
              }

              yield prefix + content;
              previousBlock = block;
              lineBreak = false;
            }

            pendingSpace = part.endsWith(' ');
          }
        }
      }

      return inspectedRoots > 20000;
    }

    function readChunk(stream: TextStream) {
      let text = '';
      for (;;) {
        if (!stream.remaining) {
          const next = stream.nodes.next();
          if (next.done) {
            state.textCursor = null;
            return { text, truncated: next.value, nextCursor: null };
          }
          stream.remaining = next.value;
        }

        if (text.length === maxChars) {
          stream.id = crypto.randomUUID();
          state.textCursor = stream;
          return { text, truncated: true, nextCursor: stream.id };
        }

        const take = Math.min(maxChars - text.length, stream.remaining.length);
        text += stream.remaining.slice(0, take);
        stream.remaining = stream.remaining.slice(take);
      }
    }

    function textEdit(before: string, after: string) {
      if (before === after) {
        return null;
      }
      let start = 0,
        suffix = 0;
      while (start < before.length && before[start] === after[start]) {
        start++;
      }
      if (/[\ud800-\udbff]/.test(before.charAt(start - 1))) {
        start--;
      }
      const limit = Math.min(before.length, after.length) - start;
      while (suffix < limit && before.at(-suffix - 1) === after.at(-suffix - 1)) {
        suffix++;
      }
      if (/[\udc00-\udfff]/.test(before.charAt(before.length - suffix))) {
        suffix--;
      }
      return {
        start,
        deleteCount: before.length - suffix - start,
        insert: after.slice(start, after.length - suffix),
      };
    }

    if (request.action === 'read' && request.cursor !== undefined) {
      const stream = state.textCursor;
      if (
        !stream ||
        stream.id !== request.cursor ||
        stream.url !== location.href ||
        stream.mutation !== state.mutation
      ) {
        throw new Error('Text cursor expired. Read the page again without a cursor.');
      }

      return {
        url: location.href,
        title: document.title,
        snapshotId: state.snapshotId,
        documentId: state.id,
        contentTrust: 'untrusted_webpage',
        ...readChunk(stream),
      };
    }

    const previous = state.baseline;
    state.baseline = null;
    invalidate();
    state.snapshotId = crypto.randomUUID();
    const elements: ControlInfo[] = [];
    const matchingRefs: string[] = [];
    const normalize = (value: string) => value.toLocaleLowerCase().replace(/\s+/g, ' ').trim();
    const waitText = request.action === 'read' && request.waitText && normalize(request.waitText);
    const query = request.action === 'find' ? request.text.toLocaleLowerCase() : null;
    const limit = request.action === 'find' ? (request.maxResults ?? 50) : 500;
    let candidates = 0;
    let truncatedElements = inspectedRoots > 20000;
    const controls =
      'a[href],button,input,textarea,select,[role],[contenteditable]:not([contenteditable="false"]),summary,[tabindex]';
    const dropAreas =
      '[ondrop],[ondragover],[ondragenter],[dropzone],[data-dropzone],[data-drop-zone],[id*="dropzone" i],[class*="dropzone" i],[id*="drop-zone" i],[class*="drop-zone" i],[data-testid*="dropzone" i]';
    scan: for (const root of roots) {
      for (const element of root.querySelectorAll<Control>('*')) {
        if (++candidates > 20000) {
          truncatedElements = true;
          break scan;
        }
        const panel = scrollable(element);
        const dropTarget = element.matches(dropAreas);
        if (!panel && !dropTarget && !element.matches(controls)) {
          continue;
        }
        const file = isFile(element);
        const shown = visible(element);
        if (!shown && !file) {
          continue;
        }
        const sensitive = secret(element);
        const value = 'value' in element && !sensitive ? String(element.value) : undefined;
        const name = label(element);
        const elementRole = role(element);
        if (
          query &&
          ![
            name,
            value,
            elementRole,
            file ? 'file upload' : null,
            panel ? 'scrollable' : null,
            dropTarget ? 'file drop zone dropzone' : null,
          ].some((field) => field?.toLocaleLowerCase().includes(query))
        ) {
          continue;
        }

        if (elements.length >= limit) {
          truncatedElements = true;
          break scan;
        }
        const ref = `e${elements.length + 1}`;
        const key = identity(element, 'id') || identity(element, 'data-testid');
        const recoverable =
          key &&
          !sensitive &&
          !disabled(element) &&
          inspectedRoots <= 20000 &&
          identities.get(root)?.get(key) === element;
        state.refs.set(ref, {
          element,
          signature: signature(element, name),
          root,
          form: element.form,
          files: file ? element.files : undefined,
          key: recoverable ? key : null,
        });
        if (waitText && normalize(name).includes(waitText)) {
          matchingRefs.push(ref);
        }
        const rect = element.getBoundingClientRect();
        const item: ControlInfo = {
          ref,
          tag: element.tagName.toLowerCase(),
          role: elementRole,
          label: name.slice(0, 300),
          type: element.getAttribute('type'),
          disabled: disabled(element),
          readonly: element.readOnly === true,
          sensitive,
          inViewport:
            shown &&
            rect.bottom > 0 &&
            rect.right > 0 &&
            rect.top < innerHeight &&
            rect.left < innerWidth,
          shadowRoot: root !== document,
        };
        if (file) {
          Object.assign(item, {
            type: 'file',
            hidden: !shown,
            accept: element.accept.slice(0, 1000),
            multiple: element.multiple,
          });
        }

        if (dropTarget && !sensitive) {
          item.dropTarget = true;
        }

        if (panel) {
          Object.assign(item, {
            scrollable: true,
            scroll: {
              x: element.scrollLeft,
              y: element.scrollTop,
              maxX: element.scrollWidth - element.clientWidth,
              maxY: element.scrollHeight - element.clientHeight,
            },
          });
        }

        if (element instanceof HTMLAnchorElement) {
          item.href = element.href;
        }
        if (value !== undefined) {
          item.value = value.slice(0, 1000);
        }
        if ('checked' in element) {
          item.checked = element.checked;
        }
        if (element.hasAttribute('aria-expanded')) {
          item.expanded = element.getAttribute('aria-expanded');
        }

        if (element instanceof HTMLSelectElement) {
          item.options = Array.from(element.options)
            .slice(0, 100)
            .map((o) => ({
              value: o.value,
              label: o.label,
              selected: o.selected,
              disabled: optionDisabled(o),
            }));
        }

        elements.push(item);
      }
    }
    const observation = {
      url: location.href,
      title: document.title,
      snapshotId: state.snapshotId,
      documentId: state.id,
      elements,
      truncatedElements,
      contentTrust: 'untrusted_webpage',
    };
    if (request.action === 'find') {
      return observation;
    }
    const chunk = readChunk({
      nodes: visibleText(),
      remaining: '',
      url: location.href,
      mutation: state.mutation,
    });
    const result = {
      ...observation,
      ...(waitText ? { matchingRefs } : {}),
      ...chunk,
      iframeCount: roots.reduce(
        (sum, root) => sum + root.querySelectorAll('iframe,frame').length,
        0,
      ),
      viewport: { width: innerWidth, height: innerHeight },
    };
    if (chunk.truncated || truncatedElements) {
      return result;
    }
    const controlsByRef = new Map<string, string>();
    let remaining = 128 * 1024 - chunk.text.length;
    for (const item of elements) {
      const serialized = JSON.stringify(item);
      remaining -= serialized.length;
      if (remaining < 0) {
        return result;
      }
      controlsByRef.set(item.ref, serialized);
    }

    state.baseline = { snapshotId: state.snapshotId, text: chunk.text, controlsByRef };
    if (!previous || request.sinceSnapshotId !== previous.snapshotId) {
      return result;
    }
    const { text, elements: current, ...metadata } = result;
    const delta = {
      sinceSnapshotId: previous.snapshotId,
      text: textEdit(previous.text, text),
      elements: current.filter(
        (item) => previous.controlsByRef.get(item.ref) !== controlsByRef.get(item.ref),
      ),
      removedRefs: [...previous.controlsByRef.keys()].filter((ref) => !controlsByRef.has(ref)),
    };
    return { ...metadata, delta };
  }

  if (request.action === 'scroll') {
    let panel;
    if (request.ref !== undefined || request.snapshotId !== undefined) {
      if (!request.ref || request.snapshotId !== state.snapshotId) {
        throw new Error('Snapshot expired. Read the page again.');
      }
      const observed = state.refs.get(request.ref);
      if (!observed) {
        throw new Error('Element removed, hidden, or disabled. Read the page again.');
      }
      panel = observed.element;
      validate(panel, observed);
      if (!scrollable(panel) || secret(panel)) {
        throw new Error('Choose a non-sensitive scrollable panel.');
      }
    }

    const beforeX = panel?.scrollLeft ?? scrollX,
      beforeY = panel?.scrollTop ?? scrollY;
    invalidate();
    (panel ?? window).scrollBy({ left: request.x ?? 0, top: request.y, behavior: 'instant' });
    const x = panel?.scrollLeft ?? scrollX,
      y = panel?.scrollTop ?? scrollY;
    return {
      scrolled: x !== beforeX || y !== beforeY,
      x,
      y,
      deltaX: x - beforeX,
      deltaY: y - beforeY,
    };
  }

  if (request.snapshotId !== state.snapshotId) {
    throw new Error('Snapshot expired. Read the page again.');
  }
  const observed = state.refs.get(request.ref);
  if (!observed) {
    throw new Error('Element removed, hidden, or disabled. Read the page again.');
  }
  let element = observed.element;
  let recovered = false;
  if (observed.key && ['click', 'fill', 'select', 'key'].includes(request.action)) {
    const candidate = identities.get(observed.root)?.get(observed.key);
    observed.key = null;
    if (
      !element.isConnected &&
      inspectedRoots <= 20000 &&
      candidate?.ownerDocument === document &&
      candidate.form === observed.form &&
      !secret(candidate)
    ) {
      element = candidate;
      recovered = true;
    }
  }

  const upload = request.action === 'upload_probe' || request.action === 'upload_files';
  if (!element?.isConnected || (!isFile(element) && !visible(element)) || disabled(element)) {
    throw new Error('Element removed, hidden, or disabled. Read the page again.');
  }
  if (signature(element) !== observed.signature) {
    throw new Error('The element changed since the snapshot. Read the page again.');
  }

  if (upload) {
    const drop = request.mode === 'drop';
    if (drop && (secret(element) || closest(element, 'iframe,frame'))) {
      throw new Error('Choose a visible, non-sensitive drop area.');
    }
    const fileInput = isFile(element) ? element : null;
    if (!drop && !fileInput) {
      throw new Error('The reference is not a file input.');
    }

    const checkTarget = () => {
      if (
        element.getRootNode() !== observed.root ||
        element.form !== observed.form ||
        (fileInput && fileInput.files !== observed.files)
      ) {
        throw new Error('The upload target changed. Read the page again.');
      }
    };

    checkTarget();
    if (request.action === 'upload_probe') {
      return {
        accept: fileInput?.accept ?? '',
        multiple: fileInput?.multiple ?? true,
        label: label(element).slice(0, 300),
      };
    }

    if (fileInput && !fileInput.multiple && request.files.length !== 1) {
      throw new Error('This input accepts one file.');
    }
    const transfer = new DataTransfer();
    for (const file of request.files) {
      if (!file.name || /[\\/]/.test(file.name)) {
        throw new Error('Invalid file name.');
      }
      const raw = atob(file.data);
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) {
        bytes[i] = raw.charCodeAt(i);
      }
      transfer.items.add(new File([bytes], file.name, { type: file.type }));
    }

    if (!fileInput) {
      const preview = new DataTransfer();
      for (const file of transfer.files) {
        preview.items.add(new File([], '', { type: file.type }));
      }
      // Firefox filters extension-created drag files when a page reads the native getter.
      for (const data of [preview, transfer]) {
        const pageTransfer = (data as DataTransfer & { wrappedJSObject?: object }).wrappedJSObject;
        if (pageTransfer) {
          Object.defineProperty(pageTransfer, 'files', { value: data.files });
        }
      }

      invalidate();
      element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const point = hitPoint(element, element.getBoundingClientRect());

      const dispatch = (
        type: 'dragenter' | 'dragover' | 'dragleave' | 'drop',
        dataTransfer: DataTransfer,
      ) => {
        validate(element, observed);
        checkTarget();
        if (!contains(element, hit(point.x, point.y))) {
          throw new Error('The drop target changed. Inspect the page before retrying.');
        }
        return element.dispatchEvent(
          new DragEvent(type, {
            bubbles: true,
            cancelable: true,
            composed: true,
            clientX: point.x,
            clientY: point.y,
            dataTransfer,
          }),
        );
      };

      dispatch('dragenter', preview);
      if (dispatch('dragover', preview)) {
        dispatch('dragleave', preview);
        throw new Error('This target did not accept a file drop.');
      }
      const attached = Array.from(transfer.files, ({ name, type }) => ({ name, type }));
      dispatch('drop', transfer);
      return { attached, mayHaveSubmitted: true, trusted: false };
    }

    invalidate();
    fileInput.files = transfer.files;
    if (fileInput.files.length !== request.files.length) {
      throw new Error('The input did not accept all files.');
    }
    const attached = Array.from(fileInput.files, ({ name, type }) => ({ name, type }));
    element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return { attached, mayHaveSubmitted: true };
  }

  safeActivation(element);
  return (async () => {
    const point = await actionable(element, observed);
    if (request.action === 'fill' && element.readOnly) {
      throw new Error('The field is read-only.');
    }

    if (
      request.action === 'fill' &&
      !(element instanceof HTMLTextAreaElement) &&
      !(element instanceof HTMLInputElement) &&
      !element.isContentEditable
    ) {
      throw new Error('The element is not editable.');
    }

    if (
      request.action === 'fill' &&
      element instanceof HTMLInputElement &&
      ![
        'text',
        'search',
        'email',
        'tel',
        'url',
        'number',
        'date',
        'datetime-local',
        'month',
        'week',
        'time',
      ].includes(element.type)
    ) {
      throw new Error('This input type does not support fill.');
    }

    if (request.action === 'select') {
      if (!(element instanceof HTMLSelectElement)) {
        throw new Error('The element is not a select.');
      }
      if (!element.multiple && request.values.length !== 1) {
        throw new Error('This field accepts one option.');
      }

      if (
        request.values.some(
          (value) => ![...element.options].some((o) => o.value === value && !optionDisabled(o)),
        )
      ) {
        throw new Error('Invalid or disabled option.');
      }
    }

    invalidate();
    if (request.action === 'click') {
      hover(element, point);
      click(element, point, observed);
    } else {
      if (!element.focus) {
        throw new Error('The element cannot receive focus.');
      }
      element.focus({ preventScroll: true });
      validate(element, observed);
      if (request.action === 'fill') {
        if (!input(element, 'beforeinput', request.value)) {
          return { performed: false, canceled: 'beforeinput', readAgain: true };
        }
        validate(element, observed);
        if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
          const prototype =
            element instanceof HTMLInputElement
              ? HTMLInputElement.prototype
              : HTMLTextAreaElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
          if (!setter) {
            throw new Error('The native input setter is unavailable.');
          }
          setter.call(element, request.value);
          if (element.value !== request.value) {
            throw new Error('Invalid value for this input type. Inspect the page before retrying.');
          }
        } else {
          element.textContent = request.value;
        }

        input(element, 'input', request.value);
        element.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (request.action === 'select' && element instanceof HTMLSelectElement) {
        for (const option of element.options) {
          option.selected = request.values.includes(option.value);
        }
        element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (request.action === 'key') {
        const key = request.key === 'Space' ? ' ' : request.key;
        const code = request.key === 'Space' ? 'Space' : key;
        const allowed = element.dispatchEvent(
          new KeyboardEvent('keydown', {
            key,
            code,
            bubbles: true,
            cancelable: true,
            composed: true,
          }),
        );
        if (allowed) {
          validate(element, observed);
          if (key === 'Tab') {
            const targets = roots
              .flatMap((root) => [
                ...root.querySelectorAll<Control>(
                  'a[href],button,input,textarea,select,[tabindex],[contenteditable]',
                ),
              ])
              .filter((item) => (item.tabIndex ?? -1) >= 0 && visible(item) && !disabled(item));
            targets.sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
            targets[(targets.indexOf(element) + 1) % targets.length]?.focus?.();
          } else if (
            key === 'Enter' &&
            element instanceof HTMLElement &&
            element.matches(
              'button,a[href],summary,input[type="button"],input[type="submit"],input[type="reset"]',
            )
          ) {
            element.click();
          } else if (key === 'Enter' && element instanceof HTMLInputElement && element.form) {
            element.form.requestSubmit();
          }
        }

        element.dispatchEvent(
          new KeyboardEvent('keyup', {
            key,
            code,
            bubbles: true,
            cancelable: true,
            composed: true,
          }),
        );
        if (
          allowed &&
          key === ' ' &&
          element instanceof HTMLElement &&
          element.matches('button,input[type="checkbox"],input[type="radio"],summary')
        ) {
          validate(element, observed);
          element.click();
        }
      } else {
        throw new Error('Unknown page operation.');
      }
    }

    return {
      performed: request.action,
      ref: request.ref,
      readAgain: true,
      trusted: false,
      ...(recovered ? { recovered: true } : {}),
    };
  })();
}
