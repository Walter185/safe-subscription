# Safe Subscription

A customer funds a prepaid ADA balance for one provider. The authorization defines the provider's signing key and payout address, the minimum and maximum charge, the start time, the billing interval, and an expiry. The approved price range is an absolute bound for every period.

For example, a customer approving a 10 ADA subscription might authorize a range of 10 to 11 ADA per billing period. A charge of 10.50 ADA is allowed. A charge of 11.50 ADA requires a new authorization from the customer.

## Transactions

| Action | Authorization | Result |
| --- | --- | --- |
| Fund | Customer signs the funding transaction | Locks a finite ADA balance under the approved terms |
| Collect | Approved provider signs | Pays the recorded provider address once in the current billing period |
| Top up | Customer signs | Increases the prepaid ADA balance at the rechargeable validator while preserving the entire datum |
| Cancel | Customer signs | Returns the unspent balance to the recorded customer address |

The provider submits each collection transaction. Prepaid funds bound the total amount that can be collected. Any change to the provider, price range, billing interval, or expiry requires a new authorization funded by the customer.

An optional off-chain invoice records the provider's description and requested amount for the current billing period of an unspent subscription output. It adds no on-chain spending permission. The backend binds the collection transaction to the invoice amount and billing period and records its accepted transaction hash. Both parties can read the invoice through a wallet-verified session, and it is marked paid after the submitted transaction is found in a Preprod block.

The original validator remains available for existing subscriptions. The rechargeable validator keeps the original collection and cancellation rules. A top-up consumes only the subscription script input and recreates exactly one output at the same full address, with the same terms and last paid period, and with exactly the additional positive ADA amount. For an original subscription, the first top-up moves it to the rechargeable validator in one customer-signed transaction. The original validator requires a separate full refund output to the customer, so the customer's wallet must have enough ADA inputs to fund the full new prepaid balance and the fee. Fees and collateral come from the customer's wallet. Invoices are linked through the continuing outputs, including an original output with the same customer, start date, and paid period. The rechargeable validator accepts an edit signed by the customer that preserves the address, customer, start date, and paid period, while keeping or increasing the balance. Editing an original authorization uses the cancellation rule and a new rechargeable output in the same transaction.

## Validator rules

- Store monetary values in lovelace and timestamps in POSIX milliseconds. Require a positive billing interval, ordered price bounds, and an expiry after the start time.
- For collection, require a bounded transaction validity range wholly inside one billing period and before expiry. The current period must be later than the recorded last paid period. Unused periods expire without accumulating charges.
- Require exactly one script input per transaction, the subscription being spent. This prevents another script input from relying on the same payout. A collection creates exactly one continuing output that preserves the terms, records the paid period, and keeps the entire unused balance at the validator. A separate payout output pays the approved amount to the exact provider address. Cancellation sends the full remaining value to the recorded customer address. Fees are funded from separate wallet inputs.
- Gate collection through the designated ContractsLibrary Settings instance. Customer cancellation remains available while collections are paused and after expiry.
- Keep payer and provider details off-chain. Record only the keys, addresses and terms needed to validate the transaction.

## Verification

Test an authorized charge at the original rate and a later charge within the range. Reject charges outside the range, a different provider key or destination, a second charge in the same period, a validity range crossing a period boundary, altered continuation terms, and collection while paused. Confirm that the customer can recover the unused balance after cancellation, including while paused. Use short billing periods for the Preprod demonstration.
