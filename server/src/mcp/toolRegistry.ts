/**
 * The MCP tool registry (ADR-043 §11): one tool per /api route that has a catalog entry.
 *
 * An `onRoute` hook collects every route while the app is built; `onReady` freezes the
 * registry. A route without a catalog or exclusion entry, or with any other defect, is not
 * exposed and logged once as an error. Registry problems never stop the app from starting.
 */
import type { FastifyBaseLogger, FastifyInstance, RouteOptions } from 'fastify';
import type { OAuthScope, UserRole } from '@cornerstone/shared';
import { requiredRolesOf } from '../plugins/auth.js';
import { normalizeRouteUrl } from '../plugins/apiTokenPolicy.js';
import { isOAuthRouteAllowed, OAUTH_ADMIN_ROUTES } from '../plugins/oauthPolicy.js';
import { TOOL_CATALOG } from './toolCatalog.js';
import { TOOL_EXCLUSIONS } from './toolExclusions.js';
import { deriveToolName, TOOL_NAME_PATTERN } from './toolNames.js';
import { buildToolInput } from './toolSchema.js';
import type {
  CollectedRoute,
  JsonSchema,
  McpToolDefinition,
  RegistryProblem,
  RegistryProblemCode,
  ToolCatalogEntry,
  ToolExclusion,
  ToolHints,
  ToolMethod,
} from './types.js';

export interface McpToolRegistry {
  /** True after the app's onReady. */
  readonly frozen: boolean;
  /** Tools sorted by name. Throws an Error if called before freeze. */
  list(): readonly McpToolDefinition[];
  /** Undefined for an unknown name; throws before freeze. */
  get(name: string): McpToolDefinition | undefined;
  /** Defects found at freeze (empty when healthy). */
  readonly problems: readonly RegistryProblem[];
}

export interface ToolRegistrySources {
  readonly catalog: Readonly<Record<string, ToolCatalogEntry>>;
  readonly exclusions: Readonly<Record<string, ToolExclusion>>;
  readonly adminRoutes: ReadonlySet<string>;
  readonly isAllowed: typeof isOAuthRouteAllowed;
}

export interface ToolRegistryController extends McpToolRegistry {
  /** The onRoute listener. */
  collect(route: RouteOptions): void;
  freeze(log: Pick<FastifyBaseLogger, 'error' | 'info'>): void;
}

declare module 'fastify' {
  interface FastifyInstance {
    mcpTools: McpToolRegistry;
  }
}

