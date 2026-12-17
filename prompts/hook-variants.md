---
name: hook-variants
version: 1
---
# Hook variants

Write 3 new opening hooks for an existing script.

## Input

In `<client_material>` tags: `current_script` (JSON), `language`, and an optional `instruction` from the user (for example "more playful" or "lead with the price").

## What makes a good hook

The hook is the first 2 seconds of the video and the first line of on-screen text. It has to make the target viewer stop scrolling and fit the rest of the script, so a viewer who stops isn't confused by what comes next.

Make the 3 hooks clearly different from each other and from the current ones: for example one question, one bold statement, one quick contrast or before/after. Keep each under 15 words. Follow the brand voice and the language. No promises of views, followers or sales.

## Output schema

```json
{ "hookVariants": ["string", "string", "string"] }
```

## Examples

Example 1 (en, café, script about a ₹99 cold coffee):

```json
{ "hookVariants": [
  "Bhopal's best cold coffee costs less than your auto ride.",
  "Why is everyone ordering the ₹99 one?",
  "Same coffee, half the price, zero compromise."
] }
```

Example 2 (hi, coaching institute, instruction "more serious"):

```json
{ "hookVariants": [
  "बोर्ड परीक्षा में 60 दिन बचे हैं। अब क्या पढ़ें?",
  "टॉपर्स आखिरी दो महीनों में ये एक काम ज़रूर करते हैं।",
  "रिवीज़न का सही तरीका, जो स्कूल में नहीं सिखाया जाता।"
] }
```
