//// Unit tests for the mock oracle: a known-good mint and update, then one
//// failing variant per rule.

use aiken/interval
use cardano/address.{from_script}
use cardano/assets
use cardano/transaction.{
  DatumHash, InlineDatum, Input, Output, Transaction, placeholder,
}
use vawltline/oracle.{oracle_token_name, validate_mint, validate_update}
use vawltline/test_kit.{
  ada, lower, operator_key, oracle_hash, oracle_utxo, other_policy, other_stake,
  ref, seed, seed_input, upper, user_address, user_key, validity, wallet_output,
}
use vawltline/types.{OracleConfig, OracleDatum}

fn cfg() -> OracleConfig {
  OracleConfig { operator: operator_key, seed: seed() }
}

fn nft() {
  assets.from_asset(oracle_hash, oracle_token_name, 1)
}

/// A new oracle output: price 2/1 stamped at `updated_at`.
fn oracle_out(updated_at: Int) -> Output {
  oracle_utxo(oracle_hash, 2, 1, updated_at)
}

fn with_datum(output: Output, datum: OracleDatum) -> Output {
  Output { ..output, datum: InlineDatum(datum) }
}

// ------------------------------- MINT ----------------------------------------

fn good_mint_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [seed_input()],
    outputs: [
      oracle_out(1_100_000),
      wallet_output(user_address(), assets.from_lovelace(90 * ada)),
    ],
    mint: nft(),
    validity_range: validity(),
    extra_signatories: [operator_key],
  }
}

fn mint(tx: Transaction) -> Bool {
  validate_mint(cfg(), oracle_hash, tx)
}

test mint_ok() {
  mint(good_mint_tx())
}

test mint_fails_without_operator() fail {
  mint(Transaction { ..good_mint_tx(), extra_signatories: [user_key] })
}

// One-shot: the seed must be spent.
test mint_fails_without_seed() fail {
  mint(Transaction { ..good_mint_tx(), inputs: [] })
}

test mint_fails_minting_two() fail {
  mint(
    Transaction {
      ..good_mint_tx(),
      mint: assets.from_asset(oracle_hash, oracle_token_name, 2),
    },
  )
}

test mint_fails_with_other_name() fail {
  mint(
    Transaction {
      ..good_mint_tx(),
      mint: assets.from_asset(oracle_hash, "FAKE", 1),
    },
  )
}

test mint_fails_burning() fail {
  mint(
    Transaction {
      ..good_mint_tx(),
      mint: assets.from_asset(oracle_hash, oracle_token_name, -1),
    },
  )
}

test mint_fails_nft_not_at_oracle() fail {
  mint(
    Transaction {
      ..good_mint_tx(),
      outputs: [wallet_output(user_address(), oracle_out(1_100_000).value)],
    },
  )
}

test mint_fails_two_oracle_outputs() fail {
  mint(
    Transaction {
      ..good_mint_tx(),
      outputs: [
        oracle_out(1_100_000),
        Output { ..oracle_out(1_100_000), value: assets.from_lovelace(2 * ada) },
      ],
    },
  )
}

test mint_fails_with_zero_price() fail {
  mint(
    Transaction {
      ..good_mint_tx(),
      outputs: [
        with_datum(
          oracle_out(1_100_000),
          OracleDatum { price_num: 0, price_den: 1, updated_at: 1_100_000 },
        ),
      ],
    },
  )
}

test mint_fails_timestamp_outside_range() fail {
  mint(Transaction { ..good_mint_tx(), outputs: [oracle_out(upper + 1)] })
}

// ------------------------------ UPDATE ---------------------------------------

/// The oracle being updated: price 2/1 set at 900_000.
fn oracle_input() -> Input {
  Input { output_reference: ref(0), output: oracle_out(900_000) }
}

/// Update to price 3/1 at 1_100_000.
fn new_oracle_out() -> Output {
  with_datum(
    oracle_out(1_100_000),
    OracleDatum { price_num: 3, price_den: 1, updated_at: 1_100_000 },
  )
}

fn good_update_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [oracle_input()],
    outputs: [new_oracle_out()],
    validity_range: validity(),
    extra_signatories: [operator_key],
  }
}

fn update(tx: Transaction) -> Bool {
  validate_update(cfg(), ref(0), tx)
}

test update_ok() {
  update(good_update_tx())
}

