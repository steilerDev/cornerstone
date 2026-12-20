import { normalizeRouteUrl } from '../plugins/apiTokenPolicy.js';
import { TOOL_CATALOG } from './toolCatalog.js';
import { TOOL_EXCLUSIONS } from './toolExclusions.js';

/** 'METHOD /api/pattern' with HEAD counted as GET, method upper-cased, trailing slash removed. */
export function toolRouteKey(method: string, routeUrl: string): string {
  const upper = method.toUpperCase();
  return `${upper === 'HEAD' ? 'GET' : upper} ${normalizeRouteUrl(routeUrl)}`;
}

/** A route is a tool route when the catalog lists it and the exclusion list does not. */
export function isToolRouteKey(key: string): boolean {
  return Object.hasOwn(TOOL_CATALOG, key) && !Object.hasOwn(TOOL_EXCLUSIONS, key);
}
