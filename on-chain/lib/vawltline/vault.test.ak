//// Unit tests for the vault: one known-good transaction per redeemer, then
//// one failing variant per rule that changes exactly one thing. Attack IDs
//// refer to the catalogue in spec/vault.md.

use aiken/interval
use cardano/address.{Address, from_script, from_verification_key}
use cardano/assets.{Assets}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  placeholder,
}
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use vawltline/types.{
  LiquidateBreach, OracleDatum, Payout, SettleExpired, Trade, VaultConfig,
  VaultDatum,
}
use vawltline/vault.{
  validate_burn, validate_create, validate_spend, vault_token_name,
}

// ------------------------------- FIXTURES ------------------------------------

const vault_hash = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const oracle_policy =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const pool_policy = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const tusd_policy = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const other_policy = #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

const vesting_hash = #"22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1"

const funder_key = #"11111111111111111111111111111111111111111111111111111111"

const funder_stake = #"12121212121212121212121212121212121212121212121212121212"

const trader_key = #"77777777777777777777777777777777777777777777777777777777"

const oracle_name = "ORACLE"

const pool_name = "POOL"

const tusd_name = "tUSD"

/// 1 ADA.
const ada = 1_000_000

/// Validity range used by the good transactions: 5 minutes.
const lower = 1_000_000

const upper = 1_300_000

fn cfg() -> VaultConfig {
  VaultConfig {
    oracle_policy,
    oracle_name,
    pool_policy,
    pool_name,
    tusd_policy,
    tusd_name,
    vesting_script_hash: vesting_hash,
    haircut_bps: 500,
    max_oracle_age_ms: 600_000,
    max_validity_width_ms: 600_000,
  }
}

fn seed() -> OutputReference {
  OutputReference {
    transaction_id: #"5555555555555555555555555555555555555555555555555555555555555555",
    output_index: 3,
  }
}

fn vault_name() -> ByteArray {
  vault_token_name(seed())
}

fn funder_address() -> Address {
  from_verification_key(funder_key)
}

fn trader_address() -> Address {
  from_verification_key(trader_key)
}

/// The vault address carries a stake credential, so tests can tell a
/// "same payment credential" output from a "same full address" one.
fn vault_address() -> Address {
  from_script(vault_hash) |> address.with_delegation_key(funder_stake)
}

/// A 10_000 ADA vault: floor 9_000, target 11_000, 80% to the trader.
fn datum() -> VaultDatum {
  VaultDatum {
    funder: funder_address(),
    funder_credential: address.VerificationKey(funder_key),
    trader: trader_key,
    initial_equity: 10_000 * ada,
    min_equity: 9_000 * ada,
    restricted_equity: 9_000 * ada,
    target_equity: 11_000 * ada,
    trader_split_bps: 8_000,
    expiry: 100_000_000,
    payout_vest_duration_ms: 300_000,
    payout_recovery_delay_ms: 600_000,
    vault_name: vault_name(),
  }
}

fn nft() -> Assets {
  assets.from_asset(vault_hash, vault_name(), 1)
}

/// A vault value: `lovelace` + `tusd` base units + the vault NFT.
fn vault_value(lovelace: Int, tusd: Int) -> Assets {
  assets.from_lovelace(lovelace)
    |> assets.add(tusd_policy, tusd_name, tusd)
    |> assets.merge(nft())
}

