import { useEffect, useMemo, useState } from "react";
import { ethers } from "ethers";
import rawProofs from "./data/chain97Proofs.json";
import type { Chain97Proofs } from "./types";

const PROOFS = rawProofs as Chain97Proofs;
const EXPLORER = PROOFS.network.explorerBase;

type RoleView = "public" | "alice" | "bob" | "carol";

interface LiveChainState {
  status: "loading" | "live" | "fallback";
  blockNumber: number | null;
  factorySpecVersion: string;
  publicCapBps: number;
  termsFrozen: boolean;
  totalQuoteReceivedUsd: string;
  cumulativeShieldedUsd: string;
  equalTermsComputed: boolean;
  vaultDescription: string;
}

const VAULT_READ_ABI = [
  "function publicCapBps() external view returns (uint16)",
  "function termsFrozen() external view returns (bool)",
  "function totalQuoteReceived() external view returns (uint256)",
  "function cumulativeShieldedUnits() external view returns (uint64)",
  "function equalTermsComputed() external view returns (bool)",
  "function description() external view returns (string)",
  "function syncAndShield() external returns (uint64)",
];

const FACTORY_READ_ABI = ["function factorySpecVersion() external pure returns (string)"];

function shortHex(hex: string, head = 8, tail = 6): string {
  if (!hex || hex.length <= head + tail + 2) return hex;
  return `${hex.slice(0, head + 2)}...${hex.slice(-tail)}`;
}

function format6Dec(raw: string): string {
  const n = BigInt(raw);
  const whole = n / 1_000_000n;
  const frac = (n % 1_000_000n).toString().padStart(6, "0");
  return `${whole.toLocaleString("en-US")}.${frac}`;
}

function handleToBarWeights(hex: string, count = 26): number[] {
  const clean = hex.replace(/^0x/, "").padEnd(64, "a");
  const bars: number[] = [];
  for (let i = 0; i < count; i++) {
    const byteVal = parseInt(clean.slice((i * 2) % 62, ((i * 2) % 62) + 2), 16) || 128;
    const flexGrow = 1 + (byteVal % 5) * 0.72;
    bars.push(Number(flexGrow.toFixed(2)));
  }
  return bars;
}

declare global {
  interface Window {
    ethereum?: {
      request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
      on?: (event: string, listener: (...args: unknown[]) => void) => void;
      removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
    };
  }
}

