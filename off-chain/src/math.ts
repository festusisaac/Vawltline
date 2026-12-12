// Vawltline integer maths, mirroring on-chain/lib/vawltline/math.ak exactly.
// Every division is a floor on non-negative bigints, so results round in the
// protocol's / funder's favour. The tests share their vectors with math.ak.

export const BPS = 10_000n;

export const tusdValue = (q: bigint, num: bigint, den: bigint): bigint => (q * num) / den;

export const tusdValueHaircut = (q: bigint, num: bigint, den: bigint, haircutBps: bigint): bigint =>
  (q * num * (BPS - haircutBps)) / (den * BPS);

export const equity = (ada: bigint, q: bigint, num: bigint, den: bigint, haircutBps: bigint): bigint =>
  ada + tusdValueHaircut(q, num, den, haircutBps);

export const grossValue = (ada: bigint, q: bigint, num: bigint, den: bigint): bigint =>
  ada + tusdValue(q, num, den);

export const traderShare = (profit: bigint, splitBps: bigint): bigint => (profit * splitBps) / BPS;

export const scaledValue = (ada: bigint, q: bigint, num: bigint, den: bigint): bigint =>
  ada * den + q * num;

/**
 * Lovelace for `q` tUSD units at the oracle price, when it is a whole number.
 * A vault trade must move value exactly (the vault and the pool both check
 * it), so amounts whose price is fractional are refused.
 */
export function exactLovelaceFor(q: bigint, num: bigint, den: bigint): bigint {
  if ((q * num) % den !== 0n) {
    throw new Error(`${q} tUSD units are not worth a whole number of lovelace at ${num}/${den}`);
  }
  return (q * num) / den;
}