fn vault_output_with(d: VaultDatum, value: Assets) -> Output {
  Output {
    address: vault_address(),
    value,
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn vault_ref() -> OutputReference {
  OutputReference {
    transaction_id: #"6666666666666666666666666666666666666666666666666666666666666666",
    output_index: 0,
  }
}

fn vault_input_with(d: VaultDatum, value: Assets) -> Input {
  Input { output_reference: vault_ref(), output: vault_output_with(d, value) }
}

fn wallet_input(ref: OutputReference, owner: Address, value: Assets) -> Input {
  Input {
    output_reference: ref,
    output: Output {
      address: owner,
      value,
      datum: NoDatum,
      reference_script: None,
    },
  }
}

fn wallet_output(owner: Address, value: Assets) -> Output {
  Output { address: owner, value, datum: NoDatum, reference_script: None }
}

/// Price: 2 lovelace per tUSD base unit, set at `updated_at`.
fn oracle_input_at(policy: ByteArray, updated_at: Int) -> Input {
  Input {
    output_reference: OutputReference {
      transaction_id: #"7777777777777777777777777777777777777777777777777777777777777777",
      output_index: 0,
    },
    output: Output {
      address: from_script(oracle_policy),
      value: assets.from_lovelace(2 * ada)
        |> assets.add(policy, oracle_name, 1),
      datum: InlineDatum(OracleDatum { price_num: 2, price_den: 1, updated_at }),
      reference_script: None,
    },
  }
}

fn oracle_input() -> Input {
  oracle_input_at(oracle_policy, 999_000)
}

fn pool_input_named(name: ByteArray) -> Input {
  wallet_input(
    OutputReference {
      transaction_id: #"8888888888888888888888888888888888888888888888888888888888888888",
      output_index: 0,
    },
    from_script(pool_policy),
    assets.from_lovelace(50_000 * ada)
      |> assets.add(tusd_policy, tusd_name, 25_000_000_000)
      |> assets.add(pool_policy, name, 1),
  )
}

fn pool_input() -> Input {
  pool_input_named(pool_name)
}

// --------------------------- CREATE FIXTURES ---------------------------------

fn seed_input() -> Input {
  wallet_input(seed(), funder_address(), assets.from_lovelace(10_005 * ada))
}

fn create_output_with(d: VaultDatum, value: Assets) -> Output {
  vault_output_with(d, value)
}

fn create_tx_with(outputs: List<Output>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [seed_input()],
    outputs,
    mint: nft(),
    validity_range: interval.between(lower, upper),
  }
}

fn good_create_tx() -> Transaction {
  create_tx_with(
    [
      create_output_with(datum(), vault_value(10_000 * ada, 0)),
      wallet_output(funder_address(), assets.from_lovelace(4 * ada)),
    ],
  )
}

/// A create transaction whose vault output carries datum `d` instead.
fn create_tx_with_datum(d: VaultDatum) -> Transaction {
  create_tx_with(
    [
      create_output_with(
        d,
        assets.from_lovelace(d.initial_equity) |> assets.merge(nft()),
      ),
    ],
  )
}

fn create(tx: Transaction) -> Bool {
  validate_create(seed(), vault_hash, tx)
}

// ---------------------------- CREATE: PASS -----------------------------------

test create_ok() {
  create(good_create_tx())
}

test create_ok_restricted_mode_in_use() {
  create(
    create_tx_with_datum(
      VaultDatum { ..datum(), restricted_equity: 9_500 * ada },
    ),
  )
}

// ---------------------------- CREATE: FAIL -----------------------------------

// A8: the seed UTxO is not spent.
test create_fails_without_seed() fail {
  create(Transaction { ..good_create_tx(), inputs: [] })
}

// A8: two tokens with the seed-derived name.
test create_fails_minting_two() fail {
  create(
    Transaction {
      ..good_create_tx(),
      mint: assets.from_asset(vault_hash, vault_name(), 2),
    },
  )
}

// A8: a name not derived from the seed.
test create_fails_with_wrong_name() fail {
  let d = VaultDatum { ..datum(), vault_name: "fake" }
  create(
    Transaction {
      ..create_tx_with(
        [
          create_output_with(
            d,
            assets.from_lovelace(10_000 * ada)
              |> assets.add(vault_hash, "fake", 1),
          ),
        ],
      ),
      mint: assets.from_asset(vault_hash, "fake", 1),
    },
  )
}

// A8: an extra token of the vault policy minted alongside the NFT.
test create_fails_minting_extra_token() fail {
  create(
    Transaction {
      ..good_create_tx(),
      mint: nft() |> assets.add(vault_hash, "extra", 1),
    },
  )
}

// A13: the NFT goes to a wallet instead of the vault script.
test create_fails_nft_not_at_vault() fail {
  create(
    create_tx_with(
      [wallet_output(funder_address(), vault_value(10_000 * ada, 0))],
    ),
  )
}

test create_fails_with_datum_hash() fail {
  create(
    create_tx_with(
      [
        Output {
          ..create_output_with(datum(), vault_value(10_000 * ada, 0)),
          datum: DatumHash(
            #"9999999999999999999999999999999999999999999999999999999999999999",
          ),
        },
      ],
    ),
  )
}

test create_fails_datum_names_other_vault() fail {
  create(create_tx_with_datum(VaultDatum { ..datum(), vault_name: "other" }))
}

test create_fails_floor_not_below_capital() fail {
  create(
    create_tx_with_datum(VaultDatum { ..datum(), min_equity: 10_000 * ada }),
  )
}

test create_fails_target_not_above_capital() fail {
  create(
    create_tx_with_datum(VaultDatum { ..datum(), target_equity: 10_000 * ada }),
  )
}

test create_fails_restricted_below_floor() fail {
  create(
    create_tx_with_datum(
      VaultDatum { ..datum(), restricted_equity: 8_000 * ada },
    ),
  )
}

test create_fails_restricted_above_capital() fail {
  create(
    create_tx_with_datum(
      VaultDatum { ..datum(), restricted_equity: 10_001 * ada },
    ),
  )
}

test create_fails_zero_split() fail {
  create(create_tx_with_datum(VaultDatum { ..datum(), trader_split_bps: 0 }))
}

test create_fails_split_over_100_percent() fail {
  create(
    create_tx_with_datum(VaultDatum { ..datum(), trader_split_bps: 10_001 }),
  )
}

test create_fails_zero_vest_duration() fail {
  create(
    create_tx_with_datum(VaultDatum { ..datum(), payout_vest_duration_ms: 0 }),
  )
}

test create_fails_zero_recovery_delay() fail {
  create(
    create_tx_with_datum(VaultDatum { ..datum(), payout_recovery_delay_ms: 0 }),
  )
}

test create_fails_expiry_not_in_future() fail {
  create(create_tx_with_datum(VaultDatum { ..datum(), expiry: upper }))
}

test create_fails_without_upper_bound() fail {
  create(
    Transaction { ..good_create_tx(), validity_range: interval.after(lower) },
  )
}

// A12: a foreign token locked in the new vault.
test create_fails_with_foreign_token() fail {
  create(
    create_tx_with(
      [
        create_output_with(
          datum(),
          vault_value(10_000 * ada, 0) |> assets.add(other_policy, "junk", 1),
        ),
      ],
    ),
  )
}

// A12: tUSD in a new vault (it must start as ADA only).
test create_fails_with_tusd() fail {
  create(
    create_tx_with([create_output_with(datum(), vault_value(10_000 * ada, 5))]),
  )
}

test create_fails_lovelace_not_capital() fail {
  create(
    create_tx_with([create_output_with(datum(), vault_value(9_999 * ada, 0))]),
  )
}

test create_fails_with_reference_script() fail {
  create(
    create_tx_with(
      [
        Output {
          ..create_output_with(datum(), vault_value(10_000 * ada, 0)),
          reference_script: Some(vault_hash),
        },
      ],
    ),
  )
}

// ------------------------------ BURN -----------------------------------------

test burn_ok() {
  validate_burn(
    vault_hash,
    Transaction { ..placeholder, mint: assets.from_asset(vault_hash, "x", -1) },
  )
}

test burn_fails_burning_two() fail {
  validate_burn(
    vault_hash,
    Transaction { ..placeholder, mint: assets.from_asset(vault_hash, "x", -2) },
  )
}

test burn_fails_when_minting() fail {
  validate_burn(
    vault_hash,
    Transaction { ..placeholder, mint: assets.from_asset(vault_hash, "x", 1) },
  )
}

// --------------------------- TRADE FIXTURES ----------------------------------

/// A trade transaction: the vault input with `in_value`, the given outputs,
/// the genuine pool spent, the genuine oracle as a reference input, signed by
/// the trader, valid for 5 minutes.
fn trade_tx(in_value: Assets, outputs: List<Output>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [vault_input_with(datum(), in_value), pool_input()],
    reference_inputs: [oracle_input()],
    outputs,
    validity_range: interval.between(lower, upper),
    extra_signatories: [trader_key],
  }
}

