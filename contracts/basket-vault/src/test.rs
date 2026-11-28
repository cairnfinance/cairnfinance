extern crate std;

use super::*;
use share_token::{ShareToken, ShareTokenClient};
use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, MockAuth, MockAuthInvoke, Register},
    vec, IntoVal, String,
};
use std::panic::{catch_unwind, AssertUnwindSafe};

const UNIT: i128 = 10_000_000;

pub(crate) fn test_env() -> Env {
    Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    })
}

pub(crate) struct Fixture {
    pub env: Env,
    pub alice: Address,
    pub bob: Address,
    pub assets: std::vec::Vec<Address>,
    pub share_token: Address,
    pub vault: Address,
}

impl Fixture {
    /// A two-asset basket with seven-decimal assets and a 60/40 target.
    pub fn new() -> Self {
        Self::sized(&[6_000, 4_000])
    }

    pub fn sized(weights: &[u32]) -> Self {
        Self::with_contracts(BasketVault, ShareToken, weights)
    }

    pub fn with_contracts(
        vault_code: impl Register,
        share_code: impl Register,
        weights: &[u32],
    ) -> Self {
        let env = test_env();
        let admin = Address::generate(&env);
        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        let assets: std::vec::Vec<Address> = weights
            .iter()
            .map(|_| {
                env.register_stellar_asset_contract_v2(admin.clone())
                    .address()
            })
            .collect();
        let vault = Address::generate(&env);
        let share_token = env.register(
            share_code,
            (
                vault.clone(),
                String::from_str(&env, "Cairn Test Basket"),
                String::from_str(&env, "CAIRN"),
            ),
        );
        env.register_at(
            &vault,
            vault_code,
            (
                Vec::from_slice(&env, &assets),
                Vec::from_slice(&env, weights),
                share_token.clone(),
            ),
        );
        for asset in &assets {
            let token = token::StellarAssetClient::new(&env, asset);
            for owner in [&alice, &bob] {
                token.mock_all_auths().mint(owner, &(1_000 * UNIT));
            }
        }
        Self {
            env,
            alice,
            bob,
            assets,
            share_token,
            vault,
        }
    }

    pub fn vault(&self) -> BasketVaultClient<'_> {
        BasketVaultClient::new(&self.env, &self.vault)
    }

    pub fn shares(&self) -> ShareTokenClient<'_> {
        ShareTokenClient::new(&self.env, &self.share_token)
    }

    pub fn balances(&self, owner: &Address) -> Vec<i128> {
        let mut values = Vec::new(&self.env);
        for asset in &self.assets {
            values.push_back(token::TokenClient::new(&self.env, asset).balance(owner));
        }
        values
    }

    pub fn amounts(&self, values: &[i128]) -> Vec<i128> {
        Vec::from_slice(&self.env, values)
    }

    pub fn units(&self, values: &[i128]) -> Vec<i128> {
        let mut amounts = Vec::new(&self.env);
        for value in values {
            amounts.push_back(value * UNIT);
        }
        amounts
    }

    fn seed(&self) {
        self.vault()
            .mock_all_auths()
            .deposit(&self.alice, &self.units(&[60, 20]), &(60 * UNIT));
    }
}

#[test]
fn first_deposit_sets_reserves_and_mints_one_share_per_first_asset_unit() {
    let f = Fixture::new();
    let vault = f.vault();
    let config = vault.config();
    assert_eq!(config.weights_bps, vec![&f.env, 6_000_u32, 4_000]);
    assert_eq!(config.decimals, vec![&f.env, 7_u32, 7]);
    assert_eq!(config.share_token, f.share_token);

    // No price takes part: any positive in-kind amounts open the basket.
    assert_eq!(vault.preview_deposit(&f.units(&[60, 20])), 60 * UNIT);
    assert_eq!(
        vault
            .mock_all_auths()
            .deposit(&f.alice, &f.units(&[60, 20]), &(60 * UNIT)),
        60 * UNIT
    );
    assert_eq!(vault.reserves(), f.units(&[60, 20]));
    assert_eq!(f.balances(&f.vault), f.units(&[60, 20]));
    assert_eq!(f.shares().balance(&f.alice), 60 * UNIT);
    assert_eq!(f.shares().total_supply(), 60 * UNIT);
}

