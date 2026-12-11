# Local verification

Safe Subscription was verified on December 10, 2026, against an ephemeral Cardano chain in Yaci DevKit 0.12.0. The test ran in a Linux container on Docker Desktop. The tested source is [commit `a771c8f`](https://github.com/Walter185/safe-subscription/commit/a771c8f).

## Results

| Check | Observed result |
| --- | --- |
| Aiken | 18 tests passed, including 11 subscription-validator tests |
| Yaci smoke test | The indexer served the chain and loaded six blueprint entries |
| Funding | The customer funded one subscription with 50 test ADA |
| Price restriction | The integration test rejected 11.50 ADA above an 11 ADA cap. Aiken separately verified that the validator rejects the over-cap redeemer. |
| Approved charge | The provider collected 10.50 ADA. The continuing output held 39.50 ADA. |
| Duplicate charge | The integration test rejected a second charge in the same period. Aiken separately verified the same restriction in the validator. |
| Cancellation | The customer signed a cancellation and received the remaining 39.50 ADA. |

```text
Summary 18 checks, 0 errors, 0 warnings
Devnet integration smoke test passed.
✓ src/subscription.integration.test.ts (1 test) 13572ms
  ✓ Safe Subscription on Yaci > funds, collects an approved charge, and cancels the remaining authorization
Test Files  1 passed (1)
     Tests  1 passed (1)
Tearing down the ephemeral devnet ...
✓ All tests passed
```

The off-chain integration phase was scoped to [the subscription test](../off-chain/src/subscription.integration.test.ts). Its two temporary wallets were funded by the Yaci faucet. The transaction confirmations belong to the disposable local chain. Cardano Preprod and real Lace signatures remain separate verification steps.

## Reproduce

At commit `d7f221a`, the targeted Safe Subscription integration test on Yaci funded 50 tADA, collected 10.50 tADA and recharged 5 tADA with one customer signature. The continuing output held 44.50 tADA and preserved the original terms and last paid period. A second charge for that period was rejected. Cancellation then refunded 44.50 tADA. Aiken passed 22 checks, including four checks for the rechargeable validator.

The full suite was rerun at commit `6178782` on Linux with Yaci DevKit 0.12.0 and Cardano Node 10.6.2. Both commands below passed. The run included 18 Aiken checks, the devnet smoke test, and 11 TypeScript tests with the GiftCard and Safe Subscription integration scenarios enabled. Run the integration scenarios sequentially because they share the devnet faucet.

From the repository root on Linux with Node.js, Aiken, Just, and Yaci DevKit available, run:

```bash
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

The devnet test selects Cardano Node 10.6.2 for Yaci. Set `CARDANO_INIT_DEVNET_NODE_VERSION` to test another compatible devnet release.
