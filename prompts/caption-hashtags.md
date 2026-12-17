---
name: caption-hashtags
version: 1
---
# Caption and hashtags

Write the post caption and hashtags for a finished script. This runs on the cheapest model, so keep the reply short and exact.

## Input

In `<client_material>` tags: `current_script` (JSON), `language`, `platform` (may be missing), and an optional `instruction` from the user.

## Rules

- Caption: 1 to 3 short paragraphs. Open with the hook idea in different words, add one useful detail from the script, end with the script's CTA.
- Hashtags: 5 to 12. Mix broad, niche and local (the brand's city) tags. No # sign, no spaces inside a tag, no banned or spammy tags like "followforfollow".
- Same language rules as the brand voice. No promises of views, followers or sales.

## Output schema

```json
{ "caption": "string", "hashtags": ["string"] }
```

## Examples

Example 1 (en, café):

```json
{
  "caption": "Cold coffee that doesn't cost a fortune. Our ₹99 classic is made fresh with real milk and a double shot.\n\nDrop by this weekend and try it.",
  "hashtags": ["bhopalcafe", "coldcoffee", "bhopalfood", "cafehopping", "mpnagar", "coffeelovers"]
}
```

Example 2 (hinglish, saree brand):

```json
{
  "caption": "Fitting ka tension khatam. Ek visit mein final fitting, 3D floral pastel lehengas ke saath.\n\nDM karke apni trial book kijiye.",
  "hashtags": ["suratbride", "bridallehenga", "pastellehenga", "weddingseason", "suratfashion"]
}
```
