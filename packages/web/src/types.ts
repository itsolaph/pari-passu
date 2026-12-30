export interface Chain97Proofs {
  network: {
    name: string;
    chainId: number;
    rpcUrl: string;
    explorerBase: string;
    recordedAt: string;
  };
  sponsors: {
    flapDirectLaunchPortal: string;
    flapGuardian: string;
    flapPortalVersion: string;
    flapQuoteTokenUsd: string;
    flapV2Router: string;
    zamaProtocolId: number;
    zamaAcl: string;
    zamaCoprocessor: string;
    zamaKmsVerifier: string;
    zamaInputVerifier: string;
    zamaRelayerUrl: string;
    zamaCUsdcMock: string;
    zamaUsdcMock: string;
  };
  contracts: {
    cFlapUsd: string;
    cFlapUsdDeployTx: string;
    cWbnb: string;
    cWbnbDeployTx: string;
    factory: string;
    factoryDeployTx: string;
    factorySpecVersion: string;
    beacon: string;
    vaultImplementation: string;
    launchedToken: string;
    launchedVaultProxy: string;
    taxProcessor: string;
    vaultDescription: string;
  };
  actors: {
    creatorAndTreasury: string;
    alice: { address: string; tier: number; role: string };
    bob: { address: string; tier: number; role: string };
    carol: { address: string; tier: number; role: string };
  };
  proofs: {
    proof1_capGateRevert: {
      agreementId: number;
      publicCapBps: number;
      submittedTotalBpsLabel: string;
      createTx: string;
      capPassHandle: string;
      kmsDecryptedCapPass: boolean;
      decodedRevert: string;
      revertedVerifyTx: string;
    };
    proof2_capGatePassAndFlapLaunch: {
      agreementId: number;
      publicCapBps: number;
      submittedTotalBpsLabel: string;
      createTx: string;
      capPassHandle: string;
      kmsDecryptedCapPass: boolean;
      contributorWeightHandles: {
        alice: string;
        bob: string;
        carol: string;
      };
      aclCrossContributorWeightDenied: boolean;
      acceptTxs: {
        alice: string;
        bob: string;
        carol: string;
      };
      verifyCapPassTx: string;
      mintFlapUsdTx: string;
      flapLaunchTx: string;
      flapTokenAddress: string;
      pariPassuVaultAddress: string;
    };
    proof3_flapRevenueAndConfidentialClaims: {
      swapTxs: string[];
      taxDispatchTx?: string;
      taxDispatchMode?: string;
      totalQuoteReceivedWei: string;
      totalQuoteReceivedFormatted: string;
      cumulativeShieldedUnits: string;
      claimTxs: {
        alice: string;
        bob: string;
        carol: string;
        treasury: string;
      };
      encryptedBalanceHandles: {
        alice: string;
        bob: string;
        carol: string;
        treasury: string;
      };
      privateUserDecryptedBalances6Dec: {
        alice: string;
        bob: string;
        carol: string;
        treasury: string;
      };
      aclCrossContributorBalanceDenied?: boolean;
    };
    proof4_confidentialMfnPariPassu: {
      computeEqualTermsTx: string;
      equalTermsHandles: {
        alice: string;
        bob: string;
        carol: string;
      };
      privateUserDecryptedEqualTerms: {
        alice: boolean;
        bob: boolean;
        carol: boolean;
      };
      aclCreatorDeniedCarolBit: boolean;
    };
  };
  sourcify: Record<
    string,
    {
      address: string;
      match: string | null;
      creationMatch: string | null;
      runtimeMatch: string | null;
    }
  >;
}