const TOOL_METHODS: readonly string[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const SUMMARY_MIN = 8;
const SUMMARY_MAX = 100;
/** Placeholder for every path parameter when asking the policy about a pattern. */
const POLICY_PARAM_PLACEHOLDER = '\u0000mcp-registry';

export function defaultAnnotations(method: ToolMethod): Required<ToolHints> {
  switch (method) {
    case 'GET':
      return {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      };
    case 'POST':
      return {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      };
    case 'PUT':
    case 'PATCH':
      return {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      };
    case 'DELETE':
      return {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      };
  }
}

/** Scope AND role: what `tools/list` shows and `tools/call` accepts for a caller. */
export function isToolVisible(
  tool: McpToolDefinition,
  caller: { readonly scopes: readonly OAuthScope[]; readonly role: UserRole },
): boolean {
  return (
    (tool.requiredScope === 'project' || caller.scopes.includes('admin')) &&
    (tool.requiredRoles === null || tool.requiredRoles.includes(caller.role))
  );
}

function deepCopySchema(value: unknown): JsonSchema | undefined {
  return value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as JsonSchema);
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function isValidSummary(summary: unknown): boolean {
  return (
    typeof summary === 'string' &&
    summary.length >= SUMMARY_MIN &&
    summary.length <= SUMMARY_MAX &&
    !/[\r\n]/.test(summary) &&
    /^[A-Z]/.test(summary) &&
    !summary.endsWith('.') &&
    !summary.includes('TODO')
  );
}

function rolesOfPreHandlers(preHandler: RouteOptions['preHandler']): readonly UserRole[] | null {
  const lists = [preHandler ?? []]
    .flat()
    .map((handler) => requiredRolesOf(handler))
    .filter((roles): roles is readonly UserRole[] => roles !== undefined);
  const [first, ...rest] = lists;
  if (!first) return null;
  return rest.reduce((common, roles) => common.filter((role) => roles.includes(role)), first);
}

export function createToolRegistry(
  sources: Partial<ToolRegistrySources> = {},
): ToolRegistryController {
  const catalog = sources.catalog ?? TOOL_CATALOG;
  const exclusions = sources.exclusions ?? TOOL_EXCLUSIONS;
  const adminRoutes = sources.adminRoutes ?? OAUTH_ADMIN_ROUTES;
  const isAllowed = sources.isAllowed ?? isOAuthRouteAllowed;

  const collected = new Map<string, CollectedRoute>();
  let frozen = false;
  let tools: readonly McpToolDefinition[] = [];
  let byName: ReadonlyMap<string, McpToolDefinition> = new Map();
  let problems: readonly RegistryProblem[] = [];

  function requireFrozen(): void {
    if (!frozen) throw new Error('MCP tool registry is not ready yet');
  }

  function collect(route: RouteOptions): void {
    if (frozen) throw new Error('MCP tool registry is frozen; routes cannot be added');
    for (const rawMethod of [route.method].flat()) {
      const method = rawMethod.toUpperCase();
      if (method === 'HEAD' || !route.url.startsWith('/api/')) continue;
      const pattern = normalizeRouteUrl(route.url);
      const key = `${method} ${pattern}`;
      if (collected.has(key)) continue;
      const schema = route.schema;
      collected.set(key, {
        method,
        pattern,
        key,
        params: deepCopySchema(schema?.params),
        querystring: deepCopySchema(schema?.querystring),
        body: deepCopySchema(schema?.body),
        requiredRoles: rolesOfPreHandlers(route.preHandler),
      });
    }
  }

  function build(): { tools: McpToolDefinition[]; problems: RegistryProblem[] } {
    const found: RegistryProblem[] = [];
    const candidates: McpToolDefinition[] = [];

    for (const route of collected.values()) {
      const { key, method, pattern } = route;
      const problem = (code: RegistryProblemCode, detail?: string): void => {
        found.push({ key, code, detail });
      };
      const entry = Object.hasOwn(catalog, key) ? catalog[key] : undefined;
      const inCatalog = entry !== undefined;
      const inExclusions = Object.hasOwn(exclusions, key);
      if (inCatalog && inExclusions) {
        problem('both-lists');
        continue;
      }
      if (inExclusions) continue;
      if (!entry) {
        problem('no-entry');
        continue;
      }
      if (!TOOL_METHODS.includes(method)) {
        problem('unsupported-method', method);
        continue;
      }
      const toolMethod = method as ToolMethod;
      if (!isValidSummary(entry.summary)) {
        problem('bad-summary');
        continue;
      }
      const schemaLess = route.querystring === undefined && route.body === undefined;
      if (schemaLess && entry.input === undefined) {
        problem('input-missing');
        continue;
      }
      if (!schemaLess && entry.input !== undefined) {
        problem('input-not-allowed');
        continue;
      }
      if ((entry.scope === 'admin') !== adminRoutes.has(key)) {
        problem('scope-mismatch');
        continue;
      }
      const annotations: Required<ToolHints> = {
        ...defaultAnnotations(toolMethod),
        ...entry.hints,
      };
      if (
        (toolMethod === 'GET' && !annotations.readOnlyHint) ||
        (annotations.readOnlyHint && annotations.destructiveHint)
      ) {
        problem('bad-hints');
        continue;
      }
      const input = buildToolInput(route, entry.input);
      if (!input.ok) {
        problem(input.code, input.detail);
        continue;
      }
      const name = deriveToolName(method, pattern);
      if (!TOOL_NAME_PATTERN.test(name)) {
        problem('bad-name', name);
        continue;
      }
      const placeholders = Object.fromEntries(
        input.inputMap.path.map((param) => [param, POLICY_PARAM_PLACEHOLDER]),
      );
      if (isAllowed(method, pattern, ['project', 'admin'], placeholders, '') !== 'allowed') {
        problem('policy-refused');
        continue;
      }
      const requiredScope: OAuthScope = adminRoutes.has(key) ? 'admin' : 'project';
      candidates.push({
        name,
        title: entry.summary,
        description:
          `${entry.summary}\n${method} ${pattern}` +
          (requiredScope === 'admin' ? '\nRequires the Administration scope.' : ''),
        inputSchema: input.inputSchema,
        annotations,
        requiredScope,
        requiredRoles: route.requiredRoles,
        method: toolMethod,
        pattern,
        key,
        inputMap: input.inputMap,
      });
    }

    const groups = new Map<string, McpToolDefinition[]>();
    for (const tool of candidates) {
      const group = groups.get(tool.name);
      if (group) group.push(tool);
      else groups.set(tool.name, [tool]);
    }
    const surviving: McpToolDefinition[] = [];
    for (const group of groups.values()) {
      const [only] = group;
      if (only && group.length === 1) {
        surviving.push(only);
        continue;
      }
      for (const tool of group) {
        found.push({
          key: tool.key,
          code: 'duplicate-name',
          detail: group
            .filter((other) => other !== tool)
            .map((other) => other.key)
            .join(', '),
        });
      }
    }

    for (const key of [...Object.keys(catalog), ...Object.keys(exclusions)]) {
      if (!collected.has(key)) found.push({ key, code: 'stale-entry' });
    }

    // Names are unique among the survivors, so the comparator never sees equal names.
    surviving.sort((a, b) => (a.name < b.name ? -1 : 1));
    return { tools: surviving, problems: found };
  }

  function freeze(log: Pick<FastifyBaseLogger, 'error' | 'info'>): void {
    if (frozen) return;
    let excluded = 0;
    try {
      const built = build();
      tools = built.tools;
      problems = built.problems;
      excluded = [...collected.keys()].filter((key) => Object.hasOwn(exclusions, key)).length;
    } catch (err) {
      log.error({ err }, 'MCP tool registry failed; no tools exposed');
      tools = [];
      problems = [];
    }
    deepFreeze(tools);
    deepFreeze(problems);
    byName = new Map(tools.map((tool) => [tool.name, tool]));
    frozen = true;
    for (const problem of problems) {
      log.error(
        { mcpTool: problem.key, problem: problem.code, detail: problem.detail },
        problem.code === 'stale-entry'
          ? 'MCP tool registry: entry without a route'
          : 'MCP tool registry: route not exposed',
      );
    }
    log.info(
      { tools: tools.length, excluded, problems: problems.length },
      'MCP tool registry ready',
    );
  }

  return {
    get frozen() {
      return frozen;
    },
    get problems() {
      return problems;
    },
    list() {
      requireFrozen();
      return tools;
    },
    get(name: string) {
      requireFrozen();
      return byName.get(name);
    },
    collect,
    freeze,
  };
}

export function attachToolRegistry(
  app: FastifyInstance,
  sources?: Partial<ToolRegistrySources>,
): McpToolRegistry {
  const registry = createToolRegistry(sources);
  app.addHook('onRoute', (route) => registry.collect(route));
  app.decorate('mcpTools', registry as McpToolRegistry);
  app.addHook('onReady', async () => {
    registry.freeze(app.log);
  });
  return registry;
}
