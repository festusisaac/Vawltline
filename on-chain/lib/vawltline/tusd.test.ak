//// Unit tests for the tUSD test-token policy.

use cardano/assets
use cardano/transaction.{Transaction, placeholder}
use vawltline/test_kit.{operator_key, tusd_policy, user_key}
use vawltline/tusd.{tusd_token_name, validate_mint}

fn tx(mint: assets.Assets, signers: List<ByteArray>) -> Transaction {
  Transaction { ..placeholder, mint, extra_signatories: signers }
}

fn check(t: Transaction) -> Bool {
  validate_mint(operator_key, tusd_policy, t)
}

test mint_ok() {
  check(
    tx(
      assets.from_asset(tusd_policy, tusd_token_name, 1_000_000),
      [operator_key],
    ),
  )
}

test burn_ok() {
  check(
    tx(assets.from_asset(tusd_policy, tusd_token_name, -500), [operator_key]),
  )
}

test mint_fails_without_admin() fail {
  check(tx(assets.from_asset(tusd_policy, tusd_token_name, 1), [user_key]))
}

test burn_fails_without_admin() fail {
  check(tx(assets.from_asset(tusd_policy, tusd_token_name, -1), [user_key]))
}

test mint_fails_other_name() fail {
  check(tx(assets.from_asset(tusd_policy, "USDT", 1), [operator_key]))
}

test mint_fails_with_extra_name() fail {
  check(
    tx(
      assets.from_asset(tusd_policy, tusd_token_name, 1)
        |> assets.add(tusd_policy, "extra", 1),
      [operator_key],
    ),
  )
}
