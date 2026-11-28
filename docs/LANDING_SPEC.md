# Cairn: Landing Page Spec

The page lives in `landing/` as a single static `index.html` (inline CSS and script, no build step), plus `favicon.svg` and `img/` (`sky.webp` for the hero and status card, `og.png` for link previews). It is the cairnfinance.xyz page. `vercel.json` serves `landing/` as the output directory.

## 1. Goals
- Explain Cairn in under 10 seconds: two Stellar assets in one basket, held as one share, from your own wallet.
- Send people who are ready to the Testnet app at https://cairnfinance.xyz/testnet/.
- Show the product with app screens drawn in HTML, not screenshots.
- Be honest about what is live: the contracts and the app on Stellar testnet, with mainnet only after an audit.

## 2. Content rules
- No invented metrics, users, ratings or testimonials.
- App screens are labelled as design previews with example amounts.
- Example baskets are labelled as examples, not recommendations.
- Learn answers are education only, not financial advice.
- The footer carries a disclaimer: in development, testnet with test assets that have no value, not financial advice or an offer of any asset.

## 3. Sections (in order)

| # | Section | Content |
|---|---|---|
| 1 | Nav | Logo (three stacked stones) + "Cairn"; links: Features, Baskets, How it works, Learn, Where we are (menu button under 860px); CTA "Open Testnet app". The bar turns solid after scrolling. |
| 2 | Hero | H1 "Build your own fund. *Invest in a tap.*" (the project tagline, in Fraunces: heavy first line, light italic second line); one-paragraph description; pill "Live on Stellar testnet." with "Open the Testnet app"; three phone previews in a glass frame that stands up as you scroll |
| 3 | What | "A basket with a recipe, not a manager." + "See how it works" |
| 4 | Built with | Scrolling strip with official marks: Stellar, USDC, WalletConnect and OpenZeppelin (Simple Icons, CC0, and the USDC logo); Soroban and SEP-41 have no official mark and appear as names |
| 5 | Features | 6 cards: fixed recipe, one share, redeem anytime, your own wallet, proof of backing, open to build on |
| 6 | Why Cairn | "Nobody in the middle." No manager or admin key; your assets stay under your keys; Where we are (`#live`) with a status board and "Open the Testnet app" |
| 7 | Baskets | "What's in your cairn, and why?" Rail of example baskets (Everyday, Mostly Dollars, Mostly Lumens) |
| 8 | Proof band | "See exactly what's inside." + public basket page preview |
| 9 | How it works | Four tabs: Connect, Create, Add, Redeem, each with an app screen |
| 10 | Learn | Six questions as disclosures (stablecoins, self-custody, splitting holdings, signing, explorers, scams) |
| 11 | Who it's for | People with several assets, people paid in USDC, educators and creators, Stellar builders |
| 12 | CTA | "Build it one stone at a time." + "Open the Testnet app" / "See how it works" |
| 13 | Footer | Logo and tagline; Product (Testnet app, Features, Baskets, How it works); More (Where we are, Learn, Who it's for, GitHub); disclaimer |

Status board in Where we are: product design and prototype (Done), basket contracts and app on testnet (Live), waitlist and testnet beta (Planned), mainnet (After audit).

## 4. Design system

| Token | Value |
|---|---|
| Background | Paper `#F4F5FC`, mist `#DFE6FA` / `#EAEFFC` |
| Text | Ink `#232A54`, secondary `#4E557A`, muted `#6E7497` |
| Lines | `rgba(35, 42, 84, .12)` |
| Dark surfaces | Ink bands and cards; app screens `#07080A` with the app's gold `#E2C47D` and green `#5FD49A` |
| Hero headline | Fraunces 800, second line 400 italic |
| Headings and body | DM Sans 400–800 |
| Buttons | Pills: white on sky or ink, ink on paper, outlined on ink cards |
| Layout | Max width 1200px; side gutter clamp(16px, 4vw, 40px) |

Cairn drawings on the page use the same stone geometry and colours as the app.

Responsive: breakpoints at 960px, 860px and 600px. No horizontal scroll at 390px width.

Motion: smooth anchor scrolling, the hero frame tilting upright on scroll, and the scrolling Built with strip. Under `prefers-reduced-motion` the strip stops and wraps, scrolling jumps, and the frame stays still.

## 5. Deploy
- With the app: the app build (`app/build.mjs`) copies this page to the site root, so https://cairnfinance.xyz/ serves it and the app sits at https://cairnfinance.xyz/testnet/. cairn-testnet.vercel.app serves the same deployment. Links to the app use the full cairnfinance.xyz URL so they also work when the page is hosted on its own.
- On its own: the repo root `vercel.json` sets `outputDirectory: landing` with no build step. Any static host works: upload the contents of `landing/`.

## 6. Local preview
Open `landing/index.html` directly in a browser, or run `npx serve landing` from the repo root.
