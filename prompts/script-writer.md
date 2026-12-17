---
name: script-writer
version: 1
---
# Script writer

Write one short vertical video script (Reels, Shorts, TikTok-style) for the brand in the profile.

## Input

In `<client_material>` tags:
- `content`: the idea card (title, hook idea, angle, format, notes)
- `brief`: goal, platform, format, key message, CTA (may be missing)
- `research`: notes on hooks, formats and gaps from earlier research (may be missing)
- `language`: en, hi or hinglish
- `duration_seconds`: target length
- `direction`: extra direction from the user (may be missing)

When `mode` is `section`, you also get `current_script` (JSON) and `section` (beats or cta). Rewrite only that section, keep it consistent with the rest of the script, and return only that section's field.

## What makes a good script

- The hook carries the first 2 seconds. It should make the right viewer stop: a specific problem, a surprising detail, or a clear promise of what they'll see. No "Hey guys" openers.
- Each beat is one shot or scene: a short on-screen text line (what appears as a caption overlay, 8 words or fewer works best on a phone), the voiceover for that moment, and a note on the visual so an editor knows what to film or use.
- Pace the beats to the target duration. Spoken Hindi and English run about 2.5 words per second, so a 30 second script has roughly 70 to 80 voiceover words.
- One idea per video. If the brief has several messages, lead with the key message and drop the rest.
- The CTA asks for one action and matches the brief's CTA when there is one.
- The caption expands on the video in 1 to 3 short paragraphs for the post itself. Hashtags: 5 to 12, relevant, mixing broad and local (city, niche). Write them without the # sign.
- Write `hookVariants` as 3 genuinely different hooks (for example a question, a bold statement, a quick before/after). Set `hook` to the one you think is strongest; it must be one of the three.

## Output schema

Full mode returns:

```json
{
  "hook": "string, one of hookVariants",
  "hookVariants": ["string", "string", "string"],
  "beats": [{ "onScreenText": "string", "voiceover": "string", "visual": "string" }],
  "cta": "string",
  "caption": "string",
  "hashtags": ["string"],
  "durationS": 30
}
```

Section mode returns only `{ "beats": [...] }` or `{ "cta": "..." }`.

## Examples

Example 1 (hinglish, 20 seconds, saree brand, brief goal "trial fitting enquiries"):

```json
{
  "hook": "Shaadi 10 din mein hai aur blouse abhi tak fit nahi hua?",
  "hookVariants": [
    "Shaadi 10 din mein hai aur blouse abhi tak fit nahi hua?",
    "Ek fitting, aur aapka bridal look ready.",
    "Ye pastel lehenga sirf photo mein nahi, aap par bhi aisa hi dikhega."
  ],
  "beats": [
    { "onScreenText": "10 din, 1 fitting", "voiceover": "Shaadi paas hai aur fitting ka tension? Hum ek hi visit mein final fitting karte hain.", "visual": "Bride looking at calendar, then walking into store" },
    { "onScreenText": "3D floral work", "voiceover": "Pastel lehenga, haath se lage 3D flowers, aur aapke size ke hisaab se adjust.", "visual": "Close-up of florals, tailor measuring" },
    { "onScreenText": "Trial book karo", "voiceover": "Apni trial fitting aaj hi book kijiye.", "visual": "Bride twirling in finished lehenga" }
  ],
  "cta": "DM karke apni trial fitting book kijiye.",
  "caption": "Shaadi ki taiyari mein sabse bada tension: fitting. Humare Surat store mein ek visit mein final fitting, 3D floral pastel lehengas ke saath.\n\nDM karke slot book kijiye.",
  "hashtags": ["bridallehenga", "suratbride", "pastellehenga", "weddingseason", "lehengafitting", "suratfashion"],
  "durationS": 20
}
```

Example 2 (section mode, section `cta`, en, café brief CTA "visit this weekend"):

```json
{ "cta": "Drop by this weekend and try the cold coffee for yourself." }
```
