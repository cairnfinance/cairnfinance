<p align="center">
  <img src="app/favicon.svg" alt="" width="72" height="72">
</p>

<h1 align="center">Cairn</h1>

<p align="center"><strong>Build a basket of two Stellar assets and hold it as a single position.</strong></p>
<p align="center">
  <a href="https://cairn-testnet.vercel.app/testnet/"><strong>Open the Testnet app</strong></a>
  &nbsp;·&nbsp;
  <a href="https://cairnfinance.xyz/">Visit the website</a>
  &nbsp;·&nbsp;
  <a href="#verify-on-stellar-testnet">See the on-chain evidence</a>
</p>

<p align="center">
  <img src="docs/images/testnet-welcome.jpg" alt="Cairn mobile welcome screen with passkey onboarding" width="224">
  &nbsp;
  <img src="docs/images/testnet-builder.jpg" alt="Cairn mobile builder with XLM and USDC each set to 50 percent" width="224">
</p>

> **Live on Stellar Testnet.** The app uses test assets and fixed accounting prices. An independent contract audit is a prerequisite for a Mainnet release.

## Try it on your phone

1. Open the [Testnet app](https://cairn-testnet.vercel.app/testnet/) and tap **Explore first** to browse baskets. When you are ready to transact, create a passkey wallet or connect an existing Varial Testnet wallet.
2. In **Portfolio**, tap **Add money** to find Testnet funding options. Fund your wallet with both assets you intend to deposit.
3. Open **Build**, choose two assets, set their weights, and approve **Create basket**. XLM and testnet USDC are one pair you can try.
4. Open the basket, tap **Invest**, and approve a deposit of both assets. An empty vault shows the minimum first deposit that matches the allocation.
5. View the shares in **Portfolio** and select **Redeem** to burn shares and receive the underlying assets.

Passkey approvals use your device unlock and a temporary Testnet fee payer. See the [app guide](app/README.md) for Varial, Testnet faucets, and WalletConnect setup.

## Verify on Stellar Testnet

| Check | Evidence |
| --- | --- |
| Factory deployment and basket registry | [Factory contract](https://stellar.expert/explorer/testnet/contract/CAXF34REOUZ6JTF7M2XQEVCDO2B4ERRFIHLCTMWU6GXXWFY32LTSZLWP) · [Deployment receipt](https://horizon-testnet.stellar.org/transactions/6a849216d0bce73161c825dc17144dd8f8c565c0ed17d495c5783d65d9a3b1d1) |
| Independent vault and share token for each basket | [60/40 basket](https://horizon-testnet.stellar.org/transactions/9490c9e257f336ca0bee541ddbd0c0c0c91316234f68dfc19fda3fcfa83a8bdc) · [50/50 basket](https://horizon-testnet.stellar.org/transactions/7fd102184f319104ee8340a9cf1c929d6750b3098d427d4fea0f5b44d043896c) |
| Two-wallet deposit, share minting, and in-kind redemption | [First wallet deposit](https://horizon-testnet.stellar.org/transactions/dfea0d2aae5751f3e3200ffb5fe07d17dbf4fb242335055745e33c239531be62) · [Second wallet deposit](https://horizon-testnet.stellar.org/transactions/be04800d0e401780bfe1fbac0d00111debb2503df0e92dc063b57cc48441b163) · [Partial redemption](https://horizon-testnet.stellar.org/transactions/ed5fb43994b76274a2b719aae3b1458f7dca077e06a716cc2be7742d78522d5a) · [Final redemption](https://horizon-testnet.stellar.org/transactions/17bf2999e9f7aaedb84b3614da0e39beb93eb2c336ee4eb7e1e5d67b01dc59f7) |

These developer runs used the CAIRNA and CAIRNB test assets. The [factory records](docs/testnet-factory-receipts.json) and [two-wallet vault records](docs/testnet-vault-receipts.json) include the contract IDs and transaction hashes.

## How Cairn works

| Component | Responsibility |
| --- | --- |
| [BasketFactory](contracts/basket-factory/src/lib.rs) | Accepts two approved assets and weights totaling 100%, deploys a vault and its share token in one transaction, and records them in a public registry. |
| [BasketVault](contracts/basket-vault/src/lib.rs) | Holds the underlying assets, quotes deposits and redemptions, and accounts for reserves. |
| [ShareToken](contracts/share-token/src/lib.rs) | Represents a proportional claim on tracked reserves. Shares are transferable, and only the paired vault can mint or burn them. |
| [Web app](app/) | Displays basket data from Stellar, prepares transactions, and requests approval from the user’s wallet. |

<details>
<summary>Contract details</summary>

- The factory admin uses `set_asset_price` to manage the approved assets and their seven-decimal accounting prices for new baskets. Each vault keeps the configuration it received at creation. Use `basket(id)` to read one record or `baskets(start, limit)` to page through the registry, up to 50 records per call.
- The first deposit matches the configured weights by accounting value. Later deposits follow the reserve ratio with less than one base unit of rounding on the second asset. Token amounts use each asset’s base units. Share minting and partial redemption round down. A final redemption returns the remaining tracked reserves.
- Use `preview_deposit` and `preview_redeem` for quotes, and set minimum outputs on `deposit` and `redeem`. Use `reserves` and `nav` to read vault state. Deposit through the vault method so the assets enter reserve accounting.
- For a standalone deployment, compute the vault address from the deployer, salt, and network using `stellar contract id wasm`. Initialize the share token with that vault address, then deploy the vault with the same deployer, salt, and network and pass it the share-token address.

</details>

## Run locally

The web app requires **Node.js 22.12 or newer**.

```sh
git clone https://github.com/cairnfinance/cairnfinance.git
cd cairnfinance/app
npm ci
npm test
npm run build
npm start
```

Open [http://127.0.0.1:3001/testnet/](http://127.0.0.1:3001/testnet/) for the app. The same server shows the landing page at [http://127.0.0.1:3001/](http://127.0.0.1:3001/). The [app guide](app/README.md) covers configuration and hosting. To preview only the landing page, run `npx serve landing` from the repo root.

### Build and test the contracts

Install **Rust 1.91 or newer** and the **Stellar CLI**, then run these commands from the repository root.

```sh
rustup target add wasm32v1-none
cargo test --workspace --locked
stellar contract build --locked
cargo test --workspace --locked -- --ignored
```

The last command runs integration tests against the built contract Wasm.

## Project documents

- [Product direction](docs/PRODUCT.md) and [technical design](docs/TECH_SPEC.md) describe the broader product and architecture.
- [Testnet deployment configuration](app/testnet/deployment.js) bundles the live factory address, approved assets, and wallet configuration.
- [Landing page design](docs/LANDING_SPEC.md) documents the static website.
