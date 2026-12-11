use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use vawltline/oracle as logic
use vawltline/types.{OracleAction, OracleConfig}

// The mock price oracle: `spend` lets the operator update the price, `mint`
// creates the one-shot oracle NFT, so its policy id is this script's hash.
// The logic lives in lib/vawltline/oracle.ak.
validator oracle(cfg: OracleConfig) {
  spend(
    _datum: Option<Data>,
    _action: OracleAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    logic.validate_update(cfg, own_ref, tx)
  }

  mint(_redeemer: Data, policy_id: PolicyId, tx: Transaction) {
    logic.validate_mint(cfg, policy_id, tx)
  }

  else(_) {
    fail
  }
}
