use aiken/collection/list
use aiken/interval.{Finite}
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId, from_lovelace, lovelace_of}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use helpers.{
  mock_output_reference, test_settings_policy, test_settings_token_name,
  with_settings,
}
use protocol_settings

pub type Terms {
  customer: Address,
  provider: Address,
  minimum: Int,
  maximum: Int,
  starts_at: Int,
  period_length: Int,
  expires_at: Int,
}

pub type Subscription {
  terms: Terms,
  last_paid_period: Int,
}

pub type Action {
  Collect { amount: Int }
  Cancel
}

validator subscription(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) {
  spend(
    datum: Option<Subscription>,
    action: Action,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(subscription) = datum
    let Subscription { terms, last_paid_period } = subscription
    expect Some(own_input) = list.find(
      tx.inputs,
      fn(input) { input.output_reference == own_ref },
    )
    let own_address = own_input.output.address
    let balance = lovelace_of(own_input.output.value)

    // A payout cannot satisfy another validator's spending conditions.
    expect
      list.all(
        tx.inputs,
        fn(input) {
          when input.output.address.payment_credential is {
            Script(_) -> input.output_reference == own_ref
            VerificationKey(_) -> True
          }
        },
      )

    let continuation = list.filter(
      tx.outputs,
      fn(output) {
        output.address.payment_credential == own_address.payment_credential
      },
    )

    when action is {
      Cancel -> {
        expect VerificationKey(customer_key) = terms.customer.payment_credential
        list.has(tx.extra_signatories, customer_key) && continuation == [] && list.any(
          tx.outputs,
          fn(output) {
            output.address == terms.customer && output.value == own_input.output.value
          },
        )
      }
      Collect { amount } -> {
        expect VerificationKey(provider_key) = terms.provider.payment_credential
        expect VerificationKey(_) = terms.customer.payment_credential
        expect terms.minimum > 0 && terms.maximum >= terms.minimum
        expect terms.period_length > 0 && terms.expires_at > terms.starts_at
        expect amount >= terms.minimum && amount <= terms.maximum
        expect
          balance > amount && own_input.output.value == from_lovelace(balance)
        expect list.has(tx.extra_signatories, provider_key)

        let settings = protocol_settings.read(
          tx,
          settings_policy,
          settings_token_name,
        )
        expect !settings.pause_protocol

        let range = tx.validity_range
        expect Finite(start) = range.lower_bound.bound_type
        expect Finite(end) = range.upper_bound.bound_type
        expect start >= terms.starts_at && start < end
        let period = ( start - terms.starts_at ) / terms.period_length
        let next_period = terms.starts_at + ( period + 1 ) * terms.period_length
        expect period > last_paid_period && start < terms.expires_at
        expect
          (
            end < next_period || end == next_period && !range.upper_bound.is_inclusive
          ) && (
            end < terms.expires_at || end == terms.expires_at && !range.upper_bound.is_inclusive
          )

        expect [next] = continuation
        expect InlineDatum(next_datum) = next.datum
        expect next_state: Subscription = next_datum
        next.address == own_address && next.value == from_lovelace(
          balance - amount,
        ) && next_state == Subscription { terms, last_paid_period: period } && list.any(
          tx.outputs,
          fn(output) {
            output.address == terms.provider && output.value == from_lovelace(
              amount,
            )
          },
        )
      }
    }
  }

  else(_) {
    fail
  }
}

pub type RechargeAction {
  Charge { amount: Int }
  Close
  AddBalance { amount: Int }
  AmendTerms
}

validator rechargeable_subscription(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) {
  spend(
    datum: Option<Subscription>,
    action: RechargeAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    when action is {
      Charge { amount } ->
        subscription.spend(
          settings_policy,
          settings_token_name,
          datum,
          Collect { amount },
          own_ref,
          tx,
        )
      Close ->
        subscription.spend(
          settings_policy,
          settings_token_name,
          datum,
          Cancel,
          own_ref,
          tx,
        )
      _ -> {
        expect Some(state) = datum
        expect VerificationKey(customer) = state.terms.customer.payment_credential
        expect list.has(tx.extra_signatories, customer)
        expect [own_input] = list.filter(
          tx.inputs,
          fn(input) {
            when input.output.address.payment_credential is {
              Script(_) -> True
              VerificationKey(_) -> False
            }
          },
        )
        expect own_input.output_reference == own_ref
        let own_address = own_input.output.address
        let balance = lovelace_of(own_input.output.value)
        expect own_input.output.value == from_lovelace(balance)
        expect [next] = list.filter(
          tx.outputs,
          fn(output) {
            output.address.payment_credential == own_address.payment_credential
          },
        )
        expect InlineDatum(next_datum) = next.datum
        expect next_state: Subscription = next_datum
        expect next.address == own_address
        when action is {
          AddBalance { amount } ->
            amount > 0 && next_state == state && next.value == from_lovelace(balance + amount)
          AmendTerms -> {
            let terms = next_state.terms
            expect VerificationKey(_) = terms.provider.payment_credential
            lovelace_of(next.value) >= balance &&
            next.value == from_lovelace(lovelace_of(next.value)) &&
            next_state.last_paid_period == state.last_paid_period &&
            terms.customer == state.terms.customer &&
            terms.starts_at == state.terms.starts_at &&
            terms.minimum > 0 && terms.maximum >= terms.minimum &&
            terms.period_length > 0 && terms.expires_at > terms.starts_at
          }
          _ -> False
        }
      }
    }
  }

  else(_) {
    fail
  }
}

const customer_key = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const provider_key = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const script_hash = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

