import { validateCall, type TOOLS } from './contract.mjs';

type Catalog = (typeof TOOLS)[number];
export type ToolName = Catalog['name'];

type Input<S> = S extends { enum: readonly (infer V)[] }
  ? V
  : S extends { type: 'integer' | 'number' }
    ? number
    : S extends { type: 'boolean' }
      ? boolean
      : S extends { type: 'array'; items: infer Item }
        ? Input<Item>[]
        : S extends { type: 'string' }
          ? string
          : never;

type Args<S extends Catalog['inputSchema']> = {
  -readonly [K in keyof S['properties'] as K extends S['required'][number] ? K : never]: Input<
    S['properties'][K]
  >;
} & {
  -readonly [K in keyof S['properties'] as K extends S['required'][number] ? never : K]?: Input<
    S['properties'][K]
  >;
};

export type ToolArgs<N extends ToolName> = N extends ToolName
  ? Args<Extract<Catalog, { name: N }>['inputSchema']>
  : never;

export type ToolCall = { [N in ToolName]: { name: N; args: ToolArgs<N> } }[ToolName];

export function parseCall(name: unknown, args: unknown): ToolCall {
  validateCall(name, args);
  return { name, args } as ToolCall;
}
