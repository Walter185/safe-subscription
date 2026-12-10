# Booking deposit escrow

The customer and venue agree on an ADA deposit and a deadline. The customer funds one script output per reservation. The wallet interface shows the venue address, amount and deadline before the customer signs.

| Action | Required signature | Destination | Transaction validity |
| --- | --- | --- | --- |
| Approve refund | Venue | Customer | Before the deadline |
| Approve payout | Customer | Venue | Before the deadline |
| Reclaim deposit | Customer | Customer | At or after the deadline |

The datum records the two payment addresses, the refund deadline and an opaque reservation reference. No names, email addresses or reservation details go on-chain. The validator uses the consumed output to determine the actual lovelace locked and requires a settlement output paying that amount to the authorized recipient. The transaction pays its fees from separate wallet inputs. The initial design permits one escrow input per settlement and assumes ADA-only deposits.

Use the ContractsLibrary Settings reference to gate voluntary settlement. An expired refund remains available to the customer during a pause so the venue or protocol operator cannot block recovery indefinitely.

Test all three valid settlement paths, signatures from the wrong party, an incorrect destination, underpayment, a validity range that crosses the deadline, multiple escrow inputs and refund availability during a pause.