fn example() -> Subscription {
  Subscription {
    terms: Terms {
      customer: address.from_verification_key(customer_key),
      provider: address.from_verification_key(provider_key),
      minimum: 10_000_000,
      maximum: 11_000_000,
      starts_at: 1_000,
      period_length: 1_000,
      expires_at: 4_000,
    },
    last_paid_period: -1,
  }
}

fn payout(recipient: Address, amount: Int) -> Output {
  Output {
    address: recipient,
    value: from_lovelace(amount),
    datum: NoDatum,
    reference_script: None,
  }
}

fn state_output(state: Subscription, balance: Int) -> Output {
  Output {
    ..payout(address.from_script(script_hash), balance),
    datum: InlineDatum(state),
  }
}

fn initial_input(state: Subscription) -> Input {
  Input {
    output_reference: mock_output_reference(0),
    output: state_output(state, 50_000_000),
  }
}

fn charge_tx(state: Subscription, amount: Int, period: Int) -> Transaction {
  let start = state.terms.starts_at + period * state.terms.period_length
  Transaction {
    ..placeholder,
    inputs: [initial_input(state)],
    outputs: [
      state_output(
        Subscription { ..state, last_paid_period: period },
        50_000_000 - amount,
      ),
      payout(state.terms.provider, amount),
    ],
    extra_signatories: [provider_key],
    validity_range: interval.between(start + 10, start + 100),
  }
    |> with_settings(False)
}

fn validate(state: Subscription, action: Action, tx: Transaction) -> Bool {
  subscription.spend(
    test_settings_policy,
    test_settings_token_name,
    Some(state),
    action,
    mock_output_reference(0),
    tx,
  )
}

fn validate_recharge(state: Subscription, next: Subscription, signer: ByteArray, balance: Int) -> Bool {
  rechargeable_subscription.spend(
    test_settings_policy,
    test_settings_token_name,
    Some(state),
    AddBalance { amount: 5_000_000 },
    mock_output_reference(0),
    Transaction {
      ..placeholder,
      inputs: [initial_input(state)],
      outputs: [state_output(next, balance)],
      extra_signatories: [signer],
    },
  )
}

test customer_can_recharge_without_changing_the_paid_period() {
  let state = Subscription { ..example(), last_paid_period: 0 }
  validate_recharge(state, state, customer_key, 55_000_000)
}

test recharge_rejects_provider_signature() fail {
  let state = example()
  validate_recharge(state, state, provider_key, 55_000_000)
}

test recharge_rejects_changed_paid_period() fail {
  let state = Subscription { ..example(), last_paid_period: 0 }
  expect validate_recharge(state, example(), customer_key, 55_000_000)
}

test recharge_rejects_reduced_balance() fail {
  let state = example()
  expect validate_recharge(state, state, customer_key, 49_000_000)
}

test collects_an_in_range_price_in_a_later_period() {
  let state = Subscription { ..example(), last_paid_period: 0 }
  validate(
    state,
    Collect { amount: 10_500_000 },
    charge_tx(state, 10_500_000, 1),
  )
}

test rejects_a_price_above_the_cap() fail {
  let state = example()
  validate(
    state,
    Collect { amount: 11_500_000 },
    charge_tx(state, 11_500_000, 0),
  )
}

test rejects_a_second_charge_in_the_same_period() fail {
  let state = Subscription { ..example(), last_paid_period: 0 }
  validate(
    state,
    Collect { amount: 10_500_000 },
    charge_tx(state, 10_500_000, 0),
  )
}

test rejects_the_wrong_provider_signature() fail {
  let state = example()
  let tx = Transaction {
    ..charge_tx(state, 10_500_000, 0),
    extra_signatories: [customer_key],
  }
  validate(state, Collect { amount: 10_500_000 }, tx)
}

test rejects_a_different_payout_address() fail {
  let state = example()
  let tx = charge_tx(state, 10_500_000, 0)
  expect [next, _] = tx.outputs
  validate(
    state,
    Collect { amount: 10_500_000 },
    Transaction {
      ..tx,
      outputs: [next, payout(state.terms.customer, 10_500_000)],
    },
  )
}

test rejects_a_range_crossing_the_next_period() fail {
  let state = example()
  let tx = Transaction {
    ..charge_tx(state, 10_500_000, 0),
    validity_range: interval.between(1_990, 2_010),
  }
  validate(state, Collect { amount: 10_500_000 }, tx)
}

test rejects_changed_terms() fail {
  let state = example()
  let tx = charge_tx(state, 10_500_000, 0)
  expect [_, paid] = tx.outputs
  let changed = Subscription {
    terms: Terms { ..state.terms, maximum: 20_000_000 },
    last_paid_period: 0,
  }
  validate(
    state,
    Collect { amount: 10_500_000 },
    Transaction { ..tx, outputs: [state_output(changed, 39_500_000), paid] },
  )
}

test rejects_collection_while_paused() fail {
  let state = example()
  validate(
    state,
    Collect { amount: 10_500_000 },
    charge_tx(state, 10_500_000, 0) |> with_settings(True),
  )
}

fn cancel_tx(state: Subscription) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [initial_input(state)],
    outputs: [payout(state.terms.customer, 50_000_000)],
    extra_signatories: [customer_key],
    validity_range: interval.after(state.terms.expires_at + 1),
  }
}

test cancels_after_expiry_even_when_paused() {
  let state = example()
  validate(state, Cancel, cancel_tx(state) |> with_settings(True))
}

test rejects_cancellation_without_the_customer() fail {
  let state = example()
  validate(
    state,
    Cancel,
    Transaction { ..cancel_tx(state), extra_signatories: [provider_key] },
  )
}

test rejects_cancellation_that_underpays() fail {
  let state = example()
  let tx = Transaction {
    ..cancel_tx(state),
    outputs: [payout(state.terms.customer, 49_000_000)],
  }
  validate(state, Cancel, tx)
}
