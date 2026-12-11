//// Mock price oracle: one UTxO at the oracle script holding the oracle NFT and
//// an inline `OracleDatum`. Only the operator can update it. This is a trusted
//// price source run by the deployer; production would use Charli3 or Orcfax.
////
//// `validators/oracle.ak` is a thin wrapper: one validator with `spend`
//// (updates) and `mint` (the one-shot oracle NFT), so the NFT policy id is
//// the oracle script hash.

use aiken/collection/dict
use aiken/collection/list
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction,
}
use vawltline/types.{OracleConfig, OracleDatum}
use vawltline/utils.{
  finite_bounds, holds_only, script_hash_of, single_script_input,
  single_script_output,
}

/// Asset name of the oracle NFT. The policy is unique per deployment (the
/// script is parameterised by a seed UTxO), so a fixed name is enough.
pub const oracle_token_name: AssetName = "ORACLE"

/// A usable price: both terms strictly positive.
pub fn is_valid_price(oracle: OracleDatum) -> Bool {
  oracle.price_num > 0 && oracle.price_den > 0
}

/// The genuine oracle's datum, read from a reference input, provided it is
/// fresh relative to `upper` (the reading transaction's validity upper bound).
/// Used by the vault and the pool.
pub fn read_fresh(
  reference_inputs: List<Input>,
  policy: PolicyId,
  name: AssetName,
  max_age_ms: Int,
  upper: Int,
) -> OracleDatum {
  // A4: only a reference input holding the genuine oracle NFT (a script
  // parameter of the reader) counts as the oracle.
  expect Some(oracle_input) = list.find(
    reference_inputs,
    fn(input) { assets.quantity_of(input.output.value, policy, name) == 1 },
  )
  expect InlineDatum(raw) = oracle_input.output.datum
  expect oracle: OracleDatum = raw
  expect is_valid_price(oracle)
  // A6: the price was set no later than the end of the validity range, and is
  // at most `max_age_ms` old at that point. The transaction is validated no
  // later than `upper`, so the price is at most `max_age_ms` old when used.
  expect oracle.updated_at <= upper
  expect upper - oracle.updated_at <= max_age_ms
  oracle
}

/// A well-formed oracle UTxO: holds the NFT and nothing else but ADA, an
/// inline valid price stamped inside the validity range, no reference script.
fn is_oracle_output(
  output: Output,
  own_policy: PolicyId,
  tx: Transaction,
) -> Bool {
  expect assets.quantity_of(output.value, own_policy, oracle_token_name) == 1
  expect holds_only(output, [(own_policy, oracle_token_name)])
  expect output.reference_script == None
  expect InlineDatum(raw) = output.datum
  expect oracle: OracleDatum = raw
  expect is_valid_price(oracle)
  // The timestamp is honest to within the validity range.
  let (lower, upper) = finite_bounds(tx.validity_range)
  lower <= oracle.updated_at && oracle.updated_at <= upper
}

/// Mint: create the oracle. One-shot: the seed UTxO (a script parameter) is
/// spent, so the NFT can only ever be minted once.
pub fn validate_mint(
  cfg: OracleConfig,
  own_policy: PolicyId,
  tx: Transaction,
) -> Bool {
  let Transaction { inputs, outputs, mint, extra_signatories, .. } = tx
  expect list.has(extra_signatories, cfg.operator)
  // A8-style uniqueness: the seed is spent and exactly one NFT is minted.
  expect Some(_) = transaction.find_input(inputs, cfg.seed)
  expect [Pair(name, 1)] = mint |> assets.tokens(own_policy) |> dict.to_pairs()
  expect name == oracle_token_name
  // The NFT starts life at the oracle script with a valid price.
  is_oracle_output(single_script_output(outputs, own_policy), own_policy, tx)
}

/// Spend `Update`: the operator sets a new price.
pub fn validate_update(
  cfg: OracleConfig,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  expect list.has(tx.extra_signatories, cfg.operator)
  expect Some(own_input) = transaction.find_input(tx.inputs, own_ref)
  let own_hash = script_hash_of(own_input)
  // One oracle input, and it is the genuine one.
  expect single_script_input(tx.inputs, own_hash) == own_input
  expect
    assets.quantity_of(own_input.output.value, own_hash, oracle_token_name) == 1
  // Exactly one continuing output, at the same full address.
  let output = single_script_output(tx.outputs, own_hash)
  expect output.address == own_input.output.address
  is_oracle_output(output, own_hash, tx)
}
