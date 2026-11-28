//! Seeded randomized and boundary tests for in-kind deposits, redemptions and backing.
//!
//! Each sequence opens a basket of two to five assets and runs random operations against
//! it: proportional deposits, deposits nudged by rounding, out-of-proportion and invalid
//! deposits, partial, final and excessive redemptions, and quotes with minimums that are
//! too high. A small reference model predicts every outcome. After every successful
//! operation the reserves must cover all outstanding shares; after every rejected
//! operation balances, reserves and supply must be unchanged.
//!
//! Reproduce a run with:
//!
//! ```sh
//! CAIRN_PROPERTY_SEED=0xCA1257A0 CAIRN_PROPERTY_SEQUENCES=128 \
//!   cargo test -p basket-vault --locked property -- --nocapture
//! ```

extern crate std;

use super::*;
use crate::test::Fixture;
use std::{env as process_env, println, vec::Vec as StdVec};

const DEFAULT_SEED: u64 = 0xCA12_57A0;
const DEFAULT_SEQUENCES: u64 = 128;
const OPERATIONS_PER_SEQUENCE: usize = 32;
const FUNDING: i128 = 1_000_000_000_000_000_000;

/// SplitMix64: small, fast and fully determined by its seed.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// A value in `low..=high`.
    fn range(&mut self, low: i128, high: i128) -> i128 {
        assert!(low <= high);
        let span = (high - low) as u128 + 1;
        low + (self.next() as u128 % span) as i128
    }

    fn chance(&mut self, percent: u64) -> bool {
        self.next() % 100 < percent
    }
}

fn env_number(name: &str, default: u64) -> u64 {
    match process_env::var(name) {
        Ok(value) => {
            let value = value.trim();
            let parsed = match value.strip_prefix("0x").or_else(|| value.strip_prefix("0X")) {
                Some(hex) => u64::from_str_radix(hex, 16),
                None => value.parse(),
            };
            parsed.unwrap_or_else(|_| panic!("{name} must be a decimal or 0x-prefixed number"))
        }
        Err(_) => default,
    }
}

fn ceil_div(value: i128, divisor: i128) -> i128 {
    (value + divisor - 1) / divisor
}

/// The reference model of the vault's share issuance.
fn model_deposit(
    reserves: &[i128],
    supply: i128,
    amounts: &[i128],
    min_shares: i128,
) -> Result<i128, VaultError> {
    if amounts.iter().any(|amount| *amount <= 0) {
        return Err(VaultError::InvalidAmount);
    }
    let shares = if supply == 0 {
        // Every test asset has seven decimals, the same as a share.
        amounts[0]
    } else {
        let shares = amounts
            .iter()
            .zip(reserves)
            .map(|(amount, reserve)| amount * supply / reserve)
            .min()
            .unwrap();
        for (amount, reserve) in amounts.iter().zip(reserves) {
            if *amount > ceil_div((shares + 1) * reserve, supply) {
                return Err(VaultError::OutOfProportion);
            }
        }
        shares
    };
    if shares == 0 {
        return Err(VaultError::ZeroShares);
    }
    if shares < min_shares {
        return Err(VaultError::BelowMinimum);
    }
    Ok(shares)
}

fn model_redeem(
    reserves: &[i128],
    supply: i128,
    held: i128,
    shares: i128,
    minimums: &[i128],
) -> Result<StdVec<i128>, VaultError> {
    if shares <= 0 {
        return Err(VaultError::InvalidAmount);
    }
    if shares > supply {
        return Err(VaultError::InsufficientShares);
    }
    let amounts: StdVec<i128> = reserves.iter().map(|reserve| reserve * shares / supply).collect();
    if amounts.iter().all(|amount| *amount == 0) {
        return Err(VaultError::ZeroAssets);
    }
    if amounts.iter().zip(minimums).any(|(amount, minimum)| amount < minimum) {
        return Err(VaultError::BelowMinimum);
    }
    if shares > held {
        return Err(VaultError::InsufficientShares);
    }
    Ok(amounts)
}

#[derive(Clone, Debug, PartialEq)]
struct Snapshot {
    reserves: StdVec<i128>,
    supply: i128,
    holders: StdVec<(i128, StdVec<i128>)>,
    vault: StdVec<i128>,
}

fn to_std(values: &soroban_sdk::Vec<i128>) -> StdVec<i128> {
    values.iter().collect()
}

struct Run<'a> {
    f: &'a Fixture,
    holders: [Address; 2],
}

