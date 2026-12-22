---
status: accepted
date: 2026-12-22
decision-makers:
  - janpuc
---

# Image-anchored depth clock and locked full-viewport canvas

## Context and Problem Statement

Using fixed `vh` offsets for the clock caused inconsistent overlap across wallpapers and monitor aspect ratios (16:10 laptops, 16:9 desktops, portrait phones), while `min-height: 100dvh` with a minimum spacer allowed the page to scroll vertically.

## Decision Drivers

- Consistent Apple Lock-Screen depth effect across all curated wallpapers and viewport aspect ratios
- Crisp, luminous clock typography that stays legible behind ridges and trees
- Zero page scroll or bounce on desktop and mobile
- Full freedom for users to upload custom wallpapers or adjust clock depth, font, size, and offset

## Considered Options

- Compute exact `object-fit: cover` rendered skyline pixel coordinates from each scene's calibrated `anchorY` and `clockHeight`, paired with a locked `100dvh` `overflow: hidden` shell
- Static CSS `vh` padding per wallpaper
- Pre-cropped separate wallpaper files per screen aspect ratio

## Decision Outcome

Chosen option: "Compute exact `object-fit: cover` rendered skyline pixel coordinates from each scene's calibrated `anchorY` and `clockHeight`, paired with a locked `100dvh` `overflow: hidden` shell", because it aligns digits to the real mountain or tree silhouette on every viewport size while shipping only one background and one alpha foreground WebP pair per scene.

### Consequences

- Good, because every curated scene aligns consistently across ultrawide, 16:10, 16:9, and portrait mobile screens
- Good, because the main canvas never scrolls vertically while sheets and popovers scroll cleanly inside their own bounds
- Neutral, because adding a new curated depth wallpaper requires measuring its foreground mask skyline (`anchorY`) and adding it to the bundled metadata