fn vault_out(value: Assets) -> Output {
  vault_output_with(datum(), value)
}

fn trade(tx: Transaction) -> Bool {
  validate_spend(cfg(), datum(), Trade, vault_ref(), tx)
}

/// Buy 1_000 ADA of tUSD: 10_000 ADA -> 9_000 ADA + 500_000_000 tUSD.
fn good_buy_tx() -> Transaction {
  trade_tx(
    vault_value(10_000 * ada, 0),
    [vault_out(vault_value(9_000 * ada, 500_000_000))],
  )
}

// ----------------------------- TRADE: PASS -----------------------------------

test trade_ok_buy() {
  trade(good_buy_tx())
}

test trade_ok_sell() {
  trade(
    trade_tx(
      vault_value(9_000 * ada, 500_000_000),
      [vault_out(vault_value(10_000 * ada, 0))],
    ),
  )
}

// A1: the vault may gain value (e.g. a better price than the oracle).
test trade_ok_vault_gains() {
  trade(
    trade_tx(
      vault_value(10_000 * ada, 0),
      [vault_out(vault_value(9_000 * ada, 600_000_000))],
    ),
  )
}

// A6: an oracle exactly `max_oracle_age_ms` old at the upper bound.
test trade_ok_oracle_at_max_age() {
  trade(
    Transaction {
      ..good_buy_tx(),
      reference_inputs: [oracle_input_at(oracle_policy, upper - 600_000)],
    },
  )
}

// A17: a validity range exactly `max_validity_width_ms` wide.
test trade_ok_at_max_width() {
  trade(
    Transaction {
      ..good_buy_tx(),
      validity_range: interval.between(upper - 600_000, upper),
    },
  )
}

// A16: trading up to the expiry itself.
test trade_ok_up_to_expiry() {
  let d = VaultDatum { ..datum(), expiry: upper }
  validate_spend(
    cfg(),
    d,
    Trade,
    vault_ref(),
    Transaction {
      ..good_buy_tx(),
      inputs: [vault_input_with(d, vault_value(10_000 * ada, 0)), pool_input()],
      outputs: [vault_output_with(d, vault_value(9_000 * ada, 500_000_000))],
    },
  )
}

// ----------------------------- TRADE: FAIL -----------------------------------

test trade_fails_without_trader_signature() fail {
  trade(Transaction { ..good_buy_tx(), extra_signatories: [funder_key] })
}

// A1: the spec's example — 999 ADA to the trader's wallet. Equity stays above
// the floor, so only value conservation stops it.
test trade_fails_a1_steal_to_own_wallet() fail {
  trade(
    trade_tx(
      vault_value(10_000 * ada, 0),
      [
        vault_out(vault_value(9_001 * ada, 0)),
        wallet_output(trader_address(), assets.from_lovelace(999 * ada)),
      ],
    ),
  )
}

