//// Fixtures shared by the oracle, pool and tUSD unit tests. Not used by any
//// validator.

use aiken/interval
use cardano/address.{Address, from_script, from_verification_key}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, ValidityRange,
}
use vawltline/types.{OracleDatum}

/// 1 ADA in lovelace.
pub const ada = 1_000_000

pub const oracle_hash =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

pub const pool_hash =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

pub const tusd_policy =
  #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

pub const other_policy =
  #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

pub const operator_key =
  #"33333333333333333333333333333333333333333333333333333333"

pub const user_key = #"77777777777777777777777777777777777777777777777777777777"

pub const other_stake =
  #"12121212121212121212121212121212121212121212121212121212"

/// Bounds of the validity range used by the good transactions: 5 minutes.
pub const lower = 1_000_000

pub const upper = 1_300_000

pub fn validity() -> ValidityRange {
  interval.between(lower, upper)
}

/// A distinct output reference per index.
pub fn ref(index: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"4444444444444444444444444444444444444444444444444444444444444444",
    output_index: index,
  }
}

/// The seed UTxO the one-shot policies are parameterised by.
pub fn seed() -> OutputReference {
  OutputReference {
    transaction_id: #"5555555555555555555555555555555555555555555555555555555555555555",
    output_index: 3,
  }
}

pub fn user_address() -> Address {
  from_verification_key(user_key)
}

pub fn wallet_input(r: OutputReference, owner: Address, value: Assets) -> Input {
  Input {
    output_reference: r,
    output: Output {
      address: owner,
      value,
      datum: NoDatum,
      reference_script: None,
    },
  }
}

pub fn wallet_output(owner: Address, value: Assets) -> Output {
  Output { address: owner, value, datum: NoDatum, reference_script: None }
}

/// The seed UTxO, owned by a wallet.
pub fn seed_input() -> Input {
  wallet_input(seed(), user_address(), assets.from_lovelace(100 * ada))
}

/// An oracle UTxO holding an "ORACLE" NFT under `policy` with the given price.
pub fn oracle_utxo(
  policy: ByteArray,
  price_num: Int,
  price_den: Int,
  updated_at: Int,
) -> Output {
  Output {
    address: from_script(oracle_hash),
    value: assets.from_lovelace(2 * ada) |> assets.add(policy, "ORACLE", 1),
    datum: InlineDatum(OracleDatum { price_num, price_den, updated_at }),
    reference_script: None,
  }
}

/// The genuine oracle as a reference input: 2 lovelace per tUSD unit.
pub fn oracle_ref_input(updated_at: Int) -> Input {
  Input {
    output_reference: ref(90),
    output: oracle_utxo(oracle_hash, 2, 1, updated_at),
  }
}
