//// Vawltline integer maths.
////
//// All ADA amounts are lovelace. The oracle price is the rational
//// `price_num / price_den` = lovelace per 1 base unit of tUSD. Rates are in
//// basis points (10_000 = 100%).
////
//// Every division here is a floor (Aiken's `/` rounds towards negative
//// infinity, and every operand is non-negative), so each result rounds in the
//// protocol's / funder's favour (A15): equity is never over-stated, and the
//// trader's share is never rounded up.
////
//// The off-chain code mirrors these functions exactly.

/// 100% in basis points.
pub const bps_denominator: Int = 10_000

/// Value of `q` base units of tUSD in lovelace at the oracle price, rounded
/// down. No haircut: used for value conservation.
pub fn tusd_value(q: Int, price_num: Int, price_den: Int) -> Int {
  q * price_num / price_den
}

/// Value of `q` base units of tUSD in lovelace at the oracle price, minus the
/// haircut, rounded down. Used for risk checks.
pub fn tusd_value_haircut(
  q: Int,
  price_num: Int,
  price_den: Int,
  haircut_bps: Int,
) -> Int {
  q * price_num * ( bps_denominator - haircut_bps ) / (
    price_den * bps_denominator
  )
}

/// Risk equity of a vault holding `ada` lovelace and `q` tUSD: the tUSD is
/// valued with the haircut.
pub fn equity(
  ada: Int,
  q: Int,
  price_num: Int,
  price_den: Int,
  haircut_bps: Int,
) -> Int {
  ada + tusd_value_haircut(q, price_num, price_den, haircut_bps)
}

/// Gross value of a vault holding `ada` lovelace and `q` tUSD, no haircut.
/// Used to check that a trade does not take value out of the vault.
pub fn gross_value(ada: Int, q: Int, price_num: Int, price_den: Int) -> Int {
  ada + tusd_value(q, price_num, price_den)
}

/// The trader's share of `profit`, rounded down. The funder gets the rest.
pub fn trader_share(profit: Int, trader_split_bps: Int) -> Int {
  profit * trader_split_bps / bps_denominator
}

// --------------------------------- TESTS ------------------------------------
// Test vectors shared with the off-chain maths tests.

test tusd_value_exact() {
  // 2 lovelace per unit.
  tusd_value(500_000_000, 2, 1) == 1_000_000_000
}

test tusd_value_rounds_down() {
  // 7 units at 1/3 lovelace each = 2.33.. -> 2.
  tusd_value(7, 1, 3) == 2
}

test tusd_value_haircut_exact() {
  // 1_000 ADA of tUSD with a 5% haircut = 950 ADA.
  tusd_value_haircut(500_000_000, 2, 1, 500) == 950_000_000
}

test tusd_value_haircut_rounds_down() {
  // 7 * 1 * 9_500 / (3 * 10_000) = 66_500 / 30_000 = 2.216.. -> 2.
  tusd_value_haircut(7, 1, 3, 500) == 2
}

test tusd_value_haircut_zero() {
  tusd_value_haircut(0, 2, 1, 500) == 0
}

test equity_adds_haircut_value() {
  equity(9_000_000_000, 500_000_000, 2, 1, 500) == 9_950_000_000
}

test gross_value_has_no_haircut() {
  gross_value(9_000_000_000, 500_000_000, 2, 1) == 10_000_000_000
}

test trader_share_exact() {
  trader_share(1_000_000_000, 8_000) == 800_000_000
}

test trader_share_rounds_down() {
  // 0.8 * 7 = 5.6 -> 5; the funder keeps 2.
  trader_share(7, 8_000) == 5
}

test trader_share_full_split() {
  trader_share(1_234_567, bps_denominator) == 1_234_567
}

/// Exact value of `ada` lovelace and `q` tUSD at the oracle price, scaled by
/// `price_den` so no division (and no rounding) is needed:
/// `ada * price_den + q * price_num`. Comparing two scaled values compares
/// the exact values, so the pool never loses even a fraction of a lovelace.
pub fn scaled_value(ada: Int, q: Int, price_num: Int, price_den: Int) -> Int {
  ada * price_den + q * price_num
}

test scaled_value_exact() {
  // 10 lovelace + 7 units at 1/3 lovelace = 37/3 lovelace.
  scaled_value(10, 7, 1, 3) == 37
}

test scaled_value_sees_fractions() {
  // Selling 2 units (2/3 lovelace) for 1 lovelace loses 1/3 lovelace: gross
  // value rounds it away, scaled value does not.
  let before = scaled_value(100, 1, 1, 3)
  let after = scaled_value(99, 3, 1, 3)
  gross_value(99, 3, 1, 3) >= gross_value(100, 1, 1, 3) && after < before
}
