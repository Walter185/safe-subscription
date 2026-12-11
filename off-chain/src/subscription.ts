import {
  applyParamsToScript,
  deserializeAddress,
  deserializeDatum,
  guard,
  mConStr0,
  mConStr1,
  mConStr2,
  mConStr3,
  mPubKeyAddress,
  output,
  referenceInput,
  serializeAddressObj,
  spend,
  TxBuilder,
  validity,
  type NetworkInput,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import { bundledBlueprint, findSettingsUtxo, findValidator, type GiftCardProvider, type SettingsRef } from "./contract.js";
import { chainTime } from "./settings.js";

export type SubscriptionTerms = {
  customer: string;
  provider: string;
  minimum: number;
  maximum: number;
  startsAt: number;
  periodLength: number;
  expiresAt: number;
};

type DatumField = { int?: number | bigint; fields?: DatumField[] };
type SerializedAddress = Parameters<typeof serializeAddressObj>[0];
type SubscriptionFields = {
  fields?: [{ fields?: [SerializedAddress, SerializedAddress, ...DatumField[]] }, DatumField];
};
type ContractInput = { provider: GiftCardProvider; network: NetworkInput; settings: SettingsRef; legacy?: boolean };

export function subscriptionPaymentKey(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!address.startsWith("addr_test1") || !pubKeyHash) {
    throw new Error("Use a testnet address controlled by a payment key.");
  }
  return pubKeyHash;
}

function encodeAddress(address: string) {
  const key = subscriptionPaymentKey(address);
  const { stakeCredentialHash, stakeScriptCredentialHash } = deserializeAddress(address);
  return mPubKeyAddress(key, stakeCredentialHash || stakeScriptCredentialHash || undefined, !!stakeScriptCredentialHash);
}

function checkTerms(terms: SubscriptionTerms) {
  const quantities = [terms.minimum, terms.maximum, terms.startsAt, terms.periodLength, terms.expiresAt];
  if (quantities.some((value) => !Number.isSafeInteger(value) || value <= 0)
      || terms.minimum > terms.maximum || terms.startsAt >= terms.expiresAt) {
    throw new Error("The price range, billing interval, or expiry is invalid.");
  }
}

export function subscriptionDatum(terms: SubscriptionTerms, lastPaidPeriod: number) {
  checkTerms(terms);
  return mConStr0([
    mConStr0([
      encodeAddress(terms.customer), encodeAddress(terms.provider), terms.minimum,
      terms.maximum, terms.startsAt, terms.periodLength, terms.expiresAt,
    ]),
    lastPaidPeriod,
  ]);
}

function integer(field: DatumField | undefined) {
  const value = Number(field?.int);
  if (!Number.isSafeInteger(value)) throw new Error("The subscription datum contains an invalid integer.");
  return value;
}

export function readSubscription(utxo: UTxO) {
  if (!utxo.output.plutusData) throw new Error("The subscription output has no inline datum.");
  const { fields } = deserializeDatum<SubscriptionFields>(utxo.output.plutusData);
  const [customer, provider, minimum, maximum, startsAt, periodLength, expiresAt] = fields?.[0]?.fields ?? [];
  if (!customer || !provider) throw new Error("The subscription datum contains no payment addresses.");
  const terms: SubscriptionTerms = {
    customer: serializeAddressObj(customer, 0),
    provider: serializeAddressObj(provider, 0),
    minimum: integer(minimum), maximum: integer(maximum), startsAt: integer(startsAt),
    periodLength: integer(periodLength), expiresAt: integer(expiresAt),
  };
  checkTerms(terms);
  const lastPaidPeriod = integer(fields?.[1]);
  const balance = utxo.output.amount.reduce((total, asset) => {
    if (asset.unit !== "lovelace") throw new Error("Only ADA subscription outputs can be used here.");
    return total + Number(asset.quantity);
  }, 0);
  if (!Number.isSafeInteger(balance) || balance <= 0) throw new Error("The subscription balance is invalid.");
  return { terms, lastPaidPeriod, balance };
}

export class SubscriptionContract {
  readonly address: string;
  readonly supportsTopUp: boolean;
  private readonly builder: TxBuilder;
  private readonly script: { code: string; version: "V3" };

  constructor(private readonly input: ContractInput) {
    if (!bundledBlueprint) throw new Error("Run just build to compile the subscription validator first.");
    this.supportsTopUp = !input.legacy;
    const code = findValidator(bundledBlueprint, this.supportsTopUp
      ? "subscription.rechargeable_subscription.spend" : "subscription.subscription.spend");
    this.script = {
      code: applyParamsToScript(code, [input.settings.policyId, input.settings.tokenName]),
      version: "V3",
    };
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.address = this.builder.scriptAddress(this.script);
  }

  fund(wallet: TxWallet, terms: SubscriptionTerms, balance: number) {
    const datum = subscriptionDatum(terms, -1);
    if (!Number.isSafeInteger(balance) || balance < terms.maximum) {
      throw new Error("The prepaid balance must cover the approved price cap.");
    }
    return this.builder.build([
      guard.pubKey({ address: terms.customer }),
      output({ address: this.address, value: { lovelace: BigInt(balance) }, datum: { type: "inline", data: datum }, label: "subscription" }),
    ], { payer: wallet });
  }

