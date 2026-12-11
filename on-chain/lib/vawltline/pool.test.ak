//// Unit tests for the swap pool: a known-good mint, swap and liquidity
//// change, then one failing variant per rule.

use aiken/interval
use cardano/address.{from_script}
use cardano/assets.{Assets}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, NoDatum, Output, Transaction, placeholder,
}
use vawltline/pool.{pool_token_name, validate_mint, validate_spend}
use vawltline/test_kit.{
  ada, lower, operator_key, oracle_hash, oracle_ref_input, oracle_utxo,
  other_policy, other_stake, pool_hash, ref, seed, seed_input, tusd_policy,
  upper, user_address, user_key, validity, wallet_input, wallet_output,
}
use vawltline/types.{ManageLiquidity, PoolConfig, Swap}

fn cfg() -> PoolConfig {
  PoolConfig {
    operator: operator_key,
    seed: seed(),
    oracle_policy: oracle_hash,
    oracle_name: "ORACLE",
    tusd_policy,
    tusd_name: "tUSD",
    max_oracle_age_ms: 600_000,
  }
}

fn nft() -> Assets {
  assets.from_asset(pool_hash, pool_token_name, 1)
}

/// A pool value: `lovelace` + `tusd` base units + the pool NFT.
fn pool_value(lovelace: Int, tusd: Int) -> Assets {
  assets.from_lovelace(lovelace)
    |> assets.add(tusd_policy, "tUSD", tusd)
    |> assets.merge(nft())
}

fn pool_out(value: Assets) -> Output {
  Output {
    address: from_script(pool_hash),
    value,
    datum: InlineDatum(Void),
    reference_script: None,
  }
}

fn pool_in(value: Assets) -> Input {
  Input { output_reference: ref(0), output: pool_out(value) }
}

// ------------------------------- MINT ----------------------------------------

fn good_mint_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [seed_input()],
    outputs: [pool_out(pool_value(50 * ada, 25_000_000))],
    mint: nft(),
    extra_signatories: [operator_key],
  }
}

fn mint(tx: Transaction) -> Bool {
  validate_mint(cfg(), pool_hash, tx)
}

test mint_ok() {
  mint(good_mint_tx())
}

test mint_fails_without_operator() fail {
  mint(Transaction { ..good_mint_tx(), extra_signatories: [user_key] })
}

test mint_fails_without_seed() fail {
  mint(Transaction { ..good_mint_tx(), inputs: [] })
}

test mint_fails_minting_two() fail {
  mint(
    Transaction {
      ..good_mint_tx(),
      mint: assets.from_asset(pool_hash, pool_token_name, 2),
    },
  )
}

test mint_fails_with_other_name() fail {
  mint(
    Transaction { ..good_mint_tx(), mint: assets.from_asset(pool_hash, "X", 1) },
  )
}

test mint_fails_nft_not_at_pool() fail {
  mint(
    Transaction {
      ..good_mint_tx(),
      outputs: [wallet_output(user_address(), pool_value(50 * ada, 0))],
    },
  )
}

test mint_fails_without_inline_datum() fail {
  mint(
    Transaction {
      ..good_mint_tx(),
      outputs: [Output { ..pool_out(pool_value(50 * ada, 0)), datum: NoDatum }],
    },
  )
}

test mint_fails_with_foreign_token() fail {
  mint(
    Transaction {
      ..good_mint_tx(),
      outputs: [
        pool_out(pool_value(50 * ada, 0) |> assets.add(other_policy, "junk", 1)),
      ],
    },
  )
}

// ------------------------------- SWAP ----------------------------------------

/// Pool before every swap: 50_000 ADA + 25_000_000_000 tUSD units.
fn start() -> Assets {
  pool_value(50_000 * ada, 25_000_000_000)
}

/// A swap: the pool goes from `start()` to `after`; the genuine oracle (2
/// lovelace per unit, 100 s old) is referenced; anyone may submit.
fn swap_tx(after: Assets) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      pool_in(start()),
      wallet_input(ref(1), user_address(), assets.from_lovelace(2_000 * ada)),
    ],
    reference_inputs: [oracle_ref_input(1_200_000)],
    outputs: [pool_out(after)],
    validity_range: validity(),
  }
}

fn swap(tx: Transaction) -> Bool {
  validate_spend(cfg(), Swap, ref(0), tx)
}

// The user pays 1_000 ADA for 500_000_000 units (exactly the oracle price).
test swap_ok_user_buys_tusd() {
  swap(swap_tx(pool_value(51_000 * ada, 24_500_000_000)))
}

// The user sells 500_000_000 units for 1_000 ADA.
test swap_ok_user_sells_tusd() {
  swap(swap_tx(pool_value(49_000 * ada, 25_500_000_000)))
}

test swap_ok_pool_gains() {
  swap(swap_tx(pool_value(51_000 * ada, 24_600_000_000)))
}

// A1 for the pool: it gives 1 unit too many.
test swap_fails_pool_loses_value() fail {
  swap(swap_tx(pool_value(51_000 * ada, 24_499_999_999)))
}

// A15: at 1/3 lovelace per unit, the pool buys 2 units (worth 2/3 lovelace)
// for 1 lovelace. Rounding down would call that even; the exact check rejects
// it.
test swap_fails_rounding_against_pool() fail {
  let tx = Transaction {
    ..swap_tx(pool_value(50_000 * ada - 1, 25_000_000_002)),
    reference_inputs: [
      Input {
        output_reference: ref(90),
        output: oracle_utxo(oracle_hash, 1, 3, 1_200_000),
      },
    ],
  }
  swap(tx)
}

