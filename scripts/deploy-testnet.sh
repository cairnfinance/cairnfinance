#!/usr/bin/env bash
# Deploys the Cairn contracts to Stellar Testnet and approves the pilot assets.
#
#   ADMIN=<stellar CLI identity> scripts/deploy-testnet.sh
#
# The admin identity only approves assets for future baskets. It has no role in pricing,
# no method to change a deployed vault and no way to move a holder's assets.
set -euo pipefail
cd "$(dirname "$0")/.."

ADMIN="${ADMIN:?Set ADMIN to a funded Stellar CLI identity}"
NETWORK=testnet
WASM=target/wasm32v1-none/release
XLM=CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC
USDC=CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA

stellar contract build --locked
admin_address=$(stellar keys address "$ADMIN")
vault_hash=$(stellar contract upload --wasm "$WASM/basket_vault.wasm" --source "$ADMIN" --network "$NETWORK")
share_hash=$(stellar contract upload --wasm "$WASM/share_token.wasm" --source "$ADMIN" --network "$NETWORK")
factory=$(stellar contract deploy --wasm "$WASM/basket_factory.wasm" --source "$ADMIN" --network "$NETWORK" -- \
  --admin "$admin_address" --vault_wasm_hash "$vault_hash" --share_wasm_hash "$share_hash")
for asset in "$XLM" "$USDC"; do
  stellar contract invoke --id "$factory" --source "$ADMIN" --network "$NETWORK" -- \
    set_asset_allowed --asset "$asset" --allowed true
done

cat > docs/testnet-deployment.json <<JSON
{
  "network": "Stellar Testnet",
  "source_commit": "$(git rev-parse HEAD)",
  "deployed_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "admin": "$admin_address",
  "factory": "$factory",
  "vault_wasm_hash": "$vault_hash",
  "share_token_wasm_hash": "$share_hash",
  "approved_assets": { "XLM": "$XLM", "USDC": "$USDC" }
}
JSON
echo "Factory: $factory"
echo "Set testnetDeployment.factory in app/testnet/deployment.js to this address."
