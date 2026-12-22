# 0014. The team's replies are blue, automation is teal

- Status: accepted
- Date: 2026-12-22
- Ticket: UI-REDESIGN-7
- Changes: requirements §13.5 (mode pills and bubbles): blue and teal swap places

## Context

Requirements §13.5 gave a human agent's bubbles and the Human mode pill teal, and Assist and
automation blue. The Paper & Pastel identity table reserves teal for "portals, automation,
workflow". The redesign plan (docs/specs/ui-redesign) asks for the team's own bubbles on a light
blue tint, and the owner confirmed it on 2026-12-22.

## Decision

Blue means the team, teal means a machine that is not the AI:

| Who or what                                       | Hue                |
| ------------------------------------------------- | ------------------ |
| AI (bubble, mode pill)                            | violet (unchanged) |
| Human agent (bubble, name label, Human mode pill) | blue               |
| Automation (bubble, label) and Assist mode pill   | teal               |
| Sent outside Setubandh AI, notes                  | amber (unchanged)  |

A text label always names the sender, so the hue is never the only signal.

## Alternatives considered

- **Keep teal for the team:** matches the old text but contradicts the identity table and the
  approved plan.
- **Blue for the team and keep blue for automation:** two senders would look the same.

## Consequences

- Messenger's channel chip is also blue. It never sits inside a bubble, and the label text tells
  them apart.
- MVP 2 builds the mode switcher with this mapping.
