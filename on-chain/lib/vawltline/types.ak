//// Vawltline on-chain types: vault script parameters, datum and redeemers,
//// plus the oracle datum the vault reads.

use aiken/crypto.{ScriptHash, VerificationKeyHash}
use cardano/address.{Address, Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference}

/// The vault script's parameters, fixed at deploy time. They are not in the
/// datum, so a funder cannot create a vault that trusts an oracle or a pool of
/// their choosing (A4, A7): every vault of a deployment uses the same ones.
pub type VaultConfig {
  /// The genuine oracle NFT.
  oracle_policy: PolicyId,
  oracle_name: AssetName,
  /// The genuine swap-pool NFT.
  pool_policy: PolicyId,
  pool_name: AssetName,
  /// tUSD, the only non-ADA asset a vault may hold.
  tusd_policy: PolicyId,
  tusd_name: AssetName,
  /// Hash of the contracts-library Linear Vesting validator. Trader payouts
  /// are locked there.
  vesting_script_hash: ScriptHash,
  /// Haircut on tUSD when valuing equity, in basis points.
  haircut_bps: Int,
  /// How old (ms) the oracle price may be, measured to the validity range's
  /// upper bound.
  max_oracle_age_ms: Int,
  /// Maximum width (ms) of a trade's validity range.
  max_validity_width_ms: Int,
}

/// A vault's state. It never changes over the vault's lifetime: every trade
/// must reproduce it exactly (A2).
pub type VaultDatum {
  /// Receives the capital back, and everything on liquidation.
  funder: Address,
  /// The funder's credential, used as the vesting `locker`.
  funder_credential: Credential,
  /// Signs trades; the vesting `beneficiary` of the payout.
  trader: VerificationKeyHash,
  /// Capital locked at creation, in lovelace.
  initial_equity: Int,
  /// Drawdown floor, in lovelace.
  min_equity: Int,
  /// Below this equity the trader may only reduce tUSD. Equal to
  /// `min_equity` when unused.
  restricted_equity: Int,
  /// Profit target, in lovelace.
  target_equity: Int,
  /// Trader's share of the profit, in basis points.
  trader_split_bps: Int,
  /// End of the challenge (POSIX ms).
  expiry: Int,
  /// Vesting period of the trader's payout (ms).
  payout_vest_duration_ms: Int,
  /// Delay after the vesting end before the funder may recover an unclaimed
  /// payout (ms).
  payout_recovery_delay_ms: Int,
  /// This vault's NFT asset name: its identity.
  vault_name: AssetName,
}

/// Spend redeemer of the vault. There is no funder redeemer: the funder
/// cannot exit a healthy vault early (A5).
pub type VaultAction {
  Trade
  Payout
  LiquidateBreach
  SettleExpired
}

/// Mint redeemer of the vault NFT policy.
pub type VaultMint {
  /// Mint a new vault's NFT. `seed` must be spent in the same transaction.
  CreateVault { seed: OutputReference }
  /// Burn a vault's NFT when the vault closes.
  BurnVault
}

/// The oracle UTxO's inline datum. Price = lovelace per 1 base unit of tUSD.
pub type OracleDatum {
  price_num: Int,
  price_den: Int,
  /// When the price was set (POSIX ms).
  updated_at: Int,
}

/// Parameters of the oracle script.
pub type OracleConfig {
  /// The only key that may create or update the oracle.
  operator: VerificationKeyHash,
  /// Spent when the oracle NFT is minted, so it can be minted only once.
  seed: OutputReference,
}

/// Spend redeemer of the oracle.
pub type OracleAction {
  /// The operator sets a new price.
  Update
}

/// Parameters of the swap pool script.
pub type PoolConfig {
  /// Adds and removes liquidity; creates the pool.
  operator: VerificationKeyHash,
  /// Spent when the pool NFT is minted, so it can be minted only once.
  seed: OutputReference,
  /// The genuine oracle NFT.
  oracle_policy: PolicyId,
  oracle_name: AssetName,
  /// tUSD, the only non-ADA asset the pool trades.
  tusd_policy: PolicyId,
  tusd_name: AssetName,
  /// How old (ms) the oracle price may be at the validity upper bound.
  max_oracle_age_ms: Int,
}

/// Spend redeemer of the swap pool.
pub type PoolAction {
  /// Anyone swaps ADA and tUSD with the pool at the oracle price.
  Swap
  /// The operator adds or removes liquidity.
  ManageLiquidity
}
