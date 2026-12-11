use aiken/crypto.{VerificationKeyHash}
use cardano/assets.{PolicyId}
use cardano/transaction.{Transaction}
use vawltline/tusd as logic

// tUSD, a TEST stablecoin: minting and burning need the admin's signature.
// The logic lives in lib/vawltline/tusd.ak.
validator tusd(admin: VerificationKeyHash) {
  mint(_redeemer: Data, policy_id: PolicyId, tx: Transaction) {
    logic.validate_mint(admin, policy_id, tx)
  }

  else(_) {
    fail
  }
}