  async collect(wallet: TxWallet, utxo: UTxO, amount: number, expectedPeriod?: number) {
    const { terms, lastPaidPeriod, balance } = this.read(utxo);
    if (!Number.isSafeInteger(amount) || amount < terms.minimum || amount > terms.maximum) {
      throw new Error("The charge is outside the approved price range.");
    }
    if (amount >= balance) throw new Error("The prepaid balance must cover the charge and the continuing output.");
    const now = await chainTime(this.input.provider);
    const period = Math.floor((now - terms.startsAt) / terms.periodLength);
    if (expectedPeriod !== undefined && period !== expectedPeriod) throw new Error("This invoice is for another billing period.");
    if (now < terms.startsAt || now >= terms.expiresAt) throw new Error("The authorization is outside its active term.");
    if (period <= lastPaidPeriod) throw new Error("The provider already collected in this billing period.");
    const end = Math.min(terms.startsAt + (period + 1) * terms.periodLength, terms.expiresAt, now + 180_000);
    if (end - now < 20_000) throw new Error("This billing period is closing. Try again in the next period.");

    const settings = await findSettingsUtxo(this.input.provider, this.input.settings);
    if (!settings) throw new Error("The Settings output is not available. Wait for confirmation.");
    const built = await this.builder.build([
      guard.pubKey({ address: terms.provider }),
      validity({ from: now, until: end }),
      spend.plutus({ utxo, script: this.script, redeemer: { data: mConStr0([amount]) } }),
      referenceInput({ utxo: settings }),
      output({ address: terms.provider, value: { lovelace: BigInt(amount) }, label: "payment" }),
      output({
        address: this.address,
        value: { lovelace: BigInt(balance - amount) },
        datum: { type: "inline", data: subscriptionDatum(terms, period) },
        label: "subscription",
      }),
    ], { payer: wallet });
    return built;
  }

  cancel(wallet: TxWallet, utxo: UTxO) {
    const { terms, balance } = this.read(utxo);
    return this.builder.build([
      guard.pubKey({ address: terms.customer }),
      spend.plutus({ utxo, script: this.script, redeemer: { data: mConStr1([]) } }),
      output({ address: terms.customer, value: { lovelace: BigInt(balance) }, label: "refund" }),
    ], { payer: wallet });
  }

  amend(
    wallet: TxWallet,
    utxo: UTxO,
    changes: Pick<SubscriptionTerms, "provider" | "minimum" | "maximum" | "periodLength" | "expiresAt">,
    nextBalance: number,
    destination: SubscriptionContract = this,
  ) {
    const { terms, balance, lastPaidPeriod } = this.read(utxo);
    if (!Number.isSafeInteger(nextBalance) || nextBalance < balance) {
      throw new Error("The prepaid balance cannot be reduced in Edit.");
    }
    const legacyRefund = this.supportsTopUp ? [] : [
      output({ address: terms.customer, value: { lovelace: BigInt(balance) }, label: "refund" }),
    ];
    return this.builder.build([
      guard.pubKey({ address: terms.customer }),
      spend.plutus({
        utxo, script: this.script, redeemer: { data: this.supportsTopUp ? mConStr3([]) : mConStr1([]) },
      }),
      ...legacyRefund,
      output({
        address: destination.address,
        value: { lovelace: BigInt(nextBalance) },
        datum: { type: "inline", data: subscriptionDatum({ ...terms, ...changes }, lastPaidPeriod) },
        label: "subscription",
      }),
    ], { payer: wallet });
  }

  topUp(wallet: TxWallet, utxo: UTxO, amount: number, destination: SubscriptionContract = this) {
    if (!destination.supportsTopUp || (this.supportsTopUp && destination.address !== this.address)) {
      throw new Error("Use the rechargeable contract for the top-up.");
    }
    const { terms, lastPaidPeriod, balance } = this.read(utxo);
    if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(balance + amount)) {
      throw new Error("Enter a valid positive top-up amount.");
    }
    const legacyRefund = this.supportsTopUp ? [] : [
      output({ address: terms.customer, value: { lovelace: BigInt(balance) }, label: "refund" }),
    ];
    return this.builder.build([
      guard.pubKey({ address: terms.customer }),
      spend.plutus({ utxo, script: this.script, redeemer: { data: this.supportsTopUp ? mConStr2([amount]) : mConStr1([]) } }),
      ...legacyRefund,
      output({
        address: destination.address,
        value: { lovelace: BigInt(balance + amount) },
        datum: { type: "inline", data: subscriptionDatum(terms, lastPaidPeriod) },
        label: "subscription",
      }),
    ], { payer: wallet });
  }

  read(utxo: UTxO) {
    if (utxo.output.address !== this.address) throw new Error("The output is not at this subscription validator.");
    return readSubscription(utxo);
  }

  async portfolio(address: string) {
    const paymentKey = subscriptionPaymentKey(address);
    const outputs = await this.input.provider.fetchAddressUTxOs(this.address);
    const entries = outputs.flatMap((utxo) => {
      try {
        const state = this.read(utxo);
        const customer = subscriptionPaymentKey(state.terms.customer) === paymentKey;
        const provider = subscriptionPaymentKey(state.terms.provider) === paymentKey;
        if (!customer && !provider) return [];
        const role = customer && provider ? "Customer and provider" : customer ? "Customer" : "Provider";
        return [{ ...state, role, reference: utxo.input, supportsTopUp: this.supportsTopUp }];
      } catch {
        // Anyone can send unrelated outputs to a script address.
        return [];
      }
    });
    return entries.sort((left, right) => right.terms.startsAt - left.terms.startsAt);
  }
}
