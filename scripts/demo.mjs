// FolioFund end-to-end demo on GenLayer Studionet (chain 61999).
// Throwaway in-memory accounts, funded only via Studionet's built-in
// simulation faucet (sim_fundAccount). No real funds anywhere.
//
// Flow:
//   Campaign A: sponsor funds -> donor contributes -> batch 0 approved ->
//               bonded challenge -> re-judgment -> payout
//               batch 1 correction round -> approved -> finalize payout
//               batch 2 duplicate check -> close -> pro-rata refunds
//   Campaign B: funded -> expires unused -> close -> refunds
import { readFileSync, writeFileSync } from "node:fs";
import { createAccount, createClient, isSuccessful } from "genlayer-js";
import { studionet } from "genlayer-js/chains";

const RPC = "https://studio.genlayer.com/api";
const GEN = 10n ** 18n;
const result = { network: "studionet", chainId: 61999, steps: [] };

const accounts = {
  sponsor: createAccount(),
  donor: createAccount(),
  archivist: createAccount(),
  challenger: createAccount(),
};
const clients = {};
for (const [name, account] of Object.entries(accounts)) {
  clients[name] = createClient({ chain: studionet, account });
  result[name] = account.address;
  console.log(name + ":", account.address);
}
const { sponsor, donor, archivist, challenger } = clients;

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
  // Studionet is fee-charging: estimate the protocol fee, keep the
  // contract `value` separate from the fee deposit.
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
}

