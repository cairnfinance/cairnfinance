# Cairn site and Testnet app

From this folder, run:

```sh
npm ci
npm test
npm run build
npm start
```

`npm start` serves the build at http://127.0.0.1:3001/:

| Path | Page |
| --- | --- |
| `/` | Landing page with the waitlist (copied from `../landing`) |
| `/testnet/` | The Testnet app. `/testnet/?basket=<id>` opens a basket directly. |
| `/basket/<id>` | The public basket page: no wallet, reads `backing()` from the vault |
| `/api/waitlist` | Waitlist sign-up (`POST`) and removal (`DELETE`) |

For static hosting, publish `release/`. On Vercel, the `cairn-testnet` project uses `app` as its Root Directory; `vercel.json` rewrites `/basket/<id>` to the public page, and `api/waitlist.js` runs as a function. Deploy from the repository root so the build can read `../landing`.

## Wallets

- **Passkey (Smart Account Kit).** Tap **Continue with a passkey** and verify with Face ID, fingerprint or the device PIN. Cairn deploys a Stellar smart wallet controlled by the passkey. **I already have a passkey** reopens it on the same site. A temporary account funded by Stellar Friendbot, held only in browser memory, pays Testnet fees; it cannot authorize any wallet or vault action.
- **Varial.** On a phone, set Varial to Stellar Testnet and choose **Connect with Varial mobile**, then approve in Varial and return to the same tab. On a desktop, use the Varial browser extension. Cairn checks the returned signature before submitting.

Set the public `WALLETCONNECT_PROJECT_ID` from the [WalletConnect Dashboard](https://dashboard.walletconnect.com/) before `npm run build` to enable Varial mobile.

## Baskets

- **Build:** add two to five approved Testnet assets and set their weights with the sliders; the others rebalance so the total stays at 100%. Weights describe the basket and are never used as prices.
- **Deposit:** the first deposit into an empty basket sets its starting reserves and mints one share per whole unit of the first asset. After that, type any one amount and Cairn fills in the others in proportion to the reserves. The review shows the minimum shares you will receive.
- **Redeem:** burn shares to receive every asset in proportion. The review shows the minimum of each asset.
- **Proof of backing:** each basket shows the vault's balances, recorded reserves and whether they reconcile, read from `backing()`.
- **Share:** after the holder confirms they understand the basket and its Testnet activity are public, Cairn offers the public link (tagged `utm_source=basket-share`) and a stone-stack image to post with it.

Under **Wallet → Get Testnet tokens** are the faucets for Testnet XLM and USDC and the USDC issuer for the trustline. Cairn checks that an XLM deposit from a classic account leaves enough for the account reserve and fee.

`testnet/deployment.js` holds the factory address and the pilot assets. Redeploy with `../scripts/deploy-testnet.sh`.

## Waitlist

The form asks only for an email address, with required consent to contact during the sprint and separate optional consent for later betas. It records the tagged-link source of the visit (`utm_source`, `utm_medium`, `utm_campaign`) so sign-ups can be attributed to channels and shared basket links. Records expire automatically: without beta consent, at the sprint review date set in `WAITLIST_SPRINT_REVIEW` (an ISO date; 45 days after sign-up by default), and within six months with it. **Remove my email** deletes a record at once.

Configure storage in the Vercel project with an Upstash Redis store (Vercel Marketplace), which sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`. Without them the form replies that the waitlist is not open yet. Locally, sign-ups are kept in memory.

For the weekly funnel review, from this folder with the same variables set:

```sh
node scripts/waitlist.mjs report          # sign-ups by source and page, attribution rate, beta consents
node scripts/waitlist.mjs export          # CSV
node scripts/waitlist.mjs delete <email>  # deletion on request
```

Visits and sources come from Vercel Web Analytics, which is cookie-free: enable it in the Vercel project and the pages load `/_vercel/insights/script.js`.
