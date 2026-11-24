#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, token,
    Address, Env, I256,
};

const WEIGHT_SCALE: u32 = 10_000;
const PRICE_SCALE: i128 = 10_000_000;
const MAX_ASSET_DECIMALS: u32 = 18;
const VALUE_DENOMINATOR: i128 = 10_i128.pow(MAX_ASSET_DECIMALS);

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Amounts {
    pub a: i128,
    pub b: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Asset {
    pub token: Address,
    pub decimals: u32,
    pub price: i128,
    pub weight_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub asset_a: Asset,
    pub asset_b: Asset,
    pub share_token: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Nav {
    pub total_value: i128,
    pub share_price: i128,
    pub total_shares: i128,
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
    InvalidPrice = 3,
    InvalidShareToken = 4,
    InvalidAmount = 5,
    OffRatio = 6,
    ZeroShares = 7,
    InsufficientShares = 8,
    ZeroAssets = 9,
    BelowMinimum = 10,
    Arithmetic = 11,
    UnexpectedTransfer = 12,
}

#[contractevent]
pub struct Deposit {
    #[topic]
    pub owner: Address,
    pub assets: Amounts,
    pub shares: i128,
}

#[contractevent]
pub struct Redemption {
    #[topic]
    pub owner: Address,
    pub assets: Amounts,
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
        token_a: Address,
        token_b: Address,
        weight_a_bps: u32,
        prices: Amounts,
        share_token: Address,
    ) -> Result<(), VaultError> {
        if token_a == token_b || token_a == share_token || token_b == share_token {
            return Err(VaultError::InvalidAssets);
        }
        if weight_a_bps == 0 || weight_a_bps >= WEIGHT_SCALE {
            return Err(VaultError::InvalidWeights);
        }
        if prices.a <= 0 || prices.b <= 0 {
            return Err(VaultError::InvalidPrice);
        }

        let decimals_a = token::TokenClient::new(env, &token_a).decimals();
        let decimals_b = token::TokenClient::new(env, &token_b).decimals();
        if decimals_a > MAX_ASSET_DECIMALS || decimals_b > MAX_ASSET_DECIMALS {
            return Err(VaultError::InvalidAssets);
        }

        let shares = VaultShareClient::new(env, &share_token);
        if shares.vault() != env.current_contract_address()
            || shares.total_supply() != 0
            || token::TokenClient::new(env, &share_token).decimals() != 7
        {
            return Err(VaultError::InvalidShareToken);
        }

        let config = Config {
            asset_a: Asset {
                token: token_a,
                decimals: decimals_a,
                price: prices.a,
                weight_bps: weight_a_bps,
            },
            asset_b: Asset {
                token: token_b,
                decimals: decimals_b,
                price: prices.b,
                weight_bps: WEIGHT_SCALE - weight_a_bps,
            },
            share_token,
        };
        env.storage().instance().set(&StorageKey::Config, &config);
        save_reserves(env, &Amounts { a: 0, b: 0 });
        Ok(())
    }

    pub fn config(env: &Env) -> Config {
        env.storage().instance().get(&StorageKey::Config).unwrap()
    }

    pub fn reserves(env: &Env) -> Amounts {
        env.storage().instance().get(&StorageKey::Reserves).unwrap()
    }

    pub fn nav(env: &Env) -> Result<Nav, VaultError> {
        let config = Self::config(env);
        let supply = VaultShareClient::new(env, &config.share_token).total_supply();
        let total_value = total_value(env, &config, &Self::reserves(env))?;
        let share_price = if supply == 0 {
            0
        } else {
            mul_div(env, total_value, PRICE_SCALE, supply)?
        };
        Ok(Nav {
            total_value,
            share_price,
            total_shares: supply,
        })
    }

    pub fn preview_deposit(env: &Env, assets: Amounts) -> Result<i128, VaultError> {
        let config = Self::config(env);
        let supply = VaultShareClient::new(env, &config.share_token).total_supply();
        quote_deposit(env, &config, &Self::reserves(env), supply, &assets)
    }

    pub fn deposit(
        env: &Env,
        owner: Address,
        assets: Amounts,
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
        let minted = quote_deposit(env, &config, &reserves, supply, &assets)?;
        if minted < min_shares {
            return Err(VaultError::BelowMinimum);
        }

        let updated = Amounts {
            a: reserves
                .a
                .checked_add(assets.a)
                .ok_or(VaultError::Arithmetic)?,
            b: reserves
                .b
                .checked_add(assets.b)
                .ok_or(VaultError::Arithmetic)?,
        };
        total_value(env, &config, &updated)?;
        receive(
            env,
            &config.asset_a.token,
            &owner,
            &vault,
            assets.a,
            updated.a,
        )?;
        receive(
            env,
            &config.asset_b.token,
            &owner,
            &vault,
            assets.b,
            updated.b,
        )?;
        shares.mint(&owner, &minted);
        save_reserves(env, &updated);
        Deposit {
            owner,
            assets,
            shares: minted,
        }
        .publish(env);
        Ok(minted)
    }

    pub fn preview_redeem(env: &Env, shares: i128) -> Result<Amounts, VaultError> {
        let config = Self::config(env);
        let supply = VaultShareClient::new(env, &config.share_token).total_supply();
        quote_redemption(env, &Self::reserves(env), supply, shares)
    }

    pub fn redeem(
        env: &Env,
        owner: Address,
        shares: i128,
        min_assets: Amounts,
    ) -> Result<Amounts, VaultError> {
        let vault = env.current_contract_address();
        if min_assets.a < 0 || min_assets.b < 0 || owner == vault {
            return Err(VaultError::InvalidAmount);
        }
        owner.require_auth();

        let config = Self::config(env);
        let share_token = VaultShareClient::new(env, &config.share_token);
        let reserves = Self::reserves(env);
        let assets = quote_redemption(env, &reserves, share_token.total_supply(), shares)?;
        if assets.a < min_assets.a || assets.b < min_assets.b {
            return Err(VaultError::BelowMinimum);
        }
        if shares > token::TokenClient::new(env, &config.share_token).balance(&owner) {
            return Err(VaultError::InsufficientShares);
        }

        share_token.burn_for_redemption(&owner, &shares);
        for (asset, amount) in [(&config.asset_a, assets.a), (&config.asset_b, assets.b)] {
            if amount > 0 {
                token::TokenClient::new(env, &asset.token).transfer(&vault, &owner, &amount);
            }
        }
        save_reserves(
            env,
            &Amounts {
                a: reserves.a - assets.a,
                b: reserves.b - assets.b,
            },
        );
        Redemption {
            owner,
            assets: assets.clone(),
            shares,
        }
        .publish(env);
        Ok(assets)
    }
}

fn save_reserves(env: &Env, reserves: &Amounts) {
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
    reserves: &Amounts,
    supply: i128,
    assets: &Amounts,
) -> Result<i128, VaultError> {
    if assets.a <= 0 || assets.b <= 0 {
        return Err(VaultError::InvalidAmount);
    }

    let shares = if supply == 0 {
        let value_a = value_numerator(env, &config.asset_a, assets.a)?;
        let value_b = value_numerator(env, &config.asset_b, assets.b)?;
        let weighted_a =
            value_a.checked_mul(&I256::from_i128(env, i128::from(config.asset_b.weight_bps)));
        let weighted_b =
            value_b.checked_mul(&I256::from_i128(env, i128::from(config.asset_a.weight_bps)));
        if weighted_a.ok_or(VaultError::Arithmetic)? != weighted_b.ok_or(VaultError::Arithmetic)? {
            return Err(VaultError::OffRatio);
        }
        usd_amount(env, value_a, value_b)?
    } else {
        // Leg B may be rounded up or down by less than one of its base units.
        let scaled_a = wide_product(env, assets.a, reserves.b);
        let scaled_b = wide_product(env, assets.b, reserves.a);
        let delta = scaled_a.sub(&scaled_b);
        let unit = I256::from_i128(env, reserves.a);
        if delta >= unit || delta <= I256::from_i32(env, 0).sub(&unit) {
            return Err(VaultError::OffRatio);
        }
        mul_div(env, assets.a, supply, reserves.a)?.min(mul_div(env, assets.b, supply, reserves.b)?)
    };

    if shares == 0 {
        return Err(VaultError::ZeroShares);
    }
    supply.checked_add(shares).ok_or(VaultError::Arithmetic)?;
    Ok(shares)
}

fn quote_redemption(
    env: &Env,
    reserves: &Amounts,
    supply: i128,
    shares: i128,
) -> Result<Amounts, VaultError> {
    if shares <= 0 {
        return Err(VaultError::InvalidAmount);
    }
    if shares > supply {
        return Err(VaultError::InsufficientShares);
    }

    let assets = Amounts {
        a: mul_div(env, reserves.a, shares, supply)?,
        b: mul_div(env, reserves.b, shares, supply)?,
    };
    if assets.a == 0 && assets.b == 0 {
        return Err(VaultError::ZeroAssets);
    }
    Ok(assets)
}

fn total_value(env: &Env, config: &Config, reserves: &Amounts) -> Result<i128, VaultError> {
    usd_amount(
        env,
        value_numerator(env, &config.asset_a, reserves.a)?,
        value_numerator(env, &config.asset_b, reserves.b)?,
    )
}

fn value_numerator(env: &Env, asset: &Asset, amount: i128) -> Result<I256, VaultError> {
    let scale = 10_i128.pow(MAX_ASSET_DECIMALS - asset.decimals);
    wide_product(env, amount, asset.price)
        .checked_mul(&I256::from_i128(env, scale))
        .ok_or(VaultError::Arithmetic)
}

fn usd_amount(env: &Env, value_a: I256, value_b: I256) -> Result<i128, VaultError> {
    value_a
        .checked_add(&value_b)
        .ok_or(VaultError::Arithmetic)?
        .div(&I256::from_i128(env, VALUE_DENOMINATOR))
        .to_i128()
        .ok_or(VaultError::Arithmetic)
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

#[cfg(test)]
mod test;
