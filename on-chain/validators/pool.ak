use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use vawltline/pool as logic
use vawltline/types.{PoolAction, PoolConfig}

// The swap pool: `spend` handles swaps and liquidity, `mint` creates the
// one-shot pool NFT, so its policy id is this script's hash.
// The logic lives in lib/vawltline/pool.ak.
validator pool(cfg: PoolConfig) {
  spend(
    _datum: Option<Data>,
    action: PoolAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    logic.validate_spend(cfg, action, own_ref, tx)
  }

  mint(_redeemer: Data, policy_id: PolicyId, tx: Transaction) {
    logic.validate_mint(cfg, policy_id, tx)
  }

  else(_) {
    fail
  }
}
