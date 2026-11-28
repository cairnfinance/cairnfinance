# Cairn key management

Every key that touches Cairn, what it can do and where it lives.

| Key | Held by | Stored | Can | Cannot |
| --- | --- | --- | --- | --- |
| User passkey | The user's device or platform credential manager | The device's secure hardware; Cairn never sees it | Sign the user's Smart Account Kit wallet authorizations for creating baskets, depositing, redeeming and transferring shares | Be exported or used on another site's domain |
| User smart wallet (contract account) | The user, through the passkey | On Stellar Testnet | Hold the user's assets and shares; authorize vault calls | Act without a passkey signature |
| Varial wallet key | The user, inside Varial | Varial's own storage | Sign the user's transactions | — |
| Temporary Testnet fee payer | The user's browser tab | Browser memory only, never written to disk | Pay Testnet fees for passkey transactions with Friendbot test XLM | Authorize any wallet, vault or share action, or withdraw a user's assets |
| Factory administrator | The Cairn founder, as a local Stellar CLI identity for Testnet | The founder's machine | Approve or withdraw approval of assets for future baskets | Price, change a vault, move assets, mint or burn shares, upgrade contracts |
| Contract deployer | The same Testnet identity | The founder's machine | Upload Wasm and deploy the factory | Change a deployed contract (there is no upgrade method) |
| WalletConnect project ID | Public build configuration | `WALLETCONNECT_PROJECT_ID` at build time | Identify the app to the WalletConnect relay | Sign or authorize anything |
| Waitlist storage token | Vercel project environment | `KV_REST_API_URL` and `KV_REST_API_TOKEN` | Read and write waitlist records | Touch any chain account |

## Principles

- **No server holds a user key.** All user signing happens on the user's device, in the passkey authenticator or in Varial.
- **The administrator key is low-power by design.** Losing it means no new assets can be approved; existing baskets keep working. If it leaked, an attacker could only approve or withdraw approval of assets for future baskets, which the factory checks for valid token precision.
- **No upgrade key exists.** Fixes ship as a new deployment that users choose to move to by redeeming and depositing.

## Testnet identities used

The deployment in [testnet-deployment.json](testnet-deployment.json) lists the administrator's public address. Secret keys are never committed: `.stellar/` and `.env*` files are ignored by git.
