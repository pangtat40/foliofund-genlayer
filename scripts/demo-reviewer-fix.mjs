// Live Studionet demo of the reviewer-requested fix (2026-12-15):
// an approved batch receives a bonded challenge whose counter-evidence
// URL persistently fails render and GET. Adjudication must return a
// complete INCONCLUSIVE result (same validator check) and settle:
// archivist paid, challenger bond refunded, campaign refunds open.
// Then a normal approve -> finalize path proves no regression.
// Deploys FRESH from throwaway simulation-funded accounts.
// Run: node tests/integration/demo_reviewer_fix.mjs
import { readFileSync } from "node:fs";
import { createAccount, createClient, isSuccessful } from "genlayer-js";
import { studionet } from "genlayer-js/chains";

const RPC = "https://studio.genlayer.com/api";
const GEN = 10n ** 18n;
const sponsor = createAccount();
const archivist = createAccount();
const challenger = createAccount();
const clients = new Map(
  [sponsor, archivist, challenger].map((a) => [
    a.address,
    createClient({ chain: studionet, account: a }),
  ]),
);
console.log("sponsor:", sponsor.address);
console.log("archivist:", archivist.address);
console.log("challenger:", challenger.address);

async function fund(address, gen) {
  const r = await fetch(RPC, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sim_fundAccount",
      params: [address, Number(gen * GEN)] }),
  }).then((x) => x.json());
  if (r.error) throw new Error("faucet failed: " + JSON.stringify(r.error));
}
await fund(sponsor.address, 30n);
await fund(archivist.address, 5n);
await fund(challenger.address, 5n);

const evidence = {};
async function send(label, account, call) {
  const client = clients.get(account.address);
  const estimate = await client.estimateTransactionFeesForWrite(call);
  const hash = await client.writeContract({
    ...call,
    fees: { distribution: estimate.distribution, feeValue: estimate.feeValue },
  });
  const tx = await client.waitForFinalization({ hash, interval: 3000, retries: 200 });
  if (!isSuccessful(tx)) throw new Error(`${label} failed: ${tx.statusName}`);
  console.log(label, "OK", hash);
  evidence[label] = hash;
  return tx;
}
const read = (address, functionName, args = []) =>
  clients.get(sponsor.address).readContract({ address, functionName, args });
const balance = (address) =>
  clients.get(sponsor.address).getBalance({ address });
const fmt = (wei) => (Number(wei) / 1e18).toFixed(4) + " GEN";

// Deploy fresh.
const code = readFileSync(new URL("../../contracts/folio_fund.py", import.meta.url));
const deployClient = clients.get(sponsor.address);
const deployEstimate = await deployClient.estimateTransactionFees();
const deployHash = await deployClient.deployContract({
  code, args: [],
  fees: { distribution: deployEstimate.distribution, feeValue: deployEstimate.feeValue },
});
const deployTx = await deployClient.waitForFinalization({
  hash: deployHash, interval: 3000, retries: 200,
});
if (!isSuccessful(deployTx)) throw new Error("deploy failed");
const address = deployTx.data?.contract_address ?? deployTx.to_address;
console.log("deployed:", address, "tx:", deployHash);
evidence.deploy = deployHash;

const STANDARD =
  "A valid batch manifest page must contain all three elements: " +
  "(1) it states the domain is for use in documentation examples; " +
  "(2) it states no permission is needed for that use; " +
  "(3) it warns the domain is not a service and should not be relied " +
  "on for testing and monitoring. APPROVE only when all three are " +
  "present. CORRECT when exactly one element is missing. REJECT when " +
  "unrelated or two or more elements are missing. DUPLICATE when the " +
  "same item was already accepted.";

// Campaign 0: reward 1 GEN, bond 0.2 GEN, funded 3 GEN.
await send("create_campaign", sponsor, {
  address, functionName: "create_campaign",
  args: ["Reviewer-fix demo", "Example domains", STANDARD,
    1n * GEN, GEN / 5n, 3, 3600, 600, 3600],
  value: 3n * GEN,
});
await send("submit_batch", archivist, {
  address, functionName: "submit_batch",
  args: [0, "https://example.com/", "Example Domain manifest", 1],
});
await send("review_batch", sponsor, {
  address, functionName: "review_batch", args: [0],
});
let batch = await read(address, "get_batch", [0]);
console.log("review verdict:", batch.verdict, "| status:", batch.status);
if (batch.status !== "APPROVED")
  throw new Error("expected APPROVED, got " + batch.status);

