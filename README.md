# HyperLatch Audit Kit

Selected HyperLatch source for reviewing wallet approvals, position reduction safeguards, and strategy replay.

Official website: [HyperLatch — Hyperliquid Trading Terminal](https://hyperlatch.xyz/).

| Module | What to review |
| --- | --- |
| [Wallet approvals](lib/execution-network.ts) and [typed data](lib/approval-signing.ts) | Agent Wallet and Builder Fee authorization, expected network, active wallet, fee cap and recipient, and signer recovery from the original challenge. |
| [Reduce-only safeguards](lib/reduce-only.ts) | Position consistency, stale order-book rejection, size rounding, slippage bounds, and protective stop checks. |
| [Strategy JSON](lib/developer.ts) and [replay](lib/replay.ts) | Strategy validation, rule evaluation, closed-candle replay, and [holding-style comparison](lib/replay-styles.ts). |

The public snapshot extracts these checks from the application and has no trading transport or credential storage. In the deployed worker, a successful state transition reserves a single client order ID before a reduce-only IOC is sent. An uncertain response is reconciled using that original ID. Reviewing the worker's persistence and exchange integration requires code outside this snapshot.

Run the offline tests with Node.js 24 or later.

```sh
npm ci
npm test
```
