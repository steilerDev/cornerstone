/**
 * Builds the MCP input schema of a tool route from its Fastify route schemas, and splits the
 * arguments of a call back into path, query and body (ADR-043 §11).
 *
 * The route coerces query and body scalars (AJV `coerceTypes: 'array'`) and strips unknown
 * properties (`removeAdditional: true`). The tool schema keeps the declared types and is
 * guidance only: the route's own validation runs on every dispatch.
 */
import type {
  CollectedRoute,
  JsonSchema,
  McpToolDefinition,
  ToolBodyMap,
  ToolCatalogEntry,
  ToolInputMap,
  ToolInputSchema,
  ToolMethod,
} from './types.js';

export type BuildToolInputResult =
  | { readonly ok: true; readonly inputSchema: ToolInputSchema; readonly inputMap: ToolInputMap }
  | {
      readonly ok: false;
      readonly code: 'schema-collision' | 'unsupported-schema';
      readonly detail: string;
    };

type Failure = Extract<BuildToolInputResult, { ok: false }>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function containsRef(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsRef);
  if (isPlainObject(value)) {
    return Object.entries(value).some(([key, child]) => key === '$ref' || containsRef(child));
  }
  return false;
}

function pathParamNames(pattern: string): string[] {
  return pattern
    .split('/')
    .filter((segment) => segment.startsWith(':'))
    .map((segment) => segment.slice(1));
}

function fail(code: Failure['code'], detail: string): Failure {
  return { ok: false, code, detail };
}

/** The `properties` and `required` of an object schema, or a failure when it is not one. */
function objectParts(
  schema: JsonSchema,
  what: string,
): { properties: Record<string, JsonSchema>; required: string[] } | Failure {
  if (schema.type !== 'object' || !isPlainObject(schema.properties)) {
    return fail('unsupported-schema', what);
  }
  const required = Array.isArray(schema.required)
    ? schema.required.filter((name): name is string => typeof name === 'string')
    : [];
  return { properties: schema.properties as Record<string, JsonSchema>, required };
}

export function buildToolInput(
  route: CollectedRoute,
  catalogInput: ToolCatalogEntry['input'],
): BuildToolInputResult {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];

  // 1. Path params
  const pathNames = pathParamNames(route.pattern);
  const rawParamProperties = route.params?.properties;
  const paramProperties = isPlainObject(rawParamProperties)
    ? (rawParamProperties as Record<string, JsonSchema>)
    : {};
  for (const name of pathNames) {
    const declared = Object.hasOwn(paramProperties, name) ? paramProperties[name] : undefined;
    properties[name] = declared ? deepCopy(declared) : { type: 'string' };
    required.push(name);
  }

  // 2. Query
  const queryNames: string[] = [];
  if (route.querystring) {
    const parts = objectParts(route.querystring, 'querystring');
    if ('ok' in parts) return parts;
    for (const [name, schema] of Object.entries(parts.properties)) {
      if (Object.hasOwn(properties, name)) return fail('schema-collision', name);
      properties[name] = deepCopy(schema);
      queryNames.push(name);
    }
    required.push(...parts.required);
  }

  // 3. Body
  let body: ToolBodyMap = { kind: 'none' };
  if (route.body) {
    const bodySchema = route.body;
    const flatCandidate =
      bodySchema.type === 'object' && isPlainObject(bodySchema.properties)
        ? (bodySchema.properties as Record<string, JsonSchema>)
        : undefined;
    if (flatCandidate && !Object.keys(flatCandidate).some((n) => Object.hasOwn(properties, n))) {
      for (const [name, schema] of Object.entries(flatCandidate)) {
        properties[name] = deepCopy(schema);
      }
      if (Array.isArray(bodySchema.required)) {
        required.push(...bodySchema.required.filter((n): n is string => typeof n === 'string'));
      }
      const fields = Object.keys(flatCandidate);
      body = { kind: 'flat', fields };
    } else {
      if (Object.hasOwn(properties, 'body')) return fail('schema-collision', 'body');
      properties.body = deepCopy(bodySchema);
      required.push('body');
      body = { kind: 'wrapped' };
    }
  }

  // 4. Catalog input (only for schema-less routes)
  if (catalogInput !== undefined && catalogInput !== 'none') {
    const parts = objectParts(catalogInput, 'input');
    if ('ok' in parts) return parts;
    const toQuery = route.method === 'GET' || route.method === 'DELETE';
    const fields: string[] = [];
    for (const [name, schema] of Object.entries(parts.properties)) {
      if (Object.hasOwn(properties, name)) return fail('schema-collision', name);
      properties[name] = deepCopy(schema);
      (toQuery ? queryNames : fields).push(name);
    }
    required.push(...parts.required);
    if (!toQuery) body = { kind: 'flat', fields };
  }

  // 5. $ref cannot be resolved outside Fastify's schema store
  if (containsRef(properties)) return fail('unsupported-schema', '$ref');

  const inputSchema: ToolInputSchema = {
    type: 'object',
    properties,
    required: [...new Set(required)],
    additionalProperties: false,
  };
  const inputMap: ToolInputMap = { path: pathNames, query: queryNames, body };
  return { ok: true, inputSchema: deepFreeze(inputSchema), inputMap: deepFreeze(inputMap) };
}