#[test]
fn later_deposits_follow_reserves_and_mint_pro_rata() {
    let f = Fixture::new();
    f.seed();
    let vault = f.vault();
    assert_eq!(vault.preview_deposit(&f.units(&[30, 10])), 30 * UNIT);
    assert_eq!(
        vault
            .mock_all_auths()
            .deposit(&f.bob, &f.units(&[30, 10]), &(30 * UNIT)),
        30 * UNIT
    );
    assert_eq!(f.shares().balance(&f.bob), 30 * UNIT);
    assert_eq!(f.shares().total_supply(), 90 * UNIT);
    assert_eq!(vault.reserves(), f.units(&[90, 30]));
    assert_eq!(f.balances(&f.bob), f.units(&[970, 990]));
}

#[test]
fn out_of_proportion_deposits_are_rejected_without_mutation() {
    let f = Fixture::new();
    f.seed();
    let vault = f.vault();
    let before = (
        vault.reserves(),
        f.balances(&f.bob),
        f.balances(&f.vault),
        f.shares().total_supply(),
    );
    for amounts in [f.units(&[30, 11]), f.units(&[31, 10]), f.units(&[1, 100])] {
        assert_eq!(
            vault.try_preview_deposit(&amounts),
            Err(Ok(VaultError::OutOfProportion))
        );
        assert_eq!(
            vault.mock_all_auths().try_deposit(&f.bob, &amounts, &0),
            Err(Ok(VaultError::OutOfProportion))
        );
    }
    assert_eq!(
        before,
        (
            vault.reserves(),
            f.balances(&f.bob),
            f.balances(&f.vault),
            f.shares().total_supply(),
        )
    );
}

#[test]
fn rounding_keeps_dust_with_existing_holders() {
    let f = Fixture::new();
    let vault = f.vault();
    vault
        .mock_all_auths()
        .deposit(&f.alice, &f.amounts(&[3, 2]), &0);
    assert_eq!(f.shares().total_supply(), 3);
    // One base unit over the exact ratio on the second leg is within rounding and stays
    // in the reserves, so backing per share can only grow.
    assert_eq!(
        vault.mock_all_auths().deposit(&f.bob, &f.amounts(&[3, 3]), &0),
        3
    );
    assert_eq!(vault.reserves(), f.amounts(&[6, 5]));
    assert_eq!(
        vault.mock_all_auths().try_deposit(&f.bob, &f.amounts(&[3, 5]), &0),
        Err(Ok(VaultError::OutOfProportion))
    );
    // Partial redemptions round down; the last holder receives what remains.
    assert_eq!(
        vault.mock_all_auths().redeem(&f.bob, &3, &f.amounts(&[0, 0])),
        f.amounts(&[3, 2])
    );
    assert_eq!(vault.reserves(), f.amounts(&[3, 3]));
    assert_eq!(
        vault.mock_all_auths().redeem(&f.alice, &3, &f.amounts(&[0, 0])),
        f.amounts(&[3, 3])
    );
    assert_eq!(vault.reserves(), f.amounts(&[0, 0]));
    assert_eq!(f.shares().total_supply(), 0);
    assert_eq!(f.balances(&f.vault), f.amounts(&[0, 0]));
}

