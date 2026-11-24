# Cairn: Technical Specification

Version 0.1 · November 2026
Target network: Stellar **testnet** (mainnet only after audit)
Reference implementation: ZenoIndex (EVM): `zenoindex-evm/`, `zenoIndex-backend/`, `zenoIndex-mobile-app/`

---

## 1. Architecture

```
┌──────────────────────────────┐
│ Mobile app (Expo / RN)       │  passkey smart wallet · sponsored fees
└──────────────┬───────────────┘
               │ HTTPS (publishable key + session)
┌──────────────▼───────────────┐
│ Cairn API (Node 22 · Hono)   │  tx build/simulate · auth · asset registry · indexer
│ Postgres                     │  NAV snapshots · activity · users
└──────────────┬───────────────┘
               │ Soroban RPC / Horizon
┌──────────────▼───────────────────────────────────────────────┐
│ Soroban contracts                                             │
│  BasketFactory ─deploys─▶ BasketVault ─mints─▶ ShareToken     │
│                              │        │                       │
│                     OracleAdapter   SwapAdapter               │
│                     (Reflector)     (Soroswap / Aquarius)     │
└──────────────────────────────────────────────────────────────┘
               │
   Stellar assets: USDC, XLM, tokenized funds, (later) tokenized equities
```

Non-custodial: the API returns unsigned transactions and the user's passkey wallet signs them. The backend holds no user keys.

## 2. Repository layout (private repo)

```
cairn/
├── contracts/                 # Rust, soroban-sdk (Cargo workspace)
│   ├── basket-factory/
│   ├── basket-vault/
│   ├── share-token/
│   ├── oracle-adapter/
│   ├── swap-adapter/
│   └── test-utils/            # mock assets, mock oracle, mock router
├── api/                       # Node 22, TypeScript, Hono, Postgres
├── sdk/                       # @cairn/sdk (TS bindings + helpers)
├── mobile/                    # Expo / React Native app
├── landing/                   # static landing page (Vercel)
├── scripts/                   # deploy, seed test assets, faucet
└── docs/                      # PRODUCT.md, TECH_SPEC.md, LANDING_SPEC.md
```

Tooling: Rust stable plus the `wasm32v1-none` target, `stellar` CLI, Node 22, pnpm, Postgres 15+, Expo SDK (matching the reference app).

## 3. Smart contracts (Soroban)

Units: amounts are `i128` in each token's smallest unit; weights and fees are basis points (`u32`, 10,000 = 100%); prices use the oracle's decimals, normalised to 1e7 inside the vault.

### 3.1 BasketFactory

| Function | Auth | Description |
|---|---|---|
| `__constructor(admin, vault_wasm_hash, share_wasm_hash, usdc, oracle, router, protocol_fee_bps)` | — | One-time setup |
| `create_basket(creator, params: BasketParams) -> Address` | `creator` | Validates params, deploys a vault and share token from the stored WASM hashes (deterministic salt), registers it, emits `basket_created` |
| `baskets(start, limit) -> Vec<Address>` | — | Registry pagination |
| `set_vault_wasm(new_hash)` | admin | Affects new baskets only |
| `set_allowed_asset(asset, allowed)` | admin | Asset allowlist (mirrors the API registry) |
| `schedule_upgrade(hash)` / `apply_upgrade()` | admin | Two-step upgrade, 24h delay |

`BasketParams { name, symbol, assets: Vec<Address>, weights_bps: Vec<u32>, exit_fee_bps, creator_fee_bps, rebalance_band_bps }`

Validation: 2–10 assets; no duplicates; every asset allowlisted and priced; weights sum to exactly 10,000; fee caps (for example exit ≤ 100 bps, creator ≤ 100 bps).

### 3.2 BasketVault

| Function | Auth | Description |
|---|---|---|
| `genesis(seed_from, usdc_amount)` | creator | Seeds the first shares (inflation-attack guard); the vault is inactive until genesis |
| `deposit(from, usdc_in, min_shares_out) -> i128` | `from` | Pulls USDC, mints shares at current NAV, queues USDC for allocation |
| `allocate(max_legs)` | keeper | Swaps pending USDC into assets toward target weights, bounded per leg |
| `set_weights(new_weights_bps)` | creator | Updates target weights (same validation as the factory) |
| `rebalance(max_legs)` | keeper | Trades the assets that drift beyond `rebalance_band_bps` |
| `request_redeem(from, shares) -> u64` | `from` | Escrows shares and creates a redemption request |
| `process_redeem(request_id, max_legs)` | keeper / anyone | Unwinds the request's pro-rata assets to USDC, leg by leg |
| `claim(request_id)` | owner | Burns shares and pays USDC minus the exit fee |
| `claim_in_kind(from, shares)` | `from` | Burns shares and transfers the pro-rata underlying assets |
| `nav() -> NavView` | — | Total value, per-share value, per-asset value and weights |
| `preview_deposit(usdc_in) -> i128` / `preview_redeem(shares) -> i128` | — | Quotes |
| `pause()` / `unpause()` | admin | Emergency stop (deposits/rebalances blocked; claims allowed) |
| `claim_fees(to)` | creator / protocol | Withdraws accrued fees |