export type SplitArgumentsResult =
  | {
      readonly ok: true;
      readonly method: ToolMethod;
      /** Pattern with encoded path params, e.g. '/api/work-items/a%2Fb'. */
      readonly url: string;
      /** Only present keys; may be empty. */
      readonly query: Readonly<Record<string, unknown>>;
      /** Absent = send no body and no content-type. */
      readonly payload?: unknown;
    }
  | {
      readonly ok: false;
      readonly problem:
        'not-an-object' | 'unknown-argument' | 'missing-path-param' | 'bad-path-param';
      readonly names: readonly string[];
    };

/**
 * Splits the arguments of a tool call into path, query and body by the tool's input map.
 * A path value of `.` or `..` is invalid: dot segments would change the route after URL
 * normalisation.
 */
export function splitToolArguments(tool: McpToolDefinition, args: unknown): SplitArgumentsResult {
  const input = args ?? {};
  if (!isPlainObject(input)) return { ok: false, problem: 'not-an-object', names: [] };

  const { path, query, body } = tool.inputMap;
  const known = new Set<string>([
    ...path,
    ...query,
    ...(body.kind === 'flat' ? body.fields : []),
    ...(body.kind === 'wrapped' ? ['body'] : []),
  ]);
  const unknown = Object.keys(input).filter((name) => !known.has(name));
  if (unknown.length > 0) return { ok: false, problem: 'unknown-argument', names: unknown.sort() };

  const missing: string[] = [];
  const bad: string[] = [];
  for (const name of path) {
    const value = input[name];
    if (value === undefined || value === null) missing.push(name);
    else if (
      !(typeof value === 'string' && value !== '' && value !== '.' && value !== '..') &&
      !(typeof value === 'number' && Number.isFinite(value))
    ) {
      bad.push(name);
    }
  }
  if (missing.length > 0) {
    return { ok: false, problem: 'missing-path-param', names: missing.sort() };
  }
  if (bad.length > 0) return { ok: false, problem: 'bad-path-param', names: bad.sort() };

  const url = tool.pattern
    .split('/')
    .map((segment) =>
      segment.startsWith(':') ? encodeURIComponent(String(input[segment.slice(1)])) : segment,
    )
    .join('/');

  const queryArgs: Record<string, unknown> = {};
  for (const name of query) {
    if (input[name] !== undefined) queryArgs[name] = input[name];
  }

  const result = { ok: true as const, method: tool.method, url, query: queryArgs };
  if (body.kind === 'flat') {
    const payload: Record<string, unknown> = {};
    for (const name of body.fields) {
      if (input[name] !== undefined) payload[name] = input[name];
    }
    const writes = tool.method === 'POST' || tool.method === 'PUT' || tool.method === 'PATCH';
    return Object.keys(payload).length > 0 || writes ? { ...result, payload } : result;
  }
  if (body.kind === 'wrapped' && input.body !== undefined) {
    return { ...result, payload: input.body };
  }
  return result;
}
