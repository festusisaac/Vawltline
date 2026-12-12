# Vawltline vault

> Status: every validator and redeemer below is implemented and unit-tested.

## Overview

A **funder** locks capital in a **vault**. A **trader** may swap the vault's
ADA for tUSD and back at an approved swap pool, at the price of an approved
oracle, but can never move value out of the vault. Drawdown floor, profit
target, profit split and expiry are enforced on-chain:

- equity falls below the floor: anyone may liquidate, and everything goes to
  the funder;
- the vault reaches its target holding only ADA: anyone may trigger the
  payout, the trader's share is locked in a contracts-library Linear Vesting
  contract, and the funder receives the rest at once;
- the vault expires: anyone may settle it.

The funder cannot exit a healthy vault early.

## Actors

| Actor   | Role |
|---------|------|
| Funder  | Creates the vault and locks the capital. Receives the capital back, their share of the profit, or everything on liquidation. |
| Trader  | Signs trades. Receives their profit share through Linear Vesting. |
| Anyone  | May submit payout, liquidation and settlement transactions. |

## Units and maths

All amounts are lovelace (`Int`). The oracle price is the rational
`price_num / price_den` = lovelace per 1 base unit of tUSD. Rates are in basis
points (10 000 = 100%). Integer maths only; every division rounds down, in the
funder's / protocol's favour (`lib/vawltline/math.ak`):

```
tusd_value(q)         = floor(q * price_num / price_den)
tusd_value_haircut(q) = floor(q * price_num * (10000 - haircut_bps) / (price_den * 10000))
equity(ada, q)        = ada + tusd_value_haircut(q)     -- risk checks
gross_value(ada, q)   = ada + tusd_value(q)             -- value conservation
trader_share(profit)  = floor(profit * trader_split_bps / 10000)
```

## Assets

- **Vault NFT**: one token per vault, minted by the vault script's `mint`
  handler, so its policy id is the vault script hash. Its name is
  `blake2b_256(seed_tx_id ++ seed_output_index)`, with the index encoded as 2
  big-endian bytes; the seed UTxO must be spent when minting, so the name is
  unique.
- **tUSD**: a test stablecoin, the only non-ADA asset a vault may hold.
- **Oracle NFT**, **pool NFT**: identify the genuine oracle and swap pool.

## Validator: `vault` (spend + mint)

### Parameters (`VaultConfig`, fixed at deploy)

`oracle_policy`, `oracle_name`, `pool_policy`, `pool_name`, `tusd_policy`,
`tusd_name`, `vesting_script_hash`, `haircut_bps`, `max_oracle_age_ms`,
`max_validity_width_ms`.

The oracle and pool are parameters, not datum fields: otherwise a funder could
create a vault that trusts an oracle they control and crash its price to force
a liquidation.

### Datum (`VaultDatum`, inline, never changes)

| Field | Meaning |
|-------|---------|
| `funder` | Address receiving capital back / everything on liquidation |
| `funder_credential` | Vesting `locker` of the payout |
| `trader` | Key hash that signs trades; vesting `beneficiary` |
| `initial_equity` | Capital, lovelace |
| `min_equity` | Drawdown floor |
| `restricted_equity` | Below this, the trader may only reduce tUSD (= `min_equity` if unused) |
| `target_equity` | Profit target |
| `trader_split_bps` | Trader's share of the profit |
| `expiry` | End of the challenge, POSIX ms |
| `payout_vest_duration_ms` | Vesting period of the payout |
| `payout_recovery_delay_ms` | Delay after vesting end before the funder may recover an unclaimed payout |
| `vault_name` | This vault's NFT name |

### Mint `CreateVault { seed }`

- `seed` is spent; exactly one token of the policy is minted, named from the
  seed.
- Exactly one output at the vault script holds the new NFT, with an inline
  `VaultDatum` whose `vault_name` is that name.
- `min_equity < initial_equity < target_equity`;
  `min_equity <= restricted_equity <= initial_equity`;
  `0 < trader_split_bps <= 10000`; both payout durations `> 0`.
- The validity range has an upper bound and `expiry` is after it.
- The output holds only ADA and the NFT; its lovelace equals `initial_equity`
  (at least 2 ADA); no reference script.

### Mint `BurnVault`

