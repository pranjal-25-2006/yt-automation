// Fills a local dashboard with a demo client, login and drafts, through the same sync API the
// desktop app uses. For trying the pages locally only.
import { hashPassword } from '../src/password.js'

const base = process.env.DASH_URL ?? 'http://localhost:3300'
const token = process.env.SYNC_TOKEN ?? ''
const client = '11111111-1111-4111-8111-111111111111'
const body = {
  clients: [{ id: client, name: 'Wedding Surat (demo)' }],
  users: [{ id: '22222222-2222-4222-8222-222222222222', clientId: client, email: 'demo@example.com', name: 'Demo Owner', passwordHash: hashPassword('demo-password-1') }],
  drafts: [
    {
      id: '33333333-3333-4333-8333-333333333333', clientId: client, contentItemId: '44444444-4444-4444-8444-444444444444', kind: 'script',
      title: 'Why pastel lehengas photograph better', hook: 'Your lehenga looks different in photos. Here is why.', cta: 'DM us "PASTEL" for the lookbook',
      caption: 'Pastels catch soft light, so every photo looks like golden hour.', hashtags: ['lehenga', 'bridalwear'],
      beats: [
        { onScreenText: 'Bright red vs pastel', voiceover: 'Bright reds turn orange under stage lights.' },
        { onScreenText: 'Soft light', voiceover: 'Pastels hold their colour in soft and harsh light alike.' },
        { onScreenText: '3D florals', voiceover: 'And 3D florals add depth that flat prints can not.' }
      ],
      durationS: 30, videoUrl: null, slot: '2026-12-19 19:00'
    },
    {
      id: '55555555-5555-4555-8555-555555555555', clientId: client, contentItemId: '66666666-6666-4666-8666-666666666666', kind: 'video',
      title: 'Three ways to style one lehenga', hook: 'One lehenga, three looks.', cta: 'Shop the look, link in bio', caption: 'Wear it three ways this season.',
      hashtags: ['styling'], beats: [{ onScreenText: 'Look 1', voiceover: 'Classic with a heavy dupatta.' }], durationS: 25, videoUrl: null, slot: '2026-12-20 07:00'
    }
  ]
}
const res = await fetch(base + '/api/sync/push', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify(body) })
console.log(res.status, await res.text())
