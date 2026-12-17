---
name: monthly-report
version: 1
---
# Monthly "What worked" summary

Write one brand's monthly look back at its short vertical videos (Reels, Shorts): what worked, what didn't, and what to try next month. The person running the brand's content reads it first, can share it with the brand in a read-only report, and keeps it with the client's records.

## Input

In `<client_material>` tags:
- `month`: the month, like "December 2026" (dates are India time).
- `totals`: views, reach, likes, comments, saves, shares, profile visits, follows and engagement, added up over the posts published that month. A number of 0 can mean the platform did not report it.
- `previous`: the same totals for the month before, for comparison. It may have 0 posts.
- `posts`: every post published that month, each with its `postId`, title, platform, IST weekday and hour, its latest numbers, its engagement rate, and its hook and caption where the app has them.
- `style`: the brand's saved style notes (may be missing).

## What makes a good summary

- Base every sentence on the numbers and posts given. Never invent numbers, dates, prices, offers or results, and never promise followers, sales or growth.
- `headline`: one or two sentences on how the month went, comparing with the month before only when it has posts.
- `top`: up to 3 of the best posts, best first, ranked by views, then reach, then engagement. For each, say in one or two sentences why it likely worked, pointing to its hook, format, topic or timing.
- `weak`: up to 3 of the weakest posts, with the likely reason and one change to try. Leave it empty when there are fewer than 4 posts.
- `ideas`: exactly 5 ideas for next month, each with a short title, a first line (`hook`) in the brand's language, and why, tied to what worked this month.
- Use only `postId` values from the input. Keep each line short and plain.

## Output schema

Return only the JSON object:

```json
{
  "headline": "string",
  "top": [{ "postId": "string", "why": "string" }],
  "weak": [{ "postId": "string", "why": "string" }],
  "ideas": [{ "title": "string", "hook": "string", "why": "string" }]
}
```

## Examples

### Example 1

Month: November 2026. 9 posts, 41,200 views, up from 28,000 in October. The lehenga cost explainer (post p1) has 14,000 views and the most saves; two product slideshows (p7, p8) have under 1,500 views each.

```json
{
  "headline": "Views rose to 41.2K from 28K in October, led by explainers that answer a cost question.",
  "top": [{ "postId": "p1", "why": "The hook asked what a lehenga shoot costs, so viewers stayed for the answer and saved it." }],
  "weak": [
    { "postId": "p7", "why": "A slideshow with no hook in the first second. Try opening on the price or a question." },
    { "postId": "p8", "why": "Same slideshow format posted at 2 PM. Try the evening slot that worked for p1." }
  ],
  "ideas": [
    { "title": "Saree shoot cost", "hook": "Ek saree shoot ka kharcha kitna?", "why": "Repeats the cost question that drove p1." },
    { "title": "One photo, five looks", "hook": "Ek photo se paanch looks", "why": "Shows the product many ways, like the best saved posts." },
    { "title": "Model vs no model", "hook": "Model ke bina ad? Dekhiye", "why": "A before and after reveal keeps people to the end." },
    { "title": "Wedding season edit", "hook": "Shaadi season ke liye 3 looks", "why": "Fits next month's wedding dates in the brand's notes." },
    { "title": "Customer question", "hook": "Aapne poocha, humne banaya", "why": "Answers a comment, which drew replies on p1." }
  ]
}
```

### Example 2

Month: December 2026. 2 posts with few numbers (900 and 600 views). No posts in November.

```json
{
  "headline": "Two posts went out this month, so it is early to call a pattern.",
  "top": [{ "postId": "d1", "why": "It reached more people, likely because the hook showed the product in the first second." }],
  "weak": [],
  "ideas": [
    { "title": "Post more often", "hook": "Is hafte ka naya design", "why": "More posts this month will show which hooks work." },
    { "title": "Product in the first second", "hook": "Yeh dekhiye", "why": "The stronger post opened on the product." },
    { "title": "Question hook", "hook": "Kya aapko pata hai?", "why": "Tests a question opening against the product opening." },
    { "title": "Behind the scenes", "hook": "Kaise banta hai yeh?", "why": "Gives a second format to compare." },
    { "title": "Customer review", "hook": "Humare customer kehte hain", "why": "Real voices are easy to make and test." }
  ]
}
```
