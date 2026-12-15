# FolioFund — community archive digitization fund

An Intelligent Contract for GenLayer (Studionet, chain 61999) that funds
the digitization of community archives — parish registers, local
newspaper back-catalogues, oral-history collections — batch by batch,
with every batch judged on-chain by validators who fetch the archivist's
manifest page and an LLM that checks it against the campaign's metadata
standard under consensus.

## Why this needs an Intelligent Contract

Whether a digitization batch is complete and correctly catalogued is a
judgment over web content: the manifest page, its item list, its rights
statement. A deterministic contract cannot read that page or weigh it
against a prose standard. FolioFund puts the fetch + judgment inside
consensus (`gl.vm.run_nondet_unsafe` with a validator that checks the
closed verdict set), so payment for archival work is decided by the
network, not by the sponsor who funded it.

## Lifecycle

1. **Campaign.** A sponsor opens a campaign naming the collection, the
   manifest/metadata standard (prose), a fixed reward per accepted
   batch, a challenge bond, a batch cap, and deadlines (campaign,
   challenge window, correction window). The sponsor's GEN seeds the
   pool; anyone may top it up while the campaign is open.
2. **Batch submission.** An archivist submits a manifest URL, a summary,
   and an item count. The batch reward is reserved from the pool at
   submission, so accepted work is always payable.
3. **Review.** Anyone can trigger review. Validators fetch the manifest
   page; an LLM judges it against the standard and the list of already
   accepted batches, returning one closed verdict:
   - `APPROVE` — enters the challenge window;
   - `CORRECT` — one correction round: the archivist may resubmit a
     fixed manifest before the correction deadline;
   - `REJECT` / `DUPLICATE` — reservation freed back to the pool.
4. **Challenge.** During the challenge window anyone except the
   archivist may post the exact bond with counter-evidence and a
   reason. Re-judgment returns `UPHOLD` (archivist paid reward + bond),
   `OVERTURN` (no reward, bond refunded, reservation freed), or
   `INCONCLUSIVE` (archivist paid, bond refunded).
5. **Finalize.** An unchallenged approval pays out after the window.
6. **Close / expire.** The sponsor may close early; anyone may finalize
   an expired campaign. Pending batches still resolve. Whatever pool
   remains is refunded to contributors pro-rata.

There is no admin, owner withdrawal, pause, or upgrade path. All party
and page text is fenced as untrusted data in the judge prompts, verdicts
come from closed sets, and an append-only audit log records every
transition.

## Demo evidence (Studionet, 2026-12-14)

Main contract:
[`0xA38fb625cC80dDBef01ae33100A7814CCccaEFf3`](https://explorer-studio.genlayer.com/address/0xA38fb625cC80dDBef01ae33100A7814CCccaEFf3)
(deploy tx `0xcfc830f03c972b2ae20e00a8425783cface1e62aeb1e9e20654b3e56bd390929`)

Campaign A (sponsor 6 GEN + donor 2 GEN, reward 2 GEN/batch, bond
0.2 GEN, max 3 batches) digitized the documentation-example domains
against a three-element manifest standard:

| Step | Tx | Outcome |
|---|---|---|
| A create + contribute | `0x24d0c1e2…c14`, `0xa53f9d2a…db7` | pool 8 GEN |
| B create + contribute (60 s expiry) | `0x12f81ce9…aea`, `0x040b1b48…a6b5` | pool 2 GEN |
| Batch 0 submit + review (example.com) | `0x2e397f6f…bc`, `0xea639802…307` | `APPROVE` |
| Batch 0 challenge + adjudicate | `0x95a89b57…4c4`, `0xe1dc61aa…d82` | `UPHOLD`, PAID 2 GEN + 0.2 bond |
| Batch 1 submit + review (iana.org) | `0xdf700172…ac2`, `0xe16e28d0…36b` | `APPROVE` |
| Batch 2 submit + review (example.org) | `0xf6411413…a1`, `0xd0ed79ad…42a` | `APPROVE` |
| Batch 1 + 2 finalize | `0x16ee4f1f…c2c`, `0x302e8c1e…836` | PAID 2 GEN each |
| A close + pro-rata refunds | `0x489a5842…a69`, `0xc776aa04…21a`, `0x2f8194b0…11a` | sponsor +1.5, donor +0.5 GEN |
| B expiry finalize + refunds | `0x193716e4…112`, `0xacc3aab8…465`, `0x391bd9bf…35d` | 1 GEN back to each |

Final balances (wei, after fees): archivist `9199764115999997296`
(funded 3, earned 6 rewards + 0.2 bond), challenger
`4799921371999999177` (bond lost on UPHOLD), sponsor
`25499194119999992358`, donor `8499129673999992711`, contract `0`.

Correction-round contract:
[`0x1Dc4a5Ea76269F0444d48D1fbcE386118b7c7819`](https://explorer-studio.genlayer.com/address/0x1Dc4a5Ea76269F0444d48D1fbcE386118b7c7819)
— a standard demanding the verbatim rights phrase "without needing
permission": the IANA registry page drew `CORRECT`
(review tx `0x445f2790…ff8`), the archivist resubmitted
(`0xe528273f…78f`), round 2 returned `APPROVE` (`0xd2bcc82f…55e`),
finalized PAID 1 GEN (`0x5f792977…a1f`), remainder refunded, contract
balance 0.

Reject-path contract:
[`0xD2DE179b0Ef4e8484B54398F7d37e94703215d88`](https://explorer-studio.genlayer.com/address/0xD2DE179b0Ef4e8484B54398F7d37e94703215d88)
— a manifest missing two required elements drew `REJECT`
(review tx `0x6c939204…963`), reservation freed, full pool refunded,
contract balance 0.

Not exercised live: `DUPLICATE`, `OVERTURN`, `INCONCLUSIVE` (same
closed-set machinery as the proven verdicts).

## Run the demo

```bash
npm install
node scripts/demo.mjs             # full lifecycle, ~15 min on Studionet
node scripts/demo-correction.mjs  # CORRECT -> resubmit -> APPROVE -> PAID
```

Both scripts deploy fresh contracts from throwaway in-memory accounts
funded only by the Studionet simulation faucet, estimate fees
separately from contract value, and write a JSON result file. No real
funds, no keys on disk.

## Security notes

- Exact-amount bond enforced; archivist cannot challenge own batch.
- Rewards reserved at submission; pool accounting keeps
  available + reserved + paid + refunded consistent.
- Judge prompts fence all party/page text as untrusted; verdicts are
  validated against closed sets by the consensus validator function.
- No admin surface: nobody can withdraw, pause, or rewrite a campaign.

## License

MIT — see `LICENSE`.

## Evidence-fetch failure (reviewer fix, 2026-12-15)

If a page persistently fails both render and GET, judging returns a
complete result under the same validator check instead of raising. In
adjudication that is `INCONCLUSIVE`: the approval stands, the archivist
is paid the reserved reward, and the challenger bond is refunded — an
unreachable counter-evidence URL proves nothing either way, so neither
side is punished. The batch settles and campaign refunds can open.
Symmetrically, a manifest that cannot be fetched at review returns
`CORRECT` (one correction round; `REJECT` on round 2), freeing the
reservation. Live proof: `scripts/demo-reviewer-fix.mjs` — dead
counter-evidence (`*.invalid`) -> `INCONCLUSIVE` -> PAID, bond
refunded, close + refund claimed, contract balance 0, then a normal
approve -> finalize path. Contract (Studionet):
`0xA38fb625cC80dDBef01ae33100A7814CCccaEFf3`.