**NAV:** `NAV = Σ balance_i × price_i + idle_usdc − pending_redemption_liabilities`; `share_price = NAV / total_shares`.

**Swap safety:** each leg enforces `min_out` from the oracle price minus `max_slippage_bps`, plus a per-asset `swap_floor`. Legs exceeding `max_price_age` or a deviation bound revert.

**Soroban specifics:**
- `require_auth` on every user-initiated call; contract-account (passkey) wallets are supported natively.
- Storage: config in `instance`; per-user redemption requests in `persistent`; extend TTLs on touch.
- Resource limits: per-asset legs are processed in batches (`max_legs`) so every call stays within per-transaction CPU and ledger-entry limits. Publish the maximum supported basket size from benchmarks.
- Tokens: all assets go through the SEP-41 / Stellar Asset Contract interface; respect issuer authorization (auth-required assets).

**Events:** `deposit`, `allocated`, `weights_set`, `rebalanced`, `redeem_requested`, `redeem_processed`, `claimed`, `claimed_in_kind`, `paused`, `fees_claimed`.

**Errors (contracterror):** `NotActive`, `Paused`, `InvalidWeights`, `AssetNotAllowed`, `StalePrice`, `PriceDeviation`, `SlippageExceeded`, `BelowMinShares`, `InsufficientShares`, `RequestNotReady`, `Unauthorized`.

### 3.3 ShareToken
SEP-41 fungible token; `mint`/`burn` callable only by its vault; 7 decimals; name and symbol from the basket params.

### 3.4 OracleAdapter
Wraps a SEP-40 price feed (Reflector). `price(asset) -> (price, timestamp)`; enforces `max_price_age`. Configurable per-asset feed mapping. Testnet: a mock oracle with admin-set prices for mock equities.

### 3.5 SwapAdapter
Common interface `swap_exact_in(token_in, token_out, amount_in, min_out, path) -> amount_out`. Implementations: a Soroswap router first, Aquarius second. Testnet: a mock router at oracle price ± configurable spread, for deterministic tests.

### 3.6 Invariants (must hold in property tests)
1. Shares in circulation never exceed the value backing them (NAV ≥ 0; share price > 0 after genesis).
2. Deposit then immediate redeem never returns more than deposited (minus fees), regardless of rounding.
3. Weights always sum to 10,000 bps.
4. Paused vaults cannot accept deposits or trade; claims still work.
5. Only the vault can mint or burn its share token.
6. No first-depositor inflation attack is possible after genesis.

### 3.7 Test plan
- Unit tests for every entry point (`soroban-sdk` testutils).
- Property / fuzz tests (`proptest`) for invariants 1–6.
- Adversarial tests: stale or deviating prices, slippage violations, donation/inflation attempts, redemptions while paused, TTL expiry and restore.
- Resource-budget tests: measure CPU / memory / ledger entries per call for baskets of 2, 5 and 10 assets.
- End-to-end on testnet: create → genesis → deposit → allocate → rebalance → request_redeem → process → claim; record tx hashes.

## 4. Mapping from ZenoIndex (EVM)

| ZenoIndex (Solidity) | Cairn (Soroban) |
|---|---|
| `ZenoIndexVault.createVault` + minimal-proxy clones | `BasketFactory.create_basket` with WASM-hash deployment |
| `genesisDeposit` | `genesis` |
| `deposit` / `previewDeposit` | `deposit` / `preview_deposit` |
| `swapUsdcToAsset` | `allocate` |
| `setTargetAllocations` + `executeRebalance` | `set_weights` + `rebalance` |
| `requestRedeem` → `swapAssetToUsdc` → `claim` | `request_redeem` → `process_redeem` → `claim` |
| `claimInKind` | `claim_in_kind` |
| `setPaused`, `isEmergency` | `pause` / `unpause` |
| `claimManagerFees`, `FeeEscrow` | `claim_fees` |
| `AccessMaster` roles | admin / creator / keeper roles |
| `maxPriceAge`, `maxSwapSlippageBps`, `swapFloor` | same parameters, enforced in the adapters and vault |
| Uniswap V4 adapter | Soroswap / Aquarius adapter |
| USDG | USDC |