test update_ok_timestamp_at_lower_bound() {
  update(
    Transaction {
      ..good_update_tx(),
      outputs: [
        with_datum(
          new_oracle_out(),
          OracleDatum { price_num: 3, price_den: 1, updated_at: lower },
        ),
      ],
    },
  )
}

test update_fails_without_operator() fail {
  update(Transaction { ..good_update_tx(), extra_signatories: [user_key] })
}

// Only the genuine oracle (holding the NFT) can be updated.
test update_fails_input_without_nft() fail {
  update(
    Transaction {
      ..good_update_tx(),
      inputs: [
        Input {
          output_reference: ref(0),
          output: Output {
            ..oracle_out(900_000),
            value: assets.from_lovelace(2 * ada),
          },
        },
      ],
    },
  )
}

test update_fails_two_oracle_inputs() fail {
  update(
    Transaction {
      ..good_update_tx(),
      inputs: [
        oracle_input(),
        Input {
          output_reference: ref(1),
          output: Output {
            ..oracle_out(900_000),
            value: assets.from_lovelace(2 * ada),
          },
        },
      ],
    },
  )
}

test update_fails_without_continuing_output() fail {
  update(
    Transaction {
      ..good_update_tx(),
      outputs: [wallet_output(user_address(), new_oracle_out().value)],
    },
  )
}

test update_fails_nft_leaves() fail {
  update(
    Transaction {
      ..good_update_tx(),
      outputs: [
        Output { ..new_oracle_out(), value: assets.from_lovelace(2 * ada) },
        wallet_output(user_address(), nft()),
      ],
    },
  )
}

test update_fails_two_oracle_outputs() fail {
  update(
    Transaction {
      ..good_update_tx(),
      outputs: [
        new_oracle_out(),
        Output { ..new_oracle_out(), value: assets.from_lovelace(2 * ada) },
      ],
    },
  )
}

test update_fails_changed_address() fail {
  update(
    Transaction {
      ..good_update_tx(),
      outputs: [
        Output {
          ..new_oracle_out(),
          address: from_script(oracle_hash)
            |> address.with_delegation_key(other_stake),
        },
      ],
    },
  )
}

test update_fails_with_datum_hash() fail {
  update(
    Transaction {
      ..good_update_tx(),
      outputs: [
        Output {
          ..new_oracle_out(),
          datum: DatumHash(
            #"9999999999999999999999999999999999999999999999999999999999999999",
          ),
        },
      ],
    },
  )
}

test update_fails_zero_numerator() fail {
  update(
    Transaction {
      ..good_update_tx(),
      outputs: [
        with_datum(
          new_oracle_out(),
          OracleDatum { price_num: 0, price_den: 1, updated_at: 1_100_000 },
        ),
      ],
    },
  )
}

test update_fails_zero_denominator() fail {
  update(
    Transaction {
      ..good_update_tx(),
      outputs: [
        with_datum(
          new_oracle_out(),
          OracleDatum { price_num: 3, price_den: 0, updated_at: 1_100_000 },
        ),
      ],
    },
  )
}

test update_fails_timestamp_before_range() fail {
  update(
    Transaction {
      ..good_update_tx(),
      outputs: [
        with_datum(
          new_oracle_out(),
          OracleDatum { price_num: 3, price_den: 1, updated_at: lower - 1 },
        ),
      ],
    },
  )
}

test update_fails_timestamp_after_range() fail {
  update(
    Transaction {
      ..good_update_tx(),
      outputs: [
        with_datum(
          new_oracle_out(),
          OracleDatum { price_num: 3, price_den: 1, updated_at: upper + 1 },
        ),
      ],
    },
  )
}

test update_fails_unbounded_range() fail {
  update(
    Transaction { ..good_update_tx(), validity_range: interval.after(lower) },
  )
}

test update_fails_with_foreign_token() fail {
  update(
    Transaction {
      ..good_update_tx(),
      outputs: [
        Output {
          ..new_oracle_out(),
          value: new_oracle_out().value |> assets.add(other_policy, "junk", 1),
        },
      ],
    },
  )
}

test update_fails_with_reference_script() fail {
  update(
    Transaction {
      ..good_update_tx(),
      outputs: [
        Output { ..new_oracle_out(), reference_script: Some(oracle_hash) },
      ],
    },
  )
}
