import { normalizeRouteUrl } from '../plugins/apiTokenPolicy.js';

export const TOOL_NAME_PATTERN = /^[a-z0-9_]{1,48}$/;

/**
 * Derives the tool name of a route: method, then the literal path segments in snake_case,
 * plus `_by_id` when the last segment is a parameter. The result is not validated here.
 */
export function deriveToolName(method: string, pattern: string): string {
  const segments = normalizeRouteUrl(pattern).split('/').slice(2);
  const literals = segments
    .filter((segment) => !segment.startsWith(':'))
    .map((segment) =>
      segment
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/-/g, '_')
        .toLowerCase(),
    );
  const last = segments.at(-1);
  const suffix = last?.startsWith(':') ? ['by_id'] : [];
  return [method.toLowerCase(), ...literals, ...suffix].join('_');
}
