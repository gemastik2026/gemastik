---
name: Civic Transparency System
colors:
  surface: "#f8f9fa"
  surface-dim: "#d9dadb"
  surface-bright: "#f8f9fa"
  surface-container-lowest: "#ffffff"
  surface-container-low: "#f3f4f5"
  surface-container: "#edeeef"
  surface-container-high: "#e7e8e9"
  surface-container-highest: "#e1e3e4"
  on-surface: "#191c1d"
  on-surface-variant: "#40474f"
  inverse-surface: "#2e3132"
  inverse-on-surface: "#f0f1f2"
  outline: "#707881"
  outline-variant: "#c0c7d1"
  surface-tint: "#006399"
  primary: "#00507d"
  on-primary: "#ffffff"
  primary-container: "#0369a1"
  on-primary-container: "#cbe4ff"
  inverse-primary: "#94ccff"
  secondary: "#555f70"
  on-secondary: "#ffffff"
  secondary-container: "#d6e0f4"
  on-secondary-container: "#596374"
  tertiary: "#733f00"
  on-tertiary: "#ffffff"
  tertiary-container: "#955301"
  on-tertiary-container: "#ffdbbe"
  error: "#ba1a1a"
  on-error: "#ffffff"
  error-container: "#ffdad6"
  on-error-container: "#93000a"
  primary-fixed: "#cde5ff"
  primary-fixed-dim: "#94ccff"
  on-primary-fixed: "#001d32"
  on-primary-fixed-variant: "#004b74"
  secondary-fixed: "#d9e3f7"
  secondary-fixed-dim: "#bdc7db"
  on-secondary-fixed: "#121c2a"
  on-secondary-fixed-variant: "#3d4757"
  tertiary-fixed: "#ffdcc1"
  tertiary-fixed-dim: "#ffb878"
  on-tertiary-fixed: "#2e1500"
  on-tertiary-fixed-variant: "#6c3a00"
  background: "#f8f9fa"
  on-background: "#191c1d"
  surface-variant: "#e1e3e4"
  surface-white: "#FFFFFF"
  text-primary: "#111827"
  border-subtle: "#E5E7EB"
  status-info: "#0EA5E9"
typography:
  headline-xl:
    fontFamily: Inter
    fontSize: 36px
    fontWeight: "700"
    lineHeight: 44px
    letterSpacing: -0.02em
  headline-xl-mobile:
    fontFamily: Inter
    fontSize: 28px
    fontWeight: "700"
    lineHeight: 34px
  headline-lg:
    fontFamily: Inter
    fontSize: 30px
    fontWeight: "600"
    lineHeight: 38px
  headline-md:
    fontFamily: Inter
    fontSize: 24px
    fontWeight: "600"
    lineHeight: 32px
  body-lg:
    fontFamily: Inter
    fontSize: 18px
    fontWeight: "400"
    lineHeight: 28px
  body-md:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: "400"
    lineHeight: 24px
  body-sm:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: "400"
    lineHeight: 20px
  label-md:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: "600"
    lineHeight: 20px
  label-sm:
    fontFamily: Inter
    fontSize: 12px
    fontWeight: "500"
    lineHeight: 16px
rounded:
  sm: 0.125rem
  DEFAULT: 0.25rem
  md: 0.375rem
  lg: 0.5rem
  xl: 0.75rem
  full: 9999px
spacing:
  container-max: 1280px
  gutter: 1.5rem
  margin-desktop: 2rem
  margin-mobile: 1rem
  stack-sm: 0.5rem
  stack-md: 1rem
  stack-lg: 2rem
---

## Brand & Style

The design system is engineered to embody the values of transparency, accessibility, and official authority required for public information disclosure. It targets citizens, legal entities, and government officials, prioritizing clarity and trust over decorative flair.

The design style follows a **Corporate / Modern** approach with a focus on high legibility and structured information density. It utilizes a restrained color palette and a systematic layout to ensure that complex legal and administrative data remain digestible and navigable for a diverse demographic. The aesthetic is professional, clean, and utilitarian, aligning with modern digital governance standards.

## Colors

The palette is anchored by a deep **Ocean Blue (#0369A1)**, symbolizing trust, stability, and government authority. This primary color is used for key actions, brand identifiers, and active states.

**Secondary Grey (#374151)** serves as the foundation for secondary actions and structural elements, providing sufficient contrast against the **Off-White (#F9FAFB)** background. The interface relies heavily on white space and high-contrast text to ensure WCAG 2.1 AA compliance, which is critical for public-facing digital services.

## Typography

This design system utilizes **Inter** exclusively across all levels to maintain a systematic, utilitarian aesthetic. Inter was selected for its exceptional legibility at small sizes and its neutral character, which avoids distracting from the factual nature of the content.

- **Headlines:** Use semi-bold to bold weights with slight negative letter-spacing for a modern, authoritative feel.
- **Body Text:** Standardized on a 16px base to ensure readability for the elderly and visually impaired.
- **Labels:** Use medium or semi-bold weights, occasionally in uppercase for secondary navigation or table headers to improve information hierarchy.

## Layout & Spacing

The system employs a **Fixed Grid** model on desktop and a **Fluid Grid** on mobile devices.

- **Desktop:** A 12-column grid with a maximum width of 1280px. Gutters are fixed at 24px (1.5rem).
- **Tablet:** 8-column grid with 24px margins.
- **Mobile:** 4-column fluid grid with 16px (1rem) side margins.

Spacing follows an 8px base unit to create a rhythmic vertical flow. Larger gaps are used between distinct content sections (e.g., separating the hero from the document list) to reduce cognitive load.

## Elevation & Depth

To maintain a formal and trustworthy appearance, this design system avoids heavy shadows. Hierarchy is established through **Tonal Layers** and **Low-contrast Outlines**.

1.  **Level 0 (Base):** Off-white background (#F9FAFB).
2.  **Level 1 (Cards/Containers):** White (#FFFFFF) with a 1px border (#E5E7EB).
3.  **Level 2 (Dropdowns/Modals):** White with a soft, ambient shadow (0px 4px 12px rgba(0,0,0,0.05)) to suggest subtle lift without appearing "gamey" or overly modern.

This approach ensures the UI remains grounded and emphasizes the content over the interface.

## Shapes

The design system uses **Soft** roundedness (0.25rem / 4px) to balance professional rigidity with modern accessibility.

- **Primary Buttons & Inputs:** 4px radius.
- **Information Cards:** 8px (rounded-lg) to subtly differentiate them from smaller interactive elements.
- **Status Badges/Chips:** Fully pill-shaped to provide a distinct visual contrast against rectangular text blocks and buttons.

## Components

### Buttons

Primary buttons use the primary blue (#0369A1) with white text. Secondary buttons use the secondary grey (#374151) or a ghost style with a subtle border. Padding should be generous (10px vertical, 20px horizontal) to ensure a large touch target.

### Input Fields

Inputs must have a clear label above the field. Use the 1px border (#E5E7EB) and a 4px corner radius. On focus, the border changes to the primary blue with a subtle 2px glow.

### Cards

Cards are the primary container for document metadata. They should feature a white background, a 1px border, and 24px of internal padding.

### Lists & Tables

Given the nature of information disclosure, tables must be responsive. Header rows use the neutral grey background (#F9FAFB) with bolded label-md typography. Rows should have a subtle hover effect (5% primary color tint) to help users track information across wide screens.

### Chips/Badges

Used for categorizing document types (e.g., "Public," "Restricted"). Use low-saturation background tints with high-contrast text for these elements.
