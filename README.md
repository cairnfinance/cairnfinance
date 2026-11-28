<p align="center">
  <img src="app/favicon.svg" alt="" width="72" height="72">
</p>

<h1 align="center">Cairn</h1>

<p align="center"><strong>Multiple assets. One share. Your keys.</strong></p>
<p align="center">
  <a href="https://cairnfinance.xyz/"><strong>Join the waitlist</strong></a>
  &nbsp;·&nbsp;
  <a href="https://cairnfinance.xyz/basket/0">See a public basket page</a>
  &nbsp;·&nbsp;
  <a href="#verify-on-stellar-testnet">Verify on Stellar Testnet</a>
</p>

Cairn lets a wallet user hold two to five Stellar assets as one self-custodied share and see the tokens backing it. Anyone can create a basket; no manager, strategy or yield route ever moves the assets; holders redeem in kind to their own wallet; and the backing of every share is provable from the contract and viewable from a public link without a wallet.

> **Stellar Testnet only.** Cairn uses test assets with no value. Nothing here is financial advice. An independent audit precedes any Mainnet release.

## How a basket works

| Component | Responsibility |
| --- | --- |
| [BasketFactory](contracts/basket-factory/src/lib.rs) | Registers multi-asset baskets. Anyone can create one from 2–5 approved assets with weights totalling 100%; the factory deploys a `BasketVault` and a separate SEP-41 share token for it in one transaction. The administrator only approves which assets future baskets may use. |
| [BasketVault](contracts/basket-vault/src/lib.rs) | Holds the assets. Mints shares only from in-kind deposits: the first deposit sets the starting reserves, and every later deposit must add each asset in proportion to the reserves, with shares minted pro rata. Redeems in kind and pro rata. Proves its own backing with `backing()`. |
| [ShareToken](contracts/share-token/src/lib.rs) | A SEP-41 token that is a proportional claim on the vault's reserves. Only its paired vault can mint or burn it. |
| [Testnet app](app/testnet/) | Mobile-first app to create, deposit into, hold and redeem baskets, signed on the device with a Smart Account Kit passkey or the Varial wallet. |
| [Public basket page](app/basket/) | A stable link per basket, `/basket/<id>`, that opens without a wallet and shows the assets, weights, vault and share-token addresses and the values from `backing()`, with explorer links. |
| [Landing page](landing/index.html) | Explains Cairn and collects the email-only waitlist. |

No price feed or admin-set price affects share issuance. Calculations round down in favour of existing holders. The contracts have no owner key, no pause, no upgrade method and no fee.

<details>
<summary>Contract interface</summary>

- **Factory:** `set_asset_allowed(asset, allowed)` (administrator), `is_asset_allowed(asset)`, `create_basket(creator, { assets, weights_bps, name, symbol })`, `basket(id)`, `baskets(start, limit)` (up to 50 per call), `basket_count()`.
- **Vault:** `config()`, `reserves()`, `backing()`, `preview_deposit(amounts)`, `deposit(owner, amounts, min_shares)`, `preview_redeem(shares)`, `redeem(owner, shares, min_amounts)`. Amounts are lists in basket order, in each token's base units.
- `backing()` returns, for each asset, `{ token, balance, reserve, reconciled }`, plus `total_shares` and `backing_per_share` (base units of each asset behind one whole share).
- Errors name the cause: `OutOfProportion`, `ZeroShares`, `BelowMinimum`, `InsufficientShares` and others in each contract's `Error` enum.

</details>

## Verify on Stellar Testnet

| Check | Evidence |
| --- | --- |
| Factory with XLM and testnet USDC approved | [Factory contract](https://stellar.expert/explorer/testnet/contract/CAQ3QRZL5K423OFSTCPPZPLBAHOTJSLSDXI2TOJXQBGUKTH4DLJDNF7W) · [Deployment](https://stellar.expert/explorer/testnet/tx/a82a32c9f91af2ebdaf33b68a0794863781ad586a0987ddcc92ee46d3c5b2884) · [XLM approval](https://stellar.expert/explorer/testnet/tx/6c4f6923ce7b2e996e4f9c8cbe0e3274d949e26bcd25ca420b386ec455fd3820) · [USDC approval](https://stellar.expert/explorer/testnet/tx/0e34dd87272023ab82349642f073108d3b186151f44bcc9dd0371cb60902a707) |
| Example XLM and testnet USDC basket with its own vault and share token | [Creation](https://stellar.expert/explorer/testnet/tx/8bfc1e75ce73fbb54cb847e01c2ca7f1f187e6f1cfc29fe40e8978d8e08689b8) · [Vault](https://stellar.expert/explorer/testnet/contract/CCGUDHFMD32ESGXXJXC6FYZ6VU4QSMXWOVZN7EHBVH4IZPXTJVO7FD47) · [Public page](https://cairnfinance.xyz/basket/0) |

[testnet-deployment.json](docs/testnet-deployment.json) records the administrator, factory and Wasm hashes. Earlier developer runs of the first, two-asset contracts, including a two-wallet deposit and redemption lifecycle, are recorded in [testnet-factory-receipts.json](docs/testnet-factory-receipts.json) and [testnet-vault-receipts.json](docs/testnet-vault-receipts.json).

## Security model

- [Trust model](docs/TRUST_MODEL.md): who can do what, and what a holder trusts.
- [Threat model](docs/THREAT_MODEL.md): threats, mitigations and the tests that cover them.
- [Key management](docs/KEY_MANAGEMENT.md): every key, where it lives and what it can do.
- [Failure and recovery](docs/FAILURE_RECOVERY.md): what users see when something fails, and how they recover.
- [Property tests](docs/PROPERTY_TESTS.md): seed, reproduction command and results.

## Build and test the contracts

Install **Rust 1.91 or newer** and the **Stellar CLI**, then from the repository root:

```sh
rustup target add wasm32v1-none
cargo test --workspace --locked
stellar contract build --locked
cargo test --workspace --locked -- --ignored
CAIRN_PROPERTY_SEED=0xCA1257A0 cargo test -p basket-vault --locked --release property -- --nocapture
```

To deploy a fresh factory and approve XLM and testnet USDC: `ADMIN=<funded Stellar CLI identity> scripts/deploy-testnet.sh`, then set `factory` in [deployment.js](app/testnet/deployment.js).

## Run the site locally

The web app requires **Node.js 22.12 or newer**.

```sh
cd app
npm ci
npm test
npm run build
npm start
```

Open [http://127.0.0.1:3001/](http://127.0.0.1:3001/) for the landing page, [/testnet/](http://127.0.0.1:3001/testnet/) for the app and [/basket/0](http://127.0.0.1:3001/basket/0) for a public basket page. The [app guide](app/README.md) covers wallets, the waitlist and hosting.
