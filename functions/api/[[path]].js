import worker from '../../worker.js';

export async function onRequest(context) {
  if (!new URL(context.request.url).pathname.startsWith('/api/')) return context.next();
  const env = {
    AUTH_KV: context.env.AUTH_KV,
    ENCRYPTION_KEY: context.env.ENCRYPTION_KEY,
    SESSION_DAYS: context.env.SESSION_DAYS || '7',
    ALLOW_REGISTRATION: context.env.ALLOW_REGISTRATION || 'false',
    WEBDAV_ALLOWED_HOSTS: context.env.WEBDAV_ALLOWED_HOSTS || '',
    // API routes never read static assets; keep a safe fallback for unexpected paths.
    ASSETS: { fetch: () => new Response('Not found', { status: 404 }) },
  };
  return worker.fetch(context.request, env);
}
