import { describe, it, expect } from '@jest/globals';
import Fastify from 'fastify';
import { withDisplayName } from './pluginDisplayName.js';

const DISPLAY_NAME = Symbol.for('fastify.display-name');

function read(plugin: unknown): unknown {
  return (plugin as Record<symbol, unknown>)[DISPLAY_NAME];
}

describe('withDisplayName', () => {
  it('sets the display name to the function name and returns the same function', async () => {
    async function sampleRoutes(): Promise<void> {}

    const wrapped = withDisplayName(sampleRoutes);

    expect(wrapped).toBe(sampleRoutes);
    expect(read(wrapped)).toBe('sampleRoutes');
  });

  it('keeps a display name that is already set', async () => {
    async function otherRoutes(): Promise<void> {}
    (otherRoutes as unknown as Record<symbol, unknown>)[DISPLAY_NAME] = 'custom-name';

    withDisplayName(otherRoutes);

    expect(read(otherRoutes)).toBe('custom-name');
  });

  it('leaves an anonymous function without a display name', async () => {
    const holder = { fn: (async () => {}) as (...args: never[]) => unknown };
    // An arrow function assigned to a property takes the key as name, so strip it
    Object.defineProperty(holder.fn, 'name', { value: '' });

    withDisplayName(holder.fn);

    expect(read(holder.fn)).toBeUndefined();
  });

  it('gives a plugin the same name in printPlugins as the unwrapped plugin', async () => {
    async function pluginUnderTest(): Promise<void> {}
    async function pluginUnderTestPlain(): Promise<void> {}
    Object.defineProperty(pluginUnderTestPlain, 'name', { value: 'pluginUnderTest' });

    const wrappedApp = Fastify();
    await wrappedApp.register(withDisplayName(pluginUnderTest));
    await wrappedApp.ready();
    const plainApp = Fastify();
    await plainApp.register(pluginUnderTestPlain);
    await plainApp.ready();

    const strip = (tree: string): string => tree.replace(/\d+ ms/g, '');
    const wrappedTree = strip(wrappedApp.printPlugins());
    expect(wrappedTree).toContain('pluginUnderTest');
    expect(wrappedTree).toBe(strip(plainApp.printPlugins()));
    await wrappedApp.close();
    await plainApp.close();
  });
});