impl Run<'_> {
    fn snapshot(&self) -> Snapshot {
        Snapshot {
            reserves: to_std(&self.f.vault().reserves()),
            supply: self.f.shares().total_supply(),
            holders: self
                .holders
                .iter()
                .map(|holder| (self.f.shares().balance(holder), to_std(&self.f.balances(holder))))
                .collect(),
            vault: to_std(&self.f.balances(&self.f.vault)),
        }
    }

    /// Reserves cover every outstanding share: the vault holds at least its recorded
    /// reserves, the supply equals the shares held, and redeeming every holder's shares
    /// would never ask for more than the reserves.
    fn assert_covered(&self, context: &str) {
        let state = self.snapshot();
        let held: i128 = state.holders.iter().map(|(shares, _)| shares).sum();
        assert_eq!(held, state.supply, "{context}: supply differs from shares held");
        for (index, reserve) in state.reserves.iter().enumerate() {
            assert!(
                state.vault[index] >= *reserve,
                "{context}: asset {index} balance below its reserve"
            );
            if state.supply == 0 {
                assert_eq!(*reserve, 0, "{context}: reserves left without shares");
            } else {
                assert!(*reserve > 0, "{context}: shares left without asset {index}");
                let claims: i128 = state
                    .holders
                    .iter()
                    .map(|(shares, _)| reserve * shares / state.supply)
                    .sum();
                assert!(claims <= *reserve, "{context}: claims exceed asset {index} reserve");
            }
        }
        let backing = self.f.vault().backing();
        assert_eq!(backing.total_shares, state.supply);
        assert!(backing.assets.iter().all(|asset| asset.reconciled), "{context}: not reconciled");
    }
}

#[derive(Default)]
struct Tally {
    sequences: u64,
    operations: u64,
    proportional_deposits: u64,
    opening_deposits: u64,
    rejected_out_of_proportion: u64,
    rejected_other_deposits: u64,
    partial_redemptions: u64,
    final_redemptions: u64,
    rejected_redemptions: u64,
    sizes: [u64; 6],
}