// Bonded challenge with a counter-evidence URL that cannot resolve.
const challengerBefore = await balance(challenger.address);
const archivistBefore = await balance(archivist.address);
await send("challenge_batch_dead_counter", challenger, {
  address, functionName: "challenge_batch",
  args: [0, "https://foliofund-dead-evidence.invalid/counter",
    "Counter-evidence hosted on a dead domain"],
  value: GEN / 5n,
});
batch = await read(address, "get_batch", [0]);
console.log("after challenge status:", batch.status);
let campaign = await read(address, "get_campaign", [0]);
console.log("bonds_held:", fmt(BigInt(campaign.bonds_held)),
  "| reserved:", fmt(BigInt(campaign.reserved_pool)));

// The fix: adjudication settles INCONCLUSIVE instead of locking.
await send("adjudicate_challenge", sponsor, {
  address, functionName: "adjudicate_challenge", args: [0],
});
batch = await read(address, "get_batch", [0]);
campaign = await read(address, "get_campaign", [0]);
console.log("challenge_verdict:", batch.challenge_verdict,
  "| status:", batch.status, "| payout:", fmt(BigInt(batch.payout)));
console.log("reason:", batch.verdict_reason);
console.log("bonds_held:", fmt(BigInt(campaign.bonds_held)),
  "| reserved:", fmt(BigInt(campaign.reserved_pool)),
  "| paid_out:", fmt(BigInt(campaign.paid_out)),
  "| pending:", campaign.pending_batches);
if (batch.challenge_verdict !== "INCONCLUSIVE" || batch.status !== "PAID")
  throw new Error("expected INCONCLUSIVE -> PAID");
const challengerAfter = await balance(challenger.address);
const archivistAfter = await balance(archivist.address);
console.log("challenger balance before challenge:", fmt(challengerBefore),
  "after settlement:", fmt(challengerAfter),
  "(bond refunded, minus tx fees)");
console.log("archivist balance before:", fmt(archivistBefore),
  "after:", fmt(archivistAfter), "(+1 GEN reward)");

// Refunds open now that nothing is pending.
await send("close_campaign", sponsor, {
  address, functionName: "close_campaign", args: [0],
});
campaign = await read(address, "get_campaign", [0]);
console.log("campaign status:", campaign.status,
  "| refund_pool:", fmt(BigInt(campaign.refund_pool)));
await send("claim_refund", sponsor, {
  address, functionName: "claim_refund", args: [0],
});
campaign = await read(address, "get_campaign", [0]);
console.log("refund_claimed:", fmt(BigInt(campaign.refund_claimed)));
console.log("contract balance:", fmt(BigInt(await read(address, "contract_balance"))));

// Normal path, no regression: campaign 1, approve -> wait -> finalize.
await send("create_campaign_2", sponsor, {
  address, functionName: "create_campaign",
  args: ["Normal path", "Example domains", STANDARD,
    1n * GEN, GEN / 5n, 3, 3600, 60, 3600],
  value: 2n * GEN,
});
await send("submit_batch_2", archivist, {
  address, functionName: "submit_batch",
  args: [1, "https://example.com/", "Example Domain manifest", 1],
});
await send("review_batch_2", sponsor, {
  address, functionName: "review_batch", args: [1],
});
batch = await read(address, "get_batch", [1]);
console.log("normal review verdict:", batch.verdict, "| status:", batch.status);
if (batch.status !== "APPROVED")
  throw new Error("expected APPROVED on normal path, got " + batch.status);
console.log("waiting out 60s challenge window...");
await new Promise((r) => setTimeout(r, 70000));
await send("finalize_batch_2", sponsor, {
  address, functionName: "finalize_batch", args: [1],
});
batch = await read(address, "get_batch", [1]);
console.log("normal batch status:", batch.status,
  "| payout:", fmt(BigInt(batch.payout)));
if (batch.status !== "PAID") throw new Error("normal path did not pay");

console.log("\nCONTRACT:", address);
console.log("EVIDENCE:", JSON.stringify(evidence, null, 2));
console.log("demo PASSED");
