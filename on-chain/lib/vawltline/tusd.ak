//// tUSD: a TEST stablecoin for demos and tests, not a real asset. Minting and
//// burning need the admin's signature; the admin is the pool operator.

use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}

/// The only asset name under the tUSD policy.
pub const tusd_token_name: AssetName = "tUSD"

/// Mint or burn tUSD: signed by `admin`, and every token of the policy in the
/// transaction's mint is named `tUSD`.
pub fn validate_mint(
  admin: VerificationKeyHash,
  own_policy: PolicyId,
  tx: Transaction,
) -> Bool {
  expect list.has(tx.extra_signatories, admin)
  tx.mint
    |> assets.tokens(own_policy)
    |> dict.keys()
    |> list.all(fn(name) { name == tusd_token_name })
}
