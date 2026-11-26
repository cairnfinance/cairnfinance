# Cairn: Landing Page Spec

The page lives in `landing/` as a single static `index.html` (inline CSS, no build step) plus `favicon.svg`. `vercel.json` serves `landing/` as the output directory.

## 1. Goals
- Explain Cairn in under 10 seconds: what it is, who it's for, why Stellar.
- Show the mobile product (phone mockups), not just text.
- Be honest about asset availability on Stellar.
- Support the Instaward pitch: the EVM track record, the stack and the 30-day plan.

## 2. Content rules
- No invented metrics, users, ratings or testimonials. App mockups are labelled illustrative in the footer.
- Every market number needs a source (keep sources in the SOW / product doc).
- Don't claim to be "first" or "only".
- Planned features are marked as planned.
- The footer carries a disclaimer: in development, testnet, not an offer of securities, availability depends on issuer and jurisdiction.

## 3. Sections (in order)

| # | Section | Content |
|---|---|---|
| 1 | Nav | Logo (three stacked stones) + "Cairn"; links: How it works, Features, Assets, Built with, Roadmap (menu button under 760px); "Instaward plan" link; CTA "Open Testnet app" |
| 2 | Hero | Eyebrow "Custom asset baskets · on Stellar"; H1 "Build your own fund. *Invest in a tap.*"; one-paragraph description; "Live on Stellar Testnet" pill; CTAs "Open the Testnet app" / "Is it live on Stellar?" with a note that the Testnet app uses test tokens; three stats (1 share / ~5s / 0 seed phrases); phone mockup of the basket builder |
| 3 | Built-on strip | Stellar, Soroban, USDC, Passkeys, Reflector, Stellar anchors |
| 4 | Pitch | "Your own index fund, built in a few taps, owned as one share." |
| 5 | Problem / solution | Two-column comparison card |
| 6 | How it works | 4 steps: Face ID sign-in → build or pick → invest in USDC → track, share, cash out; "Try it now" band linking to the Testnet app and the code |
| 7 | Features | 6-tile grid: builder, ready-made indexes, share & copy, auto-rebalancing, non-custodial, global cash in/out |
| 8 | Showcase | Second phone (Explore → curated basket) + copy on ready-made vs. user-built baskets |
| 9 | Asset availability | Status cards: Live (app rails), Live (funds & crypto), 2027 (U.S. stocks & ETFs via DTCC), Bridge (issuer tokens on other chains) + plan callout |
| 10 | Architecture | 4 layers: app → API → Soroban contracts → Stellar network |
| 11 | Traction | "Proven on EVM. Rebuilt for Stellar." ZenoIndex → Cairn mapping table (state pre-audit) |
| 12 | Built with | 4 columns: Stellar, identity & ramps, data, app & API |
| 13 | Why Stellar | ~$4B RWAs (2026), DTCC 2027, launch-day readiness |
| 14 | Roadmap | "The Testnet app is live" band, 4-week Instaward sprint + ask |
| 15 | CTA | "Don't buy someone's fund. *Build yours.*" + "Open the Testnet app" |
| 16 | Footer | © Cairn, links (Testnet app, GitHub, How it works, Roadmap), disclaimer |

## 4. Design system

| Token | Value |
|---|---|
| Background | `#08090B` (alt `#0C0D10`) |
| Surface | `#111317`, `#171A1F` |
| Text | `#F3F1EA` primary, `#C9C7C0` secondary, `#8D8F94` muted |
| Accent | Gold `#E2C47D` (soft `rgba(226,196,125,.10)`) |
| Positive | `#5FD49A` |
| Info | `#93A8FF` |
| Display font | Instrument Serif (italic for emphasis, gold) |
| Body font | Inter 400/500/600 |
| Mono / labels | JetBrains Mono, uppercase, letter-spaced |
| Radius | 12–28px cards, pill buttons |
| Layout | Max width 1180px; side gutter clamp(16px, 4vw, 40px) |

Motion: fade-up on scroll (IntersectionObserver) with cards in a grid staggered, a slowly floating hero phone, drawn constellation lines, and mockup sliders that fill on reveal. Everything except the fade-up is disabled under `prefers-reduced-motion`, and the fade-up shows content immediately.

Responsive: breakpoints at 1040px, 760px and 560px. No horizontal scroll at 390px width; phone mockups scale down; tables collapse into stacked rows.

## 5. Deploy
1. Push the repo to GitHub (private is fine).
2. Vercel → Add New Project → import the repo → keep the defaults (`vercel.json` sets `outputDirectory: landing`, no build).
3. Or from the CLI, at the repo root: `npx vercel --prod`.

## 6. Local preview
Open `landing/index.html` directly in a browser, or run `npx serve landing`.
