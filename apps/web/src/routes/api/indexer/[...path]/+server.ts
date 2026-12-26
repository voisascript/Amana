import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';

const RELAYER = (env.PRIVATE_AMANA_RELAYER_URL || 'http://127.0.0.1:3001').replace(
  /\/$/,
  ''
);

async function proxy(request: Request, path: string) {
  const url = new URL(request.url);
  const upstream = `${RELAYER}/api/v1/${path}${url.search}`;

  let res: Response;
  try {
    res = await fetch(upstream, {
      method: 'GET',
      headers: { accept: 'application/json' },
    });
  } catch (e: any) {
    return new Response(
      JSON.stringify({
        error: 'relayer_unreachable',
        message: e?.message || String(e),
      }),
      { status: 502, headers: { 'content-type': 'application/json' } }
    );
  }

  return new Response(await res.text(), {
    status: res.status,
    headers: {
      'content-type': res.headers.get('content-type') || 'application/json',
    },
  });
}

export const GET: RequestHandler = async ({ request, params }) =>
  proxy(request, params.path ?? '');