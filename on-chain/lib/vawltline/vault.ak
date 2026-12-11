//// Vault validation logic. `validators/vault.ak` is a thin wrapper around it,
//// so the vault NFT policy id equals the vault script hash.
////
//// Each security check is tagged with the attack it defends against; see the
//// attack catalogue in spec/vault.md.

use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{ScriptHash, blake2b_256}
use aiken/interval.{Finite}
use aiken/primitive/bytearray
use cardano/address.{Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, ValidityRange,
}
use vawltline/math
use vawltline/types.{
  LiquidateBreach, OracleDatum, Payout, SettleExpired, Trade, VaultAction,
  VaultConfig, VaultDatum,
}

/// Minimum lovelace a vault UTxO must keep after a trade.
pub const min_vault_lovelace: Int = 2_000_000

/// The vault NFT name for a seed UTxO:
/// `blake2b_256(seed_tx_id ++ seed_index as 2 big-endian bytes)`.
pub fn vault_token_name(seed: OutputReference) -> AssetName {
  blake2b_256(
    bytearray.concat(
      seed.transaction_id,
      bytearray.from_int_big_endian(seed.output_index, 2),
    ),
  )
}

// ------------------------------- HELPERS -------------------------------------

fn is_at_script(output: Output, script: ScriptHash) -> Bool {
  output.address.payment_credential == Script(script)
}

fn tusd_of(cfg: VaultConfig, output: Output) -> Int {
  assets.quantity_of(output.value, cfg.tusd_policy, cfg.tusd_name)
}

/// Finite lower and upper bounds of a validity range; fails if either is open.
fn finite_bounds(range: ValidityRange) -> (Int, Int) {
  expect Finite(lower) = range.lower_bound.bound_type
  expect Finite(upper) = range.upper_bound.bound_type
  (lower, upper)
}

/// The genuine oracle's datum, read from a reference input, provided it is
/// fresh relative to `upper` (the validity range's upper bound).
fn read_oracle(
  cfg: VaultConfig,
  reference_inputs: List<Input>,
  upper: Int,
) -> OracleDatum {
  // A4: only a reference input holding the genuine oracle NFT (a script
  // parameter) counts as the oracle.
  expect Some(oracle_input) = list.find(
    reference_inputs,
    fn(input) {
      assets.quantity_of(input.output.value, cfg.oracle_policy, cfg.oracle_name) == 1
    },
  )
  expect InlineDatum(raw) = oracle_input.output.datum
  expect oracle: OracleDatum = raw
  expect oracle.price_num > 0 && oracle.price_den > 0
  // A6: the price was set no later than the end of the validity range, and
  // is at most `max_oracle_age_ms` old at that point.
  expect oracle.updated_at <= upper
  expect upper - oracle.updated_at <= cfg.max_oracle_age_ms
  oracle
}

/// Every asset in `output` is ADA, tUSD, or this vault's NFT.
fn holds_only_vault_assets(
  cfg: VaultConfig,
  output: Output,
  own_policy: PolicyId,
  vault_name: AssetName,
) -> Bool {
  list.all(
    assets.flatten(output.value),
    fn(entry) {
      let (policy, name, _) = entry
      policy == assets.ada_policy_id || policy == cfg.tusd_policy && name == cfg.tusd_name || policy == own_policy && name == vault_name
    },
  )
}

// ----------------------------- MINT: CREATE ----------------------------------

/// `CreateVault { seed }`: mint a new vault's NFT and lock its capital.
pub fn validate_create(
  seed: OutputReference,
  own_policy: PolicyId,
  tx: Transaction,
) -> Bool {
  let Transaction { inputs, outputs, mint, validity_range, .. } = tx

  // A8: the seed UTxO is spent here, so this name can be minted only once.
  expect Some(_) = transaction.find_input(inputs, seed)
  let name = vault_token_name(seed)

  // A8: exactly one token of this policy is minted, named from the seed.
  expect [Pair(minted_name, 1)] = mint
    |> assets.tokens(own_policy)
    |> dict.to_pairs()
  expect minted_name == name

  // A13: exactly one output at the vault script holds the new NFT.
  expect [vault_output] = list.filter(
    outputs,
    fn(output) {
      is_at_script(output, own_policy) && assets.quantity_of(
        output.value,
        own_policy,
        name,
      ) == 1
    },
  )

  // The datum is inline and well-formed.
  expect InlineDatum(raw) = vault_output.datum
  expect datum: VaultDatum = raw
  expect datum.vault_name == name

  // Datum sanity: floor < capital < target.
  expect datum.min_equity < datum.initial_equity
  expect datum.initial_equity < datum.target_equity
  expect
    datum.min_equity <= datum.restricted_equity && datum.restricted_equity <= datum.initial_equity
  expect datum.trader_split_bps > 0
  expect datum.trader_split_bps <= math.bps_denominator
  expect datum.payout_vest_duration_ms > 0
  expect datum.payout_recovery_delay_ms > 0

  // The challenge ends after this transaction's validity range.
  let (_, upper) = finite_bounds(validity_range)
  expect datum.expiry > upper

  // A12: the vault holds only ADA and its NFT, and its lovelace is exactly
  // the stated capital.
  expect
    assets.without_lovelace(vault_output.value) == assets.from_asset(
      own_policy,
      name,
      1,
    )
  expect assets.lovelace_of(vault_output.value) == datum.initial_equity
  expect datum.initial_equity >= min_vault_lovelace

  // No reference script on the vault UTxO.
  vault_output.reference_script == None
}

