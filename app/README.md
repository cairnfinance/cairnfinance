# Cairn Testnet release

From this folder, run:

```sh
npm ci
npm test
npm run build
npm start
```

Open http://127.0.0.1:3001/testnet/. For static hosting, publish the generated `release/` directory. The Vercel configuration uses the same output. The build contains the HTML, styles, icon, and browser bundle.

On a phone, set Varial to Stellar Testnet and choose **Connect with Varial mobile**. Approve in Varial and return to the same Cairn tab. For a transaction, Cairn checks the wallet signature and submits to Stellar Testnet after approval. If the browser requires a fresh tap to open Varial, Cairn shows an **Open Varial** link.

The Varial browser extension and **Use a public address** are also available. For the public address option, sign the unsigned transaction in your external signer before submitting it in Cairn.

### WalletConnect configuration

Set the public `WALLETCONNECT_PROJECT_ID` from the Cairn project in the [WalletConnect Dashboard](https://dashboard.walletconnect.com/) before running `npm run build`. Set it in the Vercel production environment and redeploy to enable the mobile button on the public site. The build without a project ID still supports the browser extension and public address options.

Open **Baskets → Create basket** and choose two factory-approved Testnet assets. The default split is 50/50, and Cairn suggests a share symbol from the selected assets. Open a basket to review **Deposit** or **Redeem**. For an empty vault, Cairn shows the minimum first deposit that satisfies the exact allocation.

Under **Wallet → Get Testnet tokens**, find the Stellar Lab faucet for XLM and the issuer addresses and faucets for available issued tokens. XLM comes from your wallet's native balance. Cairn checks that an XLM deposit leaves enough for the account reserve, selling liabilities, and transaction fee.

The factory uses fixed accounting prices for new Testnet vaults. USDC and PYUSD use one USD accounting unit per token. EURC uses 1.0963, the [ECB reference rate for November 24, 2026](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/eurofxref-graph-usd.en.html). XLM uses 0.129977, the [Coinbase Exchange XLM-USD close for November 23, 2026 UTC](https://api.exchange.coinbase.com/products/XLM-USD/candles?granularity=86400&start=2026-11-23T00%3A00%3A00Z&end=2026-11-24T00%3A00%3A00Z).

`testnet/deployment.js` contains the public contract addresses and starting registry ID for this Testnet release. The earlier verification baskets remain on the Testnet ledger. The release registry starts with the next ID.
