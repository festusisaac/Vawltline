# Vawltline

**An on-chain prop-trading vault: a funder's capital can be traded, but never taken.**

Prop-trading firms lend traders capital under strict rules: a maximum loss, a
profit target and a deadline. Today those rules live in a company's database,
and both sides have to trust the firm to apply them fairly. Vawltline puts the
rules in a Cardano smart contract instead:

- A **funder** locks ADA in a vault and names a trader, a loss floor, a profit
  target, a profit split and a deadline. Nobody can change these afterwards.
- The **trader** can swap the vault's ADA for a test stablecoin (tUSD) at an
  oracle price, but every transaction must leave the funds inside the vault.
  The trader can never withdraw the capital.
- If the vault falls below the floor, **anyone** can close it and return what
  is left to the funder. If it reaches the target, anyone can trigger the
  payout: the funder gets the capital plus their share at once, and the
  trader's share is streamed to them through contracts-library **Linear
  Vesting**. At the deadline, anyone can settle it.

The web app adds a marketplace where funders post offers and traders apply,
dashboards for both sides, and **Break the Vault**, which runs real attack
transactions against a live vault and shows the validator rejecting them.

Live on Cardano **preprod** (test ADA only, not audited). Project scaffolded with
[cardano-init](https://github.com/input-output-hk/cardano-init).

## Team

- Festus Isaac
- Moses Onuh Abuh

## Architecture

```
vawltline-app/
├── Justfile                    # Task orchestration
├── AGENTS.md                   # Guidance for AI coding agents (CLAUDE.md imports it)
├── on-chain/                   # Aiken
├── off-chain/                  # MeshJS (TypeScript)
├── devnet/                     # Yaci DevKit (TypeScript)
├── backend/                    # Vawltline API: Hono + SQLite (TypeScript)
├── frontend/                   # Vawltline web app: React + Vite + MeshJS
├── deployments/                # Deployed script record per network (preprod.json)
├── blueprint/                  # CIP-57 Plutus blueprint (drop or build plutus.json here)
├── spec/                       # Protocol specification (plain Markdown)
└── README.md
```

## Quick Start

```bash
just build    # Build all components (on-chain first, so the blueprint exists)
just test     # Build the blueprint, then run every component's tests in order
just clean    # Remove build artifacts
```

## Development

`build`, `test`, and `clean` run from the top level. Some components also expose a long-running `dev` — a watch mode, a local devnet, or a REPL. Not every component has one (it's optional), so check with `just -f <dir>/Justfile --list` and run it directly, e.g. `just -f <dir>/Justfile dev`.

When a component provisions a local devnet, its `dev` writes the connection details into `.env` and the off-chain component connects to it automatically; with no local devnet it falls back to Demeter's Blockfrost-compatible API (needs `DEMETER_API_KEY`). You never wire this by hand — it follows the presence of `INDEXER_URL` in `.env`.

## Run the app

```bash
cp backend/.env.example backend/.env.local   # add a preprod BLOCKFROST_PROJECT_ID or DEMETER_API_KEY
just frontend                                # API on :8787, app on http://localhost:5173
```

You need a CIP-30 wallet (e.g. Lace) on **preprod** with test ADA from the
[faucet](https://docs.cardano.org/cardano-testnets/tools/faucet). `just frontend`
runs until you stop it and is not part of `build`/`test`. Each half also runs on
its own: `just -f backend/Justfile dev` and `just -f frontend/Justfile dev`.

The deployed oracle is a mock price feed, and the vault refuses prices older
than 10 minutes. To trade on preprod, set `OPERATOR_MNEMONIC` (the deployment
operator's key) in `backend/.env.local`: the API then re-posts the price while
the app is in use and serves the dashboard's market simulator (bounded to ±25%
per update). Without it the app still reads everything, but trades wait for a
fresh price.

## Frontend: React + Vite

`frontend/` is the web app: landing page, vault dashboards (trader, funder,
closed-vault summary), create vault, Break the Vault, payouts, marketplace,
applications, inbox, profiles and settings. Every transaction is built in the
browser with `VawltlineClient` and signed by the user's wallet; building it runs
the validators first, so a transaction the rules forbid is shown as rejected
before anything is signed. Break the Vault builds attacks A1–A5 against a live
vault and shows the validator's own error; rejected transactions are never
signed or submitted.

```bash
just build-frontend
just test-frontend
```

## Backend: Hono + SQLite

`backend/` holds what can't live on-chain: wallet sign-in (CIP-8 signature over
a one-time nonce), offers and applications, entry-fee payments checked on-chain,
profiles, settings and an alert inbox. An indexer follows the vault address to
build each trader's record and raise alerts (warning, liquidation possible,
target hit, closed). The browser reads the chain through an allow-listed proxy
(`/api/chain`), so the provider key stays on the server. The API never holds
user keys or funds; the optional oracle keeper holds only the demo oracle's
operator key.

```bash
just build-backend
just test-backend
```

## On-chain: Aiken

The `on-chain/` directory contains the smart contract logic written in Aiken.

```bash
just build-on-chain
just test-on-chain
```

## Off-chain: MeshJS

The `off-chain/` directory holds `VawltlineClient`, the transaction builders for every Vawltline action (deploy the oracle, tUSD and pool; create, trade, pay out, liquidate and settle vaults; claim a vested payout). Its maths in `src/math.ts` mirrors `on-chain/lib/vawltline/math.ak` and shares its test vectors. With a devnet running, `just test` also runs `src/vawltline.integration.test.ts`: a payout claimed through Linear Vesting, liquidations, an expiry settlement, and attacks A1–A5, A9 and A11, each checked to be rejected by the expected validator.

```bash
just build-off-chain
just test-off-chain
```

## Devnet: Yaci DevKit

The `devnet/` directory runs a local throwaway chain via Yaci DevKit. `just test-integration` spins it up, runs an integration smoke test, and tears it down; `just -f devnet/Justfile dev` starts a persistent devnet that off-chain components connect to automatically (via `.env`).

```bash
just test-integration
```

## Network

The active network is controlled by a single variable — `CARDANO_NETWORK` in [`.env`](.env) — which every component reads at runtime. This project is generated for preview and deployed on **preprod**:

```bash
CARDANO_NETWORK=preprod
```
To target a different network, edit that one line to `preview`, `preprod`, or `mainnet` and re-run your component's `just` task. Public networks also require a [Demeter](https://demeter.run) API key for that network (`DEMETER_API_KEY`) — set it alongside `CARDANO_NETWORK` in `.env`.

## Preprod deployment

Deployed with `just -f off-chain/Justfile deploy-preprod`; the full record,
including seeds and transaction IDs, is [`deployments/preprod.json`](deployments/preprod.json).
Each NFT policy is the same multi-validator as its spend script, so the policy
ID equals the script hash.

| Script | Script hash / policy ID | Address |
|--------|-------------------------|---------|
| Vault (spend + vault NFT policy) | `c732e4cddf911d52b48445ec70bb1850ab392e7f8abee1f6ca9c54ac` | `addr_test1wrrn9exdm7g36545s3z7cu9mrpg2kwfw079tac0ke2w9ftqyx9j86` |
| Mock oracle (spend + `ORACLE` NFT policy) | `44ef065623f971462f0be358307a019257c9b0eb30da1df02e07cc94` | `addr_test1wpzw7pjky0uhz330p034svr6qxf90jdsavcd580s9crue9qynkjy5` |
| Swap pool (spend + `POOL` NFT policy) | `1d09e2cd77f61b9922a1bf5caba5314bf1ab4831ba258c5c3a21b147` | `addr_test1wqwsnckdwlmphxfz5xl4e2a9x99lr26gxxaztrzu8gsmz3cwgyn89` |
| tUSD (minting policy) | `d65e71ebe5cf79960256445788fdb43a358d5e1c3507215f2d3d0351` | — |
| Linear Vesting (contracts-library, unmodified) | `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` | `addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq` |

| Transaction | ID |
|-------------|----|
| Oracle deployed (price 2 lovelace per tUSD unit) | [`ee32c10be21dbf845ea68620e83d606d49c2209678a5e4c12195912c63ebcc2a`](https://preprod.cardanoscan.io/transaction/ee32c10be21dbf845ea68620e83d606d49c2209678a5e4c12195912c63ebcc2a) |
| tUSD minted | [`eb12175594d0a13322017388c2d142afbbb82225980dd92eeb64b1033c91825a`](https://preprod.cardanoscan.io/transaction/eb12175594d0a13322017388c2d142afbbb82225980dd92eeb64b1033c91825a) |
| Pool deployed (2,000 ADA + 1,000,000,000 tUSD units) | [`5fa98e791955ad8916e7950d93a63531937a43599e4562a45c480b9f47c55369`](https://preprod.cardanoscan.io/transaction/5fa98e791955ad8916e7950d93a63531937a43599e4562a45c480b9f47c55369) |

Risk settings fixed in the vault script: haircut 5%, oracle price at
most 10 minutes old, trade validity range at most
10 minutes. The mock oracle must be refreshed by its operator
before trades and liquidations once its price is older than that.

## Security model

The vault validator only accepts a transaction that keeps every rule; the full
statement is [`spec/vault.md`](spec/vault.md). The main points:

- **The capital never leaves except through a closing path.** A `Trade` must
  produce exactly one continuing vault output at the same address, with the
  same datum and NFT, holding only ADA, tUSD and the NFT, and the value must be
  conserved against the pool's oracle price. Only `Payout`, `LiquidateBreach`
  and `SettleExpired` close a vault, and each pays out exact amounts.
- **The rules can't be changed.** The datum must come out identical. There is
  no redeemer for the funder to withdraw early, and none for the trader to
  withdraw at all.
- **The oracle and pool are fixed when the script is deployed.** They are
  script parameters rather than datum fields: if they were in the datum, a
  malicious funder could create a vault pointing at an oracle they control and
  crash the price to force a liquidation. Every vault uses the same oracle and
  pool, identified by their NFTs.
- **Prices must be fresh.** The oracle must be a reference input no older than
  10 minutes relative to the transaction's validity range, and that range may
  be at most 10 minutes wide.
- **Equity is checked conservatively.** tUSD is valued at the oracle price
  minus a 5% haircut, and rounding always favours the protocol.

### Attack catalogue

Every check in the validators is commented with the attack it stops. Each
attack is a unit test in Aiken; those marked *devnet* are also built as real
transactions in the end-to-end test and must be rejected by the expected
validator. A1–A5 can also be run against a live preprod vault in the app's
Break the Vault page.

| ID | Attack | Stopped by | Tested |
|----|--------|-----------|--------|
| A1 | Trader sends vault funds to their own wallet | Value conservation; one continuing output at the same address | unit, devnet, app |
| A2 | Trader rewrites the rules (datum) | Datum must be identical | unit, devnet, app |
| A3 | Trade that takes equity below the floor | `equity(out) >= min_equity` | unit, devnet, app |
| A4 | Counterfeit oracle | Oracle NFT is a script parameter | unit, devnet, app |
| A5 | Funder withdraws mid-challenge | No funder redeemer exists | unit, devnet, app |
| A6 | Stale oracle price | Freshness against the validity upper bound | unit |
| A7 | Fake pool | Pool NFT is a script parameter | unit |
| A8 | Fake vault / duplicate NFT | One-shot seed minting policy | unit |
| A9 | Double satisfaction across two vaults | Exactly one vault input per transaction | unit, devnet |
| A10 | Payout while holding tUSD (paper profits) | Payout requires zero tUSD | unit |
| A11 | Liquidate a healthy vault | `equity < min_equity` with a fresh, genuine oracle | unit, devnet |
| A12 | Smuggle a foreign token into the vault | Only ADA, tUSD and the vault NFT allowed | unit |
| A13 | Split one vault into two outputs | Exactly one continuing output | unit |
| A14 | Payout to the wrong beneficiary or with short vesting | Exact vesting datum and amount | unit |
| A15 | Rounding exploit | Rounding in the protocol's favour | unit |
| A16 | Trade after the deadline | `upper <= expiry` | unit |
| A17 | Wide validity range to game the clock | `upper - lower <= max_validity_width_ms` | unit |
| A18 | Buy tUSD while in restricted mode | Restricted-mode rule | unit |

### Limitations

- **The oracle is a mock we operate.** Whoever holds its operator key sets the
  price, and the vault can only enforce rules relative to that price. A
  production version would use Charli3 or Orcfax. In the preprod demo the
  backend can hold that key to keep the price fresh and to run the market
  simulator.
- **The vault enforces only what it can verify on-chain.** Offers,
  applications, profiles and alerts live in the backend; vault rules, balances
  and payouts don't depend on them.
- **Closing needs someone to act.** Liquidation, payout and settlement are open
  to anyone, but someone has to submit the transaction.
- **tUSD is a test token** with no backing, minted by the pool operator, and
  the pool's liquidity is provided by the deployer.
- **Not audited.** Preprod and test ADA only.

## How contracts-library is used

The trader's share of the profit is paid through the **Linear Vesting**
contract from [contracts-library](https://github.com/input-output-hk/contracts-library),
used unmodified (deployed hash in the table above).

- **Why:** real prop firms pay out in cycles rather than all at once. Vesting
  streams the trader's share over a set period, and it uses an audited,
  standard contract instead of new payout code of our own.
- **On-chain:** the `Payout` redeemer requires an output at the vesting
  address whose datum is built with the package's own `VestingDatum` type.
  The trader is the beneficiary, the vesting period comes from the vault's
  rules, and the amount must be exactly the trader's share (attack A14).
- **Off-chain:** `@contracts-library/meshjs` provides the vesting script, the
  datum encoding and the trader's claim transaction, which the app's Payouts
  page uses.
- **The funder can't touch it early.** The funder is the vesting `locker` only
  as a recovery route: they can cancel only after a recovery time that falls
  after vesting ends, so they can only recover what the trader never claimed.

## Third-party components

| Component | Used for | Source |
|-----------|----------|--------|
| [cardano-init](https://github.com/input-output-hk/cardano-init) | Project scaffold (Justfiles, devnet scripts, gift-card example) | First commit of this repository |
| [contracts-library](https://github.com/input-output-hk/contracts-library) — Aiken package `input-output-hk/contracts-library-aiken` v0.2.0 | Linear Vesting types (`VestingDatum`, `VestedAsset`) for trader payouts; the vesting validator is used unmodified | `on-chain/aiken.toml` |
| [Aiken stdlib](https://github.com/aiken-lang/stdlib) v4.0.0 | Standard library | `on-chain/aiken.toml` |
| [contracts-library](https://github.com/input-output-hk/contracts-library) — npm `@contracts-library/meshjs` 0.2.0 | Linear Vesting off-chain: the published vesting script, its datum encoding and the trader's claim transaction | `off-chain/package.json` |
| [MeshJS](https://meshjs.dev) | Off-chain transaction building | `off-chain/package.json` |
| [Yaci DevKit](https://devkit.yaci.xyz) | Local devnet for end-to-end tests | `devnet/` |
| [React](https://react.dev), [React Router](https://reactrouter.com), [Vite](https://vite.dev) | Web app UI, routing and build | `frontend/package.json` |
| [vite-plugin-node-polyfills](https://github.com/davidmyersdev/vite-plugin-node-polyfills), [vite-plugin-wasm](https://github.com/Menci/vite-plugin-wasm) | Running MeshJS in the browser | `frontend/package.json` |
| [Hono](https://hono.dev) with `@hono/node-server` | HTTP API | `backend/package.json` |
| Node.js `node:sqlite` | Backend storage | built into Node 22+ |
| [dotenv](https://github.com/motdotla/dotenv) | Backend configuration | `backend/package.json` |

New work for Vawltline: everything under `on-chain/lib/vawltline/`, the
`vault`, `oracle`, `pool` and `tusd` validators in `on-chain/validators/`, the
off-chain client in `off-chain/src/` (`vawltline.ts`, `scripts.ts`, `data.ts`,
`math.ts`, `blueprint.ts`, the devnet end-to-end test
`vawltline.integration.test.ts`, and the cardano-init `node.ts`/`cli.ts`
adapted to it), `backend/`, `frontend/`, and `spec/vault.md`. The web app's
visual design was made for this project. The cardano-init gift-card example has
been removed.
