# Property tests for in-kind deposits and backing

`contracts/basket-vault/src/property_test.rs` runs seeded random operation sequences against the vault. Each sequence opens a basket of two to five assets with random weights, then runs 32 random operations:

- opening and proportional deposits, including deposits nudged by rounding;
- out-of-proportion deposits and invalid amounts, which must be rejected;
- partial, final and excessive redemptions;
- deposits and redemptions whose minimums are above the quote.

A small reference model predicts every outcome, and the contract must match it exactly: shares minted, assets returned, or the specific error.

## Invariants checked after every operation

After every **successful** operation:

1. The outstanding share supply equals the shares held.
2. For every asset, the vault's balance covers its recorded reserve, and `backing()` reports it as reconciled.
3. For every asset, the sum of what every holder could redeem never exceeds the reserve: reserves cover all outstanding shares.
4. While shares are outstanding, every asset's reserve is positive; when none are, every reserve is zero.
5. Backing per share never decreases while shares are outstanding, so rounding always favours remaining holders.
6. The holder's balances moved by exactly the deposited or redeemed amounts.

After every **rejected** operation: every holder's balances and shares, the vault's balances, the recorded reserves and the share supply are unchanged.

## Reproduce

From the repository root:

```sh
CAIRN_PROPERTY_SEED=0xCA1257A0 CAIRN_PROPERTY_SEQUENCES=128 \
  cargo test -p basket-vault --locked --release property -- --nocapture
```

Any other seed can be given in decimal or `0x` hexadecimal. The test refuses to run fewer than 100 sequences.

## Results

Run on 28 November 2026 with the default seed:

```text
property seed=0xca1257a0 sequences=128 operations=4096 basket sizes 2..5 = [32, 32, 32, 32]
deposits: opening=227 proportional=1122 rejected out of proportion=495 rejected other=383
redemptions: partial=784 final=106 rejected=979
test property_test::property_reserves_always_cover_shares_and_rejections_change_nothing ... ok
```

All 128 sequences (4,096 operations across basket sizes 2, 3, 4 and 5) matched the model, and every invariant held.

The full contract suite also includes unit tests for funded, empty and mismatched `backing()` results, proportional and rejected deposits, rounding, redemption, authorization and basket validation, plus Wasm integration tests: `cargo test --workspace --locked` and, after `stellar contract build --locked`, `cargo test --workspace --locked -- --ignored`.