Exactly one token of the policy, quantity −1. The NFT can only leave a vault
through a spend the vault approves.

### Spend: checks on every redeemer

1. Exactly one input of the transaction is at the vault script.
2. That input holds this vault's NFT.
3. Its datum is inline.

### Spend `Trade`

- Signed by `trader`.
- Finite validity range, `upper - lower <= max_validity_width_ms`,
  `upper <= expiry`.
- The genuine oracle (holds the oracle NFT) is a reference input with an
  inline `{ price_num, price_den, updated_at }`, both price terms `> 0`,
  `updated_at <= upper` and `upper - updated_at <= max_oracle_age_ms`.
- The genuine pool (holds the pool NFT) is spent.
- Exactly one output at the vault script: same full address (payment and
  stake), identical inline datum, no reference script, holds the vault NFT,
  holds only ADA, tUSD and the vault NFT, at least 2 ADA.
- Value conservation: `gross_value(out) >= gross_value(in)`. The pool charges
  no fee, so there is no tolerance.
- Risk: `equity(out) >= min_equity`.
- Restricted mode: if `equity(in) < restricted_equity`, then
  `out_tusd <= in_tusd`.

### Spend `Payout`, `LiquidateBreach`, `SettleExpired`

- **Payout** (anyone): the vault holds no tUSD and `ada >= target_equity`.
  `profit = ada - initial_equity`, `trader_share = floor(profit * split / 10000)`,
  `funder_amount = ada - trader_share`. Exactly one output to the vesting
  script, at its plain script address (no stake credential), holding only
  ADA, with
  inline datum `beneficiary = VerificationKey(trader)`,
  `locker = funder_credential`, `vesting = [("", "", trader_share)]`,
  `start_time` within the validity range,
  `end_time = start_time + payout_vest_duration_ms`,
  `recovery_time = end_time + payout_recovery_delay_ms`, holding at least
  `trader_share` lovelace. The vesting datum must equal that datum exactly.
  Outputs to `funder` total at least `funder_amount`. NFT burned; no vault
  output.
- **LiquidateBreach** (anyone): genuine fresh oracle, `equity(in) < min_equity`;
  outputs to `funder` total at least all the vault's ADA and tUSD, as they
  are; NFT burned; no vault output.
- **SettleExpired** (anyone): validity lower bound `> expiry`. If the vault
  holds only ADA and `ada > initial_equity`, settle like `Payout`; otherwise
  everything goes to `funder`. NFT burned.

There is no funder redeemer.

## Validator: `oracle` (spend + mint)

A mock price feed run by the deployer. Parameters (`OracleConfig`):
`operator` (key hash), `seed` (output reference). The NFT policy is the
script hash; the NFT is named `ORACLE`.

- **Mint** (one-shot): signed by `operator`; `seed` is spent; exactly one
  `ORACLE` token is minted (burning is impossible); exactly one output at the
  oracle script, holding the NFT and only ADA besides, with an inline
  `OracleDatum` where `price_num > 0`, `price_den > 0` and
  `lower <= updated_at <= upper` (finite validity range); no reference
  script.
- **Spend `Update`**: signed by `operator`; the only oracle-script input and
  it holds the NFT; exactly one output at the oracle script, at the same full
  address, meeting the same rules as at mint.

Readers (vault and pool) accept a price only from a reference input holding
the NFT, with `updated_at <= upper` and `upper - updated_at <= max age`, where
`upper` is the reader's validity upper bound. As a transaction is validated no
later than `upper`, the price is at most that old when used.

## Validator: `tusd` (mint)

A test stablecoin, clearly not a real asset. Parameter: `admin` (key hash,
the pool operator). Minting or burning needs `admin`'s signature, and every
token of the policy in the transaction is named `tUSD`.

## Validator: `pool` (spend + mint)

The swap booth the trader trades with. Parameters (`PoolConfig`):
`operator`, `seed`, `oracle_policy`, `oracle_name`, `tusd_policy`,
`tusd_name`, `max_oracle_age_ms`. The NFT policy is the script hash; the NFT
is named `POOL`. The operator funds the pool and can add or remove liquidity.

- **Mint** (one-shot): signed by `operator`; `seed` is spent; exactly one
  `POOL` token; exactly one output at the pool script holding the NFT, only
  ADA, tUSD and the NFT, an inline datum, no reference script.
