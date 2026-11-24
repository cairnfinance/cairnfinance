# Cairn Testnet release

From this folder, run:

```sh
npm ci
npm test
npm run build
npm start
```

Open http://127.0.0.1:3001/testnet/. For static hosting, publish the generated `release/` directory. The Vercel configuration uses the same output. The build contains the HTML, styles, icon, and browser bundle.

Use Varial / Freighter on Stellar Testnet, or enter your funded Testnet public address under **Use an external signer**. With an external signer, copy the unsigned envelope from Cairn, sign it on Testnet, then paste the signed envelope into Cairn to submit it. The app validates that the envelope is the same transaction and contains your wallet’s signature. The browser keeps only a pending transaction hash and expiry in session storage.

Deposits need test XLM for fees and balances of the two approved test assets. Create a basket to view its vault, allocation, and share supply. Preview each deposit and redemption to see the minimum outputs before signing. Cairn refreshes reserves and balances when the ledger confirms the transaction.

`testnet/deployment.js` contains the public contract addresses and starting registry ID for this Testnet release. The earlier verification baskets remain on the Testnet ledger. The release registry starts with the next ID.
