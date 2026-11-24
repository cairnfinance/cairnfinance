extern crate std;

use super::*;
use basket_vault::{Amounts, BasketVaultClient};
use share_token::ShareTokenClient;
use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, MockAuth, MockAuthInvoke, Register},
    IntoVal,
};
use std::{fs, path::Path};

const UNIT: i128 = 10_000_000;

fn env() -> Env {
    Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    })
}

struct Fixture {
    env: Env,
    factory: Address,
    admin: Address,
    alice: Address,
    bob: Address,
    asset_a: Address,
    asset_b: Address,
}

impl Fixture {
    fn validation_only() -> Self {
        let env = env();
        let unused_hash = BytesN::from_array(&env, &[0; 32]);
        Self::new(env, BasketFactory, unused_hash.clone(), unused_hash)
    }

    fn new(
        env: Env,
        factory_code: impl Register,
        vault_hash: BytesN<32>,
        share_hash: BytesN<32>,
    ) -> Self {
        let admin = Address::generate(&env);
        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        let asset_a = env
            .register_stellar_asset_contract_v2(admin.clone())
            .address();
        let asset_b = env
            .register_stellar_asset_contract_v2(admin.clone())
            .address();
        let factory = env.register(factory_code, (admin.clone(), vault_hash, share_hash));
        Self {
            env,
            factory,
            admin,
            alice,
            bob,
            asset_a,
            asset_b,
        }
    }

    fn factory(&self) -> BasketFactoryClient<'_> {
        BasketFactoryClient::new(&self.env, &self.factory)
    }

    fn allow_assets(&self) {
        self.set_price(&self.asset_a, Some(UNIT));
        self.set_price(&self.asset_b, Some(2 * UNIT));
    }

    fn set_price(&self, asset: &Address, price: Option<i128>) {
        self.factory()
            .mock_auths(&[MockAuth {
                address: &self.admin,
                invoke: &MockAuthInvoke {
                    contract: &self.factory,
                    fn_name: "set_asset_price",
                    args: (asset, price).into_val(&self.env),
                    sub_invokes: &[],
                },
            }])
            .set_asset_price(asset, &price);
    }

    fn params(&self) -> BasketParams {
        BasketParams {
            asset_a: self.asset_a.clone(),
            asset_b: self.asset_b.clone(),
            weight_a_bps: 6_000,
            weight_b_bps: 4_000,
            name: String::from_str(&self.env, "Cairn 60/40"),
            symbol: String::from_str(&self.env, "C6040"),
        }
    }

    fn create(&self, creator: &Address, params: &BasketParams) -> Basket {
        self.factory()
            .mock_auths(&[MockAuth {
                address: creator,
                invoke: &MockAuthInvoke {
                    contract: &self.factory,
                    fn_name: "create_basket",
                    args: (creator, params).into_val(&self.env),
                    sub_invokes: &[],
                },
            }])
            .create_basket(creator, params)
    }
}

#[test]
fn only_admin_can_add_price_update_and_remove_assets() {
    let f = Fixture::validation_only();
    let factory = f.factory();
    assert_eq!(factory.asset_price(&f.asset_a), None);
    assert!(factory
        .try_set_asset_price(&f.asset_a, &Some(UNIT))
        .is_err());
    assert_eq!(factory.asset_price(&f.asset_a), None);
    assert_eq!(
        factory
            .mock_all_auths()
            .try_set_asset_price(&f.asset_a, &Some(0)),
        Err(Ok(FactoryError::InvalidPrice)),
    );

    f.set_price(&f.asset_a, Some(UNIT));
    assert_eq!(factory.asset_price(&f.asset_a), Some(UNIT));
    f.set_price(&f.asset_a, Some(2 * UNIT));
    assert_eq!(factory.asset_price(&f.asset_a), Some(2 * UNIT));
    assert!(factory.try_set_asset_price(&f.asset_a, &None).is_err());
    assert_eq!(factory.asset_price(&f.asset_a), Some(2 * UNIT));
    f.set_price(&f.asset_a, None);
    assert_eq!(factory.asset_price(&f.asset_a), None);
}

