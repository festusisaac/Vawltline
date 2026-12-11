use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use vawltline/types.{
  BurnVault, CreateVault, VaultAction, VaultConfig, VaultDatum, VaultMint,
}
use vawltline/vault as logic

// The Vawltline vault: one validator with a `spend` handler (the vault) and a
// `mint` handler (the vault NFT policy), so the NFT policy id is the vault
// script hash. The logic lives in lib/vawltline/vault.ak.
validator vault(cfg: VaultConfig) {
  spend(
    datum: Option<VaultDatum>,
    action: VaultAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(datum) = datum
    logic.validate_spend(cfg, datum, action, own_ref, tx)
  }

  mint(redeemer: VaultMint, policy_id: PolicyId, tx: Transaction) {
    when redeemer is {
      CreateVault { seed } -> logic.validate_create(seed, policy_id, tx)
      BurnVault -> logic.validate_burn(policy_id, tx)
    }
  }

  else(_) {
    fail
  }
}
