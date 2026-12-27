import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';

const RELAYER = (env.PRIVATE_AMANA_RELAYER_URL || 'http://127.0.0.1:3001').replace(
  /\/$/,
  ''
);

export const POST: RequestHandler = async ({ request }) => {
  const body = await request.text();
  let res: Response;
  try {
    res = await fetch(`${RELAYER}/api/v1/release-with-secret`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
  } catch (e: any) {
    return new Response(
      JSON.stringify({ error: 'relayer_unreachable', message: e?.message }),
      { status: 502, headers: { 'content-type': 'application/json' } }
    );
  }
  return new Response(await res.text(), {
    status: res.status,
    headers: { 'content-type': 'application/json' },
  });
};