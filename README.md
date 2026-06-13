# Token Price Snapshot — Chainlink CRE Workflow

A [Chainlink Runtime Environment (CRE)](https://docs.chain.link/cre) workflow (TypeScript)
that, in a **single HTTP-triggered execution**:

1. Accepts a JSON body with a `token` field — e.g. `{ "token": "ETH" }`.
2. Reads the current USD price of that token from a **Chainlink Data Feed on Sepolia** via the **EVM Read** capability.
3. Writes the result **on-chain** via the **EVM Write** capability (signed report → Chainlink Forwarder → consumer contract).

The on-chain record is an `ISnapshot.Record`:

```solidity
struct Record {
    string  token;       // e.g. "ETH"
    uint256 price;       // feed answer (raw, feed-native decimals — ETH/USD has 8)
    uint256 blockNumber; // block at which the Data Feed answer was last updated
    uint256 timestamp;   // feed `updatedAt` (Unix seconds)
}
```

> **How `blockNumber` is obtained (per the assignment requirement).** Chainlink aggregators
> emit `AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt)`
> on every answer update. The workflow reads `latestRoundData()` for the price and
> `updatedAt`, resolves the underlying aggregator via `aggregator()`, and then uses an
> EVM Read (`filterLogs`) to find the most recent `AnswerUpdated` log — its **block
> number** is the block at which the answer was last updated. It is **not** the read
> block and **not** hardcoded.

---

## Repository layout

```
.
├── my-workflow/                 # The CRE workflow
│   ├── main.ts                  # HTTP trigger → EVM Read (feed) → EVM Write (consumer)
│   ├── contracts/abi.ts         # AggregatorV3 + AnswerUpdated ABI
│   ├── config.staging.json      # Feed addresses, consumer address, chain, gas
│   ├── config.production.json
│   ├── workflow.yaml            # Workflow targets / artifact paths
│   ├── package.json
│   └── tsconfig.json
├── contracts/                   # Solidity (Foundry) for the consumer contract
│   ├── src/
│   │   ├── ISnapshot.sol         # Record struct + snapshot() signature
│   │   ├── SnapshotConsumer.sol  # onReport → stores Record (the deploy target)
│   │   ├── ReceiverTemplate.sol  # Forwarder check + identity checks (security base)
│   │   ├── interfaces/{IReceiver,IERC165}.sol
│   │   └── vendor/Ownable.sol
│   ├── script/Deploy.s.sol
│   └── foundry.toml
├── project.yaml                 # Shared RPC endpoints (per target)
├── secrets.yaml                 # Secrets template (none required to simulate)
├── .env.example                 # Copy to .env (never commit .env)
└── README.md
```

## Prerequisites

- [Bun](https://bun.com/) ≥ 1.2.21 (`bun --version`)
- [CRE CLI](https://docs.chain.link/cre/getting-started/cli-installation) (`cre --version`), logged in (`cre login`)
- [Foundry](https://book.getfoundry.sh/getting-started/installation) (`forge --version`) for contract deployment
- A **funded Sepolia account** — get test ETH at https://faucets.chain.link/sepolia

## Chainlink Data Feeds used (Ethereum Sepolia)

| Token | Pair      | Aggregator proxy |
| ----- | --------- | ---------------- |
| ETH   | ETH / USD | `0x694AA1769357215DE4FAC081bf1f309aDC325306` |
| BTC   | BTC / USD | `0x1b44F3514812d835EB1BDB0acB33d3fA3351Ee43` |
| LINK  | LINK / USD| `0xc59E3633BAAC79493d908e63626716e204A45EdF` |

See the full list: https://docs.chain.link/data-feeds/price-feeds/addresses

---

## Step 1 — Configure environment

```bash
cp .env.example .env
# Edit .env:
#   CRE_ETH_PRIVATE_KEY  -> funded Sepolia key, raw 64 hex chars, NO 0x prefix (used by the CRE simulator)
#   PRIVATE_KEY          -> deployer key for Foundry, WITH 0x prefix
#   FORWARDER_ADDRESS    -> Chainlink Forwarder (see below)
```

## Step 2 — Deploy the consumer contract to Sepolia

The workflow writes through a Chainlink **Forwarder**, which calls `onReport()` on your
`SnapshotConsumer`. The contract's constructor stores the trusted forwarder address (this
is the **forwarder check**): only that address can call `onReport`.

For **local simulation** (`cre workflow simulate`), use the Sepolia **MockForwarder**:

```
0x15fC6ae953E024d975e77382eEeC56A9101f9F88
```

> Confirm the exact forwarder address by running `cre workflow simulate` once — it prints
> the chains and their forwarder addresses for your tenant. If it differs, either redeploy
> with the right value or call `setForwarderAddress(<addr>)` (owner only). For a deployed
> (non-simulated) workflow, use the Sepolia **KeystoneForwarder** `0xF8344CFd5c43616a4366C34E3EEE75af79a74482`.

Deploy with Foundry:

```bash
cd contracts
forge install foundry-rs/forge-std --no-commit   # one-time
forge build

# Loads PRIVATE_KEY and FORWARDER_ADDRESS from the repo-root .env
set -a && source ../.env && set +a

forge script script/Deploy.s.sol:Deploy \
  --rpc-url "$SEPOLIA_RPC_URL" \
  --broadcast --verify
cd ..
```

Copy the deployed address from the output (`SnapshotConsumer deployed at: 0x...`).

## Step 3 — Point the workflow at your contract

Edit `my-workflow/config.staging.json` and set `consumerAddress` to the deployed address:

```json
{
  "chainName": "ethereum-testnet-sepolia",
  "consumerAddress": "0xYourDeployedSnapshotConsumer",
  "gasLimit": "500000",
  "blockTimeSeconds": 12,
  "logSearchMargin": 1200,
  "feeds": {
    "ETH": "0x694AA1769357215DE4FAC081bf1f309aDC325306",
    "BTC": "0x1b44F3514812d835EB1BDB0acB33d3fA3351Ee43",
    "LINK": "0xc59E3633BAAC79493d908e63626716e204A45EdF"
  }
}
```

## Step 4 — Install workflow dependencies

```bash
cd my-workflow
bun install            # runs `bunx cre-setup` automatically
cd ..
```

## Step 5 — Simulate (broadcasts the on-chain write)

Run from the **project root**. This is the exact command required by the assignment:

```bash
cre workflow simulate my-workflow --broadcast
```

- When prompted, select the `staging-settings` target and the HTTP trigger, then provide
  the body `{"token":"ETH"}`.
- The `--broadcast` flag sends the real EVM Write transaction (without it, the write is a
  dry run and the tx hash is empty).

Fully non-interactive equivalent:

```bash
cre workflow simulate my-workflow \
  --target staging-settings \
  --broadcast \
  --non-interactive \
  --trigger-index 0 \
  --http-payload '{"token":"ETH"}'
```

### Expected output (abridged)

```
[USER LOG] Received request for token: ETH
[USER LOG] Feed 0x694AA1...306 -> price=..., updatedAt=..., roundId=...
[USER LOG] Underlying aggregator: 0x...
[USER LOG] Answer last updated at block: 1234567
[USER LOG] Writing snapshot to 0xYourConsumer: token=ETH, price=..., blockNumber=1234567, timestamp=...
[USER LOG] Write submitted. txHash=0x...
[USER LOG] View on Etherscan: https://sepolia.etherscan.io/tx/0x...
```

## Step 6 — Verify on-chain

The wallet interacts with the **Forwarder**, which then calls your `SnapshotConsumer`.
Read back the stored record (8-decimal price for USD feeds):

```bash
cast call <CONSUMER_ADDRESS> "snapshot(string)(string,uint256,uint256,uint256)" "ETH" \
  --rpc-url "$SEPOLIA_RPC_URL"
```

or use `latestSnapshot()` for the most recently stored record.

---

## How it works (data flow)

```
HTTP { "token": "ETH" }
        │
        ▼
  decodeJson(payload.input)         ── parse token
        │
        ▼
  EVMClient.callContract            ── EVM Read: latestRoundData() → price, updatedAt
        │
        ▼
  EVMClient.callContract            ── EVM Read: aggregator()
  + headerByNumber + filterLogs     ── EVM Read: AnswerUpdated log → blockNumber of update
        │
        ▼
  runtime.report(...)               ── DON-signed report of Record(token,price,blockNumber,timestamp)
        │
        ▼
  EVMClient.writeReport(...)        ── EVM Write: Forwarder → SnapshotConsumer.onReport()
                                         (forwarder check enforced in ReceiverTemplate)
```

## Security notes

- **Forwarder check**: `ReceiverTemplate` requires the forwarder address at construction;
  `onReport` reverts with `InvalidSender` unless `msg.sender` is that forwarder.
- **Optional identity checks**: `setExpectedWorkflowId` / `setExpectedAuthor` can be enabled
  after deployment for production (do **not** enable them for simulation — the MockForwarder
  doesn't supply that metadata).
- **No secrets committed**: use `.env` (git-ignored) and the `secrets.yaml` template.
```
