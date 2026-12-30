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
   - **Encrypted Insider Cap Gate:** Before launch, the team registers encrypted contributor weights (`euint64` bps) with `minTierSize >= 3` enforced publicly and `weight > 0` enforced under FHE (preventing dummy zero-weight padding). Only a single `ebool` (`allWeightsValid && sum <= publicCapBps`) is publicly decryptable. If Zama KMS signs `false`, `verifyCapProof` reverts `InsiderCapExceeded` and `DirectLaunchPortal.launchTaxTokenV2` cannot create a vault. Once `true` is verified and all contributors accept after privately decrypting their own shares, the cap table freezes permanently at launch.
   - **Confidential Revenue Distribution (ERC-7984):** Real Flap V2 pool trade taxes flow from `TaxProcessorV2` into `PariPassuVault` via balance-delta accounting (`receive()` / zero-value ping). Claiming auto-wraps quote revenue into an OpenZeppelin `ERC7984ERC20Wrapper` (`cFUSD` for Flap Testnet `USD`, `cWBNB` for native BNB, or Zama's canonical `cUSDCMock`) and executes `confidentialTransfer` so BscScan displays opaque `bytes32` ciphertext handles only.
   - **Confidential MFN (`Pari Passu`) Equal-Terms Check:** Per contributor tier (`minTierSize >= 3`), the vault computes `euint64 tierMax = FHE.max(...)` internally (never allowed to any external wallet) and grants each contributor ACL solely on their own `ebool` (`myWeight >= tierMax`). A contributor who was secretly undercut decrypts `false` without learning any peer's rate; neither the creator nor peers can decrypt another member's bit.

---

## Verified Live BSC Testnet (Chain 97) Deployment & Sourcify `exact_match`

All four custom contracts are deployed on BSC Testnet (Chain `97`) and verified on Sourcify with `exact_match` (creation + runtime):

| Contract | Chain 97 Address | Verification |
|---|---|---|
| `PariPassuVaultFactory` (`pl-v1`, Guardian-only Beacon upgrades) | [`0x5A7d0213A72192FFcBE11DD553A8C51766D8bfaF`](https://testnet.bscscan.com/address/0x5A7d0213A72192FFcBE11DD553A8C51766D8bfaF) | [Sourcify `exact_match`](https://repo.sourcify.dev/97/0x5A7d0213A72192FFcBE11DD553A8C51766D8bfaF) |
| `PariPassuVault` (Beacon Implementation) | [`0x13C6C6f2937fdb7cBb735d611c15c83F0eB9Dcc3`](https://testnet.bscscan.com/address/0x13C6C6f2937fdb7cBb735d611c15c83F0eB9Dcc3) | [Sourcify `exact_match`](https://repo.sourcify.dev/97/0x13C6C6f2937fdb7cBb735d611c15c83F0eB9Dcc3) |
| `ConfidentialFlapUSD` (`cFUSD`, OZ ERC-7984 wrapper for Flap `USD`) | [`0x028d612efb573439f4105A28e52Cf9Ee6dCA0fD3`](https://testnet.bscscan.com/address/0x028d612efb573439f4105A28e52Cf9Ee6dCA0fD3) | [Sourcify `exact_match`](https://repo.sourcify.dev/97/0x028d612efb573439f4105A28e52Cf9Ee6dCA0fD3) |
| `ConfidentialWBNB` (`cWBNB`, OZ ERC-7984 wrapper for WBNB) | [`0x3a37e2841a7AeAB02216b9Bbc9b5a37986A94f67`](https://testnet.bscscan.com/address/0x3a37e2841a7AeAB02216b9Bbc9b5a37986A94f67) | [Sourcify `exact_match`](https://repo.sourcify.dev/97/0x3a37e2841a7AeAB02216b9Bbc9b5a37986A94f67) |
| Live `PariPassuVault` Beacon Proxy (created by Flap Hub) | [`0x0b3d055ABE33C202c187D49260107BBB6BEB9c98`](https://testnet.bscscan.com/address/0x0b3d055ABE33C202c187D49260107BBB6BEB9c98) | Deployed via Flap Hub `launchTaxTokenV2` |
| Live Flap Testnet Fixture Token (`PARIFIX`) | [`0x6Fb670121B92Fd352C9FC07f324F1d361Fc57777`](https://testnet.bscscan.com/token/0x6Fb670121B92Fd352C9FC07f324F1d361Fc57777) | Vanity `...7777` via Flap Hub |

Canonical sponsor contracts used directly on Chain 97:
- **Flap `DirectLaunchPortal` (`v1.3.0`):** `0x000042108465206185A077Edc3F3fd2b49060000`
- **Flap `Guardian`:** `0x00004d58290854c5E9880F4b5B1993c6Ad8b0000`
- **Zama `ACL` / `FHEVMExecutor` / `KMSVerifier` / `InputVerifier`:** `0x9Adac873Ae2f737AF011f0778305Cff0B220ac36` / `0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08` / `0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB` / `0xDd378841F0125656b97818d9d371e1027Df4c424`
- **Zama `cUSDCMock` (also supported by factory):** `0xbD875FBC6048461f703691793049Da082CeF9e78`

---

## Four Live Chain 97 End-to-End Proofs

Full machine-readable receipt & ciphertext log: [`proofs/chain97-proofs.json`](proofs/chain97-proofs.json).

1. **Proof #1 — Insider Cap Gate REVERT (`12.5%` > `12.0%` cap):**
   - `createAgreement` (`[450, 450, 350]` bps encrypted): [`0x3497b9d5...85f2fc`](https://testnet.bscscan.com/tx/0x3497b9d500234f8fa532dd42ba9605007ec7ac646cf7f2edb073c2bd9a85f2fc)
   - Zama KMS `publicDecrypt(capPassHandle)` returned `false` with threshold signature.
   - `verifyCapProof(1, false, sig)` reverted onchain with `InsiderCapExceeded(1, 1200)`: [`0x8860b2d4...7b65c`](https://testnet.bscscan.com/tx/0x8860b2d42c65dfe4310807c6c02fe13a0dd025af5a8f70a780343f5be2f7b65c).
2. **Proof #2 — Cap Gate PASS (`11.5%` <= `12.0%` cap) & Live Flap Launch:**
   - `createAgreement` (`[450, 450, 250]` bps encrypted): [`0xebb24a2d...c6090`](https://testnet.bscscan.com/tx/0xebb24a2dbbfdacb6a48c904caf9d54c7be8dad61631a7106ef284066f36c6090)
   - Each contributor privately decrypted their own share via Zama Relayer (`450`, `450`, `250`) and called `acceptTerms`; cross-contributor ACL check confirmed Carol receives `NotEntitledError` on Alice's handle.
   - `verifyCapProof(2, true, sig)` verified & locked cap: [`0x192481fa...26aa0`](https://testnet.bscscan.com/tx/0x192481faa6d5c04a105e67a5da61b1459998283c1dcae581d5fd55b233b26aa0)
   - Live Flap `DirectLaunchPortal.launchTaxTokenV2`: [`0x866e6fef...06d55`](https://testnet.bscscan.com/tx/0x866e6fef269a3ad782effff3aedc647f5cb12e7e1ddfafdd2d49f39f5b906d55)
3. **Proof #3 — Live Flap Pool Tax Revenue -> Confidential ERC-7984 Payouts:**
   - 13 PancakeSwap V2 trades on `PARIFIX/USD` liquidated 5% trading tax through Flap `TaxProcessorV2` (`0xf214...fA61`), auto-dispatching `244.286665 USD` into `PariPassuVault`.
   - Confidential `cFUSD` claims: Alice [`0x4e458db2...658ed`](https://testnet.bscscan.com/tx/0x4e458db255038c911535ce7c93c883fb6ef709c6fb929a3d0b7d7565f46658ed) (`10.992899 cFUSD`), Bob [`0x60b79631...27723`](https://testnet.bscscan.com/tx/0x60b796317c0fc04471251e326216d4f7fbcb2c7f338fd855779810ed1fd27723) (`10.992899 cFUSD`), Carol [`0x1cdf8c4f...49668`](https://testnet.bscscan.com/tx/0x1cdf8c4fda4b3ef766fd77bba0efea38442aab9aac54a88db456c079f7549668) (`6.107166 cFUSD`), Treasury [`0x5438d947...e75dc`](https://testnet.bscscan.com/tx/0x5438d9470643df1c173bdc5a8f168d7f666cbc0f504614cc5acd661014ee75dc) (`216.193698 cFUSD`).
   - Negative ACL test confirmed Bob receives `NotEntitledError` when attempting to decrypt Alice's `cFUSD` balance.
4. **Proof #4 — Confidential MFN (`Pari Passu`) Equal-Terms Check:**
   - `vault.computeEqualTerms()`: [`0xe93d2a2f...72b39`](https://testnet.bscscan.com/tx/0xe93d2a2fcc3148806d0173e3fe8da7e45fa28791baa54c3fd15ce45aa3a72b39)
   - Private `userDecrypt` per member: Alice = `true`, Bob = `true`, Carol = **`false`** (proving a peer in Tier 1 received higher terms without disclosing `450 bps`).
   - Negative ACL test confirmed Creator receives `NotEntitledError` when attempting to decrypt Carol's `equalTerms` handle.

---

## Honest Privacy & Trust Boundaries

- **Encrypted:** individual contributor weights (`euint64`), aggregate contributor sum (`euint64`), individual ERC-7984 claim payouts and balances, per-tier maximum weight (`euint64`, never allowed externally), and per-contributor `equalTerms` bit (`ebool`, ACL-scoped strictly to that contributor).
- **Public:** contributor addresses, tier membership (`minTierSize >= 3`), public insider cap (`publicCapBps`), KMS-signed pass/fail cap verdict, freeze flag, and total Flap quote revenue arriving at the vault before wrapping.
- **Explicit non-claims:**
  - Onchain FHE cannot prevent off-chain side deals or a single insider splitting across multiple wallets; the guarantee is strictly that **declared onchain revenue allocations are capped at `<= publicCapBps`** (which still holds across split wallets).
  - Unwrapping ERC-7984 (`cFUSD` / `cWBNB`) back to plaintext ERC-20 reveals the unwrapped amount onchain.
  - Beacon upgrades are restricted strictly to the Flap `Guardian` (`0x00004d58...0000`) per the Flap `pl-v1` low-risk vault specification; the factory deployer holds zero upgrade authority.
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
│   ├── test/PariPassu.test.cjs       # 11 Hardhat FHEVM tests (cap revert/pass, ping, ACL, multi-tier MFN, Guardian)
│   └── scripts/                      # Live Chain 97 deployment, 4-proof runner & Sourcify verifier
├── proofs/chain97-proofs.json        # Recorded live Chain 97 addresses, txs, handles & Sourcify matches
└── packages/web/                     # Editorial audit UI with live Chain 97 RPC readback & FHE simulator
```

---

## Reproduce Locally

### Smart Contracts & FHEVM Test Suite (11/11 tests)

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