// A1: tUSD bought below the oracle price (value leaks to the counterparty).
test trade_fails_a1_bad_price() fail {
  trade(
    trade_tx(
      vault_value(10_000 * ada, 0),
      [vault_out(vault_value(9_000 * ada, 499_999_999))],
    ),
  )
}

// A1: the vault output moves to an address with a different stake credential.
test trade_fails_a1_changed_stake_credential() fail {
  trade(
    trade_tx(
      vault_value(10_000 * ada, 0),
      [
        Output {
          ..vault_out(vault_value(9_000 * ada, 500_000_000)),
          address: from_script(vault_hash)
            |> address.with_delegation_key(trader_key),
        },
      ],
    ),
  )
}

// A1, A13: no continuing vault output at all.
test trade_fails_a1_no_vault_output() fail {
  trade(
    trade_tx(
      vault_value(10_000 * ada, 0),
      [wallet_output(trader_address(), vault_value(10_000 * ada, 0))],
    ),
  )
}

// A2: the trader rewrites the split to 100% for themselves.
test trade_fails_a2_rewrite_split() fail {
  trade(
    trade_tx(
      vault_value(10_000 * ada, 0),
      [
        vault_output_with(
          VaultDatum { ..datum(), trader_split_bps: 10_000 },
          vault_value(9_000 * ada, 500_000_000),
        ),
      ],
    ),
  )
}

// A2: the trader lowers the floor.
test trade_fails_a2_lower_floor() fail {
  trade(
    trade_tx(
      vault_value(10_000 * ada, 0),
      [
        vault_output_with(
          VaultDatum { ..datum(), min_equity: 0 },
          vault_value(9_000 * ada, 500_000_000),
        ),
      ],
    ),
  )
}

// A2: the datum is replaced by a hash.
test trade_fails_a2_datum_hash() fail {
  trade(
    trade_tx(
      vault_value(10_000 * ada, 0),
      [
        Output {
          ..vault_out(vault_value(9_000 * ada, 500_000_000)),
          datum: DatumHash(
            #"9999999999999999999999999999999999999999999999999999999999999999",
          ),
        },
      ],
    ),
  )
}

// A3, pass side: 9_100 ADA, buy 1_000 ADA of tUSD -> equity 8_100 + 950 =
// 9_050 ADA, above the 9_000 floor.
test trade_ok_a3_stays_above_floor() {
  trade(
    trade_tx(
      vault_value(9_100 * ada, 0),
      [vault_out(vault_value(8_100 * ada, 500_000_000))],
    ),
  )
}

// A3: 9_100 ADA, buy 4_000 ADA of tUSD -> equity 5_100 + 3_800 = 8_900 ADA,
// below the floor. Value is conserved, so only the risk check stops it.
test trade_fails_a3_below_floor() fail {
  trade(
    trade_tx(
      vault_value(9_100 * ada, 0),
      [vault_out(vault_value(5_100 * ada, 2_000_000_000))],
    ),
  )
}

// A4: the oracle NFT is under another policy (a counterfeit oracle).
test trade_fails_a4_counterfeit_oracle() fail {
  trade(
    Transaction {
      ..good_buy_tx(),
      reference_inputs: [oracle_input_at(other_policy, 999_000)],
    },
  )
}

// A4: no oracle at all.
test trade_fails_a4_no_oracle() fail {
  trade(Transaction { ..good_buy_tx(), reference_inputs: [] })
}

// A6: the oracle is 1 ms older than allowed.
test trade_fails_a6_stale_oracle() fail {
  trade(
    Transaction {
      ..good_buy_tx(),
      reference_inputs: [oracle_input_at(oracle_policy, upper - 600_001)],
    },
  )
}

// A6: an oracle price dated after the validity range.
test trade_fails_a6_future_oracle() fail {
  trade(
    Transaction {
      ..good_buy_tx(),
      reference_inputs: [oracle_input_at(oracle_policy, upper + 1)],
    },
  )
}

// A7: the pool's NFT has the wrong name (a fake pool).
test trade_fails_a7_fake_pool() fail {
  trade(
    Transaction {
      ..good_buy_tx(),
      inputs: [
        vault_input_with(datum(), vault_value(10_000 * ada, 0)),
        pool_input_named("FAKE"),
      ],
    },
  )
}

// A7: no pool spent.
test trade_fails_a7_no_pool() fail {
  trade(
    Transaction {
      ..good_buy_tx(),
      inputs: [vault_input_with(datum(), vault_value(10_000 * ada, 0))],
    },
  )
}

// A8: the input does not hold this vault's NFT.
test trade_fails_a8_input_without_nft() fail {
  trade(
    Transaction {
      ..good_buy_tx(),
      inputs: [
        Input {
          output_reference: vault_ref(),
          output: Output {
            ..vault_out(assets.from_lovelace(10_000 * ada)),
            datum: InlineDatum(datum()),
          },
        },
        pool_input(),
      ],
    },
  )
}

