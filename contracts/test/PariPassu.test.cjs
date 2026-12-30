const { expect } = require("chai");
const hre = require("hardhat");
const { ethers, fhevm } = hre;
const { FhevmType } = require("@fhevm/hardhat-plugin");

describe("Pari Passu — Confidential Flap Pool Launch Vault & Zama FHEVM", function () {
  let deployer, hub, guardian, creator, treasury, alice, bob, carol, dave, outsider;
  let wbnb, flapUsd, usdcMock;
  let cWbnb, cFlapUsd, cUsdcMock;
  let factory;

  const abiCoder = ethers.AbiCoder.defaultAbiCoder();

  function buildLaunchParams({
    factoryAddr,
    quoteToken,
    agreementId,
    vaultBps = 8000,
    reserveTarget = 0,
    reserveAmount = 0n,
    rawVaultData = null,
  }) {
    const vaultData = rawVaultData ?? abiCoder.encode(["uint256"], [agreementId]);
    const feeConfigVault = abiCoder.encode(
      ["tuple(address vaultFactory,bytes vaultData)"],
      [{ vaultFactory: factoryAddr, vaultData }]
    );

    const feeConfigs = [
      { feeType: 4, bps: vaultBps, configData: feeConfigVault }, // VAULT
      { feeType: 1, bps: 10000 - vaultBps, configData: "0x" }, // DEFLATION
    ];

    const createParams = {
      name: "Pari Passu Fixture",
      symbol: "PARI",
      meta: "ipfs://pari-passu-fixture",
      totalSupply: ethers.parseEther("1000000"),
      salt: ethers.zeroPadValue("0x7777", 32),
      quoteToken,
      dexId: 0,
      poolQuote: ethers.parseEther("800"),
      poolToken: ethers.parseEther("1000000"),
      buyTaxRate: 300,
      sellTaxRate: 500,
      taxDuration: 30 * 24 * 3600,
      antiFarmerDuration: 24 * 3600,
      feeConfigs,
      antiSniperMode: 0,
      exemptWindow: 0,
      exemptAddrs: [],
      creatorBuyQuote: 0n,
      extensionID: ethers.ZeroHash,
      extensionData: "0x",
      commissionReceiver: ethers.ZeroAddress,
    };

    const distribution = {
      target: reserveTarget,
      strategy: ethers.ZeroAddress,
      amount: reserveAmount,
      configData: "0x",
    };

    return abiCoder.encode(
      [
        "tuple(string name,string symbol,string meta,uint256 totalSupply,bytes32 salt,address quoteToken,uint8 dexId,uint256 poolQuote,uint256 poolToken,uint16 buyTaxRate,uint16 sellTaxRate,uint32 taxDuration,uint32 antiFarmerDuration,tuple(uint8 feeType,uint16 bps,bytes configData)[] feeConfigs,uint8 antiSniperMode,uint32 exemptWindow,address[] exemptAddrs,uint256 creatorBuyQuote,bytes32 extensionID,bytes extensionData,address commissionReceiver)",
        "tuple(uint8 target,address strategy,uint128 amount,bytes configData)",
      ],
      [createParams, distribution]
    );
  }

  async function createEncryptedAgreement({
    signer = creator,
    treasuryAddr = treasury.address,
    publicCapBps = 1200,
    contributors = [alice.address, bob.address, carol.address],
    tiers = [1, 1, 1],
    weights = [450n, 450n, 250n],
  }) {
    const factoryAddr = await factory.getAddress();
    const input = fhevm.createEncryptedInput(factoryAddr, signer.address);
    for (const w of weights) {
      input.add64(w);
    }
    const enc = await input.encrypt();

    const tx = await factory
      .connect(signer)
      .createAgreement(treasuryAddr, publicCapBps, contributors, tiers, enc.handles, enc.inputProof);
    const receipt = await tx.wait();
    const agreementId = await factory.nextAgreementId();
    const summary = await factory.getAgreementSummary(agreementId);
    return { agreementId, summary, receipt };
  }

  beforeEach(async function () {
    [deployer, hub, guardian, creator, treasury, alice, bob, carol, dave, outsider] =
      await ethers.getSigners();

    const MockWBNB = await ethers.getContractFactory("MockWBNB");
    wbnb = await MockWBNB.deploy();

    const MockQuoteToken = await ethers.getContractFactory("MockQuoteToken");
    flapUsd = await MockQuoteToken.deploy("Flap USD", "USD", 18);
    usdcMock = await MockQuoteToken.deploy("USD Coin (Mock)", "USDCMock", 6);

    const ConfidentialWBNB = await ethers.getContractFactory("ConfidentialWBNB");
    cWbnb = await ConfidentialWBNB.deploy(await wbnb.getAddress());

    const ConfidentialFlapUSD = await ethers.getContractFactory("ConfidentialFlapUSD");
    cFlapUsd = await ConfidentialFlapUSD.deploy(await flapUsd.getAddress());

    const ConfidentialUSDC = await ethers.getContractFactory("ConfidentialFlapUSD");
    cUsdcMock = await ConfidentialUSDC.deploy(await usdcMock.getAddress());

    const Factory = await ethers.getContractFactory("TestablePariPassuVaultFactory");
    factory = await Factory.deploy(
      hub.address,
      guardian.address,
      await wbnb.getAddress(),
      await cWbnb.getAddress(),
      await flapUsd.getAddress(),
      await cFlapUsd.getAddress(),
      await usdcMock.getAddress(),
      await cUsdcMock.getAddress()
    );
  });

  describe("1. Flap pl-v1 Interface & Spec Compliance", function () {
    it("exposes factorySpecVersion() == pl-v1, truthful quote support, and valid UI schemas", async function () {
      expect(await factory.factorySpecVersion()).to.equal("pl-v1");
      expect(await factory.isQuoteTokenSupported(ethers.ZeroAddress)).to.equal(true);
      expect(await factory.isQuoteTokenSupported(await flapUsd.getAddress())).to.equal(true);
      expect(await factory.isQuoteTokenSupported(await usdcMock.getAddress())).to.equal(true);
      expect(await factory.isQuoteTokenSupported(outsider.address)).to.equal(false);

      const schema = await factory.vaultDataSchema();
      expect(schema.fields.length).to.equal(1);
      expect(schema.fields[0].name).to.equal("agreementId");
      expect(schema.fields[0].fieldType).to.equal("uint256");
      expect(schema.isArray).to.equal(false);

      const policies = await factory.tokenCreationPolicies();
      expect(policies.length).to.equal(1);
    });

    it("enforces minTierSize >= 3 to prevent 2-party exact deduction", async function () {
      const factoryAddr = await factory.getAddress();
      const input = fhevm.createEncryptedInput(factoryAddr, creator.address);
      input.add64(400n).add64(400n);
      const enc = await input.encrypt();

      await expect(
        factory
          .connect(creator)
          .createAgreement(treasury.address, 1200, [alice.address, bob.address], [1, 1], enc.handles, enc.inputProof)
      ).to.be.revertedWithCustomError(factory, "InvalidContributorCount");

      // 4 contributors split 3 + 1 across tiers -> tier 2 has size 1 < 3
      const input2 = fhevm.createEncryptedInput(factoryAddr, creator.address);
      input2.add64(300n).add64(300n).add64(300n).add64(200n);
      const enc2 = await input2.encrypt();
      await expect(
        factory
          .connect(creator)
          .createAgreement(
            treasury.address,
            1200,
            [alice.address, bob.address, carol.address, dave.address],
            [1, 1, 1, 2],
            enc2.handles,
            enc2.inputProof
          )
      ).to.be.revertedWithCustomError(factory, "TierTooSmall");
    });
  });

  describe("2. Proof #1 — Encrypted Insider Cap Gate REVERT (12.5% > 12.0% cap & 0-weight padding)", function () {
    it("reverts InsiderCapExceeded when KMS proves sum(encryptedWeights) = 1250 bps > 1200 bps cap", async function () {
      const { agreementId, summary } = await createEncryptedAgreement({
        publicCapBps: 1200,
        weights: [450n, 450n, 350n], // 12.5% > 12.0% cap
      });

      const pubDec = await fhevm.publicDecrypt([summary.capPassHandle]);
      const clearPass = pubDec.clearValues[summary.capPassHandle];
      expect(clearPass).to.equal(false);

      await expect(
        factory.verifyCapProof(agreementId, clearPass, pubDec.decryptionProof)
      ).to.be.revertedWithCustomError(factory, "InsiderCapExceeded");

      // Attempting to launch with this unverified agreement REVERTS before deploying vault
      await factory.connect(alice).acceptTerms(agreementId);
      await factory.connect(bob).acceptTerms(agreementId);
      await factory.connect(carol).acceptTerms(agreementId);

      const launchParams = buildLaunchParams({
        factoryAddr: await factory.getAddress(),
        quoteToken: await flapUsd.getAddress(),
        agreementId,
      });

      await expect(
        factory.connect(hub).newVault(dave.address, creator.address, 0, launchParams)
      ).to.be.revertedWithCustomError(factory, "AgreementCapNotVerified");
    });

    it("rejects dummy 0-weight tier padding under FHE (prevents bypassing minTierSize >= 3)", async function () {
      const { agreementId, summary } = await createEncryptedAgreement({
        publicCapBps: 1200,
        weights: [500n, 500n, 0n], // Carol padded with 0 bps!
      });

      const pubDec = await fhevm.publicDecrypt([summary.capPassHandle]);
      expect(pubDec.clearValues[summary.capPassHandle]).to.equal(false);

      await expect(
        factory.verifyCapProof(agreementId, false, pubDec.decryptionProof)
      ).to.be.revertedWithCustomError(factory, "InsiderCapExceeded");
    });

    it("rejects forged cap proof claiming true when KMS signed false", async function () {
      const { agreementId, summary } = await createEncryptedAgreement({
        publicCapBps: 1200,
        weights: [450n, 450n, 350n],
      });
      const pubDec = await fhevm.publicDecrypt([summary.capPassHandle]);
      await expect(factory.verifyCapProof(agreementId, true, pubDec.decryptionProof)).to.be.reverted;
    });
  });

  describe("3. Proof #2, #3, #4 — Full End-to-End Lifecycle (Cap Pass -> Flap Launch -> ERC-7984 Claims -> MFN)", function () {
    async function deployVerifiedVault({ quoteToken }) {
      // Alice 450 bps (4.5%), Bob 450 bps (4.5%), Carol 250 bps (2.5%) => sum 1150 bps <= 1200 bps cap
      const { agreementId, summary } = await createEncryptedAgreement({
        publicCapBps: 1200,
        weights: [450n, 450n, 250n],
      });

      // Each contributor privately decrypts their own weight before accepting
      const factoryAddr = await factory.getAddress();
      const aliceW = await fhevm.userDecryptEuint(
        FhevmType.euint64,
        await factory.agreementWeightOf(agreementId, alice.address),
        factoryAddr,
        alice
      );
      const bobW = await fhevm.userDecryptEuint(
        FhevmType.euint64,
        await factory.agreementWeightOf(agreementId, bob.address),
        factoryAddr,
        bob
      );
      const carolW = await fhevm.userDecryptEuint(
        FhevmType.euint64,
        await factory.agreementWeightOf(agreementId, carol.address),
        factoryAddr,
        carol
      );
      expect(aliceW).to.equal(450n);
      expect(bobW).to.equal(450n);
      expect(carolW).to.equal(250n);

      // ACL isolation: Carol cannot decrypt Alice's weight
      await expect(
        fhevm.userDecryptEuint(
          FhevmType.euint64,
          await factory.agreementWeightOf(agreementId, alice.address),
          factoryAddr,
          carol
        )
      ).to.be.rejected;

      // All contributors accept
      await factory.connect(alice).acceptTerms(agreementId);
      await factory.connect(bob).acceptTerms(agreementId);
      await factory.connect(carol).acceptTerms(agreementId);

      // KMS verifies capPass == true
      const pubDec = await fhevm.publicDecrypt([summary.capPassHandle]);
      expect(pubDec.clearValues[summary.capPassHandle]).to.equal(true);
      await factory.verifyCapProof(agreementId, true, pubDec.decryptionProof);

      // Hub calls newVault
      const predictedToken = ethers.Wallet.createRandom().address;
      const launchParams = buildLaunchParams({
        factoryAddr,
        quoteToken,
        agreementId,
      });

      // Non-Hub reverts NotHub
      await expect(
        factory.connect(outsider).newVault.staticCall(predictedToken, creator.address, 0, launchParams)
      ).to.be.revertedWithCustomError(factory, "NotHub");

      const tx = await factory.connect(hub).newVault(predictedToken, creator.address, 0, launchParams);
      await tx.wait();

      const updated = await factory.getAgreementSummary(agreementId);
      expect(updated.boundToToken).to.equal(true);
      expect(updated.vault).to.not.equal(ethers.ZeroAddress);

      // Agreement cannot be reused for a second launch
      await expect(
        factory.connect(hub).newVault(ethers.Wallet.createRandom().address, creator.address, 0, launchParams)
      ).to.be.revertedWithCustomError(factory, "AgreementAlreadyBound");

      const vault = await ethers.getContractAt("PariPassuVault", updated.vault);
      return { agreementId, vault, predictedToken };
    }

    it("handles Flap ERC-20 USD revenue + zero-value ping idempotency + confidential ERC-7984 claims + MFN true/false", async function () {
      const { vault } = await deployVerifiedVault({ quoteToken: await flapUsd.getAddress() });
      const vaultAddr = await vault.getAddress();
      const cUsdAddr = await cFlapUsd.getAddress();

      expect(await vault.termsFrozen()).to.equal(true);
      expect(await vault.version()).to.equal("v1.0.0");

      // Mandatory Flap disclosure check
      const desc = await vault.description();
      expect(desc).to.include("<= 1200bps");
      expect(desc).to.include(">= 8800bps");
      expect(desc).to.include(treasury.address.toLowerCase());

      // Simulate Flap TaxProcessorV2 ERC-20 transfer + zero-value ping (and spurious second ping)
      const rev1 = ethers.parseEther("100"); // 100.000000 USD -> 100_000_000 cFUSD units
      await flapUsd.mint(vaultAddr, rev1);
      await outsider.sendTransaction({ to: vaultAddr, value: 0 }); // zero-value ping #1
      await outsider.sendTransaction({ to: vaultAddr, value: 0 }); // spurious ping #2 (must be idempotent!)

      expect(await vault.totalQuoteReceived()).to.equal(rev1);
      expect(await vault.accountedQuote()).to.equal(rev1);

      // Alice, Bob, Carol, Treasury claim confidential ERC-7984 shares
      await vault.connect(alice).claim();
      await vault.connect(bob).claim();
      await vault.connect(carol).claim();
      await vault.connect(treasury).claimTreasury();

      // Baseline decremented cleanly to 0 after shielding
      expect(await vault.accountedQuote()).to.equal(0n);
      expect(await vault.cumulativeShieldedUnits()).to.equal(100_000_000n);

      // Decrypt ERC-7984 balances privately per holder
      const aliceBal = await fhevm.userDecryptEuint(
        FhevmType.euint64,
        await cFlapUsd.confidentialBalanceOf(alice.address),
        cUsdAddr,
        alice
      );
      const bobBal = await fhevm.userDecryptEuint(
        FhevmType.euint64,
        await cFlapUsd.confidentialBalanceOf(bob.address),
        cUsdAddr,
        bob
      );
      const carolBal = await fhevm.userDecryptEuint(
        FhevmType.euint64,
        await cFlapUsd.confidentialBalanceOf(carol.address),
        cUsdAddr,
        carol
      );
      const treasuryBal = await fhevm.userDecryptEuint(
        FhevmType.euint64,
        await cFlapUsd.confidentialBalanceOf(treasury.address),
        cUsdAddr,
        treasury
      );

      expect(aliceBal).to.equal(4_500_000n); // 4.50 USD
      expect(bobBal).to.equal(4_500_000n); // 4.50 USD
      expect(carolBal).to.equal(2_500_000n); // 2.50 USD
      expect(treasuryBal).to.equal(88_500_000n); // 88.50 USD

      // ACL isolation: Bob cannot decrypt Alice's ERC-7984 balance
      await expect(
        fhevm.userDecryptEuint(
          FhevmType.euint64,
          await cFlapUsd.confidentialBalanceOf(alice.address),
          cUsdAddr,
          bob
        )
      ).to.be.rejected;

      // Second wave of Flap revenue (+50 USD) -> incremental claims work with zero double-count
      const rev2 = ethers.parseEther("50");
      await flapUsd.mint(vaultAddr, rev2);
      await vault.connect(alice).claim();
      const aliceBalAfter = await fhevm.userDecryptEuint(
        FhevmType.euint64,
        await cFlapUsd.confidentialBalanceOf(alice.address),
        cUsdAddr,
        alice
      );
      expect(aliceBalAfter).to.equal(6_750_000n); // 4.5% of 150 USD = 6.75 USD

      // Repeat claim with no new revenue transfers 0 (no double-claim)
      await vault.connect(alice).claim();
      const aliceBalRepeat = await fhevm.userDecryptEuint(
        FhevmType.euint64,
        await cFlapUsd.confidentialBalanceOf(alice.address),
        cUsdAddr,
        alice
      );
      expect(aliceBalRepeat).to.equal(6_750_000n);

      // Proof #4: Confidential MFN (Pari Passu) Equal-Terms Check
      await vault.computeEqualTerms();
      expect(await vault.equalTermsComputed()).to.equal(true);
      await expect(vault.computeEqualTerms()).to.be.revertedWithCustomError(vault, "EqualTermsAlreadyComputed");

      const aliceEq = await fhevm.userDecryptEbool(await vault.equalTermsHandleOf(alice.address), vaultAddr, alice);
      const bobEq = await fhevm.userDecryptEbool(await vault.equalTermsHandleOf(bob.address), vaultAddr, bob);
      const carolEq = await fhevm.userDecryptEbool(await vault.equalTermsHandleOf(carol.address), vaultAddr, carol);

      expect(aliceEq).to.equal(true); // 450 == max(450, 450, 250)
      expect(bobEq).to.equal(true); // 450 == max(450, 450, 250)
      expect(carolEq).to.equal(false); // 250 < max(450, 450, 250) -> learns unequal terms without learning 450!

      // ACL isolation on equalTerms bit: creator and other contributors CANNOT decrypt Carol's bit
      await expect(
        fhevm.userDecryptEbool(await vault.equalTermsHandleOf(carol.address), vaultAddr, creator)
      ).to.be.rejected;
      await expect(
        fhevm.userDecryptEbool(await vault.equalTermsHandleOf(carol.address), vaultAddr, alice)
      ).to.be.rejected;
    });

    it("handles native BNB revenue -> WBNB -> cWBNB ERC-7984 confidential claims", async function () {
      const { vault } = await deployVerifiedVault({ quoteToken: ethers.ZeroAddress });
      const vaultAddr = await vault.getAddress();
      const cWbnbAddr = await cWbnb.getAddress();

      // Send 2.0 BNB directly to vault (native Flap TaxProcessor path)
      await outsider.sendTransaction({ to: vaultAddr, value: ethers.parseEther("2") });
      expect(await vault.totalQuoteReceived()).to.equal(ethers.parseEther("2"));

      await vault.connect(alice).claim();
      await vault.connect(carol).claim();

      const aliceCwbnb = await fhevm.userDecryptEuint(
        FhevmType.euint64,
        await cWbnb.confidentialBalanceOf(alice.address),
        cWbnbAddr,
        alice
      );
      const carolCwbnb = await fhevm.userDecryptEuint(
        FhevmType.euint64,
        await cWbnb.confidentialBalanceOf(carol.address),
        cWbnbAddr,
        carol
      );

      // 4.5% of 2.0 BNB = 0.09 BNB = 90_000 (6-dec units); 2.5% of 2.0 BNB = 0.05 BNB = 50_000
      expect(aliceCwbnb).to.equal(90_000n);
      expect(carolCwbnb).to.equal(50_000n);
      expect(await vault.accountedQuote()).to.equal(0n);
    });

    it("enforces Guardian-only beacon upgrades and preserves existing vault state", async function () {
      const { vault } = await deployVerifiedVault({ quoteToken: await flapUsd.getAddress() });
      const V2 = await ethers.getContractFactory("PariPassuVaultV2Mock");
      const v2Impl = await V2.deploy();

      // Non-Guardian (even deployer/creator) MUST revert NotGuardian
      await expect(
        factory.connect(deployer).upgradeVaultImplementation.staticCall(await v2Impl.getAddress())
      ).to.be.revertedWithCustomError(factory, "NotGuardian");
      await expect(
        factory.connect(creator).upgradeVaultImplementation.staticCall(await v2Impl.getAddress())
      ).to.be.revertedWithCustomError(factory, "NotGuardian");

      // Guardian succeeds and vault state survives upgrade
      await factory.connect(guardian).upgradeVaultImplementation(await v2Impl.getAddress());
      expect(await vault.version()).to.equal("v2.0.0");
      expect(await vault.publicCapBps()).to.equal(1200n);
      expect(await vault.termsFrozen()).to.equal(true);
    });

    it("isolates multi-tier MFN checks across independent tiers (2 tiers x 3 members = 6 contributors)", async function () {
      const signers = await ethers.getSigners();
      const [m1, m2, m3, a1, a2, a3] = signers.slice(10, 16);
      // Tier 1 (Market Makers): 400, 400, 200 (sum 1000) -> MFN [true, true, false]
      // Tier 2 (Auditors):      50,  50,  50  (sum 150)  -> MFN [true, true, true]
      // Total = 1150 <= 1200 cap
      const { agreementId, summary } = await createEncryptedAgreement({
        publicCapBps: 1200,
        contributors: [m1.address, m2.address, m3.address, a1.address, a2.address, a3.address],
        tiers: [1, 1, 1, 2, 2, 2],
        weights: [400n, 400n, 200n, 50n, 50n, 50n],
      });

      for (const s of [m1, m2, m3, a1, a2, a3]) {
        await factory.connect(s).acceptTerms(agreementId);
      }
      const pubDec = await fhevm.publicDecrypt([summary.capPassHandle]);
      await factory.verifyCapProof(agreementId, true, pubDec.decryptionProof);

      const factoryAddr = await factory.getAddress();
      const launchParams = buildLaunchParams({
        factoryAddr,
        quoteToken: await flapUsd.getAddress(),
        agreementId,
      });
      await factory.connect(hub).newVault(ethers.Wallet.createRandom().address, creator.address, 0, launchParams);
      const updated = await factory.getAgreementSummary(agreementId);
      const vault = await ethers.getContractAt("PariPassuVault", updated.vault);
      const vaultAddr = await vault.getAddress();

      await vault.computeEqualTerms();

      expect(await fhevm.userDecryptEbool(await vault.equalTermsHandleOf(m1.address), vaultAddr, m1)).to.equal(true);
      expect(await fhevm.userDecryptEbool(await vault.equalTermsHandleOf(m2.address), vaultAddr, m2)).to.equal(true);
      expect(await fhevm.userDecryptEbool(await vault.equalTermsHandleOf(m3.address), vaultAddr, m3)).to.equal(false);
      // Tier 2 members have 50 bps (< Tier 1's 400 bps), yet ALL decrypt true within Tier 2!
      expect(await fhevm.userDecryptEbool(await vault.equalTermsHandleOf(a1.address), vaultAddr, a1)).to.equal(true);
      expect(await fhevm.userDecryptEbool(await vault.equalTermsHandleOf(a2.address), vaultAddr, a2)).to.equal(true);
      expect(await fhevm.userDecryptEbool(await vault.equalTermsHandleOf(a3.address), vaultAddr, a3)).to.equal(true);
    });

    it("enforces contributor-only claim, treasury/guardian-only claimTreasury, and full acceptance before launch", async function () {
      const { agreementId, summary } = await createEncryptedAgreement({
        publicCapBps: 1200,
        weights: [450n, 450n, 250n],
      });
      const pubDec = await fhevm.publicDecrypt([summary.capPassHandle]);
      await factory.verifyCapProof(agreementId, true, pubDec.decryptionProof);

      // Only 2 of 3 accepted -> newVault MUST revert AgreementNotFullyAccepted
      await factory.connect(alice).acceptTerms(agreementId);
      await factory.connect(bob).acceptTerms(agreementId);

      const factoryAddr = await factory.getAddress();
      const launchParams = buildLaunchParams({
        factoryAddr,
        quoteToken: await flapUsd.getAddress(),
        agreementId,
      });
      await expect(
        factory.connect(hub).newVault.staticCall(ethers.Wallet.createRandom().address, creator.address, 0, launchParams)
      ).to.be.revertedWithCustomError(factory, "AgreementNotFullyAccepted");

      // Wrong creator -> reverts AgreementCreatorMismatch
      await factory.connect(carol).acceptTerms(agreementId);
      await expect(
        factory.connect(hub).newVault.staticCall(ethers.Wallet.createRandom().address, outsider.address, 0, launchParams)
      ).to.be.revertedWithCustomError(factory, "AgreementCreatorMismatch");

      // Deploy properly and test unauthorized claim / claimTreasury
      await factory.connect(hub).newVault(ethers.Wallet.createRandom().address, creator.address, 0, launchParams);
      const updated = await factory.getAgreementSummary(agreementId);
      const vault = await ethers.getContractAt("PariPassuVault", updated.vault);

      await flapUsd.mint(updated.vault, ethers.parseEther("10"));
      await expect(vault.connect(outsider).claim.staticCall()).to.be.revertedWithCustomError(vault, "NotContributor");
      await expect(vault.connect(outsider).claimTreasury.staticCall()).to.be.revertedWithCustomError(
        vault,
        "NotTreasuryOrGuardian"
      );
      // Duplicate accept after launch reverts AgreementAlreadyBound
      await expect(factory.connect(alice).acceptTerms.staticCall(agreementId)).to.be.revertedWithCustomError(
        factory,
        "AgreementAlreadyBound"
      );
    });

    it("rejects invalid vaultData, unsupported quote token, reserve distribution, and unauthorized claims", async function () {
      const { agreementId, summary } = await createEncryptedAgreement({
        publicCapBps: 1200,
        weights: [450n, 450n, 250n],
      });
      await factory.connect(alice).acceptTerms(agreementId);
      await factory.connect(bob).acceptTerms(agreementId);
      await factory.connect(carol).acceptTerms(agreementId);
      const pubDec = await fhevm.publicDecrypt([summary.capPassHandle]);
      await factory.verifyCapProof(agreementId, true, pubDec.decryptionProof);

      const factoryAddr = await factory.getAddress();
      const tokenAddr = ethers.Wallet.createRandom().address;

      // Trailing bytes in vaultData -> InvalidVaultData
      const badDataParams = buildLaunchParams({
        factoryAddr,
        quoteToken: await flapUsd.getAddress(),
        agreementId,
        rawVaultData: abiCoder.encode(["uint256", "uint256"], [agreementId, 1n]),
      });
      await expect(
        factory.connect(hub).newVault(tokenAddr, creator.address, 0, badDataParams)
      ).to.be.revertedWithCustomError(factory, "InvalidVaultData");

      // Unsupported quote token -> UnsupportedQuoteToken
      const badQuoteParams = buildLaunchParams({
        factoryAddr,
        quoteToken: outsider.address,
        agreementId,
      });
      await expect(
        factory.connect(hub).newVault(tokenAddr, creator.address, 0, badQuoteParams)
      ).to.be.revertedWithCustomError(factory, "UnsupportedQuoteToken");

      // Reserve distribution target == VAULT (2) -> UnexpectedDistributionTarget
      const badDistParams = buildLaunchParams({
        factoryAddr,
        quoteToken: await flapUsd.getAddress(),
        agreementId,
        reserveTarget: 2,
        reserveAmount: ethers.parseEther("1000"),
      });
      await expect(
        factory.connect(hub).newVault(tokenAddr, creator.address, 0, badDistParams)
      ).to.be.revertedWithCustomError(factory, "UnexpectedDistributionTarget");
    });

    it("caps shielding safely instead of bricking claim() / claimTreasury() if FlapUSD is permissionlessly over-minted to the vault", async function () {
      const { agreementId, summary } = await createEncryptedAgreement({
        publicCapBps: 1200,
        weights: [450n, 450n, 250n],
      });
      await factory.connect(alice).acceptTerms(agreementId);
      await factory.connect(bob).acceptTerms(agreementId);
      await factory.connect(carol).acceptTerms(agreementId);
      const pubDec = await fhevm.publicDecrypt([summary.capPassHandle]);
      await factory.verifyCapProof(agreementId, true, pubDec.decryptionProof);

      const launchParams = buildLaunchParams({
        factoryAddr: await factory.getAddress(),
        quoteToken: await flapUsd.getAddress(),
        agreementId,
      });
      const tokenAddr = ethers.Wallet.createRandom().address;
      await factory.connect(hub).newVault(tokenAddr, creator.address, 0, launchParams);
      const updated = await factory.getAgreementSummary(agreementId);
      const vault = await ethers.getContractAt("PariPassuVault", updated.vault);

      // Legitimate revenue arrives first
      await flapUsd.mint(updated.vault, ethers.parseEther("100"));
      await vault.syncAndShield();
      expect(await vault.cumulativeShieldedUnits()).to.equal(100_000_000n);

      // Attacker spams permissionless FlapUSD mint far above type(uint64).max / 10_000 * 1e12 (~1.84467e27 wei)
      await flapUsd.mint(updated.vault, ethers.parseEther("3000000000"));

      // Claims MUST STILL SUCCEED (shielding caps cleanly at maxCumulative without reverting)
      await vault.connect(alice).claim();
      await vault.connect(treasury).claimTreasury();
      const maxCap = (2n ** 64n - 1n) / 10_000n;
      expect(await vault.cumulativeShieldedUnits()).to.equal(maxCap);

      // Subsequent syncAndShield returns cleanly with 0 without reverting
      await vault.syncAndShield();
      expect(await vault.cumulativeShieldedUnits()).to.equal(maxCap);
    });
  });
});
