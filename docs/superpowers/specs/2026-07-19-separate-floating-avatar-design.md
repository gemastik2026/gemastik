# Separate Floating Avatar Design

## Decision

The floating Gov-Agent trigger uses a dedicated bust asset at
`/images/gov-agent-avatar.png`. The dialog continues to use the existing
full-body illustration at `/images/gov-agent-mascot.png`.

## Rationale

The two placements have incompatible framing needs. Sharing the square,
full-body source forced the floating trigger to crop and scale it with CSS,
which made its presentation depend on runtime CSS and animation state.

## Behaviour

- The floating button renders the bust asset without crop scaling or mascot
  animation; only the button entrance animation remains.
- The dialog keeps its existing full-body artwork and viewport crop.
- Tests assert the two components use their intended sources and dimensions.
