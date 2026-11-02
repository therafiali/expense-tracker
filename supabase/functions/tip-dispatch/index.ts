import webpush from 'npm:web-push@3.6.7'
import { adminClient, readOffset, tipForUser, TipError } from '../_shared/dailyTip.ts'

type Device = {
  user_id: string
  endpoint: string
  p256dh: string
  auth_key: string
  timezone_offset_minutes: number
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { sent: 0 })
  if (!trusted(req)) return json(401, { sent: 0 })

  const admin = adminClient()
  const publicKey = (Deno.env.get('VAPID_PUBLIC_KEY') ?? '').trim()
  const privateKey = (Deno.env.get('VAPID_PRIVATE_KEY') ?? '').trim()
  if (!admin || !publicKey || !privateKey) return json(503, { sent: 0 })

  webpush.setVapidDetails((Deno.env.get('VAPID_SUBJECT') ?? 'mailto:aco@localhost').trim(), publicKey, privateKey)

  const { data, error } = await admin
    .from('assistant_push_devices')
    .select('user_id, endpoint, p256dh, auth_key, timezone_offset_minutes')
    .limit(40)
  if (error || !data?.length) return json(200, { sent: 0 })

  let sent = 0
  const seen = new Set<string>()
  for (const device of data as Device[]) {
    if (!device.user_id || seen.has(device.user_id)) continue
    seen.add(device.user_id)
    const offset = readOffset(device.timezone_offset_minutes)
    try {
      const tip = await tipForUser(admin, device.user_id, offset)
      if (tip.pushedAt) continue
      const payload = JSON.stringify({ title: tip.title, body: tip.body })
      const mine = (data as Device[]).filter((item) => item.user_id === device.user_id)
      let delivered = false
      for (const item of mine) {
        try {
          await webpush.sendNotification(
            { endpoint: item.endpoint, keys: { p256dh: item.p256dh, auth: item.auth_key } },
            payload,
          )
          delivered = true
        } catch (pushError) {
          const status = pushError && typeof pushError === 'object' && 'statusCode' in pushError ? Number(pushError.statusCode) : 0
          if (status === 404 || status === 410) {
            await admin.from('assistant_push_devices').delete().eq('user_id', item.user_id).eq('endpoint', item.endpoint)
          }
        }
      }
      if (!delivered) continue
      await admin
        .from('assistant_tips')
        .update({ pushed_at: new Date().toISOString() })
        .eq('user_id', device.user_id)
        .eq('day', tip.day)
      sent += 1
    } catch (error) {
      console.error('tip dispatch skipped', error instanceof TipError ? error.code : 'busy')
    }
  }

  return json(200, { sent })
})

function trusted(req: Request) {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
  const service = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '').trim()
  const secret = (Deno.env.get('TIP_CRON_SECRET') ?? '').trim()
  if (service && token === service) return true
  if (secret && token === secret) return true
  return false
}

function json(status: number, body: { sent: number }) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}
