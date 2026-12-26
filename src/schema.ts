type Field = {
  type?: string;
  enum?: readonly string[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  items?: Field;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
};

export const str = (description: string, maxLength = 2000) =>
  ({ type: 'string', description, minLength: 1, maxLength }) as const;

export const id = { type: 'integer', minimum: 0 } as const;

export function entry<
  const N extends string,
  const P extends Record<string, Field>,
  const R extends readonly (keyof P & string)[] = [],
>(name: N, description: string, properties: P, required?: R, readOnly = false) {
  return {
    name,
    description,
    inputSchema: {
      type: 'object' as const,
      properties,
      required: required ?? [],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: readOnly,
      destructiveHint: !readOnly,
      openWorldHint: true,
      idempotentHint: readOnly,
    },
  };
}

type Tool = {
  name: string;
  inputSchema: { properties: Record<string, Field>; required: readonly string[] };
};

function check(value: unknown, rule: Field, key: string) {
  if (rule.enum && (typeof value !== 'string' || !rule.enum.includes(value))) {
    throw new Error(`Invalid value: ${key}.`);
  }

  if (
    (rule.type === 'integer' || rule.type === 'number') &&
    (typeof value !== 'number' ||
      !Number.isFinite(value) ||
      (rule.type === 'integer' && !Number.isSafeInteger(value)) ||
      value < (rule.minimum ?? -Infinity) ||
      value > (rule.maximum ?? Infinity))
  ) {
    throw new Error(`Invalid number: ${key}.`);
  }

  if (
    rule.type === 'string' &&
    (typeof value !== 'string' ||
      value.length < (rule.minLength ?? 0) ||
      value.length > (rule.maxLength ?? Infinity))
  ) {
    throw new Error(`Invalid text: ${key}.`);
  }

  if (rule.type === 'boolean' && typeof value !== 'boolean') {
    throw new Error(`Invalid boolean: ${key}.`);
  }

  if (rule.type === 'array') {
    if (
      !Array.isArray(value) ||
      value.length < (rule.minItems ?? 0) ||
      value.length > (rule.maxItems ?? Infinity)
    ) {
      throw new Error(`Invalid list: ${key}.`);
    }

    if (!rule.items) {
      throw new Error('Missing list item schema.');
    }
    for (const item of value) {
      check(item, rule.items, key);
    }
    if (rule.uniqueItems && new Set(value).size !== value.length) {
      throw new Error(`Duplicate list entries: ${key}.`);
    }
  }
}

export function validateCatalog<T extends Tool>(catalog: readonly T[]) {
  return function validateCall(name: unknown, input: unknown) {
    const tool = catalog.find((x) => x.name === name);
    if (!tool) {
      throw new Error('Unknown tool.');
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('Invalid arguments.');
    }
    const args = input as Record<string, unknown>;
    const s = tool.inputSchema;
    for (const key of s.required) {
      if (!Object.hasOwn(args, key)) {
        throw new Error(`Required argument: ${key}.`);
      }
    }

    for (const [key, value] of Object.entries(args)) {
      const rule = s.properties[key];
      if (!Object.hasOwn(s.properties, key) || !rule) {
        throw new Error('Unexpected argument.');
      }
      check(value, rule, key);
    }
    if (
      name === 'firefox_tab_action' &&
      args.action !== 'reload' &&
      Object.hasOwn(args, 'bypassCache')
    ) {
      throw new Error('bypassCache requires the reload action.');
    }

    if (name === 'firefox_scroll' && !!args.ref !== !!args.snapshotId) {
      throw new Error('Scrolling a panel requires both snapshotId and ref.');
    }
    if (name === 'firefox_read_page' && args.cursor && args.sinceSnapshotId) {
      throw new Error('Choose a continuation or an incremental read.');
    }
    if (name === 'firefox_upload' && args.filePaths && args.downloadIds) {
      throw new Error('Choose local files or completed downloads.');
    }

    if (name === 'firefox_downloads') {
      if ((args.action === 'list') !== (args.downloadId === undefined)) {
        throw new Error('A download ID is required only for individual download actions.');
      }
      if (args.timeoutMs !== undefined && args.action !== 'wait') {
        throw new Error('A timeout is valid only for a download wait.');
      }
    }

    return tool;
  };
}
