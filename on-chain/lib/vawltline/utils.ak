//// Small helpers shared by the Vawltline validators.

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite}
use cardano/address.{Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Input, Output, ValidityRange}

/// `output` is locked by the script `script` (any stake credential).
pub fn is_at_script(output: Output, script: ScriptHash) -> Bool {
  output.address.payment_credential == Script(script)
}

/// Finite lower and upper bounds of a validity range; fails if either is open.
pub fn finite_bounds(range: ValidityRange) -> (Int, Int) {
  expect Finite(lower) = range.lower_bound.bound_type
  expect Finite(upper) = range.upper_bound.bound_type
  (lower, upper)
}

/// The only input of the transaction locked by `script`. Fails if there are
/// none or several (stops one output satisfying several inputs).
pub fn single_script_input(inputs: List<Input>, script: ScriptHash) -> Input {
  expect [input] = list.filter(
    inputs,
    fn(input) { is_at_script(input.output, script) },
  )
  input
}

/// The only output of the transaction locked by `script`. Fails if there are
/// none or several.
pub fn single_script_output(outputs: List<Output>, script: ScriptHash) -> Output {
  expect [output] = list.filter(
    outputs,
    fn(output) { is_at_script(output, script) },
  )
  output
}

/// Every asset in `output` is ADA or one of the `allowed` (policy, name) pairs.
pub fn holds_only(output: Output, allowed: List<(PolicyId, AssetName)>) -> Bool {
  list.all(
    assets.flatten(output.value),
    fn(entry) {
      let (policy, name, _) = entry
      policy == assets.ada_policy_id || list.has(allowed, (policy, name))
    },
  )
}

/// The script hash locking `input`; fails if a key locks it.
pub fn script_hash_of(input: Input) -> ScriptHash {
  expect Script(hash) = input.output.address.payment_credential
  hash
}
