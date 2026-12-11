//// Swap pool ("swap booth"): one UTxO at the pool script holding the pool NFT,
//// ADA and tUSD liquidity. Anyone may swap with it at the oracle price; the
//// pool's value at that price never decreases. The operator (who funds it)
//// adds and removes liquidity. The pool charges no fee.
////
//// `validators/pool.ak` is a thin wrapper: one validator with `spend` and
//// `mint` (the one-shot pool NFT), so the NFT policy id is the pool script
//// hash.

use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{ScriptHash}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{InlineDatum, Output, OutputReference, Transaction}
use vawltline/math
use vawltline/oracle
use vawltline/types.{ManageLiquidity, PoolAction, PoolConfig, Swap}
use vawltline/utils.{
  finite_bounds, holds_only, script_hash_of, single_script_input,
  single_script_output,
}

/// Asset name of the pool NFT. The policy is unique per deployment (the
/// script is parameterised by a seed UTxO), so a fixed name is enough.
pub const pool_token_name: AssetName = "POOL"

/// A well-formed pool UTxO: holds the pool NFT, nothing but ADA, tUSD and the
/// NFT, an inline datum, no reference script.
fn is_pool_output(cfg: PoolConfig, output: Output, own_hash: ScriptHash) -> Bool {
  expect assets.quantity_of(output.value, own_hash, pool_token_name) == 1
  expect
    holds_only(
      output,
      [(cfg.tusd_policy, cfg.tusd_name), (own_hash, pool_token_name)],
    )
  expect InlineDatum(_) = output.datum
  output.reference_script == None
}

/// Mint: create the pool. One-shot: the seed UTxO (a script parameter) is
/// spent, so the NFT can only ever be minted once.
pub fn validate_mint(
  cfg: PoolConfig,
  own_policy: PolicyId,
  tx: Transaction,
) -> Bool {
  let Transaction { inputs, outputs, mint, extra_signatories, .. } = tx
  expect list.has(extra_signatories, cfg.operator)
  expect Some(_) = transaction.find_input(inputs, cfg.seed)
  expect [Pair(name, 1)] = mint |> assets.tokens(own_policy) |> dict.to_pairs()
  expect name == pool_token_name
  // The NFT starts life in a well-formed pool UTxO.
  is_pool_output(cfg, single_script_output(outputs, own_policy), own_policy)
}

/// Spend: checks shared by both redeemers, then the redeemer's own rule.
pub fn validate_spend(
  cfg: PoolConfig,
  action: PoolAction,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  expect Some(own_input) = transaction.find_input(tx.inputs, own_ref)
  let own_hash = script_hash_of(own_input)
  let in_out = own_input.output

  // A9-style: one pool input per transaction, and it is the genuine pool.
  expect single_script_input(tx.inputs, own_hash) == own_input
  expect assets.quantity_of(in_out.value, own_hash, pool_token_name) == 1

  // A13-style: exactly one continuing pool output, same full address, same
  // datum, well-formed.
  let out = single_script_output(tx.outputs, own_hash)
  expect out.address == in_out.address
  expect out.datum == in_out.datum
  expect is_pool_output(cfg, out, own_hash)

  when action is {
    Swap -> {
      // A4, A6: genuine, fresh oracle price.
      let (_, upper) = finite_bounds(tx.validity_range)
      let price = oracle.read_fresh(
        tx.reference_inputs,
        cfg.oracle_policy,
        cfg.oracle_name,
        cfg.max_oracle_age_ms,
        upper,
      )
      let value_of = fn(output: Output) {
        math.scaled_value(
          assets.lovelace_of(output.value),
          assets.quantity_of(output.value, cfg.tusd_policy, cfg.tusd_name),
          price.price_num,
          price.price_den,
        )
      }
      // A1, A15 for the pool: its exact value at the oracle price does not
      // decrease, so any rounding falls in the pool's favour.
      value_of(out) >= value_of(in_out)
    }
    // Only the operator moves liquidity in or out.
    ManageLiquidity -> list.has(tx.extra_signatories, cfg.operator)
  }
}
