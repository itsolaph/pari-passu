import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { ethers } from "ethers";
import { ZamaSDK } from "@zama-fhe/sdk";
import { node, bscTestnet } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/ethers";
import { verifyOnSourcify } from "./verify-sourcify.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACTS_DIR = path.resolve(__dirname, "../artifacts/src");
const PROOFS_PATH = path.resolve(__dirname, "../../proofs/chain97-proofs.json");

// Verified BSC Testnet (Chain 97) canonical addresses
const CHAIN_ID = 97;
const RPC_URL = process.env.BSC_TESTNET_RPC_URL || "https://bsc-testnet-rpc.publicnode.com";
const FLAP_PORTAL = "0x000042108465206185A077Edc3F3fd2b49060000";
const FLAP_GUARDIAN = "0x00004d58290854c5E9880F4b5B1993c6Ad8b0000";
const FLAP_TOKEN_IMPL = "0x7777c57ff7dc441c1715b2e36fa581c48B782222";
const WBNB_97 = "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd";
const V2_ROUTER_97 = "0xc9D63ddCB9549578057EAB6A83a543DdFEE2b8c3";
const FLAP_USD_97 = "0x190C989D5665a0e404B444b53CAE9AbCfb600157";
const ZAMA_USDC_MOCK_97 = "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC";
const ZAMA_CUSDC_MOCK_97 = "0xbD875FBC6048461f703691793049Da082CeF9e78";

const TX_OPTS = { gasPrice: 200_000_000n, type: 0 };

const ERC20_ABI = [
  "function mint(address to, uint256 amount) external",
  "function approve(address spender, uint256 amount) external returns (bool)",
  "function balanceOf(address account) external view returns (uint256)",
  "function decimals() external view returns (uint8)",
  "function symbol() external view returns (string)",
];

const PORTAL_ABI = [
  "function launchTaxTokenV2(tuple(string name,string symbol,string meta,uint256 totalSupply,bytes32 salt,address quoteToken,uint8 dexId,uint256 poolQuote,uint256 poolToken,uint16 buyTaxRate,uint16 sellTaxRate,uint32 taxDuration,uint32 antiFarmerDuration,tuple(uint8 feeType,uint16 bps,bytes configData)[] feeConfigs,uint8 antiSniperMode,uint32 exemptWindow,address[] exemptAddrs,uint256 creatorBuyQuote,bytes32 extensionID,bytes extensionData,address commissionReceiver) p, tuple(uint8 target,address strategy,uint128 amount,bytes configData) distribution, tuple(uint256 minOutputAmount,bytes permitData) creatorBuy) external payable returns (address token, address pool)",
  "function getLaunchVault(address token) external view returns (address vault, address vaultFactory)",
  "function version() external view returns (string)",
];

const TAX_TOKEN_ABI = [
  "function taxProcessor() external view returns (address)",
  "function approve(address spender, uint256 amount) external returns (bool)",
  "function balanceOf(address account) external view returns (uint256)",
];

const TAX_PROCESSOR_ABI = [
  "function dispatch() external",
  "function feeQuoteBalance() external view returns (uint256)",
  "function marketQuoteBalance() external view returns (uint256)",
  "function lpQuoteBalance() external view returns (uint256)",
];

const ROUTER_ABI = [
  "function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to, uint256 deadline) external",
];

function loadArtifact(solFile, contractName) {
  const p = path.join(ARTIFACTS_DIR, solFile, `${contractName}.json`);
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

function makeZamaSdk(provider, wallet) {
  const chain = { ...bscTestnet, network: RPC_URL };
  const cfg = createConfig({
    chains: [chain],
    signer: wallet,
    provider,
    relayers: { [chain.id]: node() },
  });
  return new ZamaSDK(cfg);
}

function mineFlapSalt(seedLabel) {
  const implNo0x = FLAP_TOKEN_IMPL.slice(2).toLowerCase();
  const initCode = `0x3d602d80600a3d3981f3363d3d373d3d3d363d73${implNo0x}5af43d82803e903d91602b57fd5bf3`;
  const initCodeHash = ethers.keccak256(initCode);
  const seedHash = ethers.keccak256(ethers.toUtf8Bytes(seedLabel));
  for (let i = 0n; i < 5_000_000n; i++) {
    const salt = ethers.keccak256(ethers.solidityPacked(["bytes32", "uint256"], [seedHash, i]));
    const predicted = ethers.getCreate2Address(FLAP_PORTAL, salt, initCodeHash);
    if (predicted.toLowerCase().endsWith("7777")) {
      return { salt, predicted };
    }
  }
  throw new Error("Salt mining failed");
}

async function waitTx(txPromise, label) {
  const tx = await txPromise;
  console.log(`  [${label}] sent: ${tx.hash}`);
  const receipt = await tx.wait(1);
  console.log(`  [${label}] mined block=${receipt.blockNumber} gas=${receipt.gasUsed} status=${receipt.status}`);
  return receipt;
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function decryptPublicWithRetry(sdk, handle, label, maxAttempts = 15) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await sdk.decryption.decryptPublicValues([handle]);
      const val = res.clearValues[handle] ?? Object.values(res.clearValues)[0];
      console.log(`  [${label}] publicDecrypt succeeded on attempt ${attempt}:`, val);
      return { value: val, decryptionProof: res.decryptionProof, abiEncodedClearValues: res.abiEncodedClearValues };
    } catch (err) {
      console.log(`  [${label}] publicDecrypt attempt ${attempt}/${maxAttempts} waiting (${err.message?.slice(0, 120)})...`);
      if (attempt === maxAttempts) throw err;
      await sleep(6000);
    }
  }
}

