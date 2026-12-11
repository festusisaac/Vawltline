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
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{InlineDatum, Output, OutputReference, Transaction}
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use vawltline/math
use vawltline/oracle
use vawltline/types.{
  LiquidateBreach, Payout, SettleExpired, Trade, VaultAction, VaultConfig,
  VaultDatum,
}
use vawltline/utils.{finite_bounds, holds_only, is_at_script}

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

fn tusd_of(cfg: VaultConfig, output: Output) -> Int {
  assets.quantity_of(output.value, cfg.tusd_policy, cfg.tusd_name)
}

/// Total quantity of an asset paid to `address` across all outputs.
fn paid_to(
  outputs: List<Output>,
  address: Address,
  policy: PolicyId,
  name: AssetName,
) -> Int {
  list.foldl(
    outputs,
    0,
    fn(output, total) {
      if output.address == address {
        total + assets.quantity_of(output.value, policy, name)
      } else {
        total
      }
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
    Payout -> validate_payout(cfg, datum, own_hash, own_output, tx)
    LiquidateBreach ->
      validate_liquidate(cfg, datum, own_hash, own_output, tx)
    SettleExpired -> validate_settle(cfg, datum, own_hash, own_output, tx)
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
  let price = oracle.read_fresh(
    reference_inputs,
    cfg.oracle_policy,
    cfg.oracle_name,
    cfg.max_oracle_age_ms,
    upper,
  )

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
  expect
    holds_only(
      vault_output,
      [(cfg.tusd_policy, cfg.tusd_name), (own_hash, datum.vault_name)],
    )

  let in_ada = assets.lovelace_of(own_output.value)
  let in_tusd = tusd_of(cfg, own_output)
  let out_ada = assets.lovelace_of(vault_output.value)
  let out_tusd = tusd_of(cfg, vault_output)

  expect out_ada >= min_vault_lovelace

  // A1: value conservation at the oracle price, no haircut. Without it the
  // trader could move ADA to their own wallet and still pass the floor check.
  // The pool takes no fee, so the tolerance is zero.
  expect
    math.gross_value(out_ada, out_tusd, price.price_num, price.price_den) >= math.gross_value(
      in_ada,
      in_tusd,
      price.price_num,
      price.price_den,
    )

  // A3: equity after the trade stays at or above the floor.
  let equity_after = math.equity(
    out_ada,
    out_tusd,
    price.price_num,
    price.price_den,
    cfg.haircut_bps,
  )
  expect equity_after >= datum.min_equity

  // A18: in restricted mode the trader may only reduce tUSD.
  let equity_before = math.equity(
    in_ada,
    in_tusd,
    price.price_num,
    price.price_den,
    cfg.haircut_bps,
  )
  equity_before >= datum.restricted_equity || out_tusd <= in_tusd
}

// ------------------------------- CLOSING -------------------------------------

/// Every closing redeemer: the vault NFT is burned and nothing goes back to
/// the vault script.
fn closes_vault(datum: VaultDatum, own_hash: ScriptHash, tx: Transaction) -> Bool {
  // A8: exactly this vault's NFT is burned, once.
  expect [Pair(burned_name, -1)] =
    tx.mint |> assets.tokens(own_hash) |> dict.to_pairs()
  expect burned_name == datum.vault_name
  // A13: no continuing vault output.
  list.all(tx.outputs, fn(output) { !is_at_script(output, own_hash) })
}

/// Everything in the vault, ADA and tUSD as they are, goes to the funder.
fn returns_all_to_funder(
  cfg: VaultConfig,
  datum: VaultDatum,
  own_output: Output,
  tx: Transaction,
) -> Bool {
  let ada = assets.lovelace_of(own_output.value)
  let tusd = tusd_of(cfg, own_output)
  paid_to(tx.outputs, datum.funder, assets.ada_policy_id, assets.ada_asset_name) >= ada && paid_to(
    tx.outputs,
    datum.funder,
    cfg.tusd_policy,
    cfg.tusd_name,
  ) >= tusd
}

/// The profit split of an ADA-only vault holding `ada` lovelace: the trader's
/// share is locked in contracts-library Linear Vesting, the funder is paid
/// the rest.
fn pays_out_split(
  cfg: VaultConfig,
  datum: VaultDatum,
  ada: Int,
  tx: Transaction,
) -> Bool {
  // A15: the trader's share rounds down; the funder gets the remainder.
  let share =
    math.trader_share(ada - datum.initial_equity, datum.trader_split_bps)
  let funder_amount = ada - share
  let (lower, upper) = finite_bounds(tx.validity_range)

  // A14: exactly one output to the vesting validator, at its plain script
  // address (no stake credential).
  expect [vesting_output] =
    list.filter(
      tx.outputs,
      fn(output) { is_at_script(output, cfg.vesting_script_hash) },
    )
  expect
    vesting_output.address == Address {
      payment_credential: Script(cfg.vesting_script_hash),
      stake_credential: None,
    }
  expect vesting_output.reference_script == None

  // A14: the vesting datum is exactly the one the vault dictates: the trader
  // is the beneficiary, the funder the locker, the share in lovelace, and the
  // schedule starts inside the validity range.
  expect InlineDatum(raw) = vesting_output.datum
  expect vesting: VestingDatum = raw
  let start = vesting.start_time
  expect lower <= start && start <= upper
  let end = start + datum.payout_vest_duration_ms
  let expected: Data =
    VestingDatum {
      beneficiary: VerificationKey(datum.trader),
      locker: datum.funder_credential,
      vesting: [
        VestedAsset {
          policy: assets.ada_policy_id,
          name: assets.ada_asset_name,
          total: share,
        },
      ],
      start_time: start,
      end_time: end,
      recovery_time: end + datum.payout_recovery_delay_ms,
    }
  expect raw == expected

  // A14: the vesting output really holds the share, in ADA only.
  expect assets.lovelace_of(vesting_output.value) >= share
  expect holds_only(vesting_output, [])

  // The funder receives the capital and their part of the profit.
  paid_to(tx.outputs, datum.funder, assets.ada_policy_id, assets.ada_asset_name) >= funder_amount
}

/// `Payout` (anyone): the profit target is reached with an ADA-only vault.
pub fn validate_payout(
  cfg: VaultConfig,
  datum: VaultDatum,
  own_hash: ScriptHash,
  own_output: Output,
  tx: Transaction,
) -> Bool {
  // A10: no paper profits: the vault holds no tUSD.
  expect tusd_of(cfg, own_output) == 0
  let ada = assets.lovelace_of(own_output.value)
  expect ada >= datum.target_equity
  expect closes_vault(datum, own_hash, tx)
  pays_out_split(cfg, datum, ada, tx)
}

/// `LiquidateBreach` (anyone): equity is below the floor at a genuine, fresh
/// oracle price; everything goes to the funder.
pub fn validate_liquidate(
  cfg: VaultConfig,
  datum: VaultDatum,
  own_hash: ScriptHash,
  own_output: Output,
  tx: Transaction,
) -> Bool {
  // A4, A6, A11: genuine fresh price, and the vault really is in breach.
  let (_, upper) = finite_bounds(tx.validity_range)
  let price =
    oracle.read_fresh(
      tx.reference_inputs,
      cfg.oracle_policy,
      cfg.oracle_name,
      cfg.max_oracle_age_ms,
      upper,
    )
  let equity =
    math.equity(
      assets.lovelace_of(own_output.value),
      tusd_of(cfg, own_output),
      price.price_num,
      price.price_den,
      cfg.haircut_bps,
    )
  expect equity < datum.min_equity
  expect closes_vault(datum, own_hash, tx)
  returns_all_to_funder(cfg, datum, own_output, tx)
}

/// `SettleExpired` (anyone): after expiry, an ADA-only vault in profit is
/// split as in `Payout`; any other vault goes back to the funder.
pub fn validate_settle(
  cfg: VaultConfig,
  datum: VaultDatum,
  own_hash: ScriptHash,
  own_output: Output,
  tx: Transaction,
) -> Bool {
  // The challenge is over for the whole validity range.
  expect Finite(lower) = tx.validity_range.lower_bound.bound_type
  expect lower > datum.expiry
  expect closes_vault(datum, own_hash, tx)
  let ada = assets.lovelace_of(own_output.value)
  if tusd_of(cfg, own_output) == 0 && ada > datum.initial_equity {
    pays_out_split(cfg, datum, ada, tx)
  } else {
    returns_all_to_funder(cfg, datum, own_output, tx)
  }
}
