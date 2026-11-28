#![no_std]

//! A Cairn basket vault holds two to five Stellar assets for one SEP-41 share token.
//!
//! Shares are issued only from in-kind deposits and redeemed only in kind. No price,
//! price feed or administrator takes part in share issuance:
//!
//! - The first deposit sets the basket's starting reserves. It mints one share for each
//!   whole unit of the basket's first asset.
//! - Every later deposit must add each asset in proportion to the current reserves, and
//!   mints shares pro rata to the existing supply.
//! - A redemption returns each asset pro rata to the shares burned.
//!
//! Every calculation rounds in favour of the holders who remain in the basket.

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, token,
    Address, Env, Vec, I256,
};

/// The fewest assets a basket can hold.
pub const MIN_ASSETS: u32 = 2;
/// The most assets a basket can hold.
pub const MAX_ASSETS: u32 = 5;
/// Weights are expressed in basis points and total 100%.
pub const WEIGHT_SCALE: u32 = 10_000;
/// Base units in one whole share. Share tokens use seven decimals.
pub const SHARE_UNIT: i128 = 10_000_000;
const SHARE_DECIMALS: u32 = 7;
const MAX_ASSET_DECIMALS: u32 = 18;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    /// The constituent assets, in basket order.
    pub assets: Vec<Address>,
    /// Each asset's token precision, read once at creation.
    pub decimals: Vec<u32>,
    /// The creator's target weight for each asset, in basis points. Weights describe the
    /// basket; they are never used to price a deposit or a redemption.
    pub weights_bps: Vec<u32>,
    pub share_token: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AssetBacking {
    pub token: Address,
    /// The vault's actual token balance, read from the asset contract.
    pub balance: i128,
    /// The reserve the vault has recorded from deposits and redemptions.
    pub reserve: i128,
    /// True when the actual balance covers the recorded reserve.
    pub reconciled: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Backing {
    pub assets: Vec<AssetBacking>,
    /// Outstanding shares, in share base units.
    pub total_shares: i128,
    /// Base units of each asset behind one whole share, rounded down. Zero for an empty vault.
    pub backing_per_share: Vec<i128>,
}

#[contracttype]
enum StorageKey {
    Config,
    Reserves,
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum VaultError {
    InvalidAssets = 1,
    InvalidWeights = 2,
    InvalidShareToken = 3,
    InvalidAmount = 4,
    OutOfProportion = 5,
    ZeroShares = 6,
    InsufficientShares = 7,
    ZeroAssets = 8,
    BelowMinimum = 9,
    Arithmetic = 10,
    UnexpectedTransfer = 11,
}

#[contractevent]
pub struct Deposit {
    #[topic]
    pub owner: Address,
    pub amounts: Vec<i128>,
    pub shares: i128,
}

#[contractevent]
pub struct Redemption {
    #[topic]
    pub owner: Address,
    pub amounts: Vec<i128>,
    pub shares: i128,
}

#[contractclient(name = "VaultShareClient")]
pub trait VaultShareToken {
    fn vault(env: Env) -> Address;
    fn total_supply(env: Env) -> i128;
    fn mint(env: Env, to: Address, amount: i128);
    fn burn_for_redemption(env: Env, from: Address, amount: i128);
}

#[contract]
pub struct BasketVault;

#[contractimpl]
impl BasketVault {
    pub fn __constructor(
        env: &Env,
        assets: Vec<Address>,
        weights_bps: Vec<u32>,
        share_token: Address,
    ) -> Result<(), VaultError> {
        let count = assets.len();
        if !(MIN_ASSETS..=MAX_ASSETS).contains(&count) {
            return Err(VaultError::InvalidAssets);
        }
        for (index, asset) in assets.iter().enumerate() {
            if asset == share_token || assets.iter().skip(index + 1).any(|other| other == asset) {
                return Err(VaultError::InvalidAssets);
            }
        }
        if weights_bps.len() != count {
            return Err(VaultError::InvalidWeights);
        }
        let mut total = 0_u32;
        for weight in weights_bps.iter() {
            if weight == 0 {
                return Err(VaultError::InvalidWeights);
            }
            total = total.checked_add(weight).ok_or(VaultError::InvalidWeights)?;
        }
        if total != WEIGHT_SCALE {
            return Err(VaultError::InvalidWeights);
        }

        let mut decimals = Vec::new(env);
        for asset in assets.iter() {
            let precision = token::TokenClient::new(env, &asset).decimals();
            if precision > MAX_ASSET_DECIMALS {
                return Err(VaultError::InvalidAssets);
            }
            decimals.push_back(precision);
        }

        let shares = VaultShareClient::new(env, &share_token);
        if shares.vault() != env.current_contract_address()
            || shares.total_supply() != 0
            || token::TokenClient::new(env, &share_token).decimals() != SHARE_DECIMALS
        {
            return Err(VaultError::InvalidShareToken);
        }

        env.storage().instance().set(
            &StorageKey::Config,
            &Config {
                assets,
                decimals,
                weights_bps,
                share_token,
            },
        );
        save_reserves(env, &zeros(env, count));
        Ok(())
    }

    pub fn config(env: &Env) -> Config {
        env.storage().instance().get(&StorageKey::Config).unwrap()
    }

    /// The reserves the vault has recorded for each asset, in basket order.
    pub fn reserves(env: &Env) -> Vec<i128> {
        env.storage().instance().get(&StorageKey::Reserves).unwrap()
    }

    /// Proves the vault's backing from the contract itself: for each asset, the vault's
    /// actual balance, its recorded reserve and whether they reconcile, plus the share
    /// supply and the amount of each asset behind one whole share.
    pub fn backing(env: &Env) -> Result<Backing, VaultError> {
        let config = Self::config(env);
        let reserves = Self::reserves(env);
        let supply = VaultShareClient::new(env, &config.share_token).total_supply();
        let vault = env.current_contract_address();
        let mut assets = Vec::new(env);
        let mut backing_per_share = Vec::new(env);
        for (asset, reserve) in config.assets.iter().zip(reserves.iter()) {
            let balance = token::TokenClient::new(env, &asset).balance(&vault);
            assets.push_back(AssetBacking {
                token: asset,
                balance,
                reserve,
                reconciled: balance >= reserve,
            });
            backing_per_share.push_back(if supply == 0 {
                0
            } else {
                mul_div(env, reserve, SHARE_UNIT, supply)?
            });
        }
        Ok(Backing {
            assets,
            total_shares: supply,
            backing_per_share,
        })
    }

    pub fn preview_deposit(env: &Env, amounts: Vec<i128>) -> Result<i128, VaultError> {
        let config = Self::config(env);
        let supply = VaultShareClient::new(env, &config.share_token).total_supply();
        quote_deposit(env, &config, &Self::reserves(env), supply, &amounts)
    }

    pub fn deposit(
        env: &Env,
        owner: Address,
        amounts: Vec<i128>,
        min_shares: i128,
    ) -> Result<i128, VaultError> {
        let vault = env.current_contract_address();
        if min_shares < 0 || owner == vault {
            return Err(VaultError::InvalidAmount);
        }
        owner.require_auth();

        let config = Self::config(env);
        let shares = VaultShareClient::new(env, &config.share_token);
        let reserves = Self::reserves(env);
        let supply = shares.total_supply();
        let minted = quote_deposit(env, &config, &reserves, supply, &amounts)?;
        if minted < min_shares {
            return Err(VaultError::BelowMinimum);
        }

        let mut updated = Vec::new(env);
        for ((asset, reserve), amount) in config
            .assets
            .iter()
            .zip(reserves.iter())
            .zip(amounts.iter())
        {
            let new_reserve = reserve.checked_add(amount).ok_or(VaultError::Arithmetic)?;
            receive(env, &asset, &owner, &vault, amount, new_reserve)?;
            updated.push_back(new_reserve);
        }
        shares.mint(&owner, &minted);
        save_reserves(env, &updated);
        Deposit {
            owner,
            amounts,
            shares: minted,
        }
        .publish(env);
        Ok(minted)
    }

    pub fn preview_redeem(env: &Env, shares: i128) -> Result<Vec<i128>, VaultError> {
        let config = Self::config(env);
        let supply = VaultShareClient::new(env, &config.share_token).total_supply();
        quote_redemption(env, &Self::reserves(env), supply, shares)
    }

    pub fn redeem(
        env: &Env,
        owner: Address,
        shares: i128,
        min_amounts: Vec<i128>,
    ) -> Result<Vec<i128>, VaultError> {
        let vault = env.current_contract_address();
        let config = Self::config(env);
        if owner == vault
            || min_amounts.len() != config.assets.len()
            || min_amounts.iter().any(|amount| amount < 0)
        {
            return Err(VaultError::InvalidAmount);
        }
        owner.require_auth();

        let share_token = VaultShareClient::new(env, &config.share_token);
        let reserves = Self::reserves(env);
        let amounts = quote_redemption(env, &reserves, share_token.total_supply(), shares)?;
        if amounts
            .iter()
            .zip(min_amounts.iter())
            .any(|(amount, minimum)| amount < minimum)
        {
            return Err(VaultError::BelowMinimum);
        }
        if shares > token::TokenClient::new(env, &config.share_token).balance(&owner) {
            return Err(VaultError::InsufficientShares);
        }

        share_token.burn_for_redemption(&owner, &shares);
        let mut updated = Vec::new(env);
        for ((asset, reserve), amount) in config
            .assets
            .iter()
            .zip(reserves.iter())
            .zip(amounts.iter())
        {
            if amount > 0 {
                token::TokenClient::new(env, &asset).transfer(&vault, &owner, &amount);
            }
            updated.push_back(reserve - amount);
        }
        save_reserves(env, &updated);
        Redemption {
            owner,
            amounts: amounts.clone(),
            shares,
        }
        .publish(env);
        Ok(amounts)
    }
}

fn zeros(env: &Env, count: u32) -> Vec<i128> {
    let mut values = Vec::new(env);
    for _ in 0..count {
        values.push_back(0);
    }
    values
}

fn save_reserves(env: &Env, reserves: &Vec<i128>) {
    env.storage()
        .instance()
        .set(&StorageKey::Reserves, reserves);
}

fn receive(
    env: &Env,
    asset: &Address,
    owner: &Address,
    vault: &Address,
    amount: i128,
    new_reserve: i128,
) -> Result<(), VaultError> {
    let token = token::TokenClient::new(env, asset);
    let before = token.balance(vault);
    token.transfer(owner, vault, &amount);
    let after = token.balance(vault);
    if after.checked_sub(before) != Some(amount) || after < new_reserve {
        return Err(VaultError::UnexpectedTransfer);
    }
    Ok(())
}

fn quote_deposit(
    env: &Env,
    config: &Config,
    reserves: &Vec<i128>,
    supply: i128,
    amounts: &Vec<i128>,
) -> Result<i128, VaultError> {
    if amounts.len() != config.assets.len() || amounts.iter().any(|amount| amount <= 0) {
        return Err(VaultError::InvalidAmount);
    }

    let shares = if supply == 0 {
        // The first deposit sets the starting reserves: one share per whole unit of the
        // first asset.
        let decimals = config.decimals.get_unchecked(0);
        mul_div(
            env,
            amounts.get_unchecked(0),
            SHARE_UNIT,
            10_i128.pow(decimals),
        )?
    } else {
        // Shares follow the leg that buys the fewest, rounded down.
        let mut shares = i128::MAX;
        for (amount, reserve) in amounts.iter().zip(reserves.iter()) {
            if reserve <= 0 {
                return Err(VaultError::Arithmetic);
            }
            shares = shares.min(mul_div(env, amount, supply, reserve)?);
        }
        // Every leg must stay within the cost of one more share base unit, so a deposit
        // cannot add an asset out of proportion to the current reserves.
        let next = shares.checked_add(1).ok_or(VaultError::Arithmetic)?;
        for (amount, reserve) in amounts.iter().zip(reserves.iter()) {
            if amount > mul_div_ceil(env, next, reserve, supply)? {
                return Err(VaultError::OutOfProportion);
            }
        }
        shares
    };

    if shares == 0 {
        return Err(VaultError::ZeroShares);
    }
    supply.checked_add(shares).ok_or(VaultError::Arithmetic)?;
    Ok(shares)
}

fn quote_redemption(
    env: &Env,
    reserves: &Vec<i128>,
    supply: i128,
    shares: i128,
) -> Result<Vec<i128>, VaultError> {
    if shares <= 0 {
        return Err(VaultError::InvalidAmount);
    }
    if shares > supply {
        return Err(VaultError::InsufficientShares);
    }

    let mut amounts = Vec::new(env);
    let mut any = false;
    for reserve in reserves.iter() {
        let amount = mul_div(env, reserve, shares, supply)?;
        any |= amount > 0;
        amounts.push_back(amount);
    }
    if !any {
        return Err(VaultError::ZeroAssets);
    }
    Ok(amounts)
}

fn wide_product(env: &Env, a: i128, b: i128) -> I256 {
    I256::from_i128(env, a).mul(&I256::from_i128(env, b))
}

fn mul_div(env: &Env, a: i128, b: i128, divisor: i128) -> Result<i128, VaultError> {
    wide_product(env, a, b)
        .div(&I256::from_i128(env, divisor))
        .to_i128()
        .ok_or(VaultError::Arithmetic)
}

fn mul_div_ceil(env: &Env, a: i128, b: i128, divisor: i128) -> Result<i128, VaultError> {
    let divisor = I256::from_i128(env, divisor);
    let one = I256::from_i32(env, 1);
    wide_product(env, a, b)
        .add(&divisor)
        .sub(&one)
        .div(&divisor)
        .to_i128()
        .ok_or(VaultError::Arithmetic)
}

#[cfg(test)]
mod test;

#[cfg(test)]
mod property_test;