- **Spend, every redeemer**: the only pool-script input and it holds the NFT;
  exactly one pool-script output, same full address, same datum, holding the
  NFT, only ADA, tUSD and the NFT, inline datum, no reference script.
- **Spend `Swap`** (anyone): genuine, fresh oracle (finite validity range);
  the pool's exact value at the oracle price does not decrease:
  `ada_out * price_den + tusd_out * price_num >= ada_in * price_den + tusd_in * price_num`.
  The comparison has no division, so any rounding is in the pool's favour.
  The pool takes no fee.
- **Spend `ManageLiquidity`**: signed by `operator`.

Because the vault uses rounded-down gross values and the pool exact ones, a
vault trade passes both when the tUSD amount times `price_num` is a multiple
of `price_den`; off-chain code picks such amounts.

## Linear Vesting (contracts-library)

The trader's payout is locked with the unmodified Linear Vesting validator of
[contracts-library](https://github.com/input-output-hk/contracts-library)
(Aiken package `input-output-hk/contracts-library-aiken` v0.2.0; npm
`@contracts-library/meshjs` v0.2.0). The vault builds the vesting datum with
the package's own `VestingDatum` type.

- The trader (beneficiary) claims linearly from `start_time` to `end_time`.
- The funder (locker) can `Cancel` only when the whole validity range is
  after `recovery_time` (lower bound at least `recovery_time + 1` ms).
  Because `recovery_time > end_time`, by then the payout is fully vested, so
  the funder can only recover what the trader left unclaimed. The funder
  cannot touch the payout during the vesting period.

## Attack catalogue

"Unit" is an Aiken test in `on-chain/lib/vawltline/`; "devnet" is the
end-to-end test `off-chain/src/vawltline.integration.test.ts`, which builds
the attack transaction and checks that script evaluation rejects it, and by
which validator.

| # | Attack | Defence | Tested |
|---|--------|---------|--------|
| A1 | Trader sends vault funds to their own wallet | Value conservation + single continuing output at the same full address | unit, devnet |
| A2 | Trader rewrites the datum | Datum identical, inline | unit, devnet |
| A3 | Trade below the floor | `equity(out) >= min_equity` | unit, devnet |
| A4 | Counterfeit oracle | Oracle NFT is a script parameter | unit, devnet |
| A5 | Funder withdraws mid-challenge | No funder redeemer | unit, devnet |
| A6 | Stale oracle price | Freshness against the validity upper bound | unit |
| A7 | Fake pool | Pool NFT is a script parameter | unit |
| A8 | Fake vault / duplicate NFT | One-shot seed policy; input must hold the NFT | unit |
| A9 | Double satisfaction across vaults | Exactly one vault input per transaction | unit, devnet |
| A10 | Payout with paper profits | Payout requires zero tUSD | unit |
| A11 | Liquidate a healthy vault | `equity < min_equity` with a fresh genuine oracle | unit, devnet |
| A12 | Smuggle a foreign token into the vault | Only ADA, tUSD and the vault NFT | unit |
| A13 | Two vault outputs from one input | Exactly one continuing output | unit |
| A14 | Payout to the wrong beneficiary / short vesting | Exact vesting datum and amount | unit |
| A15 | Rounding exploit | Floor in the protocol's favour; exact pool value | unit |
| A16 | Trade after expiry | `upper <= expiry` | unit |
| A17 | Wide validity range | `upper - lower <= max_validity_width_ms` | unit |
| A18 | Buy tUSD while restricted | Restricted-mode rule | unit |

## Trust assumptions

- The oracle is a mock operated by the deployer (production: Charli3 or
  Orcfax). The operator can set any price, and could stop updating it (then
  trades and liquidations wait for a fresh price). The vault enforces only
  what it can verify against that price. In the preprod demo the backend can
  hold the operator key to keep the price fresh and to serve a market
  simulator (signed-in users move the price, at most 25% per update, between
  0.5 and 10 ADA per tUSD). That is a demo convenience and the same trust
  assumption: whoever holds the operator key sets the price.
- Offers, applications, profiles and alerts are off-chain (the backend). Vault
  rules, balances and payouts do not depend on them.
- tUSD is a test token minted by the pool operator; it has no backing.
- Liquidation, payout and settlement need someone to submit a transaction.
