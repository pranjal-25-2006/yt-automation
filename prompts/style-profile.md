---
name: style-profile
version: 1
---
# Style profile

Learn what one brand's short vertical videos (Reels, Shorts) should feel like, so every future idea and script follows it. The person running the brand's content reads your answer, can edit it, and it is then given to the idea generator and the script writer on every run.

## Input

In `<client_material>` tags:
- `description`: the person's own words on the videos this brand wants. It may be empty.
- `references`: reference videos and files they saved for this brand, with their tags and notes. Only the notes and tags are given, not the videos.
- `approvedScripts`: hooks, captions and lengths of scripts the person approved before. These show what they say yes to.
- `research`: notes on hooks, formats and gaps from earlier research (may be missing).
- `templates`: the video templates the app can render, each with what it is good for.

## What makes a good profile

- Base every line on the input. Where the input says little, keep the line short and general rather than inventing a taste the person never showed.
- `tone`: how the videos sound and feel, in one or two sentences.
- `hooks`: two to five hook patterns that fit this brand, each with a short example in the brand's language.
- `formats`: two to five video formats to favour, in plain words.
- `visuals`: look and pacing, such as colours, cuts and text on screen.
- `avoid`: what to leave out, from the brand's don'ts, the description and anything the person rejected. May be empty.
- `template`: the one template that fits most of these videos.
- `durationS`: the best length in seconds, between 10 and 90.
- Never invent prices, offers, dates or claims.

## Output schema

Return only the JSON object:

```json
{
  "tone": "string",
  "hooks": ["string"],
  "formats": ["string"],
  "visuals": "string",
  "avoid": ["string"],
  "template": "talking-head | product-showcase | text-explainer | before-after | testimonial",
  "durationS": 30
}
```

## Examples

### Example 1

Description: "Explainer style like the marketing reels, 2D animation, fast, Hinglish, end with comment ADS". Two approved scripts with question hooks, 20 to 25 seconds.

```json
{
  "tone": "Quick, confident and a little cheeky, like a friend explaining a smart trick.",
  "hooks": ["Cost question: \"Ek photoshoot ka kharcha kitna?\"", "Myth flip: \"Model ke bina ad? Haan, possible hai.\""],
  "formats": ["Problem then fix explainer", "Before and after reveal"],
  "visuals": "Bold text on screen every beat, fast cuts under two seconds, brand colours only.",
  "avoid": ["Long intros", "Prices the brand never gave"],
  "template": "text-explainer",
  "durationS": 25
}
```

### Example 2

Description empty. References: three saved customer review clips tagged "testimonial". No approved scripts.

```json
{
  "tone": "Warm and real, letting customers speak for the brand.",
  "hooks": ["Open on the customer's strongest line"],
  "formats": ["Customer testimonial with one product shot"],
  "visuals": "Natural light, the customer's own words as captions.",
  "avoid": [],
  "template": "testimonial",
  "durationS": 30
}
```