// A8: the vault NFT leaves the vault.
test trade_fails_a8_nft_leaves() fail {
  trade(
    trade_tx(
      vault_value(10_000 * ada, 0),
      [
        vault_out(
          assets.from_lovelace(9_000 * ada)
            |> assets.add(tusd_policy, tusd_name, 500_000_000),
        ),
        wallet_output(trader_address(), nft()),
      ],
    ),
  )
}

// A9: two vault inputs in one transaction.
test trade_fails_a9_two_vault_inputs() fail {
  let second = Input {
    output_reference: OutputReference {
      transaction_id: #"6666666666666666666666666666666666666666666666666666666666666666",
      output_index: 1,
    },
    output: vault_out(vault_value(10_000 * ada, 0)),
  }
  trade(
    Transaction {
      ..good_buy_tx(),
      inputs: [
        vault_input_with(datum(), vault_value(10_000 * ada, 0)),
        second,
        pool_input(),
      ],
    },
  )
}

// A12, pass side: ADA + tUSD + NFT only (the good buy) is covered by
// trade_ok_buy. Here: a foreign token smuggled into the vault output.
test trade_fails_a12_foreign_token() fail {
  trade(
    trade_tx(
      vault_value(10_000 * ada, 0),
      [
        vault_out(
          vault_value(9_000 * ada, 500_000_000)
            |> assets.add(other_policy, "junk", 1),
        ),
      ],
    ),
  )
}

// A12: a second token under the tUSD policy is still foreign.
test trade_fails_a12_other_tusd_name() fail {
  trade(
    trade_tx(
      vault_value(10_000 * ada, 0),
      [
        vault_out(
          vault_value(9_000 * ada, 500_000_000)
            |> assets.add(tusd_policy, "fake", 1),
        ),
      ],
    ),
  )
}

// A13, pass side: one continuing output is covered by trade_ok_buy. Here: the
// value is split across two vault outputs.
test trade_fails_a13_two_vault_outputs() fail {
  trade(
    trade_tx(
      vault_value(10_000 * ada, 0),
      [
        vault_out(vault_value(4_500 * ada, 250_000_000)),
        vault_out(
          assets.from_lovelace(4_500 * ada)
            |> assets.add(tusd_policy, tusd_name, 250_000_000),
        ),
      ],
    ),
  )
}

// A16: the validity range ends after expiry.
test trade_fails_a16_after_expiry() fail {
  let d = VaultDatum { ..datum(), expiry: upper - 1 }
  validate_spend(
    cfg(),
    d,
    Trade,
    vault_ref(),
    Transaction {
      ..good_buy_tx(),
      inputs: [vault_input_with(d, vault_value(10_000 * ada, 0)), pool_input()],
      outputs: [vault_output_with(d, vault_value(9_000 * ada, 500_000_000))],
    },
  )
}

// A17: a validity range 1 ms wider than allowed.
test trade_fails_a17_too_wide() fail {
  trade(
    Transaction {
      ..good_buy_tx(),
      validity_range: interval.between(upper - 600_001, upper),
    },
  )
}

// A17: no upper bound.
test trade_fails_a17_unbounded() fail {
  trade(Transaction { ..good_buy_tx(), validity_range: interval.after(lower) })
}

test trade_fails_below_min_lovelace() fail {
  trade(
    trade_tx(
      vault_value(10_000 * ada, 0),
      [vault_out(vault_value(1 * ada, 4_999_500_000))],
    ),
  )
}

test trade_fails_with_reference_script() fail {
  trade(
    trade_tx(
      vault_value(10_000 * ada, 0),
      [
        Output {
          ..vault_out(vault_value(9_000 * ada, 500_000_000)),
          reference_script: Some(vault_hash),
        },
      ],
    ),
  )
}

// A18: restricted mode (equity 9_100 below the 9_500 restricted line).
fn restricted() -> VaultDatum {
  VaultDatum { ..datum(), restricted_equity: 9_500 * ada }
}

fn restricted_trade(in_value: Assets, out_value: Assets) -> Bool {
  validate_spend(
    cfg(),
    restricted(),
    Trade,
    vault_ref(),
    Transaction {
      ..good_buy_tx(),
      inputs: [vault_input_with(restricted(), in_value), pool_input()],
      outputs: [vault_output_with(restricted(), out_value)],
    },
  )
}

test trade_ok_a18_restricted_sell() {
  // 8_100 ADA + 1_000 ADA of tUSD (equity 9_050): selling the tUSD is allowed.
  restricted_trade(
    vault_value(8_100 * ada, 500_000_000),
    vault_value(9_100 * ada, 0),
  )
}

test trade_fails_a18_restricted_buy() fail {
  restricted_trade(
    vault_value(9_100 * ada, 0),
    vault_value(9_000 * ada, 50_000_000),
  )
}

// ------------------------------ CLOSING FIXTURES -----------------------------

fn vesting_address() -> Address {
  from_script(vesting_hash)
}

/// The vesting datum the vault requires for a trader `share`, starting at
/// `start`.
fn vesting_datum(share: Int, start: Int) -> VestingDatum {
  let end = start + 300_000
  VestingDatum {
    beneficiary: address.VerificationKey(trader_key),
    locker: address.VerificationKey(funder_key),
    vesting: [VestedAsset { policy: "", name: "", total: share }],
    start_time: start,
    end_time: end,
    recovery_time: end + 600_000,
  }
}

