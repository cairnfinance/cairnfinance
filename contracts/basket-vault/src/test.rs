extern crate std;

use super::*;
use share_token::{ShareToken, ShareTokenClient};
use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, MockAuth, MockAuthInvoke, Register},
    IntoVal, String,
};

const UNIT: i128 = 10_000_000;

fn units(a: i128, b: i128) -> Amounts {
    Amounts {
        a: a * UNIT,
        b: b * UNIT,
    }
}

struct Fixture {
    env: Env,
    alice: Address,
    bob: Address,
    asset_a: Address,
    asset_b: Address,
    share_token: Address,
    vault: Address,
}

impl Fixture {
    fn new() -> Self {
        Self::with_contracts(BasketVault, ShareToken)
    }

    fn with_contracts(vault_code: impl Register, share_code: impl Register) -> Self {
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        let admin = Address::generate(&env);
        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        let asset_a = env
            .register_stellar_asset_contract_v2(admin.clone())
            .address();
        let asset_b = env.register_stellar_asset_contract_v2(admin).address();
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
                asset_a.clone(),
                asset_b.clone(),
                6_000_u32,
                units(1, 2),
                share_token.clone(),
            ),
        );
        for asset in [&asset_a, &asset_b] {
            let token = token::StellarAssetClient::new(&env, asset);
            for owner in [&alice, &bob] {
                token.mock_all_auths().mint(owner, &(200 * UNIT));
            }
        }
        Self {
            env,
            alice,
            bob,
            asset_a,
            asset_b,
            share_token,
            vault,
        }
    }

    fn vault(&self) -> BasketVaultClient<'_> {
        BasketVaultClient::new(&self.env, &self.vault)
    }

    fn shares(&self) -> ShareTokenClient<'_> {
        ShareTokenClient::new(&self.env, &self.share_token)
    }

    fn balances(&self, owner: &Address) -> Amounts {
        Amounts {
            a: token::TokenClient::new(&self.env, &self.asset_a).balance(owner),
            b: token::TokenClient::new(&self.env, &self.asset_b).balance(owner),
        }
    }

    fn seed(&self) {
        self.vault()
            .mock_all_auths()
            .deposit(&self.alice, &units(60, 20), &(100 * UNIT));
    }
}

#[test]
fn deposits_mint_proportional_shares_and_track_nav() {
    let f = Fixture::new();
    let vault = f.vault();
    let config = vault.config();
    assert_eq!(
        (config.asset_a.weight_bps, config.asset_b.weight_bps),
        (6_000, 4_000)
    );
    assert_eq!(vault.preview_deposit(&units(60, 20)), 100 * UNIT);
    assert_eq!(
        vault
            .mock_all_auths()
            .deposit(&f.alice, &units(60, 20), &(100 * UNIT)),
        100 * UNIT
    );
    assert_eq!(vault.preview_deposit(&units(30, 10)), 50 * UNIT);
    assert_eq!(
        vault
            .mock_all_auths()
            .deposit(&f.bob, &units(30, 10), &(50 * UNIT)),
        50 * UNIT
    );

    assert_eq!(f.shares().balance(&f.alice), 100 * UNIT);
    assert_eq!(f.shares().balance(&f.bob), 50 * UNIT);
    assert_eq!(f.shares().total_supply(), 150 * UNIT);
    assert_eq!(f.balances(&f.alice), units(140, 180));
    assert_eq!(f.balances(&f.bob), units(170, 190));
    assert_eq!(f.balances(&f.vault), units(90, 30));
    assert_eq!(vault.reserves(), units(90, 30));
    assert_eq!(
        vault.nav(),
        Nav {
            total_value: 150 * UNIT,
            share_price: UNIT,
            total_shares: 150 * UNIT
        }
    );
}

#[test]
fn redemption_burns_shares_and_returns_both_assets() {
    assert_redemption_lifecycle(Fixture::new());
}

#[test]
#[ignore = "build the contract Wasm with stellar contract build --locked first"]
fn wasm_lifecycle() {
    let artifacts =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/wasm32v1-none/release");
    let vault = std::fs::read(artifacts.join("basket_vault.wasm")).expect("build the vault Wasm");
    let shares =
        std::fs::read(artifacts.join("share_token.wasm")).expect("build the share-token Wasm");
    assert_redemption_lifecycle(Fixture::with_contracts(vault.as_slice(), shares.as_slice()));
}

