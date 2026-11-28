# Cairn threat model

Scope: the `BasketFactory`, `BasketVault` and `ShareToken` contracts, the Testnet web app and the public basket pages in this repository. Assets in scope are Testnet assets only. See the [trust model](TRUST_MODEL.md) for roles.

## Assets to protect

1. Holders' deposited assets in each vault.
2. The correctness of share issuance: no share without its proportional backing.
3. Holders' ability to redeem in kind.
4. The integrity of what the app and the public page show.
5. Waitlist emails (see the privacy section).

## Threats and mitigations

| Threat | Mitigation in the code | Evidence |
| --- | --- | --- |
| A key changes how many shares a depositor receives | No prices exist in the vault. Shares come only from in-kind amounts against recorded reserves. The administrator has no vault method. | `contracts/basket-vault/src/lib.rs`; `first_deposit_sets_reserves_and_mints_one_share_per_first_asset_unit`, `later_deposits_follow_reserves_and_mint_pro_rata` |
| A depositor gets shares without proportional backing | Shares follow the leg that buys the fewest; every leg must stay within the cost of one more share base unit, or the deposit fails with `OutOfProportion`. | `out_of_proportion_deposits_are_rejected_without_mutation`; property test |
| Rounding drains remaining holders | Minting and redemption round down; dust stays in reserves; backing per share never decreases while shares are outstanding. | `rounding_keeps_dust_with_existing_holders`; property test invariant |
| Inflation by sending tokens directly to the vault | Issuance uses recorded reserves, not balances, so a direct transfer changes nothing for shares. `backing()` still reports it as balance above reserve. | `backing_reports_empty_funded_and_mismatched_vaults` |
| An asset moves less than requested (fee-on-transfer or unusual token) | `deposit` checks the vault's balance before and after each transfer and fails with `UnexpectedTransfer`. | `receive()` in the vault |
| An asset balance falls below the recorded reserve (issuer clawback, faulty token) | Not preventable by the vault. `backing()` reports `reconciled = false` for that asset, and the public page shows a "does not reconcile" state. | `backing_reports_empty_funded_and_mismatched_vaults` |
| Someone mints or burns shares directly | The share token's `mint` and `burn_for_redemption` require the paired vault's authorization; the vault calls them only inside `deposit` and `redeem`. | `authorization_covers_every_deposit_transfer_and_restricts_share_mint_and_burn` |
| A deposit or redemption is signed for someone else | `owner.require_auth()` covers the vault call and every transfer. | Same test |
| Price movement between quote and execution | Not applicable to pricing; the app sets `min_shares` and per-asset minimums from a fresh quote, and the vault rejects a worse result with `BelowMinimum`. | `minimums_invalid_amounts_and_insufficient_shares_reject_without_mutation` |
| A half-finished deposit after one transfer fails | Soroban rolls back the whole transaction, including earlier transfers and the mint. | `failed_later_transfer_rolls_back_earlier_transfers_and_mint` |
| A malicious or duplicate basket configuration | The factory and vault both require 2–5 distinct approved assets, positive weights totalling 100%, valid metadata, and a share token paired to the vault with zero supply. | `basket_creation_rejects_invalid_parameters_and_unapproved_assets`, `constructor_rejects_invalid_baskets` |
| The factory deploys a vault without its share token, or the reverse | Both are deployed in one transaction; a failure rolls back both. | `wasm_factory_rolls_back_both_children_when_vault_deployment_fails` |
| A phishing page imitates Cairn | Passkeys are bound to the site's domain; Varial shows what it signs. The app never asks for a recovery phrase. Users are taught to read what they sign. | Passkey `rpId` in `app/testnet/passkey-wallet.js` |
| The app shows wrong data | The public page reads directly from the vault's `backing()` and links every contract to Stellar Expert for independent checking. | `app/basket/page.js` |
| The fee-payer key is stolen from browser memory | It holds only Friendbot test XLM and is not a signer on the user's wallet or any vault. | `app/testnet/passkey-wallet.js` |

## Out of scope

Mainnet deployment, real assets, price feeds, swaps and rebalancing, fiat rails and fees do not exist in this code. An independent security audit is required before any Mainnet release and is not part of this work.

## Privacy

The waitlist stores only an email address, its two consents, the tagged-link source of the visit and the sign-up time. It never stores names, ID documents, wallet addresses or holdings. Records expire automatically: after the sprint review without future-beta consent, and within six months with it. Anyone can remove their email from the form at once. Public basket pages and explorers show the creator's Testnet address, the basket's composition and its transaction history; the app explains this and asks for consent before sharing, and Cairn cannot delete on-chain records.