export function App() {
  const [role, setRole] = useState<RoleView>("public");
  const [aclAlert, setAclAlert] = useState<string | null>(null);

  // Interactive simulator state (pre-seeded with live Proof #2 weights)
  const [capBps, setCapBps] = useState<number>(1200);
  const [wAlice, setWAlice] = useState<number>(450);
  const [wBob, setWBob] = useState<number>(450);
  const [wCarol, setWCarol] = useState<number>(250);
  const [simRevenueUsd, setSimRevenueUsd] = useState<number>(39.72);

  // MetaMask Chain 97 connection
  const [walletAddr, setWalletAddr] = useState<string | null>(null);
  const [walletMsg, setWalletMsg] = useState<string | null>(null);
  const [syncBusy, setSyncBusy] = useState<boolean>(false);

  // Live Chain 97 RPC readback
  const [live, setLive] = useState<LiveChainState>({
    status: "loading",
    blockNumber: null,
    factorySpecVersion: PROOFS.contracts.factorySpecVersion,
    publicCapBps: PROOFS.proofs.proof2_capGatePassAndFlapLaunch.publicCapBps,
    termsFrozen: true,
    totalQuoteReceivedUsd: Number(PROOFS.proofs.proof3_flapRevenueAndConfidentialClaims.totalQuoteReceivedFormatted).toFixed(4),
    cumulativeShieldedUsd: format6Dec(PROOFS.proofs.proof3_flapRevenueAndConfidentialClaims.cumulativeShieldedUnits),
    equalTermsComputed: true,
    vaultDescription: PROOFS.contracts.vaultDescription,
  });

  async function refreshLiveChain97(isCancelled?: () => boolean) {
    try {
      const provider = new ethers.JsonRpcProvider(PROOFS.network.rpcUrl, PROOFS.network.chainId);
      const factory = new ethers.Contract(PROOFS.contracts.factory, FACTORY_READ_ABI, provider);
      const vault = new ethers.Contract(PROOFS.contracts.launchedVaultProxy, VAULT_READ_ABI, provider);
      const [blk, spec, cap, frozen, revWei, shieldedUnits, eqDone, desc] = await Promise.all([
        provider.getBlockNumber(),
        factory.factorySpecVersion(),
        vault.publicCapBps(),
        vault.termsFrozen(),
        vault.totalQuoteReceived(),
        vault.cumulativeShieldedUnits(),
        vault.equalTermsComputed(),
        vault.description(),
      ]);
      if (isCancelled?.()) return;
      setLive({
        status: "live",
        blockNumber: blk,
        factorySpecVersion: String(spec),
        publicCapBps: Number(cap),
        termsFrozen: Boolean(frozen),
        totalQuoteReceivedUsd: Number(ethers.formatEther(revWei)).toFixed(4),
        cumulativeShieldedUsd: format6Dec(shieldedUnits.toString()),
        equalTermsComputed: Boolean(eqDone),
        vaultDescription: String(desc),
      });
    } catch {
      if (!isCancelled?.()) {
        setLive((prev) => ({ ...prev, status: "fallback" }));
      }
    }
  }

  useEffect(() => {
    let cancelled = false;
    refreshLiveChain97(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const eth = window.ethereum;
    if (!eth?.on) return;
    const handleAccountsChanged = (accs: unknown) => {
      const list = Array.isArray(accs) ? (accs as string[]) : [];
      setWalletAddr(list[0] ?? null);
      if (!list[0]) setWalletMsg("Wallet disconnected.");
    };
    const handleChainChanged = (hexChainId: unknown) => {
      const cid = typeof hexChainId === "string" ? hexChainId.toLowerCase() : "";
      if (cid && cid !== "0x61") {
        setWalletMsg(`Wallet switched to chain ${cid}. Switch back to BSC Testnet (0x61 / Chain 97) before transacting.`);
      } else if (cid === "0x61") {
        setWalletMsg("Wallet on BSC Testnet (Chain 97). Ready to call permissionless syncAndShield().");
      }
    };
    eth.on("accountsChanged", handleAccountsChanged);
    eth.on("chainChanged", handleChainChanged);
    return () => {
      eth.removeListener?.("accountsChanged", handleAccountsChanged);
      eth.removeListener?.("chainChanged", handleChainChanged);
    };
  }, []);

  const topCipherBars = useMemo(
    () => handleToBarWeights(PROOFS.proofs.proof2_capGatePassAndFlapLaunch.capPassHandle, 26),
    []
  );
  const bottomCipherBars = useMemo(() => {
    const srcHandle =
      role === "alice"
        ? PROOFS.proofs.proof4_confidentialMfnPariPassu.equalTermsHandles.alice
        : role === "bob"
          ? PROOFS.proofs.proof4_confidentialMfnPariPassu.equalTermsHandles.bob
          : role === "carol"
            ? PROOFS.proofs.proof4_confidentialMfnPariPassu.equalTermsHandles.carol
            : PROOFS.proofs.proof1_capGateRevert.capPassHandle;
    return handleToBarWeights(srcHandle, 26);
  }, [role]);

  // Simulator derived cryptography
  const simTotal = wAlice + wBob + wCarol;
  const simHasZero = wAlice === 0 || wBob === 0 || wCarol === 0;
  const simCapPass = !simHasZero && simTotal <= capBps;
  const simTierMax = Math.max(wAlice, wBob, wCarol);
  const simTreasuryBps = Math.max(0, 10_000 - simTotal);

  const contributors = [
    {
      key: "alice" as const,
      name: "Alice",
      roleLabel: PROOFS.actors.alice.role,
      address: PROOFS.actors.alice.address,
      weightHandle: PROOFS.proofs.proof2_capGatePassAndFlapLaunch.contributorWeightHandles.alice,
      clearWeightBps: 450,
      acceptTx: PROOFS.proofs.proof2_capGatePassAndFlapLaunch.acceptTxs.alice,
      claimTx: PROOFS.proofs.proof3_flapRevenueAndConfidentialClaims.claimTxs.alice,
      balanceHandle: PROOFS.proofs.proof3_flapRevenueAndConfidentialClaims.encryptedBalanceHandles.alice,
      clearBalance6Dec: PROOFS.proofs.proof3_flapRevenueAndConfidentialClaims.privateUserDecryptedBalances6Dec.alice,
      mfnHandle: PROOFS.proofs.proof4_confidentialMfnPariPassu.equalTermsHandles.alice,
      clearMfn: PROOFS.proofs.proof4_confidentialMfnPariPassu.privateUserDecryptedEqualTerms.alice,
    },
    {
      key: "bob" as const,
      name: "Bob",
      roleLabel: PROOFS.actors.bob.role,
      address: PROOFS.actors.bob.address,
      weightHandle: PROOFS.proofs.proof2_capGatePassAndFlapLaunch.contributorWeightHandles.bob,
      clearWeightBps: 450,
      acceptTx: PROOFS.proofs.proof2_capGatePassAndFlapLaunch.acceptTxs.bob,
      claimTx: PROOFS.proofs.proof3_flapRevenueAndConfidentialClaims.claimTxs.bob,
      balanceHandle: PROOFS.proofs.proof3_flapRevenueAndConfidentialClaims.encryptedBalanceHandles.bob,
      clearBalance6Dec: PROOFS.proofs.proof3_flapRevenueAndConfidentialClaims.privateUserDecryptedBalances6Dec.bob,
      mfnHandle: PROOFS.proofs.proof4_confidentialMfnPariPassu.equalTermsHandles.bob,
      clearMfn: PROOFS.proofs.proof4_confidentialMfnPariPassu.privateUserDecryptedEqualTerms.bob,
    },
    {
      key: "carol" as const,
      name: "Carol",
      roleLabel: PROOFS.actors.carol.role,
      address: PROOFS.actors.carol.address,
      weightHandle: PROOFS.proofs.proof2_capGatePassAndFlapLaunch.contributorWeightHandles.carol,
      clearWeightBps: 250,
      acceptTx: PROOFS.proofs.proof2_capGatePassAndFlapLaunch.acceptTxs.carol,
      claimTx: PROOFS.proofs.proof3_flapRevenueAndConfidentialClaims.claimTxs.carol,
      balanceHandle: PROOFS.proofs.proof3_flapRevenueAndConfidentialClaims.encryptedBalanceHandles.carol,
      clearBalance6Dec: PROOFS.proofs.proof3_flapRevenueAndConfidentialClaims.privateUserDecryptedBalances6Dec.carol,
      mfnHandle: PROOFS.proofs.proof4_confidentialMfnPariPassu.equalTermsHandles.carol,
      clearMfn: PROOFS.proofs.proof4_confidentialMfnPariPassu.privateUserDecryptedEqualTerms.carol,
    },
  ];

  async function connectMetaMaskChain97() {
    if (!window.ethereum) {
      setWalletMsg("No browser wallet detected. The 60-second audit above is pre-loaded with live Chain 97 proofs.");
      return;
    }
    try {
      const accounts = (await window.ethereum.request({ method: "eth_requestAccounts" })) as string[];
      try {
        await window.ethereum.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: "0x61" }],
        });
      } catch (switchErr: unknown) {
        const code = (switchErr as { code?: number })?.code;
        if (code === 4902) {
          await window.ethereum.request({
            method: "wallet_addEthereumChain",
            params: [
              {
                chainId: "0x61",
                chainName: "BNB Smart Chain Testnet",
                nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
                rpcUrls: [PROOFS.network.rpcUrl],
                blockExplorerUrls: [EXPLORER],
              },
            ],
          });
        } else {
          throw switchErr;
        }
      }
      setWalletAddr(accounts[0] ?? null);
      setWalletMsg("Connected to BSC Testnet (Chain 97). You can trigger live permissionless syncAndShield() on the vault.");
    } catch (err) {
      setWalletMsg(err instanceof Error ? err.message : "Wallet connection cancelled.");
    }
  }

  async function runLiveSyncAndShield() {
    if (!window.ethereum || !walletAddr) {
      await connectMetaMaskChain97();
      return;
    }
    setSyncBusy(true);
    setWalletMsg("Checking network and submitting permissionless syncAndShield() to PariPassuVault on Chain 97...");
    try {
      const browserProvider = new ethers.BrowserProvider(window.ethereum);
      const net = await browserProvider.getNetwork();
      if (net.chainId !== 97n) {
        setWalletMsg(`Wrong network (chainId ${net.chainId.toString()}). Switch MetaMask to BSC Testnet (Chain 97) first.`);
        return;
      }
      const signer = await browserProvider.getSigner();
      const vault = new ethers.Contract(PROOFS.contracts.launchedVaultProxy, VAULT_READ_ABI, signer);
      const tx = await vault.syncAndShield();
      await tx.wait(1);
      await refreshLiveChain97();
      setWalletMsg(`syncAndShield() mined on Chain 97: ${tx.hash}`);
    } catch (err) {
      setWalletMsg(err instanceof Error ? err.message : "Transaction reverted or rejected.");
    } finally {
      setSyncBusy(false);
    }
  }

  function triggerAclDenied(targetName: string, fieldName: string, handle: string) {
    const viewer = role === "public" ? "Public observer" : `${role[0].toUpperCase()}${role.slice(1)}`;
    setAclAlert(
      `ACL Isolation Policy (Local Replay): ${viewer} is not granted Zama ACL on ${targetName}'s ${fieldName} (${shortHex(handle)}). On Chain 97 ACL ${shortHex(PROOFS.sponsors.zamaAcl)}, three unauthorized pairs were directly live-tested and returned NotEntitledError (Carol -> Alice weight, Bob -> Alice cFUSD balance, Creator -> Carol equalTerms); this UI replays that onchain ACL policy locally without requesting an EIP-712 signature.`
    );
  }

  return (
    <>
      {/* ── HERO BAND (DEEP ESPRESSO, WH-VALOREM-LEGAL GRAMMAR) ── */}
      <header className="hero-band">
        <div className="wrap">
          <div className="topbar">
            <a className="brand-mark" href="#top">
              <span className="brand-emblem" aria-hidden="true">
                <span />
                <span />
                <span />
                <span />
              </span>
              <span>Pari Passu</span>
            </a>

            <nav className="topnav" aria-label="Primary">
              <a href="#audit">Chain 97 Proofs</a>
              <a href="#simulator">FHE Simulator</a>
              <a href="#boundary">Trust Boundary</a>
            </nav>

            <button type="button" className="wallet-link" onClick={connectMetaMaskChain97}>
              {walletAddr ? shortHex(walletAddr, 6, 4) : "Connect Chain 97"}
            </button>
          </div>
        </div>

        {/* Full-bleed two-row rhythmic cipher-bar graphic derived from recorded Chain 97 FHE handles */}
        <div
          className="cipher-stage"
          aria-label="Recorded Chain 97 ciphertext handle visualization"
        >
          <div className="cipher-row">
            {topCipherBars.map((w, idx) => (
              <div
                key={`t-${idx}`}
                className={idx >= 21 ? "cipher-bar cipher-bar--dim" : "cipher-bar"}
                style={{ flexGrow: w }}
              />
            ))}
          </div>
          <div className="cipher-datum" />
          <div className="cipher-row">
            {bottomCipherBars.map((w, idx) => (
              <div
                key={`b-${idx}`}
                className={idx < 2 ? "cipher-bar cipher-bar--dim" : "cipher-bar"}
                style={{ flexGrow: w }}
              />
            ))}
          </div>
        </div>

        <div className="wrap" id="top">
          <div className="hero-split">
            <h1 className="hero-title">
              Equal Terms
              <br />
              Under Ciphertext
            </h1>

            <div className="hero-action-col">
              <a className="hero-cta" href="#audit">
                <span>Inspect 4 Chain 97 Proofs</span>
                <span aria-hidden="true">&#8599;</span>
              </a>
              <p className="hero-lead">
                Launch teams grant Zama FHE-encrypted Flap Pool Launch revenue shares. Holders verify
                the public insider cap onchain; contributors verify nobody in their tier got better terms.
              </p>
            </div>
          </div>

          <div className="hero-meta-strip">
            <div>
              <div className="meta-cell-label">Insider Cap &amp; Lock State</div>
              <div className="meta-cell-val">
                &le; {(live.publicCapBps / 100).toFixed(2)}% &middot; {live.termsFrozen ? "FROZEN" : "OPEN"}
              </div>
            </div>
            <div>
              <div className="meta-cell-label">Recognized Vault Receipts</div>
              <div className="meta-cell-val">{live.totalQuoteReceivedUsd} USD</div>
            </div>
            <div>
              <div className="meta-cell-label">Flap Factory ({live.factorySpecVersion})</div>
              <div className="meta-cell-val">
                <a
                  href={`${EXPLORER}/address/${PROOFS.contracts.factory}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {shortHex(PROOFS.contracts.factory)}
                </a>
              </div>
            </div>
            <div>
              <div className="meta-cell-label">Live Vault Proxy (Chain 97)</div>
              <div className="meta-cell-val">
                <a
                  href={`${EXPLORER}/address/${PROOFS.contracts.launchedVaultProxy}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {shortHex(PROOFS.contracts.launchedVaultProxy)}
                </a>
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* ── SECTION 1: 60-SECOND LIVE CHAIN 97 JUDGE AUDIT (WARM IVORY) ── */}
      <main>
        <section className="ivory-band" id="audit">
          <div className="wrap">
            <div className="section-header">
              <h2 className="section-heading">Recorded Chain 97 Proofs &amp; Live Readback</h2>
              <p className="section-desc">
                Replay recorded Chain 97 proof transcripts below (testnet fixture plaintexts are
                disclosed in proofs/chain97-proofs.json for audit verification; live RPC state is
                queried separately at the bottom of this ledger).
              </p>
            </div>

            <div className="role-bar" role="group" aria-label="Audit Perspective">
              <button
                type="button"
                className="role-btn"
                aria-pressed={role === "public"}
                onClick={() => {
                  setRole("public");
                  setAclAlert(null);
                }}
              >
                <span className="role-btn-title">Public Holder</span>
                <span className="role-btn-sub">Sees cap verdict + ciphertexts</span>
              </button>
              <button
                type="button"
                className="role-btn"
                aria-pressed={role === "alice"}
                onClick={() => {
                  setRole("alice");
                  setAclAlert(null);
                }}
              >
                <span className="role-btn-title">Alice &middot; Tier 1 MM</span>
                <span className="role-btn-sub">{shortHex(PROOFS.actors.alice.address, 6, 4)}</span>
              </button>
              <button
                type="button"
                className="role-btn"
                aria-pressed={role === "bob"}
                onClick={() => {
                  setRole("bob");
                  setAclAlert(null);
                }}
              >
                <span className="role-btn-title">Bob &middot; Tier 1 MM</span>
                <span className="role-btn-sub">{shortHex(PROOFS.actors.bob.address, 6, 4)}</span>
              </button>
              <button
                type="button"
                className="role-btn"
                aria-pressed={role === "carol"}
                onClick={() => {
                  setRole("carol");
                  setAclAlert(null);
                }}
              >
                <span className="role-btn-title">Carol &middot; Undercut MM</span>
                <span className="role-btn-sub">{shortHex(PROOFS.actors.carol.address, 6, 4)}</span>
              </button>
            </div>

            {aclAlert && (
              <div className="acl-notice" role="status">
                {aclAlert}
              </div>
            )}

            {/* PROOF #1 */}
            <article className="ledger-row">
              <div>
                <div className="ledger-title-group">
                  <span className="square-bullet" aria-hidden="true" />
                  <h3 className="ledger-row-title">01 &middot; Insider Cap Gate Reverts 12.5%</h3>
                </div>
                <p className="ledger-row-sub">
                  Agreement #1 submits encrypted shares summing to 1,250 bps against a 1,200 bps
                  public cap. Zama KMS decrypts only the single boolean bit (false); verification
                  reverts onchain and Flap DirectLaunchPortal refuses vault creation.
                </p>
                <span className="verdict-tag verdict-tag--revert">
                  REVERTED &middot; {PROOFS.proofs.proof1_capGateRevert.decodedRevert}
                </span>
                <div className="ledger-proof-meta">
                  <a
                    href={`${EXPLORER}/tx/${PROOFS.proofs.proof1_capGateRevert.revertedVerifyTx}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <strong>Inspect reverted tx &#8599;</strong>
                  </a>
                  <a
                    href={`${EXPLORER}/tx/${PROOFS.proofs.proof1_capGateRevert.createTx}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    createAgreement tx &#8599;
                  </a>
                </div>
              </div>

              <div className="table-wrap">
                <table className="cipher-table">
                  <thead>
                    <tr>
                      <th>Artifact</th>
                      <th>Onchain Value (Chain 97)</th>
                      <th>Outcome</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>Public Cap Ceiling</td>
                      <td className="mono">1,200 bps (12.00%)</td>
                      <td className="mono">Public</td>
                    </tr>
                    <tr>
                      <td>Encrypted Sum Gate Handle</td>
                      <td className="handle-cell">
                        {shortHex(PROOFS.proofs.proof1_capGateRevert.capPassHandle, 10, 8)}
                      </td>
                      <td className="decrypted-false">KMS: false</td>
                    </tr>
                    <tr>
                      <td>Total Insider Weight</td>
                      <td className="handle-cell">NEVER PUBLICLY DECRYPTED</td>
                      <td className="mono">Private euint64</td>
                    </tr>
                    <tr>
                      <td>verifyCapProof(1, false, sig)</td>
                      <td className="mono">{PROOFS.proofs.proof1_capGateRevert.decodedRevert}</td>
                      <td className="decrypted-false">Launch Blocked</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </article>

            {/* PROOF #2 */}
            <article className="ledger-row">
              <div>
                <div className="ledger-title-group">
                  <span className="square-bullet" aria-hidden="true" />
                  <h3 className="ledger-row-title">02 &middot; Cap Pass (11.5%) &amp; Live Flap Launch</h3>
                </div>
                <p className="ledger-row-sub">
                  Agreement #2 stays under the 1,200 bps ceiling. Each Tier 1 contributor privately
                  decrypts their own encrypted share, signs acceptTerms(), KMS certifies capPass ==
                  true, and Flap DirectLaunchPortal deploys PARIFIX (...7777) + PariPassuVault.
                </p>
                <span className="verdict-tag verdict-tag--pass">
                  VERIFIED &middot; FROZEN &amp; LAUNCHED ON FLAP PL-V1
                </span>
                <div className="ledger-proof-meta">
                  <a
                    href={`${EXPLORER}/tx/${PROOFS.proofs.proof2_capGatePassAndFlapLaunch.flapLaunchTx}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <strong>Flap launchTaxTokenV2 tx &#8599;</strong>
                  </a>
                  <a
                    href={`${EXPLORER}/tx/${PROOFS.proofs.proof2_capGatePassAndFlapLaunch.verifyCapPassTx}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    verifyCapProof tx &#8599;
                  </a>
                  <a
                    href={`${EXPLORER}/token/${PROOFS.contracts.launchedToken}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    PARIFIX ...7777 &#8599;
                  </a>
                </div>
              </div>

              <div className="table-wrap">
                <table className="cipher-table">
                  <thead>
                    <tr>
                      <th>Contributor</th>
                      <th>Weight Ciphertext (euint64)</th>
                      <th>Visible to {role === "public" ? "Public" : `${role[0].toUpperCase()}${role.slice(1)}`}</th>
                      <th>Accept</th>
                    </tr>
                  </thead>
                  <tbody>
                    {contributors.map((c) => {
                      const canRead = role === c.key;
                      return (
                        <tr key={c.key}>
                          <td>
                            <strong>{c.name}</strong>
                          </td>
                          <td className="handle-cell">{shortHex(c.weightHandle, 8, 6)}</td>
                          <td>
                            {canRead ? (
                              <span className="decrypted-val">
                                {c.clearWeightBps} bps ({(c.clearWeightBps / 100).toFixed(2)}%)
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="acl-btn"
                                onClick={() => triggerAclDenied(c.name, "encrypted weight", c.weightHandle)}
                              >
                                Encrypted &middot; Recorded ACL
                              </button>
                            )}
                          </td>
                          <td className="mono">
                            <a href={`${EXPLORER}/tx/${c.acceptTx}`} target="_blank" rel="noreferrer">
                              Signed &#8599;
                            </a>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </article>

            {/* PROOF #3 */}
            <article className="ledger-row">
              <div>
                <div className="ledger-title-group">
                  <span className="square-bullet" aria-hidden="true" />
                  <h3 className="ledger-row-title">03 &middot; Flap Pool Tax to ERC-7984 Payouts</h3>
                </div>
                <p className="ledger-row-sub">
                  Recorded PancakeSwap V2 trades on PARIFIX/USD liquidated 5% buy/sell taxes
                  through Flap TaxProcessorV2 into PariPassuVault (total recognized vault receipts:
                  {" "}{live.totalQuoteReceivedUsd} USD, including Flap tax dispatches plus any direct
                  transfers). Claiming auto-wraps quote receipts into ERC-7984 cFUSD so BscScan
                  shows ciphertext handles only.
                </p>
                <span className="verdict-tag verdict-tag--pass">
                  SHIELDED &middot; {live.cumulativeShieldedUsd} cFUSD
                </span>
                <div className="ledger-proof-meta">
                  <a
                    href={`${EXPLORER}/tx/${PROOFS.proofs.proof3_flapRevenueAndConfidentialClaims.swapTxs[1]}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    V2 tax swap tx &#8599;
                  </a>
                  <a
                    href={`${EXPLORER}/address/${PROOFS.contracts.cFlapUsd}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    ERC-7984 cFUSD &#8599;
                  </a>
                </div>
              </div>

              <div className="table-wrap">
                <table className="cipher-table">
                  <thead>
                    <tr>
                      <th>Recipient</th>
                      <th>cFUSD Balance Handle</th>
                      <th>Private userDecrypt</th>
                      <th>Claim Tx</th>
                    </tr>
                  </thead>
                  <tbody>
                    {contributors.map((c) => {
                      const canRead = role === c.key;
                      return (
                        <tr key={`bal-${c.key}`}>
                          <td>
                            <strong>{c.name}</strong>
                          </td>
                          <td className="handle-cell">{shortHex(c.balanceHandle, 8, 6)}</td>
                          <td>
                            {canRead ? (
                              <span className="decrypted-val">{format6Dec(c.clearBalance6Dec)} cFUSD</span>
                            ) : (
                              <button
                                type="button"
                                className="acl-btn"
                                onClick={() => triggerAclDenied(c.name, "ERC-7984 balance", c.balanceHandle)}
                              >
                                Ciphertext &middot; Recorded ACL
                              </button>
                            )}
                          </td>
                          <td className="mono">
                            <a href={`${EXPLORER}/tx/${c.claimTx}`} target="_blank" rel="noreferrer">
                              Claimed &#8599;
                            </a>
                          </td>
                        </tr>
                      );
                    })}
                    <tr>
                      <td>
                        <strong>Treasury (&ge;88%)</strong>
                      </td>
                      <td className="handle-cell">
                        {shortHex(PROOFS.proofs.proof3_flapRevenueAndConfidentialClaims.encryptedBalanceHandles.treasury, 8, 6)}
                      </td>
                      <td className="mono">
                        Fixture: {format6Dec(PROOFS.proofs.proof3_flapRevenueAndConfidentialClaims.privateUserDecryptedBalances6Dec.treasury)} cFUSD (opaque handle)
                      </td>
                      <td className="mono">
                        <a
                          href={`${EXPLORER}/tx/${PROOFS.proofs.proof3_flapRevenueAndConfidentialClaims.claimTxs.treasury}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Claimed &#8599;
                        </a>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </article>

            {/* PROOF #4 */}
            <article className="ledger-row">
              <div>
                <div className="ledger-title-group">
                  <span className="square-bullet" aria-hidden="true" />
                  <h3 className="ledger-row-title">04 &middot; Pari Passu Equal-Terms MFN Check</h3>
                </div>
                <p className="ledger-row-sub">
                  With minTierSize &ge; 3 and FHE.gt(weight, 0) enforced onchain, the vault computes
                  encrypted tierMax = FHE.max(...) and grants each contributor ACL on a single ebool
                  (myWeight &ge; tierMax). Carol proves she was undercut without learning Alice&apos;s
                  or Bob&apos;s exact rate.
                </p>
                <span className="verdict-tag verdict-tag--pass">
                  MFN COMPUTED &middot; CREATOR ACL DENIED ON CAROL&apos;S BIT
                </span>
                <div className="ledger-proof-meta">
                  <a
                    href={`${EXPLORER}/tx/${PROOFS.proofs.proof4_confidentialMfnPariPassu.computeEqualTermsTx}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    computeEqualTerms tx &#8599;
                  </a>
                </div>
              </div>

              <div className="table-wrap">
                <table className="cipher-table">
                  <thead>
                    <tr>
                      <th>Tier 1 Member</th>
                      <th>equalTerms Handle (ebool)</th>
                      <th>Private MFN Verdict</th>
                    </tr>
                  </thead>
                  <tbody>
                    {contributors.map((c) => {
                      const canRead = role === c.key;
                      return (
                        <tr key={`mfn-${c.key}`}>
                          <td>
                            <strong>{c.name}</strong>
                          </td>
                          <td className="handle-cell">{shortHex(c.mfnHandle, 8, 6)}</td>
                          <td>
                            {canRead ? (
                              c.clearMfn ? (
                                <span className="decrypted-val">equalTerms == true (Top tier rate)</span>
                              ) : (
                                <span className="decrypted-false">
                                  equalTerms == false (Peer got better terms)
                                </span>
                              )
                            ) : (
                              <button
                                type="button"
                                className="acl-btn"
                                onClick={() => triggerAclDenied(c.name, "equalTerms ebool", c.mfnHandle)}
                              >
                                Private ebool &middot; Recorded ACL
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </article>

            {/* Live Chain 97 RPC Readback Strip */}
            <div className="rpc-strip" aria-live="polite">
              <div>
                <div className="rpc-label">Live BSC Testnet RPC Readback</div>
                <div className="rpc-val">
                  {live.status === "live"
                    ? `Block #${live.blockNumber?.toLocaleString("en-US")}`
                    : live.status === "loading"
                      ? "Querying Chain 97..."
                      : `RPC unavailable · Snapshot ${PROOFS.network.recordedAt.slice(0, 10)}`}
                </div>
              </div>
              <div>
                <div className="rpc-label">Factory Spec (Live) / Beacon (Doc)</div>
                <div className="rpc-val">
                  {live.factorySpecVersion} &middot; Guardian-only
                </div>
              </div>
              <div>
                <div className="rpc-label">Recognized Vault Receipts (Live)</div>
                <div className="rpc-val">{live.totalQuoteReceivedUsd} USD</div>
              </div>
              <div>
                <div className="rpc-label">MFN Flag (Live)</div>
                <div className="rpc-val">{live.equalTermsComputed ? "EqualTerms Ready" : "Pending"}</div>
              </div>
            </div>
          </div>
        </section>

        {/* ── SECTION 2: INTERACTIVE CAP-GATE & MFN SIMULATOR + LIVE WALLET ── */}
        <section className="ledger-band" id="simulator">
          <div className="wrap">
            <div className="section-header">
              <h2 className="section-heading">Plaintext Rules Simulator &amp; Live Wallet</h2>
              <p className="section-desc">
                Local browser plaintext simulation mirroring PariPassuVaultFactory cap-gate and MFN
                rules (no live FHEVM/KMS calls in the sliders). Exceed 1,200 bps or set any member to
                0 bps to see when onchain verifyCapProof reverts InsiderCapExceeded.
              </p>
            </div>

            <div className="sim-grid">
              <div>
                <div className="slider-row">
                  <label className="slider-label" htmlFor="cap-slider">
                    Public Cap Ceiling
                  </label>
                  <input
                    id="cap-slider"
                    type="range"
                    min={300}
                    max={2500}
                    step={50}
                    value={capBps}
                    onChange={(e) => setCapBps(Number(e.target.value))}
                  />
                  <span className="slider-val">{(capBps / 100).toFixed(2)}%</span>
                </div>
                <div className="slider-row">
                  <label className="slider-label" htmlFor="alice-slider">
                    Alice (euint64)
                  </label>
                  <input
                    id="alice-slider"
                    type="range"
                    min={0}
                    max={1000}
                    step={25}
                    value={wAlice}
                    onChange={(e) => setWAlice(Number(e.target.value))}
                  />
                  <span className="slider-val">{wAlice} bps</span>
                </div>
                <div className="slider-row">
                  <label className="slider-label" htmlFor="bob-slider">
                    Bob (euint64)
                  </label>
                  <input
                    id="bob-slider"
                    type="range"
                    min={0}
                    max={1000}
                    step={25}
                    value={wBob}
                    onChange={(e) => setWBob(Number(e.target.value))}
                  />
                  <span className="slider-val">{wBob} bps</span>
                </div>
                <div className="slider-row">
                  <label className="slider-label" htmlFor="carol-slider">
                    Carol (euint64)
                  </label>
                  <input
                    id="carol-slider"
                    type="range"
                    min={0}
                    max={1000}
                    step={25}
                    value={wCarol}
                    onChange={(e) => setWCarol(Number(e.target.value))}
                  />
                  <span className="slider-val">{wCarol} bps</span>
                </div>
                <div className="slider-row">
                  <label className="slider-label" htmlFor="rev-slider">
                    Flap Pool Tax Pool
                  </label>
                  <input
                    id="rev-slider"
                    type="range"
                    min={50}
                    max={2500}
                    step={10}
                    value={simRevenueUsd}
                    onChange={(e) => setSimRevenueUsd(Number(e.target.value))}
                  />
                  <span className="slider-val">{simRevenueUsd.toFixed(0)} USD</span>
                </div>

                <div className="preset-row">
                  <button
                    type="button"
                    className="action-btn"
                    onClick={() => {
                      setCapBps(1200);
                      setWAlice(450);
                      setWBob(450);
                      setWCarol(350);
                    }}
                  >
                    Proof #1: 12.5% Revert
                  </button>
                  <button
                    type="button"
                    className="action-btn action-btn--ghost"
                    onClick={() => {
                      setCapBps(1200);
                      setWAlice(450);
                      setWBob(450);
                      setWCarol(250);
                    }}
                  >
                    Proof #2: 11.5% Pass
                  </button>
                  <button
                    type="button"
                    className="action-btn action-btn--ghost"
                    onClick={() => {
                      setCapBps(1200);
                      setWAlice(350);
                      setWBob(350);
                      setWCarol(350);
                    }}
                  >
                    Equal Terms (3&times;3.5%)
                  </button>
                  <button
                    type="button"
                    className="action-btn action-btn--ghost"
                    onClick={runLiveSyncAndShield}
                    disabled={syncBusy}
                  >
                    {syncBusy ? "Sending tx..." : "Call syncAndShield() on Chain 97"}
                  </button>
                </div>
                {walletMsg && <p className="ledger-row-sub" style={{ paddingLeft: 0 }}>{walletMsg}</p>}
              </div>

              <div className="sim-readout">
                <div className="rpc-label">Plaintext Simulation of Cap Gate Rules</div>
                <div
                  className={
                    simCapPass ? "sim-big-stat sim-big-stat--pass" : "sim-big-stat sim-big-stat--revert"
                  }
                >
                  {simCapPass
                    ? `PASS · ${(simTotal / 100).toFixed(2)}% <= ${(capBps / 100).toFixed(2)}%`
                    : simHasZero
                      ? "REVERT · InsiderCapExceeded (0-weight)"
                      : `REVERT · InsiderCapExceeded (${(simTotal / 100).toFixed(2)}% > ${(capBps / 100).toFixed(2)}%)`}
                </div>
                <p className="section-desc">
                  {simCapPass
                    ? `Onchain, KMS signs capPass == true; current PariPassuVault implementation freezes agreement weights (Beacon remains under Flap Guardian governance), and Treasury receives ${(simTreasuryBps / 100).toFixed(2)}% confidentially.`
                    : simHasZero
                      ? "Onchain, FHE.gt(weight, 0) fails and verifyCapProof reverts InsiderCapExceeded: dummy 0-weight padding cannot bypass the minTierSize >= 3 guard."
                      : `Onchain, verifyCapProof reverts InsiderCapExceeded; Flap DirectLaunchPortal blocks launchTaxTokenV2 before deploying a pool.`}
                </p>

                <div className="table-wrap" style={{ marginTop: 18 }}>
                  <table className="cipher-table">
                    <thead>
                      <tr>
                        <th>Tier 1 Member</th>
                        <th>ERC-7984 Payout</th>
                        <th>MFN (w &ge; max)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[
                        { name: "Alice", w: wAlice },
                        { name: "Bob", w: wBob },
                        { name: "Carol", w: wCarol },
                      ].map((m) => {
                        const eq = m.w >= simTierMax && m.w > 0;
                        const payout = ((simRevenueUsd * m.w) / 10_000).toFixed(4);
                        return (
                          <tr key={m.name}>
                            <td>
                              <strong>{m.name}</strong>
                            </td>
                            <td className="mono">{simCapPass ? `${payout} cFUSD` : "Blocked"}</td>
                            <td className={eq ? "decrypted-val" : "decrypted-false"}>
                              {simCapPass ? (eq ? "true (Parity)" : "false (Undercut)") : "N/A"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ── FULL-BLEED EDITORIAL ARCHITECTURAL BAND ── */}
        <section className="atelier-band" aria-label="Architectural boardroom ledger motif">
          <img
            src="/images/atelier-desk.webp"
            alt="Matte oak ledger table with espresso leather folio, brass straightedge, and cotton-rag paper"
            className="atelier-img"
            loading="eager"
          />
        </section>

        {/* ── SECTION 3: HONEST PRIVACY & TRUST BOUNDARY LEDGER ── */}
        <section className="ivory-band" id="boundary">
          <div className="wrap">
            <div className="section-header">
              <h2 className="section-heading">Privacy &amp; Trust Boundary</h2>
              <p className="section-desc">
                Explicit scope of what Zama FHEVM encrypts, what remains public on BNB Smart Chain,
                and what onchain cryptography cannot prevent.
              </p>
            </div>

            <div className="ledger-row">
              <div className="ledger-title-group">
                <span className="square-bullet" aria-hidden="true" />
                <h3 className="ledger-row-title">Encrypted Under Zama FHEVM</h3>
              </div>
              <p className="section-desc">
                Individual contributor share weights (euint64 bps), total contributor sum, individual
                ERC-7984 claim payouts and balances, per-tier maximum weight (kept strictly internal
                to the vault), and each contributor&apos;s equalTerms MFN boolean (onchain KMS ACL is
                scoped solely to that contributor; peers cannot decrypt it, though the launch creator
                who supplied the initial inputs knows those weights offline). Testnet fixture
                plaintexts are published in proofs/chain97-proofs.json solely so judges can verify
                arithmetic; production launches never publish plaintexts.
              </p>
            </div>

            <div className="ledger-row">
              <div className="ledger-title-group">
                <span className="square-bullet" aria-hidden="true" />
                <h3 className="ledger-row-title">Publicly Verifiable Onchain</h3>
              </div>
              <p className="section-desc">
                Contributor wallet addresses, tier membership (minTierSize &ge; 3 enforced onchain),
                the public insider cap ceiling (publicCapBps), the aggregate pass/fail KMS-signed
                cap proof, vault freeze status in the current implementation (Beacon upgrades belong
                strictly to Flap Guardian), Flap feeConfigs split, and total recognized quote receipts
                entering the vault (Flap tax dispatches plus any direct transfers) before ERC-7984
                shielding.
              </p>
            </div>

            <div className="ledger-row">
              <div className="ledger-title-group">
                <span className="square-bullet" aria-hidden="true" />
                <h3 className="ledger-row-title">Explicit Non-Claims &amp; Unwrap Warning</h3>
              </div>
              <p className="section-desc">
                Onchain FHE cannot prevent off-chain side agreements, 1-bps dust sybil wallets, or one
                insider splitting across multiple addresses; the guarantee is strictly that aggregate
                contributor weights are capped at &le; publicCapBps (the remaining 10,000 &minus; sum
                bps belongs to treasury; this holds across split wallets), and holders should also check
                public feeConfigs to confirm what share of pool tax routes to the VAULT slot. Unwrapping
                ERC-7984 cFUSD or cWBNB back to plaintext ERC-20 reveals the unwrapped amount onchain.
                The Chain 97 PARIFIX launch is a valueless testnet fixture token.
              </p>
            </div>

            <div className="ledger-row">
              <div className="ledger-title-group">
                <span className="square-bullet" aria-hidden="true" />
                <h3 className="ledger-row-title">Recorded Chain 97 Registry &amp; Sourcify</h3>
              </div>
              <div className="table-wrap">
                <table className="cipher-table">
                  <thead>
                    <tr>
                      <th>Contract</th>
                      <th>BSC Testnet Address</th>
                      <th>Verification</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[
                      { label: "PariPassuVaultFactory (pl-v1)", addr: PROOFS.contracts.factory, key: "PariPassuVaultFactory" },
                      { label: "PariPassuVault Impl (Beacon)", addr: PROOFS.contracts.vaultImplementation, key: "PariPassuVault" },
                      { label: "ConfidentialFlapUSD (cFUSD)", addr: PROOFS.contracts.cFlapUsd, key: "ConfidentialFlapUSD" },
                      { label: "ConfidentialWBNB (cWBNB)", addr: PROOFS.contracts.cWbnb, key: "ConfidentialWBNB" },
                      { label: "Live PariPassuVault Proxy", addr: PROOFS.contracts.launchedVaultProxy, key: "" },
                      { label: "Live Flap Token (PARIFIX)", addr: PROOFS.contracts.launchedToken, key: "" },
                    ].map((row) => {
                      const sMatch = row.key ? PROOFS.sourcify[row.key]?.match : null;
                      return (
                        <tr key={row.addr}>
                          <td>{row.label}</td>
                          <td className="mono">
                            <a href={`${EXPLORER}/address/${row.addr}`} target="_blank" rel="noreferrer">
                              {shortHex(row.addr, 10, 8)} &#8599;
                            </a>
                          </td>
                          <td className="mono">
                            {sMatch ? (
                              <a
                                href={`https://repo.sourcify.dev/97/${row.addr}`}
                                target="_blank"
                                rel="noreferrer"
                                className="decrypted-val"
                              >
                                Recorded Sourcify: {sMatch} ({PROOFS.network.recordedAt.slice(0, 10)})
                              </a>
                            ) : (
                              "Live Portal Instance"
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* ── FOOTER (DEEP ESPRESSO) ── */}
      <footer className="footer-band">
        <div className="wrap">
          <div className="footer-grid">
            <div>
              <div className="brand-mark">
                <span className="brand-emblem" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                  <span />
                </span>
                <span>Pari Passu</span>
              </div>
              <p className="footer-note">
                Built on Flap Pool Launch (DirectLaunchPortal {PROOFS.sponsors.flapPortalVersion},
                pl-v1) and Zama Protocol FHEVM (Protocol ID {PROOFS.sponsors.zamaProtocolId},
                OpenZeppelin ERC-7984) on BNB Smart Chain Testnet (Chain 97).
              </p>
            </div>

            <div className="footer-links">
              <a
                href="https://github.com/itsolaph/pari-passu"
                target="_blank"
                rel="noreferrer"
              >
                GitHub (MIT) &#8599;
              </a>
              <a
                href={`${EXPLORER}/address/${PROOFS.contracts.factory}`}
                target="_blank"
                rel="noreferrer"
              >
                BscScan Factory &#8599;
              </a>
              <a
                href={`${EXPLORER}/address/${PROOFS.sponsors.flapDirectLaunchPortal}`}
                target="_blank"
                rel="noreferrer"
              >
                Flap Portal &#8599;
              </a>
              <a
                href="https://docs.zama.org/protocol"
                target="_blank"
                rel="noreferrer"
              >
                Zama FHEVM &#8599;
              </a>
            </div>
          </div>
        </div>
      </footer>
    </>
  );
}
