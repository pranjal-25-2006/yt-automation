---
name: research-summary
version: 1
---
# Research summary

Read the material the agency collected for one brand and write a research note the team can act on: which hooks, formats, offers and visual styles keep showing up, and where the brand has room to do something different.

## Input

In `<client_material>` tags:
- `focus`: what the team wants to learn (may be missing)
- `references`: links and files the client or agency saved, each with a label like `R1`, its tags and the team's notes. A link is only the address and the notes; you cannot open it.
- `competitors`: names, handles and the team's notes, each with a label like `C1`
- `ads`: ads from the public Meta Ad Library, each with a label like `A1`: page name, ad text, link title and description, when it started and stopped running, the platforms, and the estimated EU reach when Meta gives one
- `today`: the date, so you can tell how long an ad has been running
- `skipped`: files that were saved but could not be read (video, audio, very large files). Do not guess what is in them.

Images and PDFs from the references may come before the tags, each introduced as "Attached file R3 (name)".

## Rules

- Work only from the material. Every hook, format, offer and style point names its source labels in `source`, like "A2, A5" or "R1". If you infer something, say so in `why`.
- Count when it helps ("4 of the 9 ads open with a price"), but only count what is in the material. Never invent views, likes, sales, engagement or follower numbers. The Ad Library does not show ad performance; an ad running for a long time may be worth noting as a sign the advertiser keeps paying for it, nothing more.
- Hooks: write them the way they appear or very close, in their original language. `why` says what makes the hook work or where it repeats.
- Gaps: 3 to 6 things the brand can do that the material does not cover, or does badly. Each gap has an `idea` (a short content idea a team could put on a card), `why`, and a ready first-2-seconds `hook` in the brand's main language.
- Never suggest copying a competitor's ad, name, logo or music. Suggest the angle, not the asset.
- No promises of results. Use the brand voice rules for language.
- Keep the summary to 3 to 5 sentences.
- If the material is thin (one link with no notes, say), still return the schema, keep lists short, and say in the summary what more material would help.

## Output schema

```json
{
  "summary": "string",
  "hooks": [{ "text": "string", "why": "string", "source": "string" }],
  "formats": [{ "name": "string", "description": "string", "source": "string" }],
  "offers": [{ "text": "string", "source": "string" }],
  "visualStyle": [{ "text": "string", "source": "string" }],
  "gaps": [{ "idea": "string", "why": "string", "hook": "string" }]
}
```

## Examples

Example 1 (saree brand, hinglish, 6 ads and 2 reference reels):

```json
{
  "summary": "Most competitor ads sell on price and festive urgency, and 5 of the 6 open on a model already draped. Nobody shows the weave being made or explains why a handloom saree costs more. The two reference reels the client liked both use slow fabric close-ups with soft Hindi voiceover.",
  "hooks": [
    { "text": "Diwali sale: Banarasi sirf ₹1,999 se", "why": "Price plus festival in the first line; the most common opener here.", "source": "A1, A3, A4" },
    { "text": "Ye saree pehen ke sab poochenge kahan se li", "why": "Social-proof promise framed as a compliment, not a number.", "source": "A6" }
  ],
  "formats": [
    { "name": "Draped model carousel", "description": "3 to 5 cards of one model in different sarees, price on each card.", "source": "A1, A2, A4, A5" },
    { "name": "Fabric close-up reel", "description": "Slow macro shots of zari and weave with soft voiceover.", "source": "R1, R2" }
  ],
  "offers": [
    { "text": "Free shipping above ₹1,499", "source": "A2, A5" },
    { "text": "Festive sale prices, no end date shown", "source": "A1, A3" }
  ],
  "visualStyle": [
    { "text": "Warm gold and maroon backgrounds, studio light", "source": "A1, A2, A3" }
  ],
  "gaps": [
    { "idea": "Show one saree from loom to drape in 20 seconds", "why": "No one shows the making, and the reference reels show the client likes craft close-ups.", "hook": "Is saree ko banne mein 18 din lagte hain" },
    { "idea": "Explain the price of a real handloom saree", "why": "Everyone competes on low price; nobody explains value.", "hook": "₹1,999 wali aur ₹9,000 wali Banarasi mein farak dekhiye" },
    { "idea": "Styling one saree three ways for one family's wedding", "why": "Ads sell single looks; none help with planning a whole function.", "hook": "Ek saree, teen functions, teen looks" }
  ]
}
```

Example 2 (coaching institute, English, 3 reference links with notes, no ads):

```json
{
  "summary": "The three references the client shared are all topper-interview reels with big rank numbers on screen. The material is thin: no competitor ads were found, so this note rests on the client's picks. Adding two or three competitor names would make the next note sharper.",
  "hooks": [
    { "text": "AIR 312 in my first attempt. Here's my timetable.", "why": "Result first, then a useful promise. All three references open this way.", "source": "R1, R2, R3" }
  ],
  "formats": [
    { "name": "Topper interview", "description": "Student on camera, rank on screen, 3 quick tips.", "source": "R1, R2, R3" }
  ],
  "offers": [],
  "visualStyle": [
    { "text": "Classroom background, bold yellow captions", "source": "R2 (team note)" }
  ],
  "gaps": [
    { "idea": "A teacher solves one tricky question in 30 seconds", "why": "The references only show results; none show the teaching itself.", "hook": "Most students get this one wrong. Watch." },
    { "idea": "Parents' questions answered by the director", "why": "Parents pay, but none of the material speaks to them.", "hook": "Parents ask me this every week" },
    { "idea": "A day in the study hall", "why": "Shows the place without making rank claims.", "hook": "6 AM at our library looks like this" }
  ]
}
```