#[test]
fn basket_creation_rejects_invalid_parameters_and_unapproved_assets() {
    let f = Fixture::validation_only();
    let factory = f.factory();
    assert_eq!(
        factory
            .mock_all_auths()
            .try_create_basket(&f.alice, &f.params()),
        Err(Ok(FactoryError::AssetNotAllowed)),
    );
    f.allow_assets();

    let duplicate = BasketParams {
        asset_b: f.asset_a.clone(),
        ..f.params()
    };
    assert_eq!(
        factory
            .mock_all_auths()
            .try_create_basket(&f.alice, &duplicate),
        Err(Ok(FactoryError::DuplicateAsset)),
    );
    for (weight_a_bps, weight_b_bps) in [(0, 10_000), (10_000, 0), (6_000, 3_999), (u32::MAX, 2)] {
        let invalid = BasketParams {
            weight_a_bps,
            weight_b_bps,
            ..f.params()
        };
        assert_eq!(
            factory
                .mock_all_auths()
                .try_create_basket(&f.alice, &invalid),
            Err(Ok(FactoryError::InvalidWeights)),
        );
    }
    let empty_name = BasketParams {
        name: String::from_str(&f.env, ""),
        ..f.params()
    };
    let long_symbol = BasketParams {
        symbol: String::from_str(&f.env, "THIRTEENCHARS"),
        ..f.params()
    };
    for invalid in [empty_name, long_symbol] {
        assert_eq!(
            factory
                .mock_all_auths()
                .try_create_basket(&f.alice, &invalid),
            Err(Ok(FactoryError::InvalidMetadata)),
        );
    }
    assert_eq!(factory.basket_count(), 0);
    assert_eq!(factory.basket(&0), None);
    assert!(factory.baskets(&0, &u32::MAX).is_empty());
}

fn wasm(filename: &str) -> std::vec::Vec<u8> {
    let artifacts =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/wasm32v1-none/release");
    fs::read(artifacts.join(filename))
        .expect("build the Wasm artifacts with stellar contract build --locked")
}

