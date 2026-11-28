extern crate std;

use super::*;
use basket_vault::BasketVaultClient;
use share_token::ShareTokenClient;
use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, MockAuth, MockAuthInvoke, Register},
    vec, IntoVal,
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
    assets: std::vec::Vec<Address>,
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
        let assets = (0..6)
            .map(|_| {
                env.register_stellar_asset_contract_v2(admin.clone())
                    .address()
            })
            .collect();
        let factory = env.register(factory_code, (admin.clone(), vault_hash, share_hash));
        Self {
            env,
            factory,
            admin,
            alice,
            bob,
            assets,
        }
    }

    fn factory(&self) -> BasketFactoryClient<'_> {
        BasketFactoryClient::new(&self.env, &self.factory)
    }

    fn allow_assets(&self) {
        for asset in &self.assets {
            self.set_allowed(asset, true);
        }
    }

    fn set_allowed(&self, asset: &Address, allowed: bool) {
        self.factory()
            .mock_auths(&[MockAuth {
                address: &self.admin,
                invoke: &MockAuthInvoke {
                    contract: &self.factory,
                    fn_name: "set_asset_allowed",
                    args: (asset, allowed).into_val(&self.env),
                    sub_invokes: &[],
                },
            }])
            .set_asset_allowed(asset, &allowed);
    }

    fn params(&self, count: usize, weights: &[u32]) -> BasketParams {
        BasketParams {
            assets: Vec::from_slice(&self.env, &self.assets[..count]),
            weights_bps: Vec::from_slice(&self.env, weights),
            name: String::from_str(&self.env, "Everyday"),
            symbol: String::from_str(&self.env, "EVERY"),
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
fn only_admin_can_approve_and_withdraw_assets() {
    let f = Fixture::validation_only();
    let factory = f.factory();
    let asset = &f.assets[0];
    assert!(!factory.is_asset_allowed(asset));
    assert!(factory.try_set_asset_allowed(asset, &true).is_err());
    assert!(factory
        .mock_auths(&[MockAuth {
            address: &f.alice,
            invoke: &MockAuthInvoke {
                contract: &f.factory,
                fn_name: "set_asset_allowed",
                args: (asset, true).into_val(&f.env),
                sub_invokes: &[],
            },
        }])
        .try_set_asset_allowed(asset, &true)
        .is_err());
    assert!(!factory.is_asset_allowed(asset));

    f.set_allowed(asset, true);
    assert!(factory.is_asset_allowed(asset));
    f.set_allowed(asset, false);
    assert!(!factory.is_asset_allowed(asset));
}

#[test]
fn basket_creation_rejects_invalid_parameters_and_unapproved_assets() {
    let f = Fixture::validation_only();
    let factory = f.factory().mock_all_auths();
    let valid = f.params(2, &[6_000, 4_000]);
    assert_eq!(
        factory.try_create_basket(&f.alice, &valid),
        Err(Ok(FactoryError::AssetNotAllowed))
    );
    for asset in &f.assets {
        factory.set_asset_allowed(asset, &true);
    }

    let one = f.params(1, &[10_000]);
    let six = f.params(6, &[2_000, 2_000, 2_000, 2_000, 1_000, 1_000]);
    let mut duplicate = f.params(2, &[5_000, 5_000]);
    duplicate.assets = vec![&f.env, f.assets[0].clone(), f.assets[0].clone()];
    let cases = [
        (one, FactoryError::InvalidAssetCount),
        (six, FactoryError::InvalidAssetCount),
        (duplicate, FactoryError::DuplicateAsset),
        (f.params(2, &[10_000, 0]), FactoryError::InvalidWeights),
        (f.params(2, &[5_000, 4_999]), FactoryError::InvalidWeights),
        (f.params(3, &[5_000, 5_000]), FactoryError::InvalidWeights),
        (f.params(2, &[u32::MAX, 10_001]), FactoryError::InvalidWeights),
        (
            BasketParams {
                name: String::from_str(&f.env, ""),
                ..valid.clone()
            },
            FactoryError::InvalidMetadata,
        ),
        (
            BasketParams {
                symbol: String::from_str(&f.env, "THIRTEENCHARS"),
                ..valid.clone()
            },
            FactoryError::InvalidMetadata,
        ),
    ];
    for (params, error) in cases {
        assert_eq!(factory.try_create_basket(&f.alice, &params), Err(Ok(error)));
    }

    factory.set_asset_allowed(&f.assets[2], &false);
    assert_eq!(
        factory.try_create_basket(&f.alice, &f.params(3, &[4_000, 3_000, 3_000])),
        Err(Ok(FactoryError::AssetNotAllowed))
    );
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

fn wasm_fixture() -> Fixture {
    let env = env();
    let vault_code = wasm("basket_vault.wasm");
    let share_code = wasm("share_token.wasm");
    let factory_code = wasm("basket_factory.wasm");
    let vault_hash = env.deployer().upload_contract_wasm(vault_code.as_slice());
    let share_hash = env.deployer().upload_contract_wasm(share_code.as_slice());
    Fixture::new(env, factory_code.as_slice(), vault_hash, share_hash)
}

#[test]
#[ignore = "build the contract Wasm with stellar contract build --locked first"]
fn wasm_factory_creates_and_registers_independent_multi_asset_baskets() {
    let f = wasm_fixture();
    let factory = f.factory();
    f.allow_assets();

    let pair = f.params(2, &[6_000, 4_000]);
    assert!(factory.try_create_basket(&f.alice, &pair).is_err());
    assert_eq!(factory.basket_count(), 0);
    let first = f.create(&f.alice, &pair);
    let five = BasketParams {
        name: String::from_str(&f.env, "Five stones"),
        symbol: String::from_str(&f.env, "FIVE"),
        ..f.params(5, &[3_000, 2_500, 2_000, 1_500, 1_000])
    };
    let second = f.create(&f.bob, &five);

    assert_eq!((first.id, second.id), (0, 1));
    assert_eq!((&first.creator, &second.creator), (&f.alice, &f.bob));
    assert_ne!(first.vault, second.vault);
    assert_ne!(first.share_token, second.share_token);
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
    assert!(factory.baskets(&u32::MAX, &u32::MAX).is_empty());

    for (basket, expected) in [(&first, &pair), (&second, &five)] {
        let vault = BasketVaultClient::new(&f.env, &basket.vault);
        let shares = ShareTokenClient::new(&f.env, &basket.share_token);
        let config = vault.config();
        assert_eq!(config.share_token, basket.share_token);
        assert_eq!(config.assets, expected.assets);
        assert_eq!(config.weights_bps, expected.weights_bps);
        assert_eq!(shares.vault(), basket.vault);
        assert_eq!(shares.name(), expected.name);
        assert_eq!(shares.symbol(), expected.symbol);
        assert_eq!(shares.total_supply(), 0);
    }

    // Withdrawing an approval stops new baskets but leaves existing ones untouched.
    f.set_allowed(&f.assets[1], false);
    assert_eq!(
        factory.mock_all_auths().try_create_basket(&f.alice, &pair),
        Err(Ok(FactoryError::AssetNotAllowed)),
    );
    assert_eq!(factory.basket_count(), 2);

    for asset in &f.assets {
        let token = token::StellarAssetClient::new(&f.env, asset);
        for owner in [&f.alice, &f.bob] {
            token.mock_all_auths().mint(owner, &(100 * UNIT));
        }
    }
    let first_vault = BasketVaultClient::new(&f.env, &first.vault);
    let second_vault = BasketVaultClient::new(&f.env, &second.vault);
    let opening = vec![&f.env, 10 * UNIT, 5 * UNIT];
    assert_eq!(
        first_vault.mock_all_auths().deposit(&f.alice, &opening, &0),
        10 * UNIT
    );
    let five_opening = vec![&f.env, 3 * UNIT, 4 * UNIT, 5 * UNIT, 6 * UNIT, 7 * UNIT];
    assert_eq!(
        second_vault.mock_all_auths().deposit(&f.bob, &five_opening, &0),
        3 * UNIT
    );
    assert_eq!(
        first_vault
            .mock_all_auths()
            .redeem(&f.alice, &(10 * UNIT), &opening),
        opening
    );
    assert_eq!(ShareTokenClient::new(&f.env, &first.share_token).total_supply(), 0);
    assert_eq!(second_vault.reserves(), five_opening);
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
        .try_create_basket(&f.alice, &f.params(2, &[5_000, 5_000]))
        .is_err());
    assert_eq!(factory.basket_count(), 0);
    assert_eq!(factory.basket(&0), None);
    assert!(ShareTokenClient::new(&f.env, &share_address)
        .try_vault()
        .is_err());
}
