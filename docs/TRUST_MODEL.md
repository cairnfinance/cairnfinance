# Cairn trust model

This document states who can do what in a Cairn basket, and what a holder has to trust. It covers the contracts in this repository as deployed on Stellar Testnet ([deployment record](testnet-deployment.json)). Nothing here describes a Mainnet release: an independent audit comes first.

## What a share is

Each basket has its own `BasketVault` and its own SEP-41 share token. A share is a proportional claim on the vault's recorded reserves of every constituent asset.

- **Deposits are in kind.** The first deposit sets the basket's starting reserves and mints one share for each whole unit of the basket's first asset. Every later deposit must add each asset in proportion to the current reserves; shares are minted pro rata to the existing supply. A deposit that is out of proportion by more than the cost of one share base unit is rejected (`OutOfProportion`).
- **Redemptions are in kind.** Burning shares returns each asset pro rata to the shares burned. The last holder receives everything that remains.
- **Rounding favours existing holders.** Minting rounds down, redemptions round down, and any dust within the proportion tolerance stays in the reserves.
- **No price is used.** No price feed, oracle or admin-set price takes part in share issuance or redemption. The creator's weights describe the basket; they never price a transaction.

## Roles

| Role | Can | Cannot |
| --- | --- | --- |
| Factory administrator | Approve or withdraw approval of an asset for *future* baskets (`set_asset_allowed`). | Set or change any price. Change an existing vault's assets, weights or share token. Mint, burn or move shares. Withdraw, freeze or redirect any holder's assets. Upgrade a contract. Stop a redemption. |
| Basket creator | Create a basket from 2–5 approved assets with weights totalling 100%, a name and a share symbol. | Change the basket after creation. Move other holders' assets. |
| Holder | Deposit in kind, transfer shares like any SEP-41 token, redeem in kind at any time to their own wallet. | Mint shares without depositing. Redeem more than they hold. |
| Cairn (the team and the app) | Display basket data and prepare transactions for the user's wallet to approve. | Sign for a user. Hold a user key. Recover, freeze or move a user's assets. |
| The share token | Mint and burn only when its paired vault authorizes it. | Be minted or burned by anyone else, including the administrator. |

The contracts have no owner key, no pause, no upgrade method and no fee.

## Who approves transactions

Every basket and vault action is authorized by the user's wallet through Soroban authorization (`require_auth`). A deposit's authorization covers the vault call and each asset transfer into the vault.

- **Smart Account Kit passkey.** The user's smart wallet signs with a device passkey. Testnet fees are paid by a temporary key funded by Stellar Friendbot. That key lives only in browser memory, is a different account from the user's wallet, and cannot authorize a withdrawal or any vault action.
- **Varial.** The Varial wallet signs on the user's device, through the browser extension or Varial mobile over WalletConnect. Cairn checks that the returned transaction is the one prepared and carries the wallet's signature before submitting it.

No server holds any key.

## What a holder still trusts

- **The asset issuers.** An issuer's own controls on a constituent asset, such as authorization flags or clawback, apply inside the vault as anywhere else. The vault's `backing()` read reports any shortfall this causes.
- **The code as deployed.** The Wasm hashes in the [deployment record](testnet-deployment.json) identify the exact code. It is tested (unit, Wasm integration and seeded property tests, see [PROPERTY_TESTS.md](PROPERTY_TESTS.md)) but not yet independently audited.
- **Stellar Testnet itself.** Availability, ledger history and RPC service. Testnet assets have no value and the network may be reset.

## How backing is proven

`BasketVault.backing()` is a read-only function that returns, for each asset, the vault's actual token balance, its recorded reserve and whether the balance covers the reserve (`reconciled`), plus the outstanding share supply and the amount of each asset behind one whole share. Anyone can call it. The public basket page at `/basket/<id>` shows these values without a wallet, with links to the contracts on Stellar Expert. It shows distinct states for a fully backed vault, an empty vault, a failed read and reserves that do not reconcile.

Related documents: [threat model](THREAT_MODEL.md), [key management](KEY_MANAGEMENT.md), [failure and recovery](FAILURE_RECOVERY.md).
