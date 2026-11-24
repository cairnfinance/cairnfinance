# Cairn: Product Document

**Custom asset baskets on Stellar, in a mobile app.**
Version 0.1 · November 2026 · Status: pre-build (porting from the ZenoIndex EVM reference)

---

## 1. Summary

Cairn is a mobile app where anyone can build a basket of assets, such as tokenized stocks, tokenized funds, dollars and crypto, set target weights, and invest in it as a single position. Every basket is a Soroban smart contract (a "basket vault") that holds the underlying assets and issues one share token to investors. The app hides the blockchain: users sign in with a passkey (Face ID or fingerprint), fees are sponsored, and money moves in and out as USDC.

Users can also pick ready-made baskets curated by Cairn, or copy and edit baskets shared by other users.

**One-liner:** Build your own fund. Invest in a tap.

---

## 2. Problem

1. **Funds don't match personal views.** ETFs and index funds are picked by someone else. A person who wants, say, a specific mix of stocks, Treasury yield and some crypto has no single product for it.
2. **Doing it yourself is scattered.** It takes separate apps (a brokerage, an exchange, a bank), separate orders, and manual rebalancing.
3. **Access is uneven.** Outside the US, buying U.S. equities and dollar-denominated funds is often slow, expensive or unavailable.
4. **On Stellar, assets are held one at a time.** Stellar has native USDC, tokenized funds (for example Franklin Templeton's BENJI), global cash ramps, and DTCC's announced plan to connect tokenized U.S. securities to Stellar (targeted for H1 2027). But a user who wants a diversified position has to buy and manage each asset separately.

## 3. Solution

- **Basket builder:** pick assets, drag weights, name the basket, invest.
- **One share per basket:** investors hold a single SEP-41 share token, priced by on-chain net asset value (NAV).
- **Automatic rebalancing:** the vault drifts back to target weights through Stellar DEX / AMM liquidity, within on-chain slippage limits.
- **Redeem anytime:** to USDC, or in kind (the underlying assets).
- **Consumer-grade onboarding:** passkey smart wallet, sponsored fees, no seed phrase, no XLM needed to start.

## 4. Target users

| Segment | Need | Cairn's answer |
|---|---|---|
| Retail investors in emerging markets | Dollar and U.S.-market exposure from a phone | USDC funding via anchors and cash ramps; fractional basket shares |
| Thematic investors | A basket that matches their own view | The builder: any mix, any weights |
| Creators and community leads | Share a strategy with followers | Public baskets that others can copy (creator fees planned) |
| Stellar wallets and fintechs (later) | Offer baskets inside their own app | API + SDK (from the ZenoIndex multi-tenant backend) |

## 5. Core user flows

1. **Onboard:** open app → Face ID creates a passkey smart wallet → short profile (KYC in production) → home.
2. **Fund:** add USDC through a Stellar anchor or cash ramp (testnet: in-app faucet).
3. **Build a basket:** search assets → add 2–10 assets → set weights (must total 100%) → name → review fees → create.
4. **Invest:** choose amount → see the preview (shares received, NAV, fees) → confirm with Face ID → the position appears in the portfolio.
5. **Track:** basket value chart, allocation bar, holdings, activity history.
6. **Redeem:** choose shares → request → assets are unwound leg by leg → claim USDC (or claim in kind).
7. **Explore and copy:** browse curated and community baskets → copy & edit → invest.

## 6. Feature scope

### MVP (Instaward sprint, testnet)
- Passkey wallet sign-in and sponsored fees
- Basket builder (2–10 assets, weights in basis points)
- Curated preset baskets
- Invest / portfolio / redeem (USDC and in-kind)
- Rebalancing (keeper or manager triggered)
- Testnet faucet, in-app feedback prompt
- Public stats page (wallets, baskets, invests, redemptions, all from on-chain events)
- `@cairn/sdk` (testnet)

### Later (post-audit, SCF Build Award)
- Guarded mainnet launch with deposit caps
- Production KYC (SEP-12) and fiat ramps (SEP-24 anchors, MoneyGram)
- Tokenized U.S. equities as regulated issuers go live on Stellar
- Public basket marketplace, copy-baskets, creator fees
- B2B API for wallets and fintechs

### Not planned
- Leverage, derivatives or margin
- Custody of user funds by Cairn

## 7. Asset availability (honest status, November 2026)

| Asset type | On Stellar today? | Plan |
|---|---|---|
| USDC, XLM | Yes | Available from day one |
| Tokenized funds (e.g., BENJI) | Yes, issuer-permissioned | List where the issuer allows |
| Tokenized U.S. stocks and ETFs | Not yet; DTCC targets H1 2027 | Asset registry ready to list them by configuration |
| Stock tokens on other chains (Ondo, xStocks) | No | Possible later via bridges, if issuers support Stellar |

On testnet, Cairn uses **mock equity tokens** (Stellar Asset Contracts issued by a test issuer with auth-required flags), so the full stock-basket experience can be demonstrated before real issuers arrive.

## 8. Existing work and how Cairn differs

Cairn is not the first index or basket product, on Stellar or elsewhere:

- **On Stellar:** Constellation Protocol (SCF-funded) built tools to create and manage tokenized index funds on Soroban, focused on crypto index tokens.
- **Elsewhere:** crypto basket products exist in centralized apps (for example Crypto.com baskets, Tokenwell). On-chain index/DTF protocols exist on EVM chains.

**Where Cairn focuses:** multi-asset baskets that combine real-world assets with crypto, built by end users themselves, in a mobile-first app with passkey onboarding and sponsored fees, on top of a vault design we have already built and deployed on an EVM chain.

## 9. Traction plan and success metrics

**Sprint targets (testnet beta with Stellar India):**
- ≥ 50 unique passkey wallets completing at least one investment
- ≥ 20 user-created baskets
- ≥ 15 survey responses; top UX issues fixed within the sprint

All usage numbers come from on-chain events and are shown on a public stats page with explorer links.

**Ongoing product metrics:** weekly active wallets, baskets created per user, invest conversion (onboard → first invest), redemption success rate, median time to first investment, NAV tracking error versus target weights.

## 10. Business model (planned)

- Small, transparent protocol fee on basket management / exit fees (on-chain)
- Creator fee share on public baskets
- API plans for wallets and fintechs that embed baskets

No fees are charged during the testnet beta.

## 11. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Smart contract bugs | Invariant / property / adversarial testing; third-party audit before mainnet; deposit caps at launch |
| Oracle failure or manipulation | SEP-40 oracle with staleness and deviation bounds; pause on anomalies |
| Thin liquidity for some assets | Per-asset swap floors and slippage limits; asynchronous leg-by-leg redemption; in-kind redemption |
| Regulatory (securities, KYC) | Only list assets from regulated issuers; respect issuer auth flags; SEP-12 KYC and geo rules before mainnet |
| Real stocks arrive later than planned | Launch with assets live today (USDC, XLM, tokenized funds); stocks plug in via the registry |

## 12. Background: ZenoIndex (EVM reference)

We built ZenoIndex, an index-vault (DTF) stack for Robinhood Chain: Solidity contracts (vault factory, per-basket vaults, share token, access control, fee escrow, Uniswap V4 swap adapter), a multi-tenant API with typed SDK (99 automated tests), and an Expo mobile app. The contracts are deployed on Robinhood Chain mainnet and have **not yet been audited**; the full lifecycle has been exercised in mainnet-fork tests. Cairn ports this design to Soroban and adapts it for Stellar.

## 13. Links

- Landing page: `[Vercel URL]`
- Code: private GitHub repository (access on request)
- Technical spec: `docs/TECH_SPEC.md`
- Instawards SOW: `instaward/` in the reference repository
