---
name: vaguepost
description: Make a Languid "vaguepost", a wordless snail line drawing for posting or replying on Bluesky. Use when Cameron asks for a vaguepost, a snail image or a reply image for a post.
---

# Vaguepost

A vaguepost is a small, wordless joke: the Languid snail sharing a scene with one other thing. Cameron posts them from cameron.stream, often as a reply. People should get the joke from the picture alone.

## The idea

Pick one thing for the snail to share the scene with, tied to the post being answered. The snail sits on the ground and looks up at it. That thing carries the joke, so the drawing stays simple.

- **flower**: the snail sits under a flower that bends over it. Just a mood.
- **skeets**: a reply to "tired: snail mail / wired: snail skeets". A butterfly (a nod to Bluesky, not its logo) flies out of an open envelope along a dotted trail.

A good scene for a reply takes the other person's words literally and turns them into a single picture. Pick an object that still reads at thumbnail size, and leave out labels, speech bubbles and captions.

## The look

- Ink `#1c1a17` on paper `#faf9f6`, with no other colours, fills or shadows.
- Thin lines with round ends. The snail and the other object use 2.25 on a 200-unit canvas. The ground and grass use 1.25, and dotted trails 1.6. Cameron asked for thinner lines twice, so don't make them heavier.
- The snail is the logo without its tail: the foot starts where the shell meets it. The foot is drawn as part of the ground line, with the bottoms of the two lines lined up (`BASE` in the script). The snail never floats above the ground.
- The ground runs nearly the full width, with a small three-blade tuft of grass near each end. The tufts must not look like the snail's antennae.
- The only text is a centred "Languid" in Comfortaa 500, muted `#59544d`.
- The image is 1200×1200 PNG.

## Making one

1. Add a scene function to `vaguepost.py` and register it in `SCENES`. Use the helpers `snail()`, `ground()` and `butterfly()`, and put anything that touches the ground on `BASE`.
2. Draw it: `python3 vaguepost.py <scene> > out.svg`
3. Render it: `node render.mjs out.svg out.png`. This needs Playwright with Chromium, plus network access to load Comfortaa from Google Fonts.
4. Look at the PNG before you send it. Check that:
   - the other object reads as what it is and not something else (an early envelope looked like a house)
   - nothing touches or overlaps by accident
   - the snail's foot sits on the ground
   - the wordmark rendered in Comfortaa and not a fallback font
5. Send Cameron the PNG and keep the SVG next to it. Expect a few quick rounds of changes, and redraw from the script each time.
