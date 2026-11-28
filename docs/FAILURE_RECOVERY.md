# Cairn failure and recovery plan

What can go wrong, what the user sees, and how they or Cairn recover.

## Access

| Failure | What happens | Recovery |
| --- | --- | --- |
| A Varial user loses their device or keys | Assets and shares stay in their Stellar account. | The user restores Varial with its own recovery method. Cairn has no owner key and cannot recover, freeze or move the assets. |
| A passkey user loses their device | Assets and shares stay in their smart wallet on Stellar. | The user restores the passkey through their device or platform credential sync (for example iCloud Keychain or Google Password Manager) and taps **I already have a passkey**. Cairn cannot recover a passkey. |
| Passkey wallet setup is interrupted | The browser keeps the pending setup and its transaction hash. | Tapping **Continue with a passkey** again checks the transaction and finishes setup, or retries it. |

## Transactions

| Failure | What the user sees | Recovery |
| --- | --- | --- |
| Simulation fails (missing trustline, low balance, out-of-proportion amounts, stale quote) | A plain message naming the problem, such as "Add a USDC trustline" or "The basket changed since your quote". Nothing is submitted. | Fix the cause and review again. |
| Testnet rejects or is busy | "Stellar Testnet rejected the transaction" or "Testnet is busy". | Review and try again. |
| Confirmation is slow | "Confirmation is pending" with a **Check transaction** button and a receipt link. The app blocks new transactions until it knows the outcome, including after a reload. | Check again; the receipt link shows the ledger state. |
| The transaction expires or fails on-ledger | A clear error with the Stellar Expert receipt. | Soroban rolled back every part of it; review and try again. |

## Reads

| Failure | What the user sees | Recovery |
| --- | --- | --- |
| The RPC cannot serve a read | The app and the public basket page say the read is unavailable, which is distinct from an empty or unreconciled vault, and offer **Read again**. | Retry; nothing on-chain changed. |
| A vault's balance falls below its recorded reserve | The public page and the app show **Does not reconcile** and name the asset. | Holders can still redeem; the shortfall comes from the asset's issuer or token, which the vault cannot override. Check the issuer's controls on Stellar Expert. |

## Redemption interruptions

Only two things can interrupt an in-kind redemption: issuer-level controls on a constituent asset (for example deauthorizing the vault or the holder) and Testnet availability. No Cairn key can stop a redemption. If one asset's transfer is blocked, the whole redemption reverts and the shares stay with the holder; they can try again once the issuer's control is lifted.

## Contract defects

The contracts cannot be upgraded or paused. If a defect is found on Testnet, Cairn will publish the issue, deploy fixed contracts as a new factory, and ask holders to redeem in kind from the old vaults and deposit into new ones. Redemption from the old vaults stays available because no key can disable it.

## Testnet resets

Stellar Testnet is reset from time to time. All baskets, shares and test assets disappear with it. Cairn redeploys from [the deploy script](../scripts/deploy-testnet.sh) and records the new addresses in [testnet-deployment.json](testnet-deployment.json). Test assets have no value, so nothing of value is lost.

## Waitlist

If waitlist storage is unavailable, the form says so and nothing is stored. To delete an email on request, use **Remove my email** on the form or `node scripts/waitlist.mjs delete <email>` from `app/`.