#[test]
fn property_reserves_always_cover_shares_and_rejections_change_nothing() {
    let seed = env_number("CAIRN_PROPERTY_SEED", DEFAULT_SEED);
    let sequences = env_number("CAIRN_PROPERTY_SEQUENCES", DEFAULT_SEQUENCES);
    assert!(sequences >= 100, "run at least 100 seeded sequences");
    let mut rng = Rng(seed);
    let mut tally = Tally::default();

    for sequence in 0..sequences {
        let size = (MIN_ASSETS as u64 + sequence % (MAX_ASSETS - MIN_ASSETS + 1) as u64) as usize;
        let mut weights = std::vec![1_u32; size];
        let mut left = WEIGHT_SCALE - size as u32;
        for weight in weights.iter_mut().take(size - 1) {
            let add = (rng.next() % (left as u64 + 1)) as u32;
            *weight += add;
            left -= add;
        }
        weights[size - 1] += left;

        let f = Fixture::sized(&weights);
        for asset in &f.assets {
            let token = token::StellarAssetClient::new(&f.env, asset);
            for holder in [&f.alice, &f.bob] {
                token.mock_all_auths().mint(holder, &FUNDING);
            }
        }
        let run = Run {
            f: &f,
            holders: [f.alice.clone(), f.bob.clone()],
        };
        let vault = f.vault();
        tally.sequences += 1;
        tally.sizes[size] += 1;
        run.assert_covered("opening");
        let mut previous_backing: Option<(StdVec<i128>, i128)> = None;

        for step in 0..OPERATIONS_PER_SEQUENCE {
            let context = std::format!("seed {seed:#x} sequence {sequence} step {step}");
            let before = run.snapshot();
            let who = (rng.next() % 2) as usize;
            let holder = &run.holders[who];
            tally.operations += 1;

            if rng.chance(55) {
                // Deposits: proportional, nudged within rounding, out of proportion or invalid.
                let kind = rng.next() % 10;
                let mut amounts: StdVec<i128> = if before.supply == 0 {
                    (0..size).map(|_| rng.range(1, 10_000_000_000)).collect()
                } else {
                    let target = rng.range(1, before.supply.min(1_000_000_000_000));
                    before
                        .reserves
                        .iter()
                        .map(|reserve| ceil_div(target * reserve, before.supply))
                        .collect()
                };
                match kind {
                    0..=4 => {}
                    5 | 6 => {
                        let leg = (rng.next() as usize) % size;
                        amounts[leg] += rng.range(0, 2);
                    }
                    7 | 8 => {
                        let leg = (rng.next() as usize) % size;
                        amounts[leg] = amounts[leg] * rng.range(2, 5) + rng.range(1, 1_000);
                    }
                    _ => {
                        let leg = (rng.next() as usize) % size;
                        amounts[leg] = rng.range(-2, 0);
                    }
                }
                let quote = model_deposit(&before.reserves, before.supply, &amounts, 0);
                let min_shares = match quote {
                    Ok(shares) if rng.chance(10) => shares + 1,
                    Ok(shares) if rng.chance(50) => shares,
                    _ => 0,
                };
                let expected = model_deposit(&before.reserves, before.supply, &amounts, min_shares);
                let list = f.amounts(&amounts);
                let actual = match vault.mock_all_auths().try_deposit(holder, &list, &min_shares) {
                    Ok(Ok(shares)) => Ok(shares),
                    Err(Ok(error)) => Err(error),
                    other => panic!("{context}: unexpected deposit result {other:?}"),
                };
                assert_eq!(actual, expected, "{context}: deposit {amounts:?}");
                match actual {
                    Ok(shares) => {
                        let after = run.snapshot();
                        assert_eq!(after.supply, before.supply + shares, "{context}");
                        assert_eq!(after.holders[who].0, before.holders[who].0 + shares, "{context}");
                        for index in 0..size {
                            assert_eq!(after.reserves[index], before.reserves[index] + amounts[index]);
                            assert_eq!(
                                after.holders[who].1[index],
                                before.holders[who].1[index] - amounts[index],
                                "{context}: deposit moved a different amount"
                            );
                        }
                        if before.supply == 0 {
                            tally.opening_deposits += 1;
                        } else {
                            tally.proportional_deposits += 1;
                        }
                    }
                    Err(error) => {
                        assert_eq!(run.snapshot(), before, "{context}: rejected deposit changed state");
                        if error == VaultError::OutOfProportion {
                            tally.rejected_out_of_proportion += 1;
                        } else {
                            tally.rejected_other_deposits += 1;
                        }
                    }
                }
            } else {
                // Redemptions: partial, final, excessive or below a minimum.
                let held = before.holders[who].0;
                let shares = match rng.next() % 10 {
                    0..=4 if held > 1 => rng.range(1, held - 1),
                    5..=7 => held,
                    8 => held + rng.range(1, 1_000),
                    _ => rng.range(-1, 0),
                };
                let mut minimums = std::vec![0_i128; size];
                if let Ok(amounts) =
                    model_redeem(&before.reserves, before.supply, held, shares, &minimums)
                {
                    if rng.chance(10) {
                        let leg = (rng.next() as usize) % size;
                        minimums[leg] = amounts[leg] + 1;
                    } else if rng.chance(50) {
                        minimums = amounts;
                    }
                }
                let expected = model_redeem(&before.reserves, before.supply, held, shares, &minimums);
                let actual = match vault
                    .mock_all_auths()
                    .try_redeem(holder, &shares, &f.amounts(&minimums))
                {
                    Ok(Ok(amounts)) => Ok(to_std(&amounts)),
                    Err(Ok(error)) => Err(error),
                    other => panic!("{context}: unexpected redemption result {other:?}"),
                };
                assert_eq!(actual, expected, "{context}: redeem {shares}");
                match actual {
                    Ok(amounts) => {
                        let after = run.snapshot();
                        assert_eq!(after.supply, before.supply - shares, "{context}");
                        for index in 0..size {
                            assert_eq!(after.reserves[index], before.reserves[index] - amounts[index]);
                            assert_eq!(
                                after.holders[who].1[index],
                                before.holders[who].1[index] + amounts[index],
                                "{context}: redemption paid a different amount"
                            );
                        }
                        if after.supply == 0 {
                            assert!(after.reserves.iter().all(|reserve| *reserve == 0));
                            tally.final_redemptions += 1;
                        } else {
                            tally.partial_redemptions += 1;
                        }
                    }
                    Err(_) => {
                        assert_eq!(run.snapshot(), before, "{context}: rejected redemption changed state");
                        tally.rejected_redemptions += 1;
                    }
                }
            }

            run.assert_covered(&context);
            // Rounding favours remaining holders: backing per share never decreases while
            // shares are outstanding.
            let now = run.snapshot();
            if now.supply == 0 {
                previous_backing = None;
            } else {
                if let Some((reserves, supply)) = &previous_backing {
                    for index in 0..size {
                        assert!(
                            now.reserves[index] * supply >= reserves[index] * now.supply,
                            "{context}: backing per share of asset {index} decreased"
                        );
                    }
                }
                previous_backing = Some((now.reserves.clone(), now.supply));
            }
        }
    }

    println!(
        "property seed={seed:#x} sequences={} operations={} basket sizes 2..5 = {:?}",
        tally.sequences,
        tally.operations,
        &tally.sizes[2..]
    );
    println!(
        "deposits: opening={} proportional={} rejected out of proportion={} rejected other={}",
        tally.opening_deposits,
        tally.proportional_deposits,
        tally.rejected_out_of_proportion,
        tally.rejected_other_deposits
    );
    println!(
        "redemptions: partial={} final={} rejected={}",
        tally.partial_redemptions, tally.final_redemptions, tally.rejected_redemptions
    );
    for (name, count) in [
        ("opening deposits", tally.opening_deposits),
        ("proportional deposits", tally.proportional_deposits),
        ("out-of-proportion rejections", tally.rejected_out_of_proportion),
        ("other deposit rejections", tally.rejected_other_deposits),
        ("partial redemptions", tally.partial_redemptions),
        ("final redemptions", tally.final_redemptions),
        ("rejected redemptions", tally.rejected_redemptions),
    ] {
        assert!(count > 0, "the run exercised no {name}");
    }
}