#[test]
fn redemption_returns_every_asset_pro_rata() {
    let f = Fixture::new();
    f.seed();
    let vault = f.vault();
    assert_eq!(vault.preview_redeem(&(15 * UNIT)), f.units(&[15, 5]));
    assert_eq!(
        vault
            .mock_all_auths()
            .redeem(&f.alice, &(15 * UNIT), &f.units(&[15, 5])),
        f.units(&[15, 5])
    );
    assert_eq!(f.shares().balance(&f.alice), 45 * UNIT);
    assert_eq!(vault.reserves(), f.units(&[45, 15]));
    assert_eq!(
        vault
            .mock_all_auths()
            .redeem(&f.alice, &(45 * UNIT), &f.units(&[45, 15])),
        f.units(&[45, 15])
    );
    assert_eq!(f.balances(&f.alice), f.units(&[1_000, 1_000]));
    assert_eq!(f.shares().total_supply(), 0);
    assert_eq!(vault.reserves(), f.units(&[0, 0]));

    // An emptied basket opens again from a new first deposit.
    assert_eq!(
        vault
            .mock_all_auths()
            .deposit(&f.bob, &f.units(&[5, 50]), &0),
        5 * UNIT
    );
    assert_eq!(vault.reserves(), f.units(&[5, 50]));
}

#[test]
fn minimums_invalid_amounts_and_insufficient_shares_reject_without_mutation() {
    let f = Fixture::new();
    let vault = f.vault();
    assert_eq!(
        vault.try_preview_deposit(&f.units(&[60, 0])),
        Err(Ok(VaultError::InvalidAmount))
    );
    assert_eq!(
        vault.try_preview_deposit(&f.units(&[60])),
        Err(Ok(VaultError::InvalidAmount))
    );
    assert_eq!(
        vault.try_preview_deposit(&f.amounts(&[1, 1])),
        Ok(Ok(1))
    );
    f.seed();
    assert_eq!(
        vault
            .mock_all_auths()
            .try_deposit(&f.bob, &f.units(&[30, 10]), &(31 * UNIT)),
        Err(Ok(VaultError::BelowMinimum))
    );
    assert_eq!(
        vault
            .mock_all_auths()
            .try_deposit(&f.bob, &f.units(&[30, 10]), &-1),
        Err(Ok(VaultError::InvalidAmount))
    );
    assert_eq!(
        vault
            .mock_all_auths()
            .try_redeem(&f.alice, &(15 * UNIT), &f.units(&[16, 5])),
        Err(Ok(VaultError::BelowMinimum))
    );
    assert_eq!(
        vault
            .mock_all_auths()
            .try_redeem(&f.alice, &(15 * UNIT), &f.units(&[0])),
        Err(Ok(VaultError::InvalidAmount))
    );
    assert_eq!(
        vault
            .mock_all_auths()
            .try_redeem(&f.bob, &(15 * UNIT), &f.units(&[0, 0])),
        Err(Ok(VaultError::InsufficientShares))
    );
    assert_eq!(
        vault
            .mock_all_auths()
            .try_redeem(&f.alice, &(61 * UNIT), &f.units(&[0, 0])),
        Err(Ok(VaultError::InsufficientShares))
    );
    assert_eq!(
        vault
            .mock_all_auths()
            .try_redeem(&f.alice, &0, &f.units(&[0, 0])),
        Err(Ok(VaultError::InvalidAmount))
    );
    assert_eq!(f.shares().total_supply(), 60 * UNIT);
    assert_eq!(vault.reserves(), f.units(&[60, 20]));
}

#[test]
fn deposits_too_small_for_one_share_unit_are_rejected() {
    let f = Fixture::new();
    let vault = f.vault();
    // One share base unit is backed by 1 and 1,000 base units, so less buys nothing.
    vault
        .mock_all_auths()
        .deposit(&f.alice, &f.amounts(&[1, 1_000]), &0);
    assert_eq!(
        vault.try_preview_deposit(&f.amounts(&[1, 999])),
        Err(Ok(VaultError::ZeroShares))
    );
    assert_eq!(vault.preview_deposit(&f.amounts(&[1, 1_000])), 1);
    // A redemption may return nothing of an asset whose share rounds to zero.
    let g = Fixture::new();
    g.seed();
    assert_eq!(g.vault().preview_redeem(&1), g.amounts(&[1, 0]));
}

