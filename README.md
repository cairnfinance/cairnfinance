# Cairn

**Custom asset baskets on Stellar, in a mobile app.** Anyone can mix tokenized stocks, tokenized funds, dollars and crypto into one basket, set the weights, and invest in it as a single share, with passkey sign-in and sponsored fees.

> Status: pre-build. This folder is the starting point for the private Cairn repository: landing page, product doc and technical spec. The design is ported from ZenoIndex, our EVM index-vault stack (see the parent repository).

## Contents

| Path | What |
|---|---|
| `landing/` | Static landing page (deploys to Vercel as is) |
| `docs/PRODUCT.md` | Product document: problem, users, flows, scope, asset availability, metrics, risks |
| `docs/TECH_SPEC.md` | Technical spec: Soroban contracts, API, SDK, mobile, testing, deployment |
| `docs/LANDING_SPEC.md` | Landing page structure, content rules and design tokens |
| `vercel.json` | Serves `landing/` with no build step |

## Create the private repo

```bash
# from a clone of the reference repo
cp -r cairn ~/code/cairn && cd ~/code/cairn
git init && git add . && git commit -m "Cairn: landing, product doc, tech spec"
git branch -M main
git remote add origin git@github.com:<you>/cairn.git   # create it as Private on GitHub first
git push -u origin main
```

## Run the landing page locally

```bash
npx serve landing        # or just open landing/index.html in a browser
```

## Deploy the landing page

```bash
npx vercel --prod        # from the repo root; vercel.json points at landing/
```

## Planned repo layout (see TECH_SPEC §2)

```
contracts/   Soroban (Rust): basket-factory, basket-vault, share-token, oracle-adapter, swap-adapter
api/         Node 22 + Hono + Postgres (ported from zenoIndex-backend)
sdk/         @cairn/sdk
mobile/      Expo app (ported from zenoIndex-mobile-app)
landing/     this landing page
scripts/     deploy, seed test assets, faucet
docs/        product + specs
```

## Status of claims

The contracts are not audited. All app numbers on the landing page are illustrative mockups. Tokenized U.S. stocks are not yet issued on Stellar; testnet uses mock assets.
