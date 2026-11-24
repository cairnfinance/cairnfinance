# Cairn

**Custom asset baskets on Stellar, in a mobile app.** Anyone can mix tokenized stocks, tokenized funds, dollars and crypto into one basket, set the weights, and invest in it as a single share, with passkey sign-in and sponsored fees.

> Status: Soroban prototype for creating two-asset baskets, depositing, and redeeming in kind.

## Contents

| Path | What |
|---|---|
| `app/` | Browser app for Stellar Testnet with wallet signing |
| `contracts/` | Soroban basket factory, vault, share token, and lifecycle tests |
| `landing/` | Static landing page (deploys to Vercel as is) |
| `docs/PRODUCT.md` | Product document: problem, users, flows, scope, asset availability, metrics, risks |
| `docs/TECH_SPEC.md` | Technical spec: Soroban contracts, API, SDK, mobile, testing, deployment |
| `docs/LANDING_SPEC.md` | Landing page structure, content rules and design tokens |
| `vercel.json` | Serves `landing/` with no build step |

## Run the Testnet app

```sh
cd app
npm ci
npm run build
npm start
```

Open http://127.0.0.1:3001/testnet/. See [the app README](app/README.md) for wallet and hosting setup.

## Build and test the Soroban contracts

From the repository root, use Rust with the `wasm32v1-none` target and the Stellar CLI.

```sh
cargo test --workspace --locked
stellar contract build --locked
cargo test --workspace --locked -- --ignored
```

### Create a basket through the factory

Deploy the factory with an admin address and the uploaded vault and share-token Wasm hashes. The admin sets a positive test price for each approved asset using `set_asset_price`. Prices are in simulated USD with seven decimals. Passing `None` removes an asset from the allowlist for future baskets.

A creator signs `create_basket` with two approved asset addresses, two positive weights totaling 10,000 basis points, a name, and a share symbol. The factory deploys and pairs both child contracts in one transaction, records the creator and both addresses, and returns that record. The name and symbol have byte limits of 64 and 12, respectively. Each vault keeps the prices set at creation. Use `basket(id)` for a single record or `baskets(start, limit)` for up to 50 records in creation order.

### Deposit and redeem through a vault

The vault accepts two distinct, trusted Stellar token contracts that transfer exact amounts without transfer fees or clawbacks. Token amounts use each asset's base units. Fixed test prices and simulated USD NAV use seven decimal places, as do basket shares.

- The first deposit must match the configured target weights by value. It issues shares at a simulated USD 1 per share. Subsequent deposits must match the reserve ratio, allowing less than one base unit of rounding on the second asset. Share issuance rounds down.
- The share token supports transfers and allowances. Only its paired vault can mint or burn. Redemption burns shares and returns both assets in proportion to total supply. Outputs round down and the final redemption receives all remaining tracked reserves.
- `preview_deposit` and `preview_redeem` quote the amounts. `deposit` takes a minimum share amount, and `redeem` takes a minimum amount for each asset. Use `nav` and `reserves` to read the vault state. Always deposit through the vault. Direct transfers fall outside its reserve accounting and cannot be redeemed.

To pair the contracts for a standalone deployment, calculate the vault address with `stellar contract id wasm` using a chosen deployer, salt, and network. Deploy the share token with that address as its `vault` constructor argument, then deploy the vault with the same deployer, salt, and network and pass it the resulting share-token address.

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