fn vesting_output(d: VestingDatum, lovelace: Int) -> Output {
  Output {
    address: vesting_address(),
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn burn_nft() -> Assets {
  assets.from_asset(vault_hash, vault_name(), -1)
}

/// A closing transaction: spends the vault holding `in_value`, burns the NFT,
/// creates `outputs`, valid for 5 minutes, genuine fresh oracle referenced.
fn close_tx(in_value: Assets, outputs: List<Output>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [vault_input_with(datum(), in_value)],
    reference_inputs: [oracle_input()],
    outputs,
    mint: burn_nft(),
    validity_range: interval.between(lower, upper),
  }
}

// ---------------------------------- PAYOUT -----------------------------------

/// 11_000 ADA: profit 1_000 ADA, trader 800, funder 10_200.
fn good_payout_tx() -> Transaction {
  close_tx(
    vault_value(11_000 * ada, 0),
    [
      vesting_output(vesting_datum(800 * ada, lower), 800 * ada),
      wallet_output(funder_address(), assets.from_lovelace(10_200 * ada)),
    ],
  )
}

fn payout(tx: Transaction) -> Bool {
  validate_spend(cfg(), datum(), Payout, vault_ref(), tx)
}

test payout_ok() {
  payout(good_payout_tx())
}

test payout_ok_start_at_upper_bound() {
  payout(
    close_tx(
      vault_value(11_000 * ada, 0),
      [
        vesting_output(vesting_datum(800 * ada, upper), 800 * ada),
        wallet_output(funder_address(), assets.from_lovelace(10_200 * ada)),
      ],
    ),
  )
}

// A15, pass side: profit 1_000.000007 ADA -> trader floor(800.0000056) =
// 800.000005 ADA.
test payout_ok_a15_share_rounds_down() {
  payout(
    close_tx(
      vault_value(11_000 * ada + 7, 0),
      [
        vesting_output(vesting_datum(800 * ada + 5, lower), 800 * ada + 5),
        wallet_output(funder_address(), assets.from_lovelace(10_200 * ada + 2)),
      ],
    ),
  )
}

// A15: rounding the share up (in the trader's favour) is rejected.
test payout_fails_a15_share_rounded_up() fail {
  payout(
    close_tx(
      vault_value(11_000 * ada + 7, 0),
      [
        vesting_output(vesting_datum(800 * ada + 6, lower), 800 * ada + 6),
        wallet_output(funder_address(), assets.from_lovelace(10_200 * ada + 1)),
      ],
    ),
  )
}

// A10: paper profits: the vault still holds tUSD.
test payout_fails_a10_holding_tusd() fail {
  payout(
    close_tx(
      vault_value(11_000 * ada, 1),
      [
        vesting_output(vesting_datum(800 * ada, lower), 800 * ada),
        wallet_output(
          funder_address(),
          assets.from_lovelace(10_200 * ada)
            |> assets.add(tusd_policy, tusd_name, 1),
        ),
      ],
    ),
  )
}

test payout_fails_below_target() fail {
  payout(
    close_tx(
      vault_value(10_999 * ada, 0),
      [
        vesting_output(vesting_datum(799_200_000, lower), 799_200_000),
        wallet_output(funder_address(), assets.from_lovelace(10_200 * ada)),
      ],
    ),
  )
}

// A14: the trader's share is locked for someone else.
test payout_fails_a14_wrong_beneficiary() fail {
  payout(
    close_tx(
      vault_value(11_000 * ada, 0),
      [
        vesting_output(
          VestingDatum {
            ..vesting_datum(800 * ada, lower),
            beneficiary: address.VerificationKey(funder_key),
          },
          800 * ada,
        ),
        wallet_output(funder_address(), assets.from_lovelace(10_200 * ada)),
      ],
    ),
  )
}

// A14: someone else can recover the payout.
test payout_fails_a14_wrong_locker() fail {
  payout(
    close_tx(
      vault_value(11_000 * ada, 0),
      [
        vesting_output(
          VestingDatum {
            ..vesting_datum(800 * ada, lower),
            locker: address.VerificationKey(trader_key),
          },
          800 * ada,
        ),
        wallet_output(funder_address(), assets.from_lovelace(10_200 * ada)),
      ],
    ),
  )
}

// A14: a shorter vesting period than the datum says.
test payout_fails_a14_short_vesting() fail {
  let d = vesting_datum(800 * ada, lower)
  payout(
    close_tx(
      vault_value(11_000 * ada, 0),
      [
        vesting_output(
          VestingDatum {
            ..d,
            end_time: d.start_time + 1,
            recovery_time: d.start_time + 600_001,
          },
          800 * ada,
        ),
        wallet_output(funder_address(), assets.from_lovelace(10_200 * ada)),
      ],
    ),
  )
}

// A14: an earlier recovery time (the funder could take the payout sooner).
test payout_fails_a14_early_recovery() fail {
  let d = vesting_datum(800 * ada, lower)
  payout(
    close_tx(
      vault_value(11_000 * ada, 0),
      [
        vesting_output(VestingDatum { ..d, recovery_time: d.end_time + 1 }, 800 * ada),
        wallet_output(funder_address(), assets.from_lovelace(10_200 * ada)),
      ],
    ),
  )
}

// A14: a vesting start before the validity range (instantly vested).
test payout_fails_a14_start_before_range() fail {
  payout(
    close_tx(
      vault_value(11_000 * ada, 0),
      [
        vesting_output(vesting_datum(800 * ada, lower - 1), 800 * ada),
        wallet_output(funder_address(), assets.from_lovelace(10_200 * ada)),
      ],
    ),
  )
}

// A14: the datum states a smaller total than the share.
test payout_fails_a14_smaller_total() fail {
  payout(
    close_tx(
      vault_value(11_000 * ada, 0),
      [
        vesting_output(vesting_datum(700 * ada, lower), 800 * ada),
        wallet_output(funder_address(), assets.from_lovelace(10_200 * ada)),
      ],
    ),
  )
}

// A14: the output holds less than the share.
test payout_fails_a14_underfunded_vesting() fail {
  payout(
    close_tx(
      vault_value(11_000 * ada, 0),
      [
        vesting_output(vesting_datum(800 * ada, lower), 799 * ada),
        wallet_output(funder_address(), assets.from_lovelace(10_201 * ada)),
      ],
    ),
  )
}

// A14: the vesting output carries a stake credential.
test payout_fails_a14_vesting_with_stake() fail {
  payout(
    close_tx(
      vault_value(11_000 * ada, 0),
      [
        Output {
          ..vesting_output(vesting_datum(800 * ada, lower), 800 * ada),
          address: vesting_address() |> address.with_delegation_key(trader_key),
        },
        wallet_output(funder_address(), assets.from_lovelace(10_200 * ada)),
      ],
    ),
  )
}

// A14: the share split over two vesting outputs.
test payout_fails_a14_two_vesting_outputs() fail {
  payout(
    close_tx(
      vault_value(11_000 * ada, 0),
      [
        vesting_output(vesting_datum(800 * ada, lower), 400 * ada),
        vesting_output(vesting_datum(800 * ada, lower), 400 * ada),
        wallet_output(funder_address(), assets.from_lovelace(10_200 * ada)),
      ],
    ),
  )
}

test payout_fails_vesting_datum_hash() fail {
  payout(
    close_tx(
      vault_value(11_000 * ada, 0),
      [
        Output {
          ..vesting_output(vesting_datum(800 * ada, lower), 800 * ada),
          datum: DatumHash(
            #"9999999999999999999999999999999999999999999999999999999999999999",
          ),
        },
        wallet_output(funder_address(), assets.from_lovelace(10_200 * ada)),
      ],
    ),
  )
}

test payout_fails_funder_underpaid() fail {
  payout(
    close_tx(
      vault_value(11_000 * ada, 0),
      [
        vesting_output(vesting_datum(800 * ada, lower), 800 * ada),
        wallet_output(funder_address(), assets.from_lovelace(10_199 * ada)),
        wallet_output(trader_address(), assets.from_lovelace(1 * ada)),
      ],
    ),
  )
}

test payout_fails_nft_not_burned() fail {
  payout(Transaction { ..good_payout_tx(), mint: assets.zero })
}

// A13: part of the vault stays at the script.
test payout_fails_with_vault_output() fail {
  payout(
    Transaction {
      ..good_payout_tx(),
      outputs: [
        vesting_output(vesting_datum(800 * ada, lower), 800 * ada),
        wallet_output(funder_address(), assets.from_lovelace(10_200 * ada)),
        vault_out(assets.from_lovelace(2 * ada)),
      ],
    },
  )
}

// ------------------------------- LIQUIDATE -----------------------------------

/// 5_100 ADA + 2_000_000_000 tUSD units: equity 5_100 + 3_800 = 8_900 ADA,
/// below the 9_000 floor.
fn breached() -> Assets {
  vault_value(5_100 * ada, 2_000_000_000)
}

fn all_to_funder(lovelace: Int, tusd: Int) -> Output {
  wallet_output(
    funder_address(),
    assets.from_lovelace(lovelace) |> assets.add(tusd_policy, tusd_name, tusd),
  )
}

fn good_liquidate_tx() -> Transaction {
  close_tx(breached(), [all_to_funder(5_100 * ada, 2_000_000_000)])
}

fn liquidate(tx: Transaction) -> Bool {
  validate_spend(cfg(), datum(), LiquidateBreach, vault_ref(), tx)
}

test liquidate_ok() {
  liquidate(good_liquidate_tx())
}

// A11: a healthy vault (equity 9_050) cannot be liquidated.
test liquidate_fails_a11_healthy_vault() fail {
  liquidate(
    close_tx(
      vault_value(8_100 * ada, 500_000_000),
      [all_to_funder(8_100 * ada, 500_000_000)],
    ),
  )
}

// A11, boundary: equity exactly at the floor is healthy.
test liquidate_fails_a11_at_floor() fail {
  liquidate(close_tx(vault_value(9_000 * ada, 0), [all_to_funder(9_000 * ada, 0)]))
}

// A4: a counterfeit oracle with a crashed price.
test liquidate_fails_a4_counterfeit_oracle() fail {
  liquidate(
    Transaction {
      ..good_liquidate_tx(),
      reference_inputs: [oracle_input_at(other_policy, 999_000)],
    },
  )
}

// A6: a stale oracle.
test liquidate_fails_a6_stale_oracle() fail {
  liquidate(
    Transaction {
      ..good_liquidate_tx(),
      reference_inputs: [oracle_input_at(oracle_policy, upper - 600_001)],
    },
  )
}

test liquidate_fails_funder_short_ada() fail {
  liquidate(
    close_tx(
      breached(),
      [
        all_to_funder(5_099 * ada, 2_000_000_000),
        wallet_output(trader_address(), assets.from_lovelace(1 * ada)),
      ],
    ),
  )
}

test liquidate_fails_funder_short_tusd() fail {
  liquidate(
    close_tx(
      breached(),
      [
        all_to_funder(5_100 * ada, 1_999_999_999),
        wallet_output(
          trader_address(),
          assets.from_lovelace(2 * ada) |> assets.add(tusd_policy, tusd_name, 1),
        ),
      ],
    ),
  )
}

test liquidate_fails_nft_not_burned() fail {
  liquidate(Transaction { ..good_liquidate_tx(), mint: assets.zero })
}

// ------------------------------- SETTLE --------------------------------------

/// A datum that expired before the test validity range.
fn expired() -> VaultDatum {
  VaultDatum { ..datum(), expiry: lower - 1 }
}

fn settle_tx(in_value: Assets, outputs: List<Output>) -> Transaction {
  Transaction {
    ..close_tx(in_value, outputs),
    inputs: [vault_input_with(expired(), in_value)],
    reference_inputs: [],
  }
}

fn settle(tx: Transaction) -> Bool {
  validate_spend(cfg(), expired(), SettleExpired, vault_ref(), tx)
}

// A loss with tUSD left: everything goes to the funder; no oracle needed.
test settle_ok_returns_all_to_funder() {
  settle(
    settle_tx(
      vault_value(9_500 * ada, 100_000_000),
      [all_to_funder(9_500 * ada, 100_000_000)],
    ),
  )
}

// Profit below target, ADA only: split as in Payout (profit 500 ADA, trader
// 400).
test settle_ok_splits_profit() {
  settle(
    settle_tx(
      vault_value(10_500 * ada, 0),
      [
        vesting_output(vesting_datum(400 * ada, lower), 400 * ada),
        wallet_output(funder_address(), assets.from_lovelace(10_100 * ada)),
      ],
    ),
  )
}

// A profitable ADA-only vault must pay the trader: all to the funder fails.
test settle_fails_profit_all_to_funder() fail {
  settle(
    settle_tx(vault_value(10_500 * ada, 0), [all_to_funder(10_500 * ada, 0)]),
  )
}

// A16: not yet expired: the lower bound equals the expiry.
test settle_fails_before_expiry() fail {
  let d = VaultDatum { ..datum(), expiry: lower }
  validate_spend(
    cfg(),
    d,
    SettleExpired,
    vault_ref(),
    Transaction {
      ..settle_tx(vault_value(9_500 * ada, 0), [all_to_funder(9_500 * ada, 0)]),
      inputs: [vault_input_with(d, vault_value(9_500 * ada, 0))],
    },
  )
}

test settle_fails_without_lower_bound() fail {
  settle(
    Transaction {
      ..settle_tx(vault_value(9_500 * ada, 0), [all_to_funder(9_500 * ada, 0)]),
      validity_range: interval.before(upper),
    },
  )
}

test settle_fails_funder_short() fail {
  settle(
    settle_tx(
      vault_value(9_500 * ada, 100_000_000),
      [all_to_funder(9_500 * ada, 99_999_999)],
    ),
  )
}

test settle_fails_nft_not_burned() fail {
  settle(
    Transaction {
      ..settle_tx(vault_value(9_500 * ada, 0), [all_to_funder(9_500 * ada, 0)]),
      mint: assets.zero,
    },
  )
}

// A5: there is no funder redeemer. A funder trying to "trade" the capital out
// of a healthy vault fails: they cannot sign as the trader.
test spend_fails_a5_funder_withdraws() fail {
  validate_spend(
    cfg(),
    datum(),
    Trade,
    vault_ref(),
    Transaction {
      ..trade_tx(
        vault_value(10_000 * ada, 0),
        [wallet_output(funder_address(), vault_value(10_000 * ada, 0))],
      ),
      extra_signatories: [funder_key],
    },
  )
}

// Test vector shared with the off-chain vaultTokenName test:
// blake2b_256(0x55 * 32 ++ 0x0003).
test vault_token_name_vector() {
  vault_token_name(seed()) == #"7c0801ae2b99bf6ff7438a295328f029d5f3ac63c68e9138672faa45a2e9aad6"
}
