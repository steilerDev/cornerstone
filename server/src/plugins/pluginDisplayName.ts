const DISPLAY_NAME = Symbol.for('fastify.display-name');

/**
 * Fastify names a plugin without a display name by scanning require.cache, then falls back to the
 * function name. Every route plugin is a named function, so setting the display name to that name
 * gives the same plugin name without the scan (slow under Jest's module registry, #2431).
 */
export function withDisplayName<T extends (...args: never[]) => unknown>(plugin: T): T {
  const target = plugin as T & { [DISPLAY_NAME]?: string };
  if (target[DISPLAY_NAME] === undefined && plugin.name !== '') target[DISPLAY_NAME] = plugin.name;
  return plugin;
}