/// `BurnVault`: burn exactly one vault NFT. The NFT can only leave a vault
/// through a spend the vault validator approves.
pub fn validate_burn(own_policy: PolicyId, tx: Transaction) -> Bool {
  expect [Pair(_, -1)] = tx.mint |> assets.tokens(own_policy) |> dict.to_pairs()
  True
}

// -------------------------------- SPEND --------------------------------------

/// Checks shared by every vault spend, then the redeemer's own rules.
pub fn validate_spend(
  cfg: VaultConfig,
  datum: VaultDatum,
  action: VaultAction,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  expect Some(own_input) = transaction.find_input(tx.inputs, own_ref)
  let own_output = own_input.output
  expect Script(own_hash) = own_output.address.payment_credential

  // A9: exactly one input of the whole transaction is at the vault script,
  // so one output can never satisfy two vaults.
  expect [_] = list.filter(
    tx.inputs,
    fn(input) { is_at_script(input.output, own_hash) },
  )

  // A8: the input is a genuine vault: it holds this vault's NFT.
  expect assets.quantity_of(own_output.value, own_hash, datum.vault_name) == 1

  // The datum is inline.
  expect InlineDatum(_) = own_output.datum

  when action is {
    Trade -> validate_trade(cfg, datum, own_hash, own_output, tx)
    // Payout, LiquidateBreach and SettleExpired come in the next step.
    Payout -> fail @"Payout not implemented yet"
    LiquidateBreach -> fail @"LiquidateBreach not implemented yet"
    SettleExpired -> fail @"SettleExpired not implemented yet"
  }
}

// -------------------------------- TRADE --------------------------------------

/// `Trade`: the trader swaps the vault's ADA and tUSD at the genuine pool.
/// Value may change form, but never leave the vault.
pub fn validate_trade(
  cfg: VaultConfig,
  datum: VaultDatum,
  own_hash: ScriptHash,
  own_output: Output,
  tx: Transaction,
) -> Bool {
  let  
      Transaction {
        inputs,
        reference_inputs,
        outputs,
        validity_range,
        extra_signatories,
        ..
      }
    = tx

  // Only the trader can trade.
  expect list.has(extra_signatories, datum.trader)

  // A17: a narrow validity range, so the time the checks use is accurate.
  let (lower, upper) = finite_bounds(validity_range)
  expect upper - lower <= cfg.max_validity_width_ms
  // A16: no trading after expiry.
  expect upper <= datum.expiry

  // A4, A6: genuine, fresh oracle price.
  let oracle = read_oracle(cfg, reference_inputs, upper)

  // A7: the genuine pool is spent in this transaction.
  expect
    list.any(
      inputs,
      fn(input) {
        assets.quantity_of(input.output.value, cfg.pool_policy, cfg.pool_name) == 1
      },
    )

  // A1, A13: exactly one output goes back to the vault script.
  expect [vault_output] = list.filter(
    outputs,
    fn(output) { is_at_script(output, own_hash) },
  )

  // A1: same full address (payment and stake credentials).
  expect vault_output.address == own_output.address

  // A2: the datum is reproduced exactly, inline.
  expect vault_output.datum == own_output.datum

  expect vault_output.reference_script == None

  // A8: the vault NFT stays in the vault.
  expect assets.quantity_of(vault_output.value, own_hash, datum.vault_name) == 1

  // A12: nothing but ADA, tUSD and the vault NFT.
  expect holds_only_vault_assets(cfg, vault_output, own_hash, datum.vault_name)

  let in_ada = assets.lovelace_of(own_output.value)
  let in_tusd = tusd_of(cfg, own_output)
  let out_ada = assets.lovelace_of(vault_output.value)
  let out_tusd = tusd_of(cfg, vault_output)

  expect out_ada >= min_vault_lovelace

  // A1: value conservation at the oracle price, no haircut. Without it the
  // trader could move ADA to their own wallet and still pass the floor check.
  // The pool takes no fee, so the tolerance is zero.
  expect
    math.gross_value(out_ada, out_tusd, oracle.price_num, oracle.price_den) >= math.gross_value(
      in_ada,
      in_tusd,
      oracle.price_num,
      oracle.price_den,
    )

  // A3: equity after the trade stays at or above the floor.
  let equity_after = math.equity(
    out_ada,
    out_tusd,
    oracle.price_num,
    oracle.price_den,
    cfg.haircut_bps,
  )
  expect equity_after >= datum.min_equity

  // A18: in restricted mode the trader may only reduce tUSD.
  let equity_before = math.equity(
    in_ada,
    in_tusd,
    oracle.price_num,
    oracle.price_den,
    cfg.haircut_bps,
  )
  equity_before >= datum.restricted_equity || out_tusd <= in_tusd
}
