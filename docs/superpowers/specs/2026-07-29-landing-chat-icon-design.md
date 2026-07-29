# Landing Chat Icon Design

## Goal

Make the landing-page chat entry controls match the approved reference: a circular outlined attachment control and a solid blue circular send control with a pale-yellow arrow.

## Scope

- Keep the existing `Paperclip` and `ArrowRight` Lucide icons and all upload/send behavior unchanged.
- Style the attachment control as a white circular button with a light-blue outline and blue icon.
- Style the send control as a solid blue circle with a pale-yellow arrow.
- Preserve the disabled send state, keyboard submission, accessible labels, hover behavior, and visible focus treatment.

## Implementation Boundary

Only `systems/platform/web/app/globals.css` needs visual changes. `systems/platform/web/components/hero.tsx` already renders the appropriate semantic buttons and icons.

## Verification

Add a focused component test that asserts both controls retain their accessible names and the intended styling hooks. Run the focused test, the platform-web test suite, lint, and typecheck after the CSS update.
