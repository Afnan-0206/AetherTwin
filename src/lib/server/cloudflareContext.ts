// The installed next-on-pages 1.13.16 runtime stores its request context at
// this symbol (the same source used by getOptionalRequestContext). Read only a
// structural binding shape: importing its global Worker DOM declarations
// conflicts with Next's browser Response types. Missing/changed context fails closed.
export const REQUEST_CONTEXT = Symbol.for('__cloudflare-request-context__');
export function cloudflareBindings(): Record<string, unknown> | undefined {
  const context = (globalThis as unknown as Record<symbol, unknown>)[REQUEST_CONTEXT];
  if (!context || typeof context !== 'object' || !('env' in context)) return undefined;
  const env = context.env;
  return env && typeof env === 'object' ? env as Record<string, unknown> : undefined;
}

export function hostedSetting(name: string): string | undefined {
  const value = cloudflareBindings()?.[name];
  return typeof value === 'string' ? value : process.env[name];
}