fn assert_redemption_lifecycle(f: Fixture) {
    f.seed();
    let vault = f.vault();
    vault.mock_all_auths().deposit(&f.bob, &units(30, 10), &0);

    let quote = vault.preview_redeem(&(25 * UNIT));
    assert_eq!(quote, units(15, 5));
    assert_eq!(
        vault
            .mock_all_auths()
            .redeem(&f.alice, &(25 * UNIT), &quote),
        quote
    );
    assert_eq!(f.shares().balance(&f.alice), 75 * UNIT);
    assert_eq!(f.shares().total_supply(), 125 * UNIT);
    assert_eq!(f.balances(&f.alice), units(155, 185));
    assert_eq!(vault.reserves(), units(75, 25));

    assert_eq!(
        vault
            .mock_all_auths()
            .redeem(&f.bob, &(50 * UNIT), &units(30, 10)),
        units(30, 10)
    );
    assert_eq!(
        vault
            .mock_all_auths()
            .redeem(&f.alice, &(75 * UNIT), &units(45, 15)),
        units(45, 15)
    );
    assert_eq!(f.balances(&f.alice), units(200, 200));
    assert_eq!(f.balances(&f.bob), units(200, 200));
    assert_eq!(f.balances(&f.vault), units(0, 0));
    assert_eq!(vault.reserves(), units(0, 0));
    assert_eq!(
        vault.nav(),
        Nav {
            total_value: 0,
            share_price: 0,
            total_shares: 0
        }
    );
}

#[test]
fn off_ratio_deposits_leave_tokens_reserves_and_supply_unchanged() {
    let f = Fixture::new();
    let vault = f.vault();
    assert_eq!(
        vault
            .mock_all_auths()
            .try_deposit(&f.alice, &units(60, 21), &0),
        Err(Ok(VaultError::OffRatio)),
    );
    assert_eq!(vault.reserves(), units(0, 0));
    assert_eq!(f.balances(&f.alice), units(200, 200));
    assert_eq!(f.shares().total_supply(), 0);

    f.seed();
    assert_eq!(
        vault
            .mock_all_auths()
            .try_deposit(&f.bob, &units(30, 11), &0),
        Err(Ok(VaultError::OffRatio)),
    );
    assert_eq!(f.balances(&f.bob), units(200, 200));
    assert_eq!(f.balances(&f.vault), units(60, 20));
    assert_eq!(vault.reserves(), units(60, 20));
    assert_eq!(f.shares().total_supply(), 100 * UNIT);
}

#[test]
fn minimums_invalid_amounts_and_insufficient_shares_reject_without_mutation() {
    let f = Fixture::new();
    let vault = f.vault();
    assert_eq!(
        vault.try_preview_deposit(&units(60, 0)),
        Err(Ok(VaultError::InvalidAmount))
    );
    assert_eq!(
        vault
            .mock_all_auths()
            .try_deposit(&f.alice, &units(60, 20), &(101 * UNIT)),
        Err(Ok(VaultError::BelowMinimum)),
    );
    assert_eq!(f.balances(&f.alice), units(200, 200));
    assert_eq!(f.shares().total_supply(), 0);

    f.seed();
    assert_eq!(
        vault
            .mock_all_auths()
            .try_redeem(&f.alice, &(25 * UNIT), &units(16, 5)),
        Err(Ok(VaultError::BelowMinimum)),
    );
    assert_eq!(
        vault
            .mock_all_auths()
            .try_redeem(&f.bob, &(25 * UNIT), &units(0, 0)),
        Err(Ok(VaultError::InsufficientShares)),
    );
    assert_eq!(vault.reserves(), units(60, 20));
    assert_eq!(f.balances(&f.vault), units(60, 20));
    assert_eq!(f.shares().balance(&f.alice), 100 * UNIT);
    assert_eq!(f.shares().total_supply(), 100 * UNIT);
}

#[test]
fn failed_second_transfer_rolls_back_first_transfer_and_mint() {
    let f = Fixture::new();
    token::TokenClient::new(&f.env, &f.asset_b)
        .mock_all_auths()
        .transfer(&f.alice, &f.bob, &(200 * UNIT));

    assert!(f
        .vault()
        .mock_all_auths()
        .try_deposit(&f.alice, &units(60, 20), &0)
        .is_err());
    assert_eq!(f.balances(&f.alice), units(200, 0));
    assert_eq!(f.balances(&f.vault), units(0, 0));
    assert_eq!(f.vault().reserves(), units(0, 0));
    assert_eq!(f.shares().total_supply(), 0);
}

