#![no_std]

use soroban_sdk::{contract, contractimpl, contracttype, Address, Env, MuxedAddress, String};
use stellar_tokens::fungible::{
    total_supply::{FungibleTotalSupply, TotalSupply},
    Base, Compose, FungibleToken,
};

#[contracttype]
enum StorageKey {
    Vault,
}

#[contract]
pub struct ShareToken;

#[contractimpl]
impl ShareToken {
    pub fn __constructor(env: &Env, vault: Address, name: String, symbol: String) {
        env.storage().instance().set(&StorageKey::Vault, &vault);
        Base::set_metadata(env, 7, name, symbol);
    }

    pub fn vault(env: &Env) -> Address {
        env.storage().instance().get(&StorageKey::Vault).unwrap()
    }

    pub fn mint(env: &Env, to: Address, amount: i128) {
        Self::vault(env).require_auth();
        TotalSupply::mint(env, &to, amount);
    }

    pub fn burn_for_redemption(env: &Env, from: Address, amount: i128) {
        Self::vault(env).require_auth();
        TotalSupply::burn(env, &from, amount);
    }
}

#[contractimpl(contracttrait)]
impl FungibleToken for ShareToken {
    type ContractType = Compose<(TotalSupply,)>;
}

#[contractimpl(contracttrait)]
impl FungibleTotalSupply for ShareToken {}
