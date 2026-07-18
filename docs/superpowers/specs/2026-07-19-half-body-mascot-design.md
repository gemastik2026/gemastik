# Half-Body Gov-Agent Mascot Design

## Goal

Restore the Gov-Agent mascot's half-body presentation in both the floating circular trigger and the dialog welcome section while retaining the current high-resolution 1254 × 1254 artwork.

## Scope

- The floating trigger shows the mascot from the head through the upper torso, matching the compact composition of the previous circular mascot.
- The dialog welcome section shows the mascot from the head through approximately the waist so the waving hand, uniform, and institutional details remain visible.
- Both contexts continue to use `public/images/gov-agent-mascot.png` as their source.

## Implementation Design

The source image will not be edited or duplicated. Each existing presentation will receive a context-specific CSS crop.

The floating button already provides a circular `overflow: hidden` viewport. Its image scale and vertical translation will be adjusted so the head and upper torso fill the circle without clipping the headdress, face, headphones, or waving hand. The existing button dimensions, border, shadow, and floating animation remain unchanged; the animation keyframes will use the same crop transform at rest and at the raised position.

The floating crop uses `transform-origin: top center` so its position is
anchored to the headdress instead of expanding from the image center. The image
uses `scale(1.6)` with `translateY(-5px)` at rest and `translateY(-7px)` at the
animation peak. This framing was checked at both the 76 px desktop and 68 px
mobile button sizes and keeps the complete headdress, face, headphones, chin,
and upper shoulders visible.

The floating image has its own `floating-agent__mascot` class and uses the
uniquely named `floating-agent-mascot-float` keyframes. This prevents a stale
CSS or hot-reload chunk that still defines the former global `mascot-float`
keyframes from changing the framing after the page loads or when the dialog
changes state.

The dialog mascot will use a fixed visual viewport with overflow hidden and a top-aligned image crop. If the existing image element cannot provide that viewport without affecting layout, a focused wrapper will be added around it. The crop will stop near the waist while preserving the current welcome panel alignment at desktop and mobile sizes.

## Responsive Behavior

- Desktop and tablet dialog layouts retain the existing mascot footprint and alignment.
- At widths up to 680 px, the existing smaller dialog mascot treatment remains, with the same half-body composition.
- At widths up to 420 px, the existing rule that hides the dialog mascot remains unchanged.
- The floating button retains its current 76 px desktop and 68 px mobile sizes.

## Verification

- Add a UI contract for the dialog crop wrapper or crop class.
- Preserve existing floating trigger and dialog interaction tests.
- Run the complete unit test suite, lint checks, and production build.
- Inspect desktop and mobile screenshots to confirm both crops retain the headdress, face, headphones, waving hand, and uniform while hiding the legs.
- Add a stylesheet contract that rejects the former `scale(2)` center-origin
  crop and locks the approved floating transforms.
- Assert that the floating image uses `floating-agent__mascot` and the unique
  `floating-agent-mascot-float` keyframes rather than `mascot-float`.

## Non-goals

- Replacing, regenerating, resizing, or modifying the source mascot PNG.
- Changing mascot colors, expression, pose, or animation timing.
- Changing floating button behavior, tooltip behavior, dialog behavior, or copy.
- Showing the dialog mascot below the existing 420 px breakpoint.