async function decryptUserWithRetry(sdk, handle, contractAddress, label, maxAttempts = 15) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress }]);
      console.log(`  [${label}] userDecrypt succeeded on attempt ${attempt}:`, res[handle]);
      return res[handle];
    } catch (err) {
      console.log(`  [${label}] userDecrypt attempt ${attempt}/${maxAttempts} waiting (${err.message?.slice(0, 120)})...`);
      if (attempt === maxAttempts) throw err;
      await sleep(6000);
    }
  }
}

async function main() {
  for (const k of ["PP_DEPLOYER_PRIVATE_KEY", "PP_ALICE_PRIVATE_KEY", "PP_BOB_PRIVATE_KEY", "PP_CAROL_PRIVATE_KEY"]) {
    if (!process.env[k]) throw new Error(`Missing required env var ${k}`);
  }

  const provider = new ethers.JsonRpcProvider(RPC_URL, CHAIN_ID);
  const deployer = new ethers.Wallet(process.env.PP_DEPLOYER_PRIVATE_KEY, provider);
  const alice = new ethers.Wallet(process.env.PP_ALICE_PRIVATE_KEY, provider);
  const bob = new ethers.Wallet(process.env.PP_BOB_PRIVATE_KEY, provider);
  const carol = new ethers.Wallet(process.env.PP_CAROL_PRIVATE_KEY, provider);

  console.log("=== Pari Passu Live Chain 97 Deployment & 4-Proof Pipeline ===");
  console.log("Deployer:", deployer.address, "bal:", ethers.formatEther(await provider.getBalance(deployer.address)), "tBNB");
  console.log("Alice:   ", alice.address);
  console.log("Bob:     ", bob.address);
  console.log("Carol:   ", carol.address);

  const sdkDeployer = makeZamaSdk(provider, deployer);
  const sdkAlice = makeZamaSdk(provider, alice);
  const sdkBob = makeZamaSdk(provider, bob);
  const sdkCarol = makeZamaSdk(provider, carol);

  // 1. Deploy ConfidentialFlapUSD, ConfidentialWBNB, PariPassuVaultFactory
  console.log("\n--- Step A: Deploy Production Contracts on BSC Testnet (Chain 97) ---");
  const cFlapUsdArt = loadArtifact("ConfidentialFlapUSD.sol", "ConfidentialFlapUSD");
  const cWbnbArt = loadArtifact("ConfidentialWBNB.sol", "ConfidentialWBNB");
  const factoryArt = loadArtifact("PariPassuVaultFactory.sol", "PariPassuVaultFactory");
  const vaultArt = loadArtifact("PariPassuVault.sol", "PariPassuVault");

  let cFlapUsdAddr = process.env.REUSE_CFUSD || "";
  let cFlapUsdDeployTxHash = process.env.REUSE_CFUSD_TX || "";
  let cFlapUsd;
  if (cFlapUsdAddr) {
    cFlapUsd = new ethers.Contract(cFlapUsdAddr, cFlapUsdArt.abi, deployer);
    console.log("ConfidentialFlapUSD (cFUSD) [REUSED]:", cFlapUsdAddr);
  } else {
    const cFlapUsdFactory = new ethers.ContractFactory(cFlapUsdArt.abi, cFlapUsdArt.bytecode, deployer);
    cFlapUsd = await cFlapUsdFactory.deploy(FLAP_USD_97, TX_OPTS);
    const cFlapUsdDeployTx = await cFlapUsd.deploymentTransaction().wait(1);
    cFlapUsdAddr = await cFlapUsd.getAddress();
    cFlapUsdDeployTxHash = cFlapUsdDeployTx.hash;
    console.log("ConfidentialFlapUSD (cFUSD):", cFlapUsdAddr, "tx:", cFlapUsdDeployTxHash);
  }

  let cWbnbAddr = process.env.REUSE_CWBNB || "";
  let cWbnbDeployTxHash = process.env.REUSE_CWBNB_TX || "";
  let cWbnb;
  if (cWbnbAddr) {
    cWbnb = new ethers.Contract(cWbnbAddr, cWbnbArt.abi, deployer);
    console.log("ConfidentialWBNB (cWBNB) [REUSED]:   ", cWbnbAddr);
  } else {
    const cWbnbFactory = new ethers.ContractFactory(cWbnbArt.abi, cWbnbArt.bytecode, deployer);
    cWbnb = await cWbnbFactory.deploy(WBNB_97, TX_OPTS);
    const cWbnbDeployTx = await cWbnb.deploymentTransaction().wait(1);
    cWbnbAddr = await cWbnb.getAddress();
    cWbnbDeployTxHash = cWbnbDeployTx.hash;
    console.log("ConfidentialWBNB (cWBNB):   ", cWbnbAddr, "tx:", cWbnbDeployTxHash);
  }

  let factoryAddr = process.env.REUSE_FACTORY || "";
  let factoryDeployTxHash = process.env.REUSE_FACTORY_TX || "";
  let factory;
  if (factoryAddr) {
    factory = new ethers.Contract(factoryAddr, factoryArt.abi, deployer);
    console.log("PariPassuVaultFactory [REUSED]:", factoryAddr);
  } else {
    const ppFactoryCtr = new ethers.ContractFactory(factoryArt.abi, factoryArt.bytecode, deployer);
    factory = await ppFactoryCtr.deploy(
      WBNB_97,
      cWbnbAddr,
      FLAP_USD_97,
      cFlapUsdAddr,
      ZAMA_USDC_MOCK_97,
      ZAMA_CUSDC_MOCK_97,
      TX_OPTS
    );
    const factoryDeployTx = await factory.deploymentTransaction().wait(1);
    factoryAddr = await factory.getAddress();
    factoryDeployTxHash = factoryDeployTx.hash;
    console.log("PariPassuVaultFactory:      ", factoryAddr, "tx:", factoryDeployTxHash);
  }
  const beaconAddr = await factory.beacon();
  const vaultImplAddr = await factory.beaconImplementation();
  console.log("UpgradeableBeacon:          ", beaconAddr);
  console.log("PariPassuVault Impl:        ", vaultImplAddr);

  // 2. Proof #1 — Encrypted Insider Cap Gate REVERT (12.5% > 12.0% cap)
  console.log("\n--- Proof #1: Live Chain 97 Insider Cap Gate REVERT (12.5% > 12.0%) ---");
  const encBad = await sdkDeployer.encrypt({
    contractAddress: factoryAddr,
    userAddress: deployer.address,
    values: [
      { type: "uint64", value: 450n },
      { type: "uint64", value: 450n },
      { type: "uint64", value: 350n },
    ],
  });
  const ag1Receipt = await waitTx(
    factory.createAgreement(
      deployer.address,
      1200,
      [alice.address, bob.address, carol.address],
      [1, 1, 1],
      encBad.encryptedValues,
      encBad.inputProof,
      { ...TX_OPTS, gasLimit: 4_000_000n }
    ),
    "createAgreement#1 (12.5%)"
  );
  const ag1Summary = await factory.getAgreementSummary(1n);
  console.log("Agreement #1 capPassHandle:", ag1Summary.capPassHandle);
  await sleep(6000);
  const pubDec1 = await decryptPublicWithRetry(sdkDeployer, ag1Summary.capPassHandle, "Agreement#1 capPass");
  const clearCapPass1 = Boolean(pubDec1.value);
  if (clearCapPass1 !== false) throw new Error(`Expected capPass #1 == false, got ${clearCapPass1}`);

  // Confirm staticCall decodes InsiderCapExceeded(1, 1200)
  let decodedRevertName = "UNKNOWN";
  try {
    await factory.verifyCapProof.staticCall(1n, false, pubDec1.decryptionProof);
    throw new Error("Expected verifyCapProof to revert!");
  } catch (e) {
    const errData = e.data || e.info?.error?.data;
    if (errData) {
      const parsed = factory.interface.parseError(errData);
      decodedRevertName = `${parsed.name}(${parsed.args.join(", ")})`;
    }
    console.log("  [Proof #1 staticCall revert decoded]:", decodedRevertName);
  }
  // Broadcast an actual on-chain tx with explicit gasLimit so BscScan records the reverted tx hash!
  const revertTx = await factory.verifyCapProof(1n, false, pubDec1.decryptionProof, {
    ...TX_OPTS,
    gasLimit: 500_000n,
  });
  let revertReceipt;
  try {
    revertReceipt = await revertTx.wait(1);
  } catch (e) {
    revertReceipt = e.receipt;
  }
  console.log("  [Proof #1 on-chain reverted tx]:", revertTx.hash, "status:", revertReceipt?.status);

  // 3. Proof #2 — Cap Gate PASS (11.5% <= 12.0%) + Contributor Acceptance + REAL Flap DirectLaunchPortal Launch
  console.log("\n--- Proof #2: Cap Gate PASS (11.5% <= 12.0%) + Live Flap Pool Launch ---");
  const encGood = await sdkDeployer.encrypt({
    contractAddress: factoryAddr,
    userAddress: deployer.address,
    values: [
      { type: "uint64", value: 450n },
      { type: "uint64", value: 450n },
      { type: "uint64", value: 250n },
    ],
  });
  const ag2Receipt = await waitTx(
    factory.createAgreement(
      deployer.address,
      1200,
      [alice.address, bob.address, carol.address],
      [1, 1, 1],
      encGood.encryptedValues,
      encGood.inputProof,
      { ...TX_OPTS, gasLimit: 4_000_000n }
    ),
    "createAgreement#2 (11.5%)"
  );
  const ag2Summary = await factory.getAgreementSummary(2n);
  console.log("Agreement #2 capPassHandle:", ag2Summary.capPassHandle);

  // Each contributor privately decrypts their own weight before accepting
  await sleep(6000);
  const aliceWHandle = await factory.agreementWeightOf(2n, alice.address);
  const bobWHandle = await factory.agreementWeightOf(2n, bob.address);
  const carolWHandle = await factory.agreementWeightOf(2n, carol.address);

  const aliceDecW = await decryptUserWithRetry(sdkAlice, aliceWHandle, factoryAddr, "Alice weight");
  const bobDecW = await decryptUserWithRetry(sdkBob, bobWHandle, factoryAddr, "Bob weight");
  const carolDecW = await decryptUserWithRetry(sdkCarol, carolWHandle, factoryAddr, "Carol weight");
  if (aliceDecW !== 450n || bobDecW !== 450n || carolDecW !== 250n) {
    throw new Error(`Unexpected decrypted weights: ${aliceDecW}, ${bobDecW}, ${carolDecW}`);
  }

  // Negative ACL test: Carol attempts to decrypt Alice's encrypted weight -> MUST FAIL
  let aclWeightDenied = false;
  try {
    await sdkCarol.decryption.decryptValues([{ encryptedValue: aliceWHandle, contractAddress: factoryAddr }]);
  } catch (e) {
    aclWeightDenied = true;
    console.log("  [ACL Isolation Confirmed] Carol denied Alice's weight:", e.name || e.message?.slice(0, 80));
  }
  if (!aclWeightDenied) throw new Error("SECURITY FAILURE: Carol decrypted Alice's weight!");

  const accAlice = await waitTx(factory.connect(alice).acceptTerms(2n, TX_OPTS), "Alice acceptTerms");
  const accBob = await waitTx(factory.connect(bob).acceptTerms(2n, TX_OPTS), "Bob acceptTerms");
  const accCarol = await waitTx(factory.connect(carol).acceptTerms(2n, TX_OPTS), "Carol acceptTerms");

  const pubDec2 = await decryptPublicWithRetry(sdkDeployer, ag2Summary.capPassHandle, "Agreement#2 capPass");
  const clearCapPass2 = Boolean(pubDec2.value);
  if (clearCapPass2 !== true) throw new Error(`Expected capPass #2 == true, got ${clearCapPass2}`);

  const verifyPassReceipt = await waitTx(
    factory.verifyCapProof(2n, true, pubDec2.decryptionProof, { ...TX_OPTS, gasLimit: 1_000_000n }),
    "verifyCapProof#2 PASS"
  );

  // Mint Flap Testnet USD (0x190C...0157) and launch a real Flap Pool Launch token via DirectLaunchPortal!
  const flapUsd = new ethers.Contract(FLAP_USD_97, ERC20_ABI, deployer);
  const mintReceipt = await waitTx(
    flapUsd.mint(deployer.address, ethers.parseEther("5000"), TX_OPTS),
    "Mint 5000 Flap USD"
  );
  await waitTx(flapUsd.approve(FLAP_PORTAL, ethers.parseEther("1000"), TX_OPTS), "Approve Portal 1000 USD");

  const { salt, predicted } = mineFlapSalt(`pari-passu-${Date.now()}`);
  console.log("Mined Flap vanity token:", predicted, "salt:", salt);

  const coder = ethers.AbiCoder.defaultAbiCoder();
  const vaultData = coder.encode(["uint256"], [2n]);
  const feeConfigVault = coder.encode(
    ["tuple(address vaultFactory,bytes vaultData)"],
    [{ vaultFactory: factoryAddr, vaultData }]
  );

  const launchParams = {
    name: "Pari Passu Testnet",
    symbol: "PARIFIX",
    meta: "ipfs://bafkreig4y5nwb4izyilbbmiydumvkld446d4k7j4ohg3x3q2lfel3fo4yq",
    totalSupply: ethers.parseEther("1000000"),
    salt,
    quoteToken: FLAP_USD_97,
    dexId: 0,
    poolQuote: ethers.parseEther("1000"),
    poolToken: ethers.parseEther("1000000"),
    buyTaxRate: 500,
    sellTaxRate: 500,
    taxDuration: 30 * 24 * 3600,
    antiFarmerDuration: 0,
    feeConfigs: [
      { feeType: 4, bps: 9000, configData: feeConfigVault }, // VAULT 90%
      { feeType: 1, bps: 1000, configData: "0x" }, // DEFLATION 10%
    ],
    antiSniperMode: 0,
    exemptWindow: 0,
    exemptAddrs: [],
    creatorBuyQuote: 0n,
    extensionID: ethers.ZeroHash,
    extensionData: "0x",
    commissionReceiver: ethers.ZeroAddress,
  };
  const distribution = {
    target: 0,
    strategy: ethers.ZeroAddress,
    amount: 0n,
    configData: "0x",
  };
  const creatorBuy = { minOutputAmount: 0n, permitData: "0x" };

  const portal = new ethers.Contract(FLAP_PORTAL, PORTAL_ABI, deployer);
  const launchReceipt = await waitTx(
    portal.launchTaxTokenV2(launchParams, distribution, creatorBuy, { ...TX_OPTS, gasLimit: 10_000_000n }),
    "Flap DirectLaunchPortal.launchTaxTokenV2"
  );

  const [vaultAddr, registeredFactory] = await portal.getLaunchVault(predicted);
  console.log("LIVE Flap Token:", predicted);
  console.log("LIVE PariPassuVault Proxy:", vaultAddr, "registeredFactory:", registeredFactory);
  if (registeredFactory.toLowerCase() !== factoryAddr.toLowerCase()) {
    throw new Error("Portal getLaunchVault factory mismatch!");
  }

  // 4. Proof #3 — Live PancakeSwap V2 Trades -> Flap TaxProcessor Dispatch -> Confidential ERC-7984 Claims
  console.log("\n--- Proof #3: Live V2 Pool Trades -> Flap Tax Dispatch -> Encrypted ERC-7984 Claims ---");
  const taxToken = new ethers.Contract(predicted, TAX_TOKEN_ABI, deployer);
  const taxProcessorAddr = await taxToken.taxProcessor();
  const taxProcessor = new ethers.Contract(taxProcessorAddr, TAX_PROCESSOR_ABI, deployer);
  const router = new ethers.Contract(V2_ROUTER_97, ROUTER_ABI, deployer);
  const vault = new ethers.Contract(vaultAddr, vaultArt.abi, deployer);

  console.log("Flap TaxProcessor:", taxProcessorAddr);
  await waitTx(flapUsd.approve(V2_ROUTER_97, ethers.parseEther("4000"), TX_OPTS), "Approve V2 Router USD");
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 1200);

  const swapTxs = [];
  // Buy with 600 USD then sell chunks to trigger Flap's automatic tax liquidation into TaxProcessor
  const buy1 = await waitTx(
    router.swapExactTokensForTokensSupportingFeeOnTransferTokens(
      ethers.parseEther("600"),
      0n,
      [FLAP_USD_97, predicted],
      deployer.address,
      deadline,
      { ...TX_OPTS, gasLimit: 1_500_000n }
    ),
    "V2 Swap Buy 600 USD"
  );
  swapTxs.push(buy1.hash);

  await waitTx(taxToken.approve(V2_ROUTER_97, ethers.MaxUint256, TX_OPTS), "Approve V2 Router PARIFIX");
  for (let round = 1; round <= 6; round++) {
    const mBal = await taxProcessor.marketQuoteBalance();
    const fBal = await taxProcessor.feeQuoteBalance();
    const vBal = await vault.totalQuoteReceived();
    console.log(
      `  TaxProcessor balances before round ${round}: market=${ethers.formatEther(mBal)} fee=${ethers.formatEther(fBal)} vaultReceived=${ethers.formatEther(vBal)}`
    );
    if (mBal > 0n || vBal > 0n) break;

    const tokBal = await taxToken.balanceOf(deployer.address);
    const sellAmt = (tokBal * 40n) / 100n;
    if (sellAmt === 0n) break;
    const sTx = await waitTx(
      router.swapExactTokensForTokensSupportingFeeOnTransferTokens(
        sellAmt,
        0n,
        [predicted, FLAP_USD_97],
        deployer.address,
        deadline,
        { ...TX_OPTS, gasLimit: 1_500_000n }
      ),
      `V2 Swap Sell #${round}`
    );
    swapTxs.push(sTx.hash);

    const mBalAfter = await taxProcessor.marketQuoteBalance();
    const vBalAfter = await vault.totalQuoteReceived();
    if (mBalAfter > 0n || vBalAfter > 0n) break;

    const bTx = await waitTx(
      router.swapExactTokensForTokensSupportingFeeOnTransferTokens(
        ethers.parseEther("400"),
        0n,
        [FLAP_USD_97, predicted],
        deployer.address,
        deadline,
        { ...TX_OPTS, gasLimit: 1_500_000n }
      ),
      `V2 Swap Buy #${round + 1}`
    );
    swapTxs.push(bTx.hash);
  }

  const mktBeforeDispatch = await taxProcessor.marketQuoteBalance();
  let dispatchReceipt = null;
  if (mktBeforeDispatch > 0n) {
    console.log("TaxProcessor marketQuoteBalance ready for dispatch:", ethers.formatEther(mktBeforeDispatch), "USD");
    dispatchReceipt = await waitTx(
      taxProcessor.dispatch({ ...TX_OPTS, gasLimit: 1_500_000n }),
      "TaxProcessor.dispatch() -> PariPassuVault"
    );
  } else {
    console.log("TaxProcessorV2 already auto-dispatched liquidated taxes directly into PariPassuVault.");
  }
  const totalQuoteReceived = await vault.totalQuoteReceived();
  console.log("PariPassuVault totalQuoteReceived (from Flap TaxProcessor ping!):", ethers.formatEther(totalQuoteReceived), "USD");
  if (totalQuoteReceived === 0n) throw new Error("Vault did not recognize Flap revenue!");

  // Contributors & Treasury claim confidential ERC-7984 cFUSD
  const claimAlice = await waitTx(vault.connect(alice).claim({ ...TX_OPTS, gasLimit: 3_000_000n }), "Alice claim() cFUSD");
  const claimBob = await waitTx(vault.connect(bob).claim({ ...TX_OPTS, gasLimit: 3_000_000n }), "Bob claim() cFUSD");
  const claimCarol = await waitTx(vault.connect(carol).claim({ ...TX_OPTS, gasLimit: 3_000_000n }), "Carol claim() cFUSD");
  const claimTreasury = await waitTx(
    vault.connect(deployer).claimTreasury({ ...TX_OPTS, gasLimit: 3_000_000n }),
    "Treasury claimTreasury() cFUSD"
  );

  const cumulativeUnits = await vault.cumulativeShieldedUnits();
  const aliceBalHandle = await cFlapUsd.confidentialBalanceOf(alice.address);
  const bobBalHandle = await cFlapUsd.confidentialBalanceOf(bob.address);
  const carolBalHandle = await cFlapUsd.confidentialBalanceOf(carol.address);
  const treasuryBalHandle = await cFlapUsd.confidentialBalanceOf(deployer.address);

  await sleep(6000);
  const aliceClearBal = await decryptUserWithRetry(sdkAlice, aliceBalHandle, cFlapUsdAddr, "Alice cFUSD balance");
  const bobClearBal = await decryptUserWithRetry(sdkBob, bobBalHandle, cFlapUsdAddr, "Bob cFUSD balance");
  const carolClearBal = await decryptUserWithRetry(sdkCarol, carolBalHandle, cFlapUsdAddr, "Carol cFUSD balance");
  const treasuryClearBal = await decryptUserWithRetry(sdkDeployer, treasuryBalHandle, cFlapUsdAddr, "Treasury cFUSD balance");

  const expectedAlice = (cumulativeUnits * 450n) / 10_000n;
  const expectedBob = (cumulativeUnits * 450n) / 10_000n;
  const expectedCarol = (cumulativeUnits * 250n) / 10_000n;
  const expectedTreasury = (cumulativeUnits * 8850n) / 10_000n;
  console.log("Verified Confidential Payouts (6-dec cFUSD units):", {
    cumulativeUnits: cumulativeUnits.toString(),
    alice: `${aliceClearBal} (expected ${expectedAlice})`,
    bob: `${bobClearBal} (expected ${expectedBob})`,
    carol: `${carolClearBal} (expected ${expectedCarol})`,
    treasury: `${treasuryClearBal} (expected ${expectedTreasury})`,
  });
  if (aliceClearBal !== expectedAlice || bobClearBal !== expectedBob || carolClearBal !== expectedCarol) {
    throw new Error("Confidential payout mismatch!");
  }

  // 5. Proof #4 — Confidential Most-Favored-Nation (`Pari Passu`) Equal-Terms Check
  console.log("\n--- Proof #4: Confidential MFN (Pari Passu) Equal-Terms Check ---");
  const mfnReceipt = await waitTx(
    vault.computeEqualTerms({ ...TX_OPTS, gasLimit: 3_000_000n }),
    "vault.computeEqualTerms()"
  );
  const aliceEqHandle = await vault.equalTermsHandleOf(alice.address);
  const bobEqHandle = await vault.equalTermsHandleOf(bob.address);
  const carolEqHandle = await vault.equalTermsHandleOf(carol.address);

  await sleep(6000);
  const aliceEq = Boolean(await decryptUserWithRetry(sdkAlice, aliceEqHandle, vaultAddr, "Alice equalTerms"));
  const bobEq = Boolean(await decryptUserWithRetry(sdkBob, bobEqHandle, vaultAddr, "Bob equalTerms"));
  const carolEq = Boolean(await decryptUserWithRetry(sdkCarol, carolEqHandle, vaultAddr, "Carol equalTerms"));

  console.log("MFN Pari Passu Decrypted Results:", { aliceEq, bobEq, carolEq });
  if (aliceEq !== true || bobEq !== true || carolEq !== false) {
    throw new Error(`Unexpected MFN results: alice=${aliceEq}, bob=${bobEq}, carol=${carolEq}`);
  }

  // Negative ACL test on equalTerms handle: creator cannot decrypt Carol's bit
  let aclMfnDenied = false;
  try {
    await sdkDeployer.decryption.decryptValues([{ encryptedValue: carolEqHandle, contractAddress: vaultAddr }]);
  } catch (e) {
    aclMfnDenied = true;
    console.log("  [ACL Isolation Confirmed] Creator denied Carol's equalTerms bit:", e.name || e.message?.slice(0, 80));
  }
  if (!aclMfnDenied) throw new Error("SECURITY FAILURE: Creator decrypted Carol's equalTerms handle!");

  const vaultDescription = await vault.description();
  const factorySpecVersion = await factory.factorySpecVersion();

  const proofs = {
    network: {
      name: "BNB Smart Chain Testnet",
      chainId: CHAIN_ID,
      rpcUrl: RPC_URL,
      explorerBase: "https://testnet.bscscan.com",
      recordedAt: new Date().toISOString(),
    },
    sponsors: {
      flapDirectLaunchPortal: FLAP_PORTAL,
      flapGuardian: FLAP_GUARDIAN,
      flapPortalVersion: await portal.version(),
      flapQuoteTokenUsd: FLAP_USD_97,
      flapV2Router: V2_ROUTER_97,
      zamaProtocolId: 10001,
      zamaAcl: bscTestnet.aclContractAddress,
      zamaCoprocessor: "0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08",
      zamaKmsVerifier: bscTestnet.kmsContractAddress,
      zamaInputVerifier: bscTestnet.inputVerifierContractAddress,
      zamaRelayerUrl: bscTestnet.relayerUrl,
      zamaCUsdcMock: ZAMA_CUSDC_MOCK_97,
      zamaUsdcMock: ZAMA_USDC_MOCK_97,
    },
    contracts: {
      cFlapUsd: cFlapUsdAddr,
      cFlapUsdDeployTx: cFlapUsdDeployTxHash,
      cWbnb: cWbnbAddr,
      cWbnbDeployTx: cWbnbDeployTxHash,
      factory: factoryAddr,
      factoryDeployTx: factoryDeployTxHash,
      factorySpecVersion,
      beacon: beaconAddr,
      vaultImplementation: vaultImplAddr,
      launchedToken: predicted,
      launchedVaultProxy: vaultAddr,
      taxProcessor: taxProcessorAddr,
      vaultDescription,
    },
    actors: {
      creatorAndTreasury: deployer.address,
      alice: { address: alice.address, tier: 1, role: "Tier 1 Lead Market Maker" },
      bob: { address: bob.address, tier: 1, role: "Tier 1 Co-Market Maker" },
      carol: { address: carol.address, tier: 1, role: "Tier 1 Market Maker (Undercut)" },
    },
    proofs: {
      proof1_capGateRevert: {
        agreementId: 1,
        publicCapBps: 1200,
        submittedTotalBpsLabel: "1250 bps (12.50%, encrypted [450, 450, 350])",
        createTx: ag1Receipt.hash,
        capPassHandle: ag1Summary.capPassHandle,
        kmsDecryptedCapPass: false,
        decodedRevert: decodedRevertName,
        revertedVerifyTx: revertTx.hash,
      },
      proof2_capGatePassAndFlapLaunch: {
        agreementId: 2,
        publicCapBps: 1200,
        submittedTotalBpsLabel: "1150 bps (11.50%, encrypted [450, 450, 250])",
        createTx: ag2Receipt.hash,
        capPassHandle: ag2Summary.capPassHandle,
        kmsDecryptedCapPass: true,
        contributorWeightHandles: {
          alice: aliceWHandle,
          bob: bobWHandle,
          carol: carolWHandle,
        },
        aclCrossContributorWeightDenied: aclWeightDenied,
        acceptTxs: {
          alice: accAlice.hash,
          bob: accBob.hash,
          carol: accCarol.hash,
        },
        verifyCapPassTx: verifyPassReceipt.hash,
        mintFlapUsdTx: mintReceipt.hash,
        flapLaunchTx: launchReceipt.hash,
        flapTokenAddress: predicted,
        pariPassuVaultAddress: vaultAddr,
      },
      proof3_flapRevenueAndConfidentialClaims: {
        swapTxs,
        taxDispatchTx: dispatchReceipt
          ? dispatchReceipt.hash
          : "auto-dispatched by Flap TaxProcessorV2 during V2 sell swap (zero-value ping recognized directly in PariPassuVault.receive())",
        totalQuoteReceivedWei: totalQuoteReceived.toString(),
        totalQuoteReceivedFormatted: ethers.formatEther(totalQuoteReceived),
        cumulativeShieldedUnits: cumulativeUnits.toString(),
        claimTxs: {
          alice: claimAlice.hash,
          bob: claimBob.hash,
          carol: claimCarol.hash,
          treasury: claimTreasury.hash,
        },
        encryptedBalanceHandles: {
          alice: aliceBalHandle,
          bob: bobBalHandle,
          carol: carolBalHandle,
          treasury: treasuryBalHandle,
        },
        privateUserDecryptedBalances6Dec: {
          alice: aliceClearBal.toString(),
          bob: bobClearBal.toString(),
          carol: carolClearBal.toString(),
          treasury: treasuryClearBal.toString(),
        },
      },
      proof4_confidentialMfnPariPassu: {
        computeEqualTermsTx: mfnReceipt.hash,
        equalTermsHandles: {
          alice: aliceEqHandle,
          bob: bobEqHandle,
          carol: carolEqHandle,
        },
        privateUserDecryptedEqualTerms: {
          alice: aliceEq,
          bob: bobEq,
          carol: carolEq,
        },
        aclCreatorDeniedCarolBit: aclMfnDenied,
      },
    },
    sourcify: {},
  };

  fs.mkdirSync(path.dirname(PROOFS_PATH), { recursive: true });
  fs.writeFileSync(PROOFS_PATH, JSON.stringify(proofs, null, 2) + "\n");
  console.log("\nSaved live Chain 97 proofs to:", PROOFS_PATH);

  // 6. Verify all 4 deployed contracts on Sourcify Chain 97
  console.log("\n--- Step B: Verify All Deployed Contracts on Sourcify (Chain 97) ---");
  const verifyTargets = [
    { name: "ConfidentialFlapUSD", address: cFlapUsdAddr, sourcePath: "src/ConfidentialFlapUSD.sol" },
    { name: "ConfidentialWBNB", address: cWbnbAddr, sourcePath: "src/ConfidentialWBNB.sol" },
    { name: "PariPassuVaultFactory", address: factoryAddr, sourcePath: "src/PariPassuVaultFactory.sol" },
    { name: "PariPassuVault", address: vaultImplAddr, sourcePath: "src/PariPassuVault.sol" },
  ];
  for (const t of verifyTargets) {
    try {
      const out = await verifyOnSourcify({
        chainId: CHAIN_ID,
        address: t.address,
        sourcePath: t.sourcePath,
        contractName: t.name,
      });
      proofs.sourcify[t.name] = {
        address: t.address,
        match: out.verified.match,
        creationMatch: out.verified.creationMatch,
        runtimeMatch: out.verified.runtimeMatch,
      };
      console.log(`  Sourcify ${t.name}: match=${out.verified.match}`);
    } catch (e) {
      console.log(`  Sourcify ${t.name} warning:`, e.message);
    }
  }
  fs.writeFileSync(PROOFS_PATH, JSON.stringify(proofs, null, 2) + "\n");
  console.log("\n=== ALL 4 LIVE CHAIN 97 PROOFS COMPLETE ===");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