## 5. API (port of zenoIndex-backend)

Stack: Node 22, TypeScript, Hono, zod, Postgres, `@stellar/stellar-sdk`, vitest. All routes are under `/api/v1`. Every request carries an API key; user actions also need a session.

| Method & path | Description |
|---|---|
| `POST /auth/challenge`, `POST /auth/verify` | Stellar web auth for the passkey contract account → session |
| `GET /assets` | Asset registry (code, contract ID, issuer, decimals, oracle feed, auth-required, type: stock / fund / crypto / cash) |
| `GET /baskets`, `GET /baskets/:id` | List and detail (NAV, weights, holdings, fees, creator) |
| `GET /baskets/:id/history?range=1M` | NAV series from snapshots |
| `POST /baskets` | Build a `create_basket` transaction (unsigned XDR) |
| `POST /baskets/:id/deposit` | Build `deposit` (simulated, with resource fees and min shares) |
| `POST /baskets/:id/redeem` | Build `request_redeem` / `claim` / `claim_in_kind` |
| `POST /tx/submit` | Submit a signed transaction (fee-sponsored), poll status |
| `GET /me/portfolio`, `GET /me/activity` | User positions and history |
| `GET /stats` | Public beta metrics (unique wallets, baskets, deposits, redemptions, volume) |
| `POST /faucet` (testnet only) | Dispense test USDC (rate-limited per wallet) |

Transaction pipeline: build → `simulateTransaction` → `assembleTransaction` (footprint + resource fee) → restore expired entries if needed → return XDR → client signs with passkey → submit (sponsored) → poll `getTransaction`.

Indexer: poll `getEvents` for factory and vault contracts → upsert into Postgres (`baskets`, `deposits`, `redemptions`, `rebalances`, `nav_snapshots`). Keeper job: periodic `allocate`, `rebalance` and `process_redeem` with bounded `max_legs`.

## 6. SDK (`@cairn/sdk`)

Before publishing, check that the npm scope is available; otherwise pick a different package name.

- Generated contract clients: `stellar contract bindings typescript` for the factory, vault and share token.
- Helpers: `createBasket(params)`, `quoteDeposit(basket, usdc)`, `deposit(...)`, `getNav(basket)`, `getPortfolio(owner)`, `requestRedeem(...)`, `claim(...)`.
- Network config: testnet RPC URL, contract IDs, asset registry endpoint.
- Example: `examples/create-and-invest.ts`.

## 7. Mobile app

Base: the ZenoIndex Expo app (Expo Router, one component per file, theme tokens). Changes:

- **Wallet:** replace the Privy/EVM wallet with a passkey smart wallet (WebAuthn, secp256r1); a contract account holds SAC balances without trustlines. Fees are sponsored through a relayer.
- **New screens:** Basket Builder (asset search, weight sliders, validation, review), Faucet (testnet), Stats (public).
- **Existing screens to adapt:** Sign-in, Explore, Basket detail (NAV chart, allocation bar, holdings), Invest / Redeem sheets, Portfolio, Activity, Profile.
- **UX rules:** plain-language amounts ("You'll get ~0.95 shares"); show fees before confirming; a pending / success / error state for every transaction; never show raw addresses unless asked.
- **Design benchmark:** study onboarding, home, portfolio and invest flows from leading consumer investing apps before finalising screens.

## 8. Deployment

| Component | Target |
|---|---|
| Contracts | Stellar testnet via `stellar contract deploy`; IDs stored in `scripts/deployments/testnet.json` |
| API + Postgres | Any Node host (Fly.io / Railway / Render) + managed Postgres |
| Landing | Vercel (static, `landing/`) |
| Mobile | Expo EAS: Android APK + iOS TestFlight (internal distribution) |

## 9. Milestones (30-day sprint)

| Week | Output |
|---|---|
| 1 | Factory, vault core, share token, oracle adapter; unit and invariant tests; mock assets on testnet |
| 2 | Swap adapter, rebalance, async redemption, fees, pause, upgrade; adversarial and budget tests; full lifecycle on testnet |
| 3 | API port, asset registry, indexer, SDK; passkey sign-in in the app |
| 4 | Basket builder, invest / portfolio / redeem; APK/TestFlight; closed beta with Stellar India; stats page; demo and evidence |

## 10. Security checklist before any mainnet use
- Third-party audit completed and findings fixed
- Deposit caps (global and per address), raisable only by multisig
- Admin keys in multisig; two-step upgrades
- Oracle feeds verified per asset; pause runbook documented
- Public solvency / NAV page