#[test]
fn backing_reports_empty_funded_and_mismatched_vaults() {
    let f = Fixture::new();
    let vault = f.vault();

    // Empty vault: nothing recorded, nothing held, no shares.
    let empty = vault.backing();
    assert_eq!(empty.total_shares, 0);
    assert_eq!(empty.backing_per_share, f.amounts(&[0, 0]));
    for (index, asset) in empty.assets.iter().enumerate() {
        assert_eq!(asset.token, f.assets[index]);
        assert_eq!((asset.balance, asset.reserve, asset.reconciled), (0, 0, true));
    }

    // Funded vault: balances equal reserves and each share is backed pro rata.
    f.seed();
    let funded = vault.backing();
    assert_eq!(funded.total_shares, 60 * UNIT);
    assert_eq!(funded.backing_per_share, f.amounts(&[UNIT, UNIT / 3]));
    for (asset, expected) in funded.assets.iter().zip([60 * UNIT, 20 * UNIT]) {
        assert_eq!((asset.balance, asset.reserve, asset.reconciled), (expected, expected, true));
    }

    // A direct transfer raises the balance above the reserve; the reserve still reconciles
    // and backing per share does not move.
    token::TokenClient::new(&f.env, &f.assets[1])
        .mock_all_auths()
        .transfer(&f.bob, &f.vault, &UNIT);
    let donated = vault.backing();
    assert_eq!(donated.assets.get_unchecked(1).balance, 21 * UNIT);
    assert_eq!(donated.assets.get_unchecked(1).reserve, 20 * UNIT);
    assert!(donated.assets.get_unchecked(1).reconciled);
    assert_eq!(donated.backing_per_share, funded.backing_per_share);

    // Mismatched vault: the balance falls below the recorded reserve.
    token::TokenClient::new(&f.env, &f.assets[0])
        .mock_all_auths()
        .burn(&f.vault, &UNIT);
    let mismatched = vault.backing();
    let first = mismatched.assets.get_unchecked(0);
    assert_eq!((first.balance, first.reserve, first.reconciled), (59 * UNIT, 60 * UNIT, false));
    assert!(mismatched.assets.get_unchecked(1).reconciled);
}

#[test]
fn every_supported_basket_size_runs_the_full_lifecycle() {
    for weights in [
        &[5_000_u32, 5_000][..],
        &[4_000, 3_000, 3_000],
        &[2_500, 2_500, 2_500, 2_500],
        &[3_000, 2_500, 2_000, 1_500, 1_000],
    ] {
        let f = Fixture::sized(weights);
        let vault = f.vault();
        let n = weights.len();
        let opening: std::vec::Vec<i128> = (1..=n as i128).map(|i| i * 10 * UNIT).collect();
        let follow: std::vec::Vec<i128> = opening.iter().map(|v| v / 2).collect();
        assert_eq!(
            vault
                .mock_all_auths()
                .deposit(&f.alice, &f.amounts(&opening), &0),
            10 * UNIT
        );
        assert_eq!(
            vault.mock_all_auths().deposit(&f.bob, &f.amounts(&follow), &0),
            5 * UNIT
        );
        let backing = vault.backing();
        assert_eq!(backing.assets.len() as usize, n);
        assert!(backing.assets.iter().all(|asset| asset.reconciled));
        let zero = f.amounts(&std::vec![0; n]);
        assert_eq!(
            vault.mock_all_auths().redeem(&f.bob, &(5 * UNIT), &zero),
            f.amounts(&follow)
        );
        assert_eq!(
            vault.mock_all_auths().redeem(&f.alice, &(10 * UNIT), &zero),
            f.amounts(&opening)
        );
        assert_eq!(f.shares().total_supply(), 0);
        assert_eq!(f.balances(&f.vault), zero);
    }
}

