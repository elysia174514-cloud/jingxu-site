// Public version check. No credentials or customer information are returned.
export async function onRequestGet({env}) {
  const db = !!env.DB && (await env.DB.prepare('SELECT 1 AS ok').first().catch(()=>null))?.ok===1;
  return Response.json({revision:'studio-5',db,storage:!!env.BUCKET,engineConfigured:!!env.STUDIO_NODE_SECRET},{headers:{'Cache-Control':'no-store'}});
}
