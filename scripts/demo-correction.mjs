// FolioFund correction-round proof on GenLayer Studionet (chain 61999).
// The main demo's batch 1 was approved outright, so this small run proves
// the CORRECT -> resubmit -> APPROVE -> finalize path end to end.
// Throwaway in-memory accounts, simulation-faucet funded only.
import { readFileSync, writeFileSync } from "node:fs";
import { createAccount, createClient, isSuccessful } from "genlayer-js";
import { studionet } from "genlayer-js/chains";

const RPC = "https://studio.genlayer.com/api";
const GEN = 10n ** 18n;
const result = { network: "studionet", chainId: 61999, steps: [] };

const sponsorAccount = createAccount();
const archivistAccount = createAccount();
const sponsor = createClient({ chain: studionet, account: sponsorAccount });
const archivist = createClient({ chain: studionet, account: archivistAccount });
result.sponsor = sponsorAccount.address;
result.archivist = archivistAccount.address;
console.log("sponsor:", result.sponsor);
console.log("archivist:", result.archivist);

async function fund(address, gen) {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "sim_fundAccount",
      params: [address, Number(gen * GEN)],
    }),
  });
  const body = await res.json();
  if (body.error) throw new Error("fund failed: " + JSON.stringify(body.error));
}

async function send(who, label, call) {
  for (let attempt = 1; ; attempt++) {
    try {
      const estimate = await who.estimateTransactionFeesForWrite(call);
      const hash = await who.writeContract({
        ...call,
        fees: { distribution: estimate.distribution, feeValue: estimate.feeValue },
      });
      const tx = await who.waitForFinalization({ hash, interval: 3000, retries: 100 });
      const ok = isSuccessful(tx);
      console.log(label, hash, ok ? "OK" : "FAILED " + tx.statusName + "/" + tx.txExecutionResultName);
      result.steps.push({ label, hash, success: ok });
      if (!ok) throw new Error(label + " failed");
      return hash;
    } catch (e) {
      if (attempt >= 6 || !String(e.message).includes("busy")) throw e;
      console.log(label, "server busy, retry", attempt);
      await new Promise((r) => setTimeout(r, 20000));
    }
  }
}

async function read(functionName, args = []) {
  return sponsor.readContract({ address: result.contract, functionName, args });
}

await fund(result.sponsor, 10n);
await fund(result.archivist, 3n);

const code = readFileSync(new URL("../contracts/folio_fund.py", import.meta.url));
const deployEstimate = await sponsor.estimateTransactionFees();
const deployHash = await sponsor.deployContract({
  code, args: [],
  fees: { distribution: deployEstimate.distribution, feeValue: deployEstimate.feeValue },
});
const deployTx = await sponsor.waitForFinalization({ hash: deployHash, interval: 3000, retries: 100 });
if (!isSuccessful(deployTx)) throw new Error("deploy failed: " + deployTx.statusName);
result.contract = deployTx.data?.contract_address ?? deployTx.to_address;
result.deployTx = deployHash;
console.log("contract:", result.contract, "deploy tx:", deployHash);

// The standard demands one verbatim rights phrase. The IANA registry page
// says "without prior coordination" (a fixable gap -> CORRECT); the
// corrected manifest carries the exact phrase (-> APPROVE).
const STANDARD =
  "A valid batch manifest page must contain both elements: " +
  "(1) it states the domain is for use in documentation examples; " +
  "(2) it contains the exact rights phrase 'without needing " +
  "permission' verbatim. " +
  "APPROVE only when both are present, with element (2) verbatim. " +
  "CORRECT when the page is a real manifest-like page about example " +
  "domains but exactly one element is missing or not verbatim. " +
  "REJECT when unrelated or both elements are missing. " +
  "DUPLICATE when the same item was already accepted in an earlier batch.";

await send(sponsor, "create_campaign", {
  address: result.contract, functionName: "create_campaign",
  args: [
    "Correction-round proof drive",
    "Documentation-example domains, one manifest page per batch.",
    STANDARD,
    1n * GEN, GEN / 10n, 1, 3600, 60, 3600,
  ],
  value: 2n * GEN,
});
await send(archivist, "batch submit", {
  address: result.contract, functionName: "submit_batch",
  args: [0, "https://www.iana.org/domains/example",
    "Registry page describing the Example Domain.", 1],
});
await send(sponsor, "batch review", {
  address: result.contract, functionName: "review_batch", args: [0],
});
result.batch = await read("get_batch", [0]);
console.log("verdict:", result.batch.verdict, "|", result.batch.verdict_reason,
  "| status:", result.batch.status);

if (result.batch.status === "CORRECTION") {
  await send(archivist, "batch resubmit", {
    address: result.contract, functionName: "resubmit_batch",
    args: [0, "https://example.net/",
      "Corrected manifest carrying the verbatim rights phrase."],
  });
  await send(sponsor, "batch review round2", {
    address: result.contract, functionName: "review_batch", args: [0],
  });
  result.batch = await read("get_batch", [0]);
  console.log("round2 verdict:", result.batch.verdict, "|",
    result.batch.verdict_reason, "| status:", result.batch.status);
}

if (result.batch.status === "APPROVED") {
  const waitMs = result.batch.challenge_deadline * 1000 - Date.now() + 5000;
  if (waitMs > 0) {
    console.log("waiting", Math.ceil(waitMs / 1000), "s for challenge window...");
    await new Promise((r) => setTimeout(r, waitMs));
  }
  await send(sponsor, "batch finalize", {
    address: result.contract, functionName: "finalize_batch", args: [0],
  });
  result.batch = await read("get_batch", [0]);
  console.log("final status:", result.batch.status, "payout:", result.batch.payout);
}

await send(sponsor, "close_campaign", {
  address: result.contract, functionName: "close_campaign", args: [0],
});
result.campaign = await read("get_campaign", [0]);
console.log("campaign:", result.campaign.status,
  "paid_out:", result.campaign.paid_out,
  "refund_pool:", result.campaign.refund_pool);
if (result.campaign.status === "CLOSED") {
  await send(sponsor, "claim_refund", {
    address: result.contract, functionName: "claim_refund", args: [0],
  });
  result.campaign = await read("get_campaign", [0]);
}
result.log = await read("get_log", [0, 100]);
result.contractBalance = await read("contract_balance");
result.balances = {
  sponsor: (await sponsor.getBalance({ address: result.sponsor })).toString(),
  archivist: (await sponsor.getBalance({ address: result.archivist })).toString(),
};
console.log("audit log:", result.log);
console.log("contract balance (wei):", result.contractBalance);
console.log("balances (wei):", result.balances);

writeFileSync(new URL("../demo-correction-result.json", import.meta.url),
  JSON.stringify(result, null, 2, (k, v) => (typeof v === "bigint" ? v.toString() : v)));
console.log("wrote demo-correction-result.json");
