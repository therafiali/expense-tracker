import { TipError, localDayNow, readOffset, tipForUser, userClient } from '../_shared/dailyTip.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json(405, { error: 'A tip is not ready yet.' })

  try {
    return await handle(req)
  } catch (error) {
    console.error('tip failed', error instanceof Error ? error.message : error)
    return json(500, { error: 'A tip is not ready yet.' })
  }
})

async function handle(req: Request) {
  const authHeader = req.headers.get('Authorization') ?? ''
  const token = authHeader.replace(/^Bearer\s+/i, '').trim()
  if (!token || token === authHeader) return json(401, { error: 'Sign in to continue.' })

  let body: Record<string, unknown> = {}
  try {
    const parsed = await req.json()
    if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>
  } catch {
    body = {}
  }

  const supabase = userClient(authHeader)
  if (!supabase) return json(503, { error: 'A tip is not ready yet.' })
  const { data: userData, error: userError } = await supabase.auth.getUser(token)
  if (userError || !userData.user) return json(401, { error: 'Sign in to continue.' })
  const userId = userData.user.id
  const offset = readOffset(body.timezoneOffsetMinutes)
  const action = body.action === 'subscribe' || body.action === 'markPushed' ? body.action : 'today'

  if (action === 'subscribe') {
    const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : ''
    const p256dh = typeof body.p256dh === 'string' ? body.p256dh.trim() : ''
    const authKey = typeof body.auth === 'string' ? body.auth.trim() : ''
    if (!endpoint.startsWith('https://') || !p256dh || !authKey) return json(400, { error: 'A tip is not ready yet.' })
    const { error } = await supabase.from('assistant_push_devices').upsert(
      {
        user_id: userId,
        endpoint,
        p256dh,
        auth_key: authKey,
        timezone_offset_minutes: offset,
      },
      { onConflict: 'user_id,endpoint' },
    )
    if (error) return json(503, { error: 'A tip is not ready yet.' })
    return json(200, { ok: true })
  }

  if (action === 'markPushed') {
    const day = typeof body.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.day) ? body.day : localDayNow(offset)
    await supabase
      .from('assistant_tips')
      .update({ pushed_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('day', day)
    return json(200, { ok: true })
  }

  try {
    const tip = await tipForUser(supabase, userId, offset)
    return json(200, {
      title: tip.title,
      body: tip.body,
      day: tip.day,
      pushedAt: tip.pushedAt,
      popupReady: Boolean((Deno.env.get('VAPID_PUBLIC_KEY') ?? '').trim() && (Deno.env.get('VAPID_PRIVATE_KEY') ?? '').trim()),
      vapidPublicKey: (Deno.env.get('VAPID_PUBLIC_KEY') ?? '').trim(),
    })
  } catch (error) {
    if (error instanceof TipError && error.code === 'auth') return json(503, { error: 'A tip is not ready yet.' })
    return json(502, { error: 'A tip is not ready yet.' })
  }
}

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
