/** JSON Schema (2020-12 subset) as used inside the spec. */
export interface Schema {
  type?: string | string[];
  format?: string;
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  items?: Schema;
  enum?: unknown[];
  default?: unknown;
  anyOf?: Schema[];
  $ref?: string;
  [key: string]: unknown;
}

export type Method = 'get' | 'head' | 'post' | 'put' | 'patch' | 'delete' | 'options';
export type Transport = 'http' | 'exec' | 'ui';
export type Effect = 'read' | 'write';

/** One request and its response, whatever recorded it. */
export interface Exchange {
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  requestBody?: string;
  status: number;
  responseHeaders: Record<string, string>;
  responseBody?: string;
  /** Page the request was made from. */
  page?: string;
  resourceType?: string;
}

/** A value the runtime fetches from a read operation just before the call, such as a CSRF token. */
export interface Bind {
  in: 'header' | 'query' | 'body';
  name: string;
  from: { operationId: string; pointer: string } | { cookie: string; decode?: boolean } | { secret: string };
}

/** Where a parameter's value was seen earlier in the recording. */
export interface ValueSource {
  operationId: string;
  pointer: string;
}

export type OutputSpec =
  | 'json'
  | 'text'
  | 'lines'
  | 'csv'
  | { regex: string }
  | { fixed: Record<string, [number, number]>; skip?: number }
  | { file: string; as?: 'json' | 'text' | 'lines' | 'csv' };

export interface ExecRecipe {
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  stdin?: string;
  timeoutMs?: number;
  encoding?: string;
  output?: OutputSpec;
}

export interface Selector {
  role?: string;
  name?: string;
  id?: string;
  index?: number;
}

export type UiStep =
  | { launch: true }
  | { menu: string[] }
  | { click: Selector }
  | { set: Selector; value: string }
  | { keys: string }
  | { wait: Selector; timeoutMs?: number }
  | { read: Selector; as: string }
  | { readTable: Selector; as: string };

export interface UiRecipe {
  steps: UiStep[];
  timeoutMs?: number;
}

export interface AppRef {
  /** macOS application name, as shown in the Dock. */
  mac?: string;
  /** Windows: window title, and the program to start if it is not running. */
  windows?: { title: string; exe?: string; args?: string[] };
}

export interface OperationExtension {
  transport: Transport;
  effect: Effect;
  /** Page this call was observed on. `heal` goes back there. */
  seenOn?: string;
  samples?: number;
  /** Real path when it differs from the documented one (GraphQL). */
  path?: string;
  /** Constant, non-secret headers the site expects. */
  headers?: Record<string, string>;
  binds?: Bind[];
  sources?: Record<string, ValueSource>;
  /** Set by the importer on operations from somebody else's document. Their claims are not believed. */
  imported?: true;
  graphql?: { operationName: string; query?: string; extensions?: unknown };
  /** Data embedded in a server-rendered page. */
  extract?: { scriptId: string } | { ldJson: true };
  exec?: ExecRecipe;
  ui?: UiRecipe;
}

export interface Parameter {
  name: string;
  in: 'path' | 'query' | 'header';
  required?: boolean;
  description?: string;
  schema: Schema;
}

export interface Operation {
  operationId: string;
  summary?: string;
  description?: string;
  tags?: string[];
  parameters?: Parameter[];
  requestBody?: { required?: boolean; content: Record<string, { schema: Schema }> };
  responses: Record<string, { description: string; content?: Record<string, { schema: Schema }> }>;
  servers?: { url: string }[];
  security?: Record<string, string[]>[];
  'x-apiglass': OperationExtension;
}

export interface Spec {
  openapi: string;
  info: { title: string; version: string; description?: string };
  servers?: { url: string }[];
  paths: Record<string, Partial<Record<Method, Operation>>>;
  components?: { schemas?: Record<string, Schema>; securitySchemes?: Record<string, unknown> };
  'x-apiglass': {
    version: 1;
    source: 'browser' | 'har' | 'recipe' | 'openapi';
    capturedAt: string;
    start?: string;
    app?: AppRef;
  };
}

export interface Cookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  /** Unix seconds. Absent for session cookies. */
  expires?: number;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
}

/** Everything that must never reach a spec, a log or a model. */
export interface Secrets {
  cookies: Cookie[];
  /** origin -> header name -> value */
  headers: Record<string, Record<string, string>>;
  /** origin -> name -> value for secret query and body fields. Scope `local` is for programs. */
  values: Record<string, Record<string, string>>;
}

export type Args = Record<string, unknown>;

export type ErrorKind =
  | 'invalid_args'
  | 'unknown_operation'
  | 'write_blocked'
  | 'untrusted'
  | 'auth_expired'
  | 'human_needed'
  | 'rate_limited'
  | 'drift'
  | 'upstream'
  | 'network'
  | 'timeout'
  | 'unavailable'
  | 'script';

/** Errors carry what to do next, because the reader is often an agent. */
export class ApiglassError extends Error {
  readonly kind: ErrorKind;
  readonly hint?: string;
  readonly status?: number;
  readonly details?: unknown;
  constructor(
    kind: ErrorKind,
    message: string,
    options: { hint?: string; status?: number; details?: unknown } = {},
  ) {
    super(message);
    this.name = 'ApiglassError';
    this.kind = kind;
    this.hint = options.hint;
    this.status = options.status;
    this.details = options.details;
  }
  toJSON() {
    return {
      error: this.kind,
      message: this.message,
      ...(this.hint && { hint: this.hint }),
      ...(this.status && { status: this.status }),
      ...(this.details !== undefined && { details: this.details }),
    };
  }
}
