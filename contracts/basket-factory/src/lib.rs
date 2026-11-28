#![no_std]

//! The Cairn factory registers multi-asset baskets. Anyone can create a basket from
//! approved assets; each basket gets its own BasketVault and a separate SEP-41 share token.
//!
//! The factory administrator only approves which assets future baskets may use. It has
//! no role in pricing, no method to change an existing vault and no way to move a
//! holder's assets.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    ContractExecutable, Env, String, Vec,
};

const MIN_ASSETS: u32 = 2;
const MAX_ASSETS: u32 = 5;
const WEIGHT_SCALE: u32 = 10_000;
const MAX_ASSET_DECIMALS: u32 = 18;
const MAX_PAGE_SIZE: u32 = 50;
const VAULT_SALT_TAG: u8 = 0;
const SHARE_SALT_TAG: u8 = 1;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BasketParams {
    /// Two to five approved assets, in basket order.
    pub assets: Vec<Address>,
    /// A positive weight for each asset, in basis points, totalling 100%.
    pub weights_bps: Vec<u32>,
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
    AllowedAsset(Address),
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
    UnsupportedDecimals = 5,
    RegistryFull = 6,
    InvalidAssetCount = 7,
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

    /// Approve an asset for future baskets, or withdraw its approval. Existing baskets
    /// are not affected either way.
    pub fn set_asset_allowed(env: &Env, asset: Address, allowed: bool) -> Result<(), FactoryError> {
        config(env).admin.require_auth();
        let storage = env.storage().persistent();
        let key = StorageKey::AllowedAsset(asset.clone());
        if allowed {
            if token::TokenClient::new(env, &asset).decimals() > MAX_ASSET_DECIMALS {
                return Err(FactoryError::UnsupportedDecimals);
            }
            storage.set(&key, &true);
        } else {
            storage.remove(&key);
        }
        Ok(())
    }

    pub fn is_asset_allowed(env: &Env, asset: Address) -> bool {
        env.storage()
            .persistent()
            .has(&StorageKey::AllowedAsset(asset))
    }

    pub fn create_basket(
        env: &Env,
        creator: Address,
        params: BasketParams,
    ) -> Result<Basket, FactoryError> {
        creator.require_auth();
        let count = params.assets.len();
        if !(MIN_ASSETS..=MAX_ASSETS).contains(&count) {
            return Err(FactoryError::InvalidAssetCount);
        }
        for (index, asset) in params.assets.iter().enumerate() {
            if params
                .assets
                .iter()
                .skip(index + 1)
                .any(|other| other == asset)
            {
                return Err(FactoryError::DuplicateAsset);
            }
        }
        if params.weights_bps.len() != count {
            return Err(FactoryError::InvalidWeights);
        }
        let mut total = 0_u32;
        for weight in params.weights_bps.iter() {
            if weight == 0 {
                return Err(FactoryError::InvalidWeights);
            }
            total = total
                .checked_add(weight)
                .ok_or(FactoryError::InvalidWeights)?;
        }
        if total != WEIGHT_SCALE {
            return Err(FactoryError::InvalidWeights);
        }
        if !(1..=64).contains(&params.name.len()) || !(1..=12).contains(&params.symbol.len()) {
            return Err(FactoryError::InvalidMetadata);
        }
        for asset in params.assets.iter() {
            if !Self::is_asset_allowed(env, asset) {
                return Err(FactoryError::AssetNotAllowed);
            }
        }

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
        let vault = vault_deployer.deploy_contract(
            ContractExecutable::Wasm(templates.vault_wasm_hash),
            (params.assets, params.weights_bps, share_token.clone()),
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
