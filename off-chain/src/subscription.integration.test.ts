import { MeshWallet, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import { resolveNetwork, waitForTx } from "./node.js";
import { chainTime, launchSettings, settingsRefFor } from "./settings.js";
import { SubscriptionContract } from "./subscription.js";

const indexer = process.env.INDEXER_URL?.trim();
const admin = process.env.YACI_ADMIN_URL?.trim();

(indexer && admin ? describe : describe.skip)("Safe Subscription on Yaci", () => {
  it("funds, collects an approved charge, and cancels the remaining authorization", async () => {
    const provider = new YaciProvider(indexer!, admin!);
    async function fundedWallet() {
      const mnemonic = MeshWallet.brew() as string[];
      const wallet = new MeshWallet({
        networkId: 0,
        key: { type: "mnemonic", words: mnemonic },
        fetcher: provider,
        submitter: provider,
      });
      await wallet.init();
      const address = await wallet.getChangeAddress();
      await provider.addressTopup(address, "10");
      await provider.addressTopup(address, "150");
      return { wallet, mnemonic, address };
    }

    const customer = await fundedWallet();
    const merchant = await fundedWallet();
    const network = await resolveNetwork({
      network: "preview", networkId: 0,
      provider: { kind: "yaci", url: indexer!, adminUrl: admin! },
      mnemonic: customer.mnemonic,
    }, provider);
    const { built, deployment } = await launchSettings({ provider, network, wallet: customer.wallet });
    await built.sign();
    await built.submit();
    await waitForTx(provider, built.txHash);
    const contract = new SubscriptionContract({ provider, network, settings: settingsRefFor(deployment, 0) });
    const now = await chainTime(provider);
    const funding = await contract.fund(customer.wallet, {
      customer: customer.address,
      provider: merchant.address,
      minimum: 10_000_000,
      maximum: 11_000_000,
      startsAt: now - 5_000,
      periodLength: 3_600_000,
      expiresAt: now + 7_200_000,
    }, 50_000_000);
    await funding.sign();
    await funding.submit();
    await waitForTx(provider, funding.txHash, contract.address);
    const initial = (await provider.fetchUTxOs(funding.txHash)).find((utxo) => utxo.output.address === contract.address);
    expect(initial).toBeDefined();
    expect(await contract.portfolio(customer.address)).toMatchObject([{ role: "Customer", balance: 50_000_000 }]);
    expect(await contract.portfolio(merchant.address)).toMatchObject([{ role: "Provider", balance: 50_000_000 }]);
    const unrelated = new MeshWallet({
      networkId: 0,
      key: { type: "mnemonic", words: MeshWallet.brew() as string[] },
    });
    await unrelated.init();
    expect(await contract.portfolio(await unrelated.getChangeAddress())).toEqual([]);
    await expect(contract.collect(merchant.wallet, initial!, 11_500_000)).rejects.toThrow("price range");
    const collection = await contract.collect(merchant.wallet, initial!, 10_500_000);
    await collection.sign();
    await collection.submit();
    await waitForTx(provider, collection.txHash, contract.address);
    const next = (await provider.fetchUTxOs(collection.txHash)).find((utxo) => utxo.output.address === contract.address);
    expect(next).toBeDefined();
    expect(contract.read(next!)).toMatchObject({ balance: 39_500_000, lastPaidPeriod: 0 });
    const recharge = await contract.topUp(customer.wallet, next!, 5_000_000);
    await recharge.sign();
    await recharge.submit();
    await waitForTx(provider, recharge.txHash, contract.address);
    const recharged = (await provider.fetchUTxOs(recharge.txHash)).find((utxo) => utxo.output.address === contract.address);
    expect(recharged).toBeDefined();
    expect(contract.read(recharged!)).toEqual({ ...contract.read(next!), balance: 44_500_000 });
    await expect(contract.collect(merchant.wallet, recharged!, 10_500_000)).rejects.toThrow("already collected");
    const cancellation = contract.cancel(customer.wallet, recharged!);
    const refund = await cancellation;
    await refund.sign();
    await refund.submit();
    await waitForTx(provider, refund.txHash, customer.address);
    expect((await provider.fetchUTxOs(refund.txHash)).some((utxo) =>
      utxo.output.address === customer.address && utxo.output.amount.some(({ quantity }) => quantity === "44500000"),
    )).toBe(true);
  }, 600_000);
});