// A15, pass side: the pool sells 2 units for 1 lovelace at 1/3: it gains 1/3.
test swap_ok_rounding_for_pool() {
  let tx = Transaction {
    ..swap_tx(pool_value(50_000 * ada + 1, 24_999_999_998)),
    reference_inputs: [
      Input {
        output_reference: ref(90),
        output: oracle_utxo(oracle_hash, 1, 3, 1_200_000),
      },
    ],
  }
  swap(tx)
}

// A4: no oracle.
test swap_fails_without_oracle() fail {
  swap(
    Transaction {
      ..swap_tx(pool_value(51_000 * ada, 24_500_000_000)),
      reference_inputs: [],
    },
  )
}

// A4: an oracle NFT under another policy.
test swap_fails_counterfeit_oracle() fail {
  swap(
    Transaction {
      ..swap_tx(pool_value(51_000 * ada, 24_500_000_000)),
      reference_inputs: [
        Input {
          output_reference: ref(90),
          output: oracle_utxo(other_policy, 2, 1, 1_200_000),
        },
      ],
    },
  )
}

// A6: the price is 1 ms older than allowed.
test swap_fails_stale_oracle() fail {
  swap(
    Transaction {
      ..swap_tx(pool_value(51_000 * ada, 24_500_000_000)),
      reference_inputs: [oracle_ref_input(upper - 600_001)],
    },
  )
}

test swap_fails_unbounded_range() fail {
  swap(
    Transaction {
      ..swap_tx(pool_value(51_000 * ada, 24_500_000_000)),
      validity_range: interval.after(lower),
    },
  )
}

// The genuine pool only: the input must hold the pool NFT.
test swap_fails_input_without_nft() fail {
  swap(
    Transaction {
      ..swap_tx(pool_value(51_000 * ada, 24_500_000_000)),
      inputs: [
        Input {
          output_reference: ref(0),
          output: pool_out(assets.from_lovelace(50_000 * ada)),
        },
      ],
    },
  )
}

test swap_fails_two_pool_inputs() fail {
  swap(
    Transaction {
      ..swap_tx(pool_value(51_000 * ada, 24_500_000_000)),
      inputs: [
        pool_in(start()),
        Input {
          output_reference: ref(2),
          output: pool_out(assets.from_lovelace(10 * ada)),
        },
      ],
    },
  )
}

test swap_fails_nft_leaves() fail {
  swap(
    Transaction {
      ..swap_tx(pool_value(51_000 * ada, 24_500_000_000)),
      outputs: [
        pool_out(
          assets.from_lovelace(51_000 * ada)
            |> assets.add(tusd_policy, "tUSD", 24_500_000_000),
        ),
        wallet_output(user_address(), nft()),
      ],
    },
  )
}

test swap_fails_two_pool_outputs() fail {
  swap(
    Transaction {
      ..swap_tx(pool_value(51_000 * ada, 24_500_000_000)),
      outputs: [
        pool_out(pool_value(51_000 * ada, 24_500_000_000)),
        pool_out(assets.from_lovelace(2 * ada)),
      ],
    },
  )
}

test swap_fails_changed_address() fail {
  swap(
    Transaction {
      ..swap_tx(pool_value(51_000 * ada, 24_500_000_000)),
      outputs: [
        Output {
          ..pool_out(pool_value(51_000 * ada, 24_500_000_000)),
          address: from_script(pool_hash)
            |> address.with_delegation_key(other_stake),
        },
      ],
    },
  )
}

test swap_fails_changed_datum() fail {
  swap(
    Transaction {
      ..swap_tx(pool_value(51_000 * ada, 24_500_000_000)),
      outputs: [
        Output {
          ..pool_out(pool_value(51_000 * ada, 24_500_000_000)),
          datum: DatumHash(
            #"9999999999999999999999999999999999999999999999999999999999999999",
          ),
        },
      ],
    },
  )
}

test swap_fails_with_foreign_token() fail {
  swap(
    swap_tx(
      pool_value(51_000 * ada, 24_500_000_000)
        |> assets.add(other_policy, "junk", 1),
    ),
  )
}

test swap_fails_with_reference_script() fail {
  swap(
    Transaction {
      ..swap_tx(pool_value(51_000 * ada, 24_500_000_000)),
      outputs: [
        Output {
          ..pool_out(pool_value(51_000 * ada, 24_500_000_000)),
          reference_script: Some(pool_hash),
        },
      ],
    },
  )
}

// -------------------------- MANAGE LIQUIDITY ---------------------------------

/// The operator withdraws 10_000 ADA (no oracle needed).
fn withdraw_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [pool_in(start())],
    outputs: [
      pool_out(pool_value(40_000 * ada, 25_000_000_000)),
      wallet_output(user_address(), assets.from_lovelace(10_000 * ada)),
    ],
    extra_signatories: [operator_key],
  }
}

fn manage(tx: Transaction) -> Bool {
  validate_spend(cfg(), ManageLiquidity, ref(0), tx)
}

test manage_ok_withdraw() {
  manage(withdraw_tx())
}

test manage_ok_deposit_tusd() {
  manage(
    Transaction {
      ..withdraw_tx(),
      outputs: [pool_out(pool_value(50_000 * ada, 30_000_000_000))],
    },
  )
}

test manage_fails_without_operator() fail {
  manage(Transaction { ..withdraw_tx(), extra_signatories: [user_key] })
}

test manage_fails_nft_leaves() fail {
  manage(
    Transaction {
      ..withdraw_tx(),
      outputs: [wallet_output(user_address(), start())],
    },
  )
}

test manage_fails_with_foreign_token() fail {
  manage(
    Transaction {
      ..withdraw_tx(),
      outputs: [pool_out(start() |> assets.add(other_policy, "junk", 1))],
    },
  )
}