#[test]
#[ignore = "build the contract Wasm with stellar contract build --locked first"]
fn wasm_factory_creates_and_registers_independent_baskets() {
    let env = env();
    let vault_code = wasm("basket_vault.wasm");
    let share_code = wasm("share_token.wasm");
    let factory_code = wasm("basket_factory.wasm");
    let vault_hash = env.deployer().upload_contract_wasm(vault_code.as_slice());
    let share_hash = env.deployer().upload_contract_wasm(share_code.as_slice());
    let f = Fixture::new(env, factory_code.as_slice(), vault_hash, share_hash);
    let factory = f.factory();
    f.allow_assets();

    let params = f.params();
    assert!(factory.try_create_basket(&f.alice, &params).is_err());
    assert_eq!(factory.basket_count(), 0);
    let first = f.create(&f.alice, &params);
    f.set_price(&f.asset_b, Some(3 * UNIT));
    let second_params = BasketParams {
        weight_a_bps: 5_000,
        weight_b_bps: 5_000,
        name: String::from_str(&f.env, "Balanced Basket"),
        symbol: String::from_str(&f.env, "BAL"),
        ..params.clone()
    };
    let second = f.create(&f.bob, &second_params);

    assert_eq!((first.id, second.id), (0, 1));
    assert_eq!((&first.creator, &second.creator), (&f.alice, &f.bob));
    assert_ne!(first.vault, second.vault);
    assert_ne!(first.share_token, second.share_token);
    assert_ne!(first.vault, first.share_token);
    assert_ne!(second.vault, second.share_token);
    assert_eq!(factory.basket_count(), 2);
    assert_eq!(factory.basket(&0), Some(first.clone()));
    assert_eq!(factory.basket(&1), Some(second.clone()));
    assert_eq!(factory.basket(&2), None);
    assert_eq!(
        factory.baskets(&0, &2),
        Vec::from_array(&f.env, [first.clone(), second.clone()])
    );
    assert_eq!(
        factory.baskets(&1, &u32::MAX),
        Vec::from_array(&f.env, [second.clone()])
    );
    assert!(factory.baskets(&0, &0).is_empty());
    assert!(factory.baskets(&u32::MAX, &u32::MAX).is_empty());

    for (basket, expected, price_b) in [
        (&first, &params, 2 * UNIT),
        (&second, &second_params, 3 * UNIT),
    ] {
        let vault = BasketVaultClient::new(&f.env, &basket.vault);
        let shares = ShareTokenClient::new(&f.env, &basket.share_token);
        let config = vault.config();
        assert_eq!(config.share_token, basket.share_token);
        assert_eq!(config.asset_a.token, expected.asset_a);
        assert_eq!(config.asset_b.token, expected.asset_b);
        assert_eq!(config.asset_a.weight_bps, expected.weight_a_bps);
        assert_eq!(config.asset_b.weight_bps, expected.weight_b_bps);
        assert_eq!(config.asset_a.price, UNIT);
        assert_eq!(config.asset_b.price, price_b);
        assert_eq!(shares.vault(), basket.vault);
        assert_eq!(shares.name(), expected.name);
        assert_eq!(shares.symbol(), expected.symbol);
        assert_eq!(shares.total_supply(), 0);
    }

    f.set_price(&f.asset_b, None);
    assert_eq!(
        factory
            .mock_all_auths()
            .try_create_basket(&f.alice, &params),
        Err(Ok(FactoryError::AssetNotAllowed)),
    );
    assert_eq!(factory.basket_count(), 2);

    for asset in [&f.asset_a, &f.asset_b] {
        let token = token::StellarAssetClient::new(&f.env, asset);
        for owner in [&f.alice, &f.bob] {
            token.mock_all_auths().mint(owner, &(100 * UNIT));
        }
    }
    let first_amounts = Amounts {
        a: 60 * UNIT,
        b: 20 * UNIT,
    };
    let second_amounts = Amounts {
        a: 30 * UNIT,
        b: 10 * UNIT,
    };
    let first_vault = BasketVaultClient::new(&f.env, &first.vault);
    let second_vault = BasketVaultClient::new(&f.env, &second.vault);
    let first_shares = ShareTokenClient::new(&f.env, &first.share_token);
    let second_shares = ShareTokenClient::new(&f.env, &second.share_token);

    assert_eq!(
        first_vault
            .mock_all_auths()
            .deposit(&f.alice, &first_amounts, &(100 * UNIT)),
        100 * UNIT
    );
    assert_eq!(
        second_vault
            .mock_all_auths()
            .deposit(&f.bob, &second_amounts, &(60 * UNIT)),
        60 * UNIT
    );
    assert_eq!(first_shares.balance(&f.alice), 100 * UNIT);
    assert_eq!(first_shares.balance(&f.bob), 0);
    assert_eq!(second_shares.balance(&f.alice), 0);
    assert_eq!(second_shares.balance(&f.bob), 60 * UNIT);
    assert_eq!(
        first_vault
            .mock_all_auths()
            .redeem(&f.alice, &(100 * UNIT), &first_amounts),
        first_amounts
    );
    assert_eq!(first_shares.total_supply(), 0);
    assert_eq!(second_shares.total_supply(), 60 * UNIT);
    assert_eq!(second_vault.reserves(), second_amounts);
}

#[test]
#[ignore = "build the contract Wasm with stellar contract build --locked first"]
fn wasm_factory_rolls_back_both_children_when_vault_deployment_fails() {
    let env = env();
    let share_code = wasm("share_token.wasm");
    let factory_code = wasm("basket_factory.wasm");
    let share_hash = env.deployer().upload_contract_wasm(share_code.as_slice());
    let unavailable_vault_hash = BytesN::from_array(&env, &[42; 32]);
    let f = Fixture::new(
        env,
        factory_code.as_slice(),
        unavailable_vault_hash,
        share_hash,
    );
    f.allow_assets();

    let factory = f.factory();
    let share_address = f
        .env
        .deployer()
        .with_address(
            f.factory.clone(),
            deployment_salt(&f.env, 0, SHARE_SALT_TAG),
        )
        .deployed_address();

    assert!(factory
        .mock_all_auths()
        .try_create_basket(&f.alice, &f.params())
        .is_err());
    assert_eq!(factory.basket_count(), 0);
    assert_eq!(factory.basket(&0), None);
    assert!(ShareTokenClient::new(&f.env, &share_address)
        .try_vault()
        .is_err());
}