#[test]
fn first_share_follows_the_first_asset_precision() {
    let env = test_env();
    let admin = Address::generate(&env);
    let six = env.register(Mock6, ());
    let seven = env.register_stellar_asset_contract_v2(admin).address();
    let vault = Address::generate(&env);
    let share_token = env.register(
        ShareToken,
        (
            vault.clone(),
            String::from_str(&env, "Six"),
            String::from_str(&env, "SIX"),
        ),
    );
    env.register_at(
        &vault,
        BasketVault,
        (vec![&env, six, seven], vec![&env, 5_000_u32, 5_000], share_token),
    );
    let client = BasketVaultClient::new(&env, &vault);
    assert_eq!(client.config().decimals, vec![&env, 6_u32, 7]);
    // 2.5 units of a six-decimal asset open the basket with 2.5 shares.
    assert_eq!(client.preview_deposit(&vec![&env, 2_500_000_i128, 1]), 25_000_000);
}

#[contract]
struct Mock6;

#[contractimpl]
impl Mock6 {
    pub fn decimals(_env: Env) -> u32 {
        6
    }
}

fn constructor_fails(assets: std::vec::Vec<usize>, weights: &[u32], share_as_asset: bool) -> bool {
    let env = test_env();
    let admin = Address::generate(&env);
    let tokens: std::vec::Vec<Address> = (0..6)
        .map(|_| {
            env.register_stellar_asset_contract_v2(admin.clone())
                .address()
        })
        .collect();
    let vault = Address::generate(&env);
    let share_token = env.register(
        ShareToken,
        (
            vault.clone(),
            String::from_str(&env, "Bad"),
            String::from_str(&env, "BAD"),
        ),
    );
    let mut chosen: Vec<Address> = Vec::new(&env);
    for index in assets {
        chosen.push_back(tokens[index].clone());
    }
    if share_as_asset {
        chosen.push_back(share_token.clone());
    }
    let weights = Vec::from_slice(&env, weights);
    catch_unwind(AssertUnwindSafe(|| {
        env.register_at(&vault, BasketVault, (chosen, weights, share_token));
    }))
    .is_err()
}

#[test]
fn constructor_rejects_invalid_baskets() {
    use std::vec;
    assert!(!constructor_fails(vec![0, 1], &[5_000, 5_000], false));
    assert!(!constructor_fails(vec![0, 1, 2, 3, 4], &[2_000; 5], false));
    // One asset, or more than five.
    assert!(constructor_fails(vec![0], &[10_000], false));
    assert!(constructor_fails(vec![0, 1, 2, 3, 4, 5], &[2_000, 2_000, 2_000, 2_000, 1_000, 1_000], false));
    // Duplicate assets, or the share token as a constituent.
    assert!(constructor_fails(vec![0, 0], &[5_000, 5_000], false));
    assert!(constructor_fails(vec![0], &[5_000, 5_000], true));
    // Weights that are zero, mismatched in length or not totalling 100%.
    assert!(constructor_fails(vec![0, 1], &[10_000, 0], false));
    assert!(constructor_fails(vec![0, 1], &[10_000], false));
    assert!(constructor_fails(vec![0, 1], &[5_000, 4_999], false));
}

