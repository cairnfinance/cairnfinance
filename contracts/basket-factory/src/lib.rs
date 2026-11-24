#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, map, symbol_short, token,
    Address, BytesN, ContractExecutable, Env, String, Vec,
};

const WEIGHT_SCALE: u32 = 10_000;
const MAX_ASSET_DECIMALS: u32 = 18;
const MAX_PAGE_SIZE: u32 = 50;
const VAULT_SALT_TAG: u8 = 0;
const SHARE_SALT_TAG: u8 = 1;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BasketParams {
    pub asset_a: Address,
    pub asset_b: Address,
    pub weight_a_bps: u32,
    pub weight_b_bps: u32,
    pub name: String,
    pub symbol: String,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Basket {
    pub id: u32,
    pub creator: Address,
    pub vault: Address,
    pub share_token: Address,
}

#[contracttype]
#[derive(Clone)]
struct FactoryConfig {
    admin: Address,
    vault_wasm_hash: BytesN<32>,
    share_wasm_hash: BytesN<32>,
}

#[contracttype]
enum StorageKey {
    Config,
    Count,
    AssetPrice(Address),
    Basket(u32),
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum FactoryError {
    DuplicateAsset = 1,
    InvalidWeights = 2,
    InvalidMetadata = 3,
    AssetNotAllowed = 4,
    InvalidPrice = 5,
    UnsupportedDecimals = 6,
    RegistryFull = 7,
}

#[contractevent]
pub struct BasketCreated {
    #[topic]
    pub creator: Address,
    #[topic]
    pub id: u32,
    pub vault: Address,
    pub share_token: Address,
}

#[contract]
pub struct BasketFactory;

#[contractimpl]
impl BasketFactory {
    pub fn __constructor(
        env: &Env,
        admin: Address,
        vault_wasm_hash: BytesN<32>,
        share_wasm_hash: BytesN<32>,
    ) {
        let instance = env.storage().instance();
        instance.set(
            &StorageKey::Config,
            &FactoryConfig {
                admin,
                vault_wasm_hash,
                share_wasm_hash,
            },
        );
        instance.set(&StorageKey::Count, &0_u32);
    }

    /// Set a positive test price or remove the asset from the allowlist with None.
    pub fn set_asset_price(
        env: &Env,
        asset: Address,
        price: Option<i128>,
    ) -> Result<(), FactoryError> {
        config(env).admin.require_auth();
        let storage = env.storage().persistent();
        let key = StorageKey::AssetPrice(asset.clone());
        match price {
            Some(price) => {
                if price <= 0 {
                    return Err(FactoryError::InvalidPrice);
                }
                if token::TokenClient::new(env, &asset).decimals() > MAX_ASSET_DECIMALS {
                    return Err(FactoryError::UnsupportedDecimals);
                }
                storage.set(&key, &price);
            }
            None => storage.remove(&key),
        }
        Ok(())
    }

    pub fn asset_price(env: &Env, asset: Address) -> Option<i128> {
        env.storage()
            .persistent()
            .get(&StorageKey::AssetPrice(asset))
    }

    pub fn create_basket(
        env: &Env,
        creator: Address,
        params: BasketParams,
    ) -> Result<Basket, FactoryError> {
        creator.require_auth();
        if params.asset_a == params.asset_b {
            return Err(FactoryError::DuplicateAsset);
        }
        if params.weight_a_bps == 0
            || params.weight_b_bps == 0
            || params.weight_a_bps.checked_add(params.weight_b_bps) != Some(WEIGHT_SCALE)
        {
            return Err(FactoryError::InvalidWeights);
        }
        if !(1..=64).contains(&params.name.len()) || !(1..=12).contains(&params.symbol.len()) {
            return Err(FactoryError::InvalidMetadata);
        }

        let price_a =
            Self::asset_price(env, params.asset_a.clone()).ok_or(FactoryError::AssetNotAllowed)?;
        let price_b =
            Self::asset_price(env, params.asset_b.clone()).ok_or(FactoryError::AssetNotAllowed)?;
        let id = Self::basket_count(env);
        let next_id = id.checked_add(1).ok_or(FactoryError::RegistryFull)?;
        let templates = config(env);
        let deployer = env.deployer();
        let vault_deployer =
            deployer.with_current_contract(deployment_salt(env, id, VAULT_SALT_TAG));
        let share_deployer =
            deployer.with_current_contract(deployment_salt(env, id, SHARE_SALT_TAG));

        // The share token needs the vault address before the vault constructor can validate it.
        let share_token = share_deployer.deploy_contract(
            ContractExecutable::Wasm(templates.share_wasm_hash),
            (
                vault_deployer.deployed_address(),
                params.name,
                params.symbol,
            ),
        );
        // This map is the Soroban encoding of the vault constructor's Amounts struct.
        let prices = map![
            env,
            (symbol_short!("a"), price_a),
            (symbol_short!("b"), price_b)
        ];
        let vault = vault_deployer.deploy_contract(
            ContractExecutable::Wasm(templates.vault_wasm_hash),
            (
                params.asset_a,
                params.asset_b,
                params.weight_a_bps,
                prices,
                share_token.clone(),
            ),
        );

        let basket = Basket {
            id,
            creator,
            vault,
            share_token,
        };
        env.storage()
            .persistent()
            .set(&StorageKey::Basket(id), &basket);
        env.storage().instance().set(&StorageKey::Count, &next_id);
        BasketCreated {
            creator: basket.creator.clone(),
            id,
            vault: basket.vault.clone(),
            share_token: basket.share_token.clone(),
        }
        .publish(env);
        Ok(basket)
    }

    pub fn basket_count(env: &Env) -> u32 {
        env.storage().instance().get(&StorageKey::Count).unwrap()
    }

    pub fn basket(env: &Env, id: u32) -> Option<Basket> {
        env.storage().persistent().get(&StorageKey::Basket(id))
    }

    /// Read up to 50 registered baskets in creation order, starting at a zero-based ID.
    pub fn baskets(env: &Env, start: u32, limit: u32) -> Vec<Basket> {
        let end = start
            .saturating_add(limit.min(MAX_PAGE_SIZE))
            .min(Self::basket_count(env));
        let mut baskets = Vec::new(env);
        for id in start..end {
            baskets.push_back(Self::basket(env, id).unwrap());
        }
        baskets
    }
}

fn config(env: &Env) -> FactoryConfig {
    env.storage().instance().get(&StorageKey::Config).unwrap()
}

fn deployment_salt(env: &Env, id: u32, tag: u8) -> BytesN<32> {
    let mut salt = [0; 32];
    salt[..4].copy_from_slice(&id.to_be_bytes());
    salt[4] = tag;
    BytesN::from_array(env, &salt)
}

#[cfg(test)]
mod test;