#[test]
fn direct_transfers_do_not_affect_backing_or_share_price() {
    let f = Fixture::new();
    token::TokenClient::new(&f.env, &f.asset_b)
        .mock_all_auths()
        .transfer(&f.bob, &f.vault, &(100 * UNIT));
    f.seed();
    token::TokenClient::new(&f.env, &f.asset_a)
        .mock_all_auths()
        .transfer(&f.bob, &f.vault, &(20 * UNIT));

    let vault = f.vault();
    assert_eq!(vault.preview_deposit(&units(30, 10)), 50 * UNIT);
    assert_eq!(vault.nav().total_value, 100 * UNIT);
    assert_eq!(
        vault
            .mock_all_auths()
            .redeem(&f.alice, &(100 * UNIT), &units(60, 20)),
        units(60, 20)
    );
    assert_eq!(vault.reserves(), units(0, 0));
    assert_eq!(f.balances(&f.vault), units(20, 100));
    assert_eq!(f.shares().total_supply(), 0);
    assert_eq!(vault.preview_deposit(&units(60, 20)), 100 * UNIT);
}

#[test]
fn partial_redemption_rounds_down_and_final_owner_receives_dust() {
    let f = Fixture::new();
    let vault = f.vault();
    assert_eq!(
        vault
            .mock_all_auths()
            .deposit(&f.alice, &Amounts { a: 3, b: 1 }, &5),
        5
    );
    assert_eq!(
        vault.try_preview_redeem(&1),
        Err(Ok(VaultError::ZeroAssets))
    );
    assert_eq!(
        vault.mock_all_auths().redeem(&f.alice, &2, &units(0, 0)),
        Amounts { a: 1, b: 0 },
    );
    assert_eq!(vault.reserves(), Amounts { a: 2, b: 1 });
    // An exact repeat of the new reserve ratio is impossible at this size.
    assert_eq!(
        vault
            .mock_all_auths()
            .deposit(&f.alice, &Amounts { a: 3, b: 1 }, &3),
        3
    );
    assert_eq!(
        vault.mock_all_auths().redeem(&f.alice, &6, &units(0, 0)),
        Amounts { a: 5, b: 2 },
    );
    assert_eq!(f.balances(&f.alice), units(200, 200));
    assert_eq!(f.balances(&f.vault), units(0, 0));
    assert_eq!(f.shares().total_supply(), 0);
}

#[test]
fn authorization_covers_both_deposit_transfers_and_restricts_share_mint_and_burn() {
    let f = Fixture::new();
    let vault = f.vault();
    let amounts = units(60, 20);
    assert!(vault.try_deposit(&f.alice, &amounts, &0).is_err());

    let transfers = [
        MockAuthInvoke {
            contract: &f.asset_a,
            fn_name: "transfer",
            args: (&f.alice, &f.vault, amounts.a).into_val(&f.env),
            sub_invokes: &[],
        },
        MockAuthInvoke {
            contract: &f.asset_b,
            fn_name: "transfer",
            args: (&f.alice, &f.vault, amounts.b).into_val(&f.env),
            sub_invokes: &[],
        },
    ];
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
        100 * UNIT,
    );
    assert!(vault.try_redeem(&f.alice, &UNIT, &units(0, 0)).is_err());
    assert!(f.shares().try_mint(&f.alice, &UNIT).is_err());
    assert!(f.shares().try_burn_for_redemption(&f.alice, &UNIT).is_err());
    assert!(token::TokenClient::new(&f.env, &f.share_token)
        .mock_all_auths()
        .try_burn(&f.alice, &UNIT)
        .is_err());
    assert_eq!(f.shares().total_supply(), 100 * UNIT);
}

#[test]
fn transferred_shares_can_be_redeemed_by_the_new_holder() {
    let f = Fixture::new();
    f.seed();
    f.shares()
        .mock_all_auths()
        .transfer(&f.alice, &f.bob, &(10 * UNIT));
    assert_eq!(f.shares().balance(&f.alice), 90 * UNIT);
    assert_eq!(f.shares().balance(&f.bob), 10 * UNIT);
    assert_eq!(f.shares().total_supply(), 100 * UNIT);

    assert_eq!(
        f.vault()
            .mock_all_auths()
            .redeem(&f.bob, &(10 * UNIT), &units(6, 2)),
        units(6, 2)
    );
    assert_eq!(f.shares().balance(&f.bob), 0);
    assert_eq!(f.shares().total_supply(), 90 * UNIT);
    assert_eq!(f.balances(&f.bob), units(206, 202));
}