#[test]
fn authorization_covers_every_deposit_transfer_and_restricts_share_mint_and_burn() {
    let f = Fixture::sized(&[4_000, 3_000, 3_000]);
    let vault = f.vault();
    let amounts = f.units(&[10, 20, 30]);
    assert!(vault.try_deposit(&f.alice, &amounts, &0).is_err());

    let transfers: std::vec::Vec<MockAuthInvoke> = f
        .assets
        .iter()
        .zip(amounts.iter())
        .map(|(asset, amount)| MockAuthInvoke {
            contract: asset,
            fn_name: "transfer",
            args: (&f.alice, &f.vault, amount).into_val(&f.env),
            sub_invokes: &[],
        })
        .collect();
    let deposit = MockAuthInvoke {
        contract: &f.vault,
        fn_name: "deposit",
        args: (&f.alice, &amounts, 0_i128).into_val(&f.env),
        sub_invokes: &transfers,
    };
    assert_eq!(
        vault
            .mock_auths(&[MockAuth {
                address: &f.alice,
                invoke: &deposit
            }])
            .deposit(&f.alice, &amounts, &0),
        10 * UNIT,
    );
    assert!(vault
        .try_redeem(&f.alice, &UNIT, &f.amounts(&[0, 0, 0]))
        .is_err());
    assert!(f.shares().try_mint(&f.alice, &UNIT).is_err());
    assert!(f.shares().try_burn_for_redemption(&f.alice, &UNIT).is_err());
    assert!(token::TokenClient::new(&f.env, &f.share_token)
        .mock_all_auths()
        .try_burn(&f.alice, &UNIT)
        .is_err());
    assert_eq!(f.shares().total_supply(), 10 * UNIT);
}

#[test]
fn failed_later_transfer_rolls_back_earlier_transfers_and_mint() {
    let f = Fixture::new();
    let poor = Address::generate(&f.env);
    token::StellarAssetClient::new(&f.env, &f.assets[0])
        .mock_all_auths()
        .mint(&poor, &(60 * UNIT));
    assert!(f
        .vault()
        .mock_all_auths()
        .try_deposit(&poor, &f.units(&[60, 20]), &0)
        .is_err());
    assert_eq!(f.balances(&poor), f.units(&[60, 0]));
    assert_eq!(f.balances(&f.vault), f.units(&[0, 0]));
    assert_eq!(f.vault().reserves(), f.units(&[0, 0]));
    assert_eq!(f.shares().total_supply(), 0);
}

#[test]
fn transferred_shares_can_be_redeemed_by_the_new_holder() {
    let f = Fixture::new();
    f.seed();
    f.shares()
        .mock_all_auths()
        .transfer(&f.alice, &f.bob, &(6 * UNIT));
    assert_eq!(
        f.vault()
            .mock_all_auths()
            .redeem(&f.bob, &(6 * UNIT), &f.units(&[6, 2])),
        f.units(&[6, 2])
    );
    assert_eq!(f.shares().balance(&f.bob), 0);
    assert_eq!(f.shares().total_supply(), 54 * UNIT);
    assert_eq!(f.balances(&f.bob), f.units(&[1_006, 1_002]));
}

fn wasm(filename: &str) -> std::vec::Vec<u8> {
    let artifacts =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/wasm32v1-none/release");
    std::fs::read(artifacts.join(filename))
        .expect("build the Wasm artifacts with stellar contract build --locked")
}

#[test]
#[ignore = "build the contract Wasm with stellar contract build --locked first"]
fn wasm_lifecycle_matches_native_lifecycle() {
    let vault_code = wasm("basket_vault.wasm");
    let share_code = wasm("share_token.wasm");
    let f = Fixture::with_contracts(
        vault_code.as_slice(),
        share_code.as_slice(),
        &[4_000, 3_000, 3_000],
    );
    let vault = f.vault();
    assert_eq!(
        vault
            .mock_all_auths()
            .deposit(&f.alice, &f.units(&[10, 20, 30]), &0),
        10 * UNIT
    );
    assert_eq!(
        vault
            .mock_all_auths()
            .try_deposit(&f.bob, &f.units(&[5, 10, 16]), &0),
        Err(Ok(VaultError::OutOfProportion))
    );
    assert_eq!(
        vault
            .mock_all_auths()
            .deposit(&f.bob, &f.units(&[5, 10, 15]), &0),
        5 * UNIT
    );
    assert!(vault.backing().assets.iter().all(|asset| asset.reconciled));
    assert_eq!(
        vault
            .mock_all_auths()
            .redeem(&f.alice, &(10 * UNIT), &f.amounts(&[0, 0, 0])),
        f.units(&[10, 20, 30])
    );
    assert_eq!(vault.reserves(), f.units(&[5, 10, 15]));
}
