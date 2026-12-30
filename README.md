# Pari Passu

**Confidential Flap Pool Launch revenue shares with an onchain Zama FHEVM insider cap gate and Most-Favored-Nation (`Pari Passu`) tier parity.**

Launch teams grant FHE-encrypted revenue shares through Flap Pool Launch (`pl-v1`). Token holders verify the public insider cap onchain before a pool ever launches; contributors verify nobody in their tier got better terms without learning anyone else's number.

- **Live Demo:** `https://pari-passu-vault.onrender.com`
- **Network:** BNB Smart Chain Testnet (Chain ID `97`)
- **Tracks:** Flap — Privacy-Powered Token Launches · Zama — Confidential Onchain Finance
- **License:** MIT

---

## Why Both Primitives Are Non-Separable

Plaintext revenue splitters (`0xSplits`, `SplitVault`) expose every negotiated market-maker, auditor, and promoter deal on BscScan. Hash commitments hide numbers, but cannot compute recurring payouts or prove aggregate caps and equal-terms clauses across multiple secret weights.

Pari Passu combines two live BSC Testnet protocols:

1. **Flap Pool Launch (`DirectLaunchPortal` v1.3.0, `pl-v1`):** Launches straight into a PancakeSwap V2 pool and routes quote-token trading taxes into a Beacon-upgradeable `DirectLaunchVault` (`src/flap/` kept 100% unmodified from `flap-sh/FlapPoolLaunchVaultExample`).
2. **Zama Protocol FHEVM (`@fhevm/solidity@0.14.9` `ZamaBscConfig`, Protocol ID `10001`, OpenZeppelin ERC-7984):**
   - **Encrypted Insider Cap Gate:** Before launch, the team registers encrypted contributor weights (`euint64` bps) with `minTierSize >= 3` enforced publicly and `weight > 0` enforced under FHE (blocking dummy zero-weight padding). Only a single `ebool` (`allWeightsValid && sum <= publicCapBps`) is publicly decryptable. If Zama KMS signs `false`, `verifyCapProof` reverts `InsiderCapExceeded` and `DirectLaunchPortal.launchTaxTokenV2` cannot create a vault. Once `true` is verified and all contributors accept after privately decrypting their own shares, the cap table freezes in the current `PariPassuVault` implementation at launch (Beacon upgrades remain strictly under Flap `Guardian` governance).
   - **Confidential Revenue Distribution (ERC-7984):** Real Flap V2 pool trade taxes flow from `TaxProcessorV2` into `PariPassuVault` via balance-delta accounting (`receive()` / zero-value ping), where `totalQuoteReceived` tracks all recognized quote receipts (Flap tax dispatches plus any direct transfers). Claiming auto-wraps quote receipts into an OpenZeppelin `ERC7984ERC20Wrapper` (`cFUSD` for Flap Testnet `USD`, `cWBNB` for native BNB, or Zama's canonical `cUSDCMock`) — capping gracefully at `type(uint64).max / 10_000` lifetime units so permissionless testnet over-minting does not revert accrued claims (any receipts beyond that ceiling remain unshielded) — and executes `confidentialTransfer` so BscScan displays opaque `bytes32` ciphertext handles only.
   - **Confidential MFN (`Pari Passu`) Equal-Terms Check:** Per contributor tier (`minTierSize >= 3`), the vault computes `euint64 tierMax = FHE.max(...)` internally (never allowed to any external wallet) and grants each contributor KMS ACL solely on their own `ebool` (`myWeight >= tierMax`). A contributor who was secretly undercut decrypts `false` without learning any peer's rate; no peer can decrypt another member's bit, and the creator cannot decrypt Carol's `equalTerms` handle via KMS (though the creator who submitted initial inputs knows those weights offline).

---

## Verified Live BSC Testnet (Chain 97) Deployment & Sourcify `exact_match`

All four custom contracts are deployed on BSC Testnet (Chain `97`) and verified on Sourcify with `exact_match` (creation + runtime):

| Contract | Chain 97 Address | Verification |
|---|---|---|
| `PariPassuVaultFactory` (`pl-v1`, Guardian-only Beacon upgrades) | [`0x9a6Ae914E90dC6cA2767C456fC1f40f4B90cCe55`](https://testnet.bscscan.com/address/0x9a6Ae914E90dC6cA2767C456fC1f40f4B90cCe55) | [Sourcify `exact_match`](https://repo.sourcify.dev/97/0x9a6Ae914E90dC6cA2767C456fC1f40f4B90cCe55) |
| `PariPassuVault` (Beacon Implementation) | [`0x114243285a3155BA5168E22F511F1F8738ce9927`](https://testnet.bscscan.com/address/0x114243285a3155BA5168E22F511F1F8738ce9927) | [Sourcify `exact_match`](https://repo.sourcify.dev/97/0x114243285a3155BA5168E22F511F1F8738ce9927) |
| `ConfidentialFlapUSD` (`cFUSD`, OZ ERC-7984 wrapper for Flap `USD`) | [`0x36dcbd9E2bff2AED010137b4C21C9E1936880275`](https://testnet.bscscan.com/address/0x36dcbd9E2bff2AED010137b4C21C9E1936880275) | [Sourcify `exact_match`](https://repo.sourcify.dev/97/0x36dcbd9E2bff2AED010137b4C21C9E1936880275) |
| `ConfidentialWBNB` (`cWBNB`, OZ ERC-7984 wrapper for WBNB) | [`0x3a37e2841a7AeAB02216b9Bbc9b5a37986A94f67`](https://testnet.bscscan.com/address/0x3a37e2841a7AeAB02216b9Bbc9b5a37986A94f67) | [Sourcify `exact_match`](https://repo.sourcify.dev/97/0x3a37e2841a7AeAB02216b9Bbc9b5a37986A94f67) |
| Live `PariPassuVault` Beacon Proxy (created by Flap Hub) | [`0xbd8B2eACC488c7E4B1fD781aF06b7b32De505705`](https://testnet.bscscan.com/address/0xbd8B2eACC488c7E4B1fD781aF06b7b32De505705) | Deployed via Flap Hub `launchTaxTokenV2` |
| Live Flap Testnet Fixture Token (`PARIFIX`) | [`0x24426e0DA03b3c42c976B8d4556666Dacf397777`](https://testnet.bscscan.com/token/0x24426e0DA03b3c42c976B8d4556666Dacf397777) | Vanity `...7777` via Flap Hub |

Canonical sponsor contracts used directly on Chain 97:
- **Flap `DirectLaunchPortal` (`v1.3.0`):** `0x000042108465206185A077Edc3F3fd2b49060000`
- **Flap `Guardian`:** `0x00004d58290854c5E9880F4b5B1993c6Ad8b0000`
- **Zama `ACL` / `FHEVMExecutor` / `KMSVerifier` / `InputVerifier`:** `0x9Adac873Ae2f737AF011f0778305Cff0B220ac36` / `0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08` / `0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB` / `0xDd378841F0125656b97818d9d371e1027Df4c424`
- **Zama `cUSDCMock` (also supported by factory):** `0xbD875FBC6048461f703691793049Da082CeF9e78`

---

## Four Live Chain 97 End-to-End Proofs

Full machine-readable receipt & ciphertext log: [`proofs/chain97-proofs.json`](proofs/chain97-proofs.json).

1. **Proof #1 — Insider Cap Gate REVERT (`12.5%` > `12.0%` cap):**
   - `createAgreement` (`[450, 450, 350]` bps encrypted): [`0x4f3b937d...9278cc`](https://testnet.bscscan.com/tx/0x4f3b937de83f6dedd270b698888374969ddafaa97da2500a28df2c0e239278cc)
   - Zama KMS `publicDecrypt(capPassHandle)` returned `false` with threshold signature.
   - `verifyCapProof(1, false, sig)` reverted onchain with `InsiderCapExceeded(1, 1200)`: [`0xaac248b8...e94607`](https://testnet.bscscan.com/tx/0xaac248b81dbca4c27c2dceb9dd98b6309bd1d3679fb8bbdcd5c8a95d7ae94607).
2. **Proof #2 — Cap Gate PASS (`11.5%` <= `12.0%` cap) & Live Flap Launch:**
   - `createAgreement` (`[450, 450, 250]` bps encrypted): [`0xf4f05071...e704c7`](https://testnet.bscscan.com/tx/0xf4f050715f08259b7b23f6ced8cf522f981500ee971cae70828e318c4ee704c7)
   - Each contributor privately decrypted their own share via Zama Relayer (`450`, `450`, `250`) and called `acceptTerms`; cross-contributor ACL check confirmed Carol receives `NotEntitledError` on Alice's handle.
   - `verifyCapProof(2, true, sig)` verified & locked cap: [`0x668b312f...304aa2`](https://testnet.bscscan.com/tx/0x668b312ff08ec4d453a63c18a3a028ad887148289d05cf824c85651618304aa2)
   - Live Flap `DirectLaunchPortal.launchTaxTokenV2`: [`0xe631c83f...7dd6c`](https://testnet.bscscan.com/tx/0xe631c83f0917735f1b68ee32b5b781a1b557656f7a18d084a5fea49299d7dd6c)
3. **Proof #3 — Live Flap Pool Tax Revenue -> Confidential ERC-7984 Payouts:**
   - Live PancakeSwap V2 trades on `PARIFIX/USD` liquidated 5% trading tax through Flap `TaxProcessorV2` (`0x61aB...0c78`), auto-dispatching `39.722134 USD` into `PariPassuVault`.
   - Confidential `cFUSD` claims: Alice [`0x95948178...0e3e37`](https://testnet.bscscan.com/tx/0x959481782c8a020359971d986066a3e84282d2be870294f043ec3390d90e3e37) (`1.787496 cFUSD`), Bob [`0x2669e474...682048`](https://testnet.bscscan.com/tx/0x2669e4746eb0f4298b49968d521eaab720bed5cec5738063b32199329c682048) (`1.787496 cFUSD`), Carol [`0x1eee85d4...33c140`](https://testnet.bscscan.com/tx/0x1eee85d43709c75dc1acb1e54b400f6392fbea85c0c89058e48901dfba33c140) (`0.993053 cFUSD`), Treasury [`0x976603c7...f798f7`](https://testnet.bscscan.com/tx/0x976603c70404e1158b3b724fa6fa8d6e5a1dc62fd6f124882531cef58cf798f7) (`35.154088 cFUSD`).
   - Negative ACL test confirmed Bob receives `NotEntitledError` when attempting to decrypt Alice's `cFUSD` balance.
4. **Proof #4 — Confidential MFN (`Pari Passu`) Equal-Terms Check:**
   - `vault.computeEqualTerms()`: [`0xf279e542...db8e77`](https://testnet.bscscan.com/tx/0xf279e542d3d1d3ace3dd55e36ec395a40abedca9cfd5875867f7c6fba3db8e77)
   - Private `userDecrypt` per member: Alice = `true`, Bob = `true`, Carol = **`false`** (proving a peer in Tier 1 received higher terms without disclosing `450 bps`).
   - Negative ACL test confirmed Creator receives `NotEntitledError` when attempting to decrypt Carol's `equalTerms` handle.

---

## Honest Privacy & Trust Boundaries

- **Encrypted:** individual contributor weights (`euint64`), aggregate contributor sum (`euint64`), individual ERC-7984 claim payouts and balances, per-tier maximum weight (`euint64`, never allowed externally), and per-contributor `equalTerms` bit (`ebool`, onchain KMS ACL scoped strictly to that contributor).
- **Testnet Fixture Plaintext Disclosure:** To let judges independently verify arithmetic and MFN results against live Chain 97 handles, this repository intentionally publishes the testnet demo's decrypted fixture values (`[450, 450, 350]` bps, `[450, 450, 250]` bps, and resulting `cFUSD` payouts) in `proofs/chain97-proofs.json` and this README. Onchain, those values remain encrypted ciphertexts; production launch teams never publish their plaintext weights.
- **Public:** contributor addresses, tier membership (`minTierSize >= 3`), public insider cap (`publicCapBps`), KMS-signed pass/fail cap verdict, freeze flag in the current implementation, Flap `feeConfigs` split, and total recognized quote receipts arriving at the vault (Flap tax dispatches plus any direct transfers) before wrapping.
- **Explicit non-claims:**
  - Onchain FHE cannot prevent off-chain side deals, `1 bps` dust sybil wallets, or a single insider splitting across multiple addresses; the guarantee is strictly that **aggregate contributor revenue weights are capped at `<= publicCapBps`** (which holds across split wallets; the remaining `10_000 - sum` bps belongs to `treasury`), and token holders should also inspect public Flap `feeConfigs` to verify what share of pool tax routes to the `VAULT` slot.
  - While Zama KMS ACL prevents the creator from decrypting Carol's `equalTerms` handle in `PariPassuVault` (proven live via `NotEntitledError`), the launch creator both knows the submitted weights offline and holds FHE ACL on the agreement weight handles in `PariPassuVaultFactory`; the MFN check protects contributors against undisclosed disparity across peers.
  - Agreement weights are frozen in the current `PariPassuVault` implementation; Beacon upgrades remain strictly under Flap `Guardian` (`0x00004d58...0000`) governance per the Flap `pl-v1` low-risk vault specification (the factory deployer holds zero upgrade authority).
  - Unwrapping ERC-7984 (`cFUSD` / `cWBNB`) back to plaintext ERC-20 reveals the unwrapped amount onchain.
  - `PARIFIX` is a valueless BSC Testnet fixture token used strictly to demonstrate real Flap Pool Launch tax flows.

---

## Architecture & Repository Layout

```text
pari-passu/
├── contracts/
│   ├── src/
│   │   ├── flap/                     # Immutable canonical Flap pl-v1 spec files (unmodified)
│   │   ├── PariPassuVaultFactory.sol # DirectLaunchVaultFactoryBase + ZamaBscConfig + Cap Gate
│   │   ├── PariPassuVault.sol        # DirectLaunchVaultBase + ZamaBscConfig + ERC-7984 + MFN
│   │   ├── ConfidentialFlapUSD.sol   # OpenZeppelin ERC7984ERC20Wrapper over Flap USD
│   │   └── ConfidentialWBNB.sol      # OpenZeppelin ERC7984ERC20Wrapper over WBNB
│   ├── test/PariPassu.test.cjs       # 12 Hardhat FHEVM tests (cap revert/pass, ping, ACL, multi-tier MFN, DoS cap, Guardian)
│   └── scripts/                      # Live Chain 97 deployment, 4-proof runner & Sourcify verifier
├── proofs/chain97-proofs.json        # Recorded live Chain 97 addresses, txs, handles & Sourcify matches
└── packages/web/                     # Editorial audit UI with live Chain 97 RPC readback & FHE simulator
```

---

## Reproduce Locally

### Smart Contracts & FHEVM Test Suite (12/12 tests)

```bash
cd contracts
npm install --legacy-peer-deps
npx hardhat compile
npx hardhat test
```

### Web Demo (Live Chain 97 Readback + Interactive FHE Simulator)

```bash
cd packages/web
npm install
npm run dev
```

---

## Third-Party Credits & Licenses

- **Flap Pool Launch `pl-v1` interfaces & bases** (`contracts/src/flap/`): copied unmodified from [`flap-sh/FlapPoolLaunchVaultExample`](https://github.com/flap-sh/FlapPoolLaunchVaultExample) (MIT License).
- **Zama FHEVM Solidity & SDK**: `@fhevm/solidity` (BSD-3-Clause-Clear), `@zama-fhe/sdk` (BSD-3-Clause-Clear).
- **OpenZeppelin Confidential Contracts & Contracts**: `@openzeppelin/confidential-contracts`, `@openzeppelin/contracts`, `@openzeppelin/contracts-upgradeable` (MIT License).
- **Solady**: `LibClone`, `UpgradeableBeacon` (MIT License).
- **Frontend stack & typography**: React (`MIT`), Vite (`MIT`), ethers.js (`MIT`), Google Fonts `DM Sans` (`OFL-1.1`), `IBM Plex Sans` (`OFL-1.1`), `IBM Plex Mono` (`OFL-1.1`).