async function read(functionName, args = []) {
  return sponsor.readContract({ address: result.contract, functionName, args });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await fund(result.sponsor, 30n);
await fund(result.donor, 10n);
await fund(result.archivist, 3n);
await fund(result.challenger, 5n);

// --- deploy ---------------------------------------------------------------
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

const STANDARD =
  "A valid batch manifest page must contain all three elements: " +
  "(1) it states the domain is for use in documentation examples; " +
  "(2) it states no permission is needed for that use; " +
  "(3) it warns the domain is not a service and should not be relied " +
  "on for testing and monitoring. " +
  "APPROVE only when all three are present. CORRECT when the page is " +
  "a real manifest-like page about example domains but exactly one " +
  "element is missing. REJECT when unrelated or two or more elements " +
  "are missing. DUPLICATE when the same item was already accepted in " +
  "an earlier batch.";

// --- Campaign A -------------------------------------------------------------
await send(sponsor, "A create_campaign", {
  address: result.contract, functionName: "create_campaign",
  args: [
    "Example Domain digitization drive",
    "Public documentation-example domains and their landing pages, " +
      "digitized batch by batch with a manifest page per batch.",
    STANDARD,
    2n * GEN,          // batch reward
    GEN / 5n,          // challenge bond 0.2 GEN
    3,                 // max batches
    3600,              // duration
    60,                // challenge window
    3600,              // correction window
  ],
  value: 6n * GEN,
});
await send(donor, "A contribute", {
  address: result.contract, functionName: "contribute", args: [0],
  value: 2n * GEN,
});

// --- Campaign B (expires unused; clock runs during campaign A) -------------
await send(sponsor, "B create_campaign", {
  address: result.contract, functionName: "create_campaign",
  args: [
    "Short-lived pilot drive",
    "A pilot collection that will expire before any batch arrives.",
    STANDARD,
    1n * GEN, GEN / 10n, 1, 60, 60, 60,
  ],
  value: 1n * GEN,
});
await send(donor, "B contribute", {
  address: result.contract, functionName: "contribute", args: [1],
  value: 1n * GEN,
});

// --- Batch 0: approve -> bonded challenge -> re-judgment --------------------
await send(archivist, "batch0 submit", {
  address: result.contract, functionName: "submit_batch",
  args: [0, "https://example.com/",
    "Batch 0: digitized the Example Domain landing page manifest.", 1],
});
await send(sponsor, "batch0 review", {
  address: result.contract, functionName: "review_batch", args: [0],
});
result.batch0 = await read("get_batch", [0]);
console.log("batch0 verdict:", result.batch0.verdict, "|", result.batch0.verdict_reason,
  "| status:", result.batch0.status);

if (result.batch0.status === "APPROVED") {
  await send(challenger, "batch0 challenge", {
    address: result.contract, functionName: "challenge_batch",
    args: [0, "https://www.iana.org/domains/example",
      "The manifest is a placeholder page, not a real digitized " +
      "archive item, so it should not be paid."],
    value: GEN / 5n,
  });
  const archivistBefore = await sponsor.getBalance({ address: result.archivist });
  await send(donor, "batch0 adjudicate_challenge", {
    address: result.contract, functionName: "adjudicate_challenge", args: [0],
  });
  result.batch0 = await read("get_batch", [0]);
  const archivistAfter = await sponsor.getBalance({ address: result.archivist });
  result.archivistDeltaBatch0 = (archivistAfter - archivistBefore).toString();
  console.log("batch0 challenge verdict:", result.batch0.challenge_verdict,
    "|", result.batch0.verdict_reason, "| status:", result.batch0.status,
    "| payout:", result.batch0.payout,
    "| archivist delta wei:", result.archivistDeltaBatch0);
}

// --- Batch 1: correction round ----------------------------------------------
await send(archivist, "batch1 submit", {
  address: result.contract, functionName: "submit_batch",
  args: [0, "https://www.iana.org/domains/example",
    "Batch 1: registry page describing the Example Domain.", 1],
});
await send(sponsor, "batch1 review", {
  address: result.contract, functionName: "review_batch", args: [1],
});
result.batch1 = await read("get_batch", [1]);
console.log("batch1 verdict:", result.batch1.verdict, "|", result.batch1.verdict_reason,
  "| status:", result.batch1.status);

if (result.batch1.status === "CORRECTION") {
  await send(archivist, "batch1 resubmit", {
    address: result.contract, functionName: "resubmit_batch",
    args: [1, "https://example.net/",
      "Batch 1 corrected: manifest now carries the full standard text."],
  });
  await send(sponsor, "batch1 review round2", {
    address: result.contract, functionName: "review_batch", args: [1],
  });
  result.batch1 = await read("get_batch", [1]);
  console.log("batch1 round2 verdict:", result.batch1.verdict, "|",
    result.batch1.verdict_reason, "| status:", result.batch1.status);
}

// --- Batch 2: duplicate check ------------------------------------------------
await send(archivist, "batch2 submit", {
  address: result.contract, functionName: "submit_batch",
  args: [0, "https://example.org/",
    "Batch 2: digitized the Example Domain landing page manifest.", 1],
});
await send(sponsor, "batch2 review", {
  address: result.contract, functionName: "review_batch", args: [2],
});
result.batch2 = await read("get_batch", [2]);
console.log("batch2 verdict:", result.batch2.verdict, "|", result.batch2.verdict_reason,
  "| status:", result.batch2.status);

// --- finalize approved batches after their challenge windows ----------------
for (const id of [0, 1, 2]) {
  let batch = await read("get_batch", [id]);
  if (batch.status === "APPROVED") {
    const waitMs = batch.challenge_deadline * 1000 - Date.now() + 5000;
    if (waitMs > 0) {
      console.log("waiting", Math.ceil(waitMs / 1000), "s for batch", id, "challenge window...");
      await sleep(waitMs);
    }
    await send(donor, "batch" + id + " finalize", {
      address: result.contract, functionName: "finalize_batch", args: [id],
    });
    batch = await read("get_batch", [id]);
    console.log("batch" + id, "final status:", batch.status, "payout:", batch.payout);
  }
  result["batch" + id] = batch;
}

// --- close campaign A and refund contributors pro-rata -----------------------
await send(sponsor, "A close_campaign", {
  address: result.contract, functionName: "close_campaign", args: [0],
});
result.campaignA = await read("get_campaign", [0]);
console.log("campaign A:", result.campaignA.status,
  "paid_out:", result.campaignA.paid_out,
  "refund_pool:", result.campaignA.refund_pool);
if (result.campaignA.status === "CLOSED") {
  const sponsorBefore = await sponsor.getBalance({ address: result.sponsor });
  await send(sponsor, "A sponsor claim_refund", {
    address: result.contract, functionName: "claim_refund", args: [0],
  });
  const sponsorAfter = await sponsor.getBalance({ address: result.sponsor });
  result.sponsorRefundDeltaA = (sponsorAfter - sponsorBefore).toString();
  const donorBefore = await sponsor.getBalance({ address: result.donor });
  await send(donor, "A donor claim_refund", {
    address: result.contract, functionName: "claim_refund", args: [0],
  });
  const donorAfter = await sponsor.getBalance({ address: result.donor });
  result.donorRefundDeltaA = (donorAfter - donorBefore).toString();
  console.log("A refund deltas wei: sponsor", result.sponsorRefundDeltaA,
    "donor", result.donorRefundDeltaA);
  result.campaignA = await read("get_campaign", [0]);
}

// --- campaign B expiry refunds ----------------------------------------------
await send(donor, "B finalize_close", {
  address: result.contract, functionName: "finalize_close", args: [1],
});
result.campaignB = await read("get_campaign", [1]);
console.log("campaign B:", result.campaignB.status,
  "refund_pool:", result.campaignB.refund_pool);
await send(sponsor, "B sponsor claim_refund", {
  address: result.contract, functionName: "claim_refund", args: [1],
});
await send(donor, "B donor claim_refund", {
  address: result.contract, functionName: "claim_refund", args: [1],
});
result.campaignB = await read("get_campaign", [1]);

result.log = await read("get_log", [0, 100]);
result.contractBalance = await read("contract_balance");
result.balances = {};
for (const name of Object.keys(accounts)) {
  result.balances[name] =
    (await sponsor.getBalance({ address: result[name] })).toString();
}
console.log("audit log:", result.log);
console.log("contract balance (wei):", result.contractBalance);
console.log("balances (wei):", result.balances);

writeFileSync(new URL("../demo-result.json", import.meta.url),
  JSON.stringify(result, null, 2, (k, v) => (typeof v === "bigint" ? v.toString() : v)));
console.log("wrote demo-result.json");
