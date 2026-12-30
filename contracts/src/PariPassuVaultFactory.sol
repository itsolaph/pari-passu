// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {LibClone} from "solady/utils/LibClone.sol";
import {UpgradeableBeacon} from "solady/utils/UpgradeableBeacon.sol";
import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

import {IPortalTypes} from "src/flap/IPortal.sol";
import {Distribution} from "src/flap/Distribution.sol";
import {DirectLaunchVaultFactoryBase} from "src/flap/DirectLaunchVaultFactoryBase.sol";
import {VaultDataSchema, FieldDescriptor, FactoryPolicy} from "src/flap/IVaultSchemas.sol";
import {PariPassuVault} from "./PariPassuVault.sol";

/// @title PariPassuVaultFactory
/// @notice Flap Pool Launch (`pl-v1`) vault factory paired with Zama FHEVM encrypted insider-cap gating.
/// @dev Workflow:
///      1. Launch team calls `createAgreement(...)` with encrypted contributor weights (`euint64` bps)
///         and tier IDs (`minTierSize >= 3` enforced on-chain; `weight > 0` and `sum <= publicCapBps`
///         evaluated homomorphically in FHE; only the single boolean `capPass` is publicly decryptable).
///      2. Each contributor privately decrypts their own `euint64` weight via Zama Relayer and calls
///         `acceptTerms(agreementId)`.
///      3. Anyone submits the Zama KMS public decryption proof via `verifyCapProof(...)`. If the KMS
///         proves `capPass == false` (cap exceeded or zero/invalid weight), the call REVERTS
///         `InsiderCapExceeded` and the agreement can never pass launch validation.
///      4. Launch team calls Flap `DirectLaunchPortal.launchTaxTokenV2(...)` with
///         `vaultData = abi.encode(agreementId)`. The Portal calls `newVault(...)`, which verifies
///         `capVerified && allAccepted && !boundToToken`, freezes the agreement permanently, deploys a
///         deterministic `PariPassuVault` beacon proxy, and hands off FHE ACL permissions to the vault.
///
///      UPGRADES: `upgradeVaultImplementation` is strictly `onlyGuardian` (Flap low-risk badge rule).
contract PariPassuVaultFactory is DirectLaunchVaultFactoryBase, ZamaBscConfig {
    address public immutable beacon;
    address public immutable weth;
    address public immutable cWbnb;
    address public immutable flapUsd;
    address public immutable cFlapUsd;
    address public immutable usdcMock;
    address public immutable cUsdcMock;

    uint256 public constant MIN_TIER_SIZE = 3;
    uint256 public constant MAX_CONTRIBUTORS = 10;
    uint16 public constant MAX_PUBLIC_CAP_BPS = 5_000;
    uint16 public constant TOTAL_BPS = 10_000;

    struct Agreement {
        address creator;
        address treasury;
        uint16 publicCapBps;
        bool capVerified;
        bool boundToToken;
        address token;
        address vault;
        euint64 encryptedTotalWeight;
        ebool capPassHandle;
        address[] contributors;
        uint8[] tiers;
        euint64[] weights;
        uint256 acceptedCount;
    }

    uint256 public nextAgreementId;
    mapping(uint256 => Agreement) private _agreements;
    mapping(uint256 => mapping(address => bool)) public isAgreementContributor;
    mapping(uint256 => mapping(address => bool)) public hasAcceptedTerms;
    mapping(uint256 => mapping(address => euint64)) private _agreementWeightOf;

    event AgreementCreated(
        uint256 indexed agreementId,
        address indexed creator,
        address indexed treasury,
        uint16 publicCapBps,
        uint256 contributorCount,
        bytes32 capPassHandle
    );
    event TermsAccepted(uint256 indexed agreementId, address indexed contributor, uint256 acceptedCount, uint256 total);
    event InsiderCapVerified(uint256 indexed agreementId, uint16 publicCapBps, bytes32 capPassHandle);
    event PariPassuVaultDeployed(
        uint256 indexed agreementId,
        address indexed token,
        address indexed vault,
        address rawQuoteToken,
        address confidentialToken,
        uint16 publicCapBps
    );
    event FlapVaultImplementationUpgraded(address indexed newImplementation);

    error InvalidCapBps(uint16 capBps);
    error InvalidContributorCount(uint256 count);
    error LengthMismatch();
    error DuplicateContributor(address contributor);
    error ContributorIsTreasury(address contributor);
    error TierTooSmall(uint8 tierId, uint256 size, uint256 minRequired);
    error AgreementNotFound(uint256 agreementId);
    error AgreementAlreadyBound(uint256 agreementId);
    error AgreementCapAlreadyVerified(uint256 agreementId);
    error InsiderCapExceeded(uint256 agreementId, uint16 publicCapBps);
    error AgreementCapNotVerified(uint256 agreementId);
    error AgreementNotFullyAccepted(uint256 agreementId, uint256 accepted, uint256 required);
    error AgreementCreatorMismatch(address expected, address got);
    error NotAgreementContributor(uint256 agreementId, address caller);
    error AlreadyAccepted(uint256 agreementId, address caller);

    constructor(
        address weth_,
        address cWbnb_,
        address flapUsd_,
        address cFlapUsd_,
        address usdcMock_,
        address cUsdcMock_
    ) {
        if (weth_ == address(0) || cWbnb_ == address(0)) revert ZeroAddress();
        if ((flapUsd_ == address(0)) != (cFlapUsd_ == address(0))) revert ZeroAddress();
        if ((usdcMock_ == address(0)) != (cUsdcMock_ == address(0))) revert ZeroAddress();

        weth = weth_;
        cWbnb = cWbnb_;
        flapUsd = flapUsd_;
        cFlapUsd = cFlapUsd_;
        usdcMock = usdcMock_;
        cUsdcMock = cUsdcMock_;

        PariPassuVault impl = new PariPassuVault();
        beacon = address(new UpgradeableBeacon(address(this), address(impl)));
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Pre-Launch Confidential Cap Table & Insider Cap Gate
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Register a confidential revenue-share agreement before launching on Flap.
    /// @dev Enforces `MIN_TIER_SIZE >= 3` per tier publicly and evaluates `all(0 < w <= 10000) && sum(w) <= publicCapBps`
    ///      under FHE. Only the resulting boolean `capPassHandle` is made publicly decryptable; total and individual
    ///      weights stay encrypted.
    function createAgreement(
        address treasury,
        uint16 publicCapBps,
        address[] calldata contributors,
        uint8[] calldata tiers,
        externalEuint64[] calldata encryptedWeights,
        bytes calldata inputProof
    ) external returns (uint256 agreementId) {
        if (treasury == address(0)) revert ZeroAddress();
        if (publicCapBps == 0 || publicCapBps > MAX_PUBLIC_CAP_BPS) revert InvalidCapBps(publicCapBps);

        uint256 n = contributors.length;
        if (n < MIN_TIER_SIZE || n > MAX_CONTRIBUTORS) revert InvalidContributorCount(n);
        if (tiers.length != n || encryptedWeights.length != n) revert LengthMismatch();

        // Validate unique non-zero contributors and enforce minTierSize >= 3 for every tier present.
        uint8[] memory uniqueTiers = new uint8[](n);
        uint256[] memory tierCounts = new uint256[](n);
        uint256 uniqueTierCount = 0;

        for (uint256 i = 0; i < n; ++i) {
            address c = contributors[i];
            if (c == address(0)) revert ZeroAddress();
            if (c == treasury) revert ContributorIsTreasury(c);
            for (uint256 j = 0; j < i; ++j) {
                if (contributors[j] == c) revert DuplicateContributor(c);
            }

            uint8 t = tiers[i];
            bool foundTier = false;
            for (uint256 k = 0; k < uniqueTierCount; ++k) {
                if (uniqueTiers[k] == t) {
                    tierCounts[k] += 1;
                    foundTier = true;
                    break;
                }
            }
            if (!foundTier) {
                uniqueTiers[uniqueTierCount] = t;
                tierCounts[uniqueTierCount] = 1;
                uniqueTierCount += 1;
            }
        }

        for (uint256 k = 0; k < uniqueTierCount; ++k) {
            if (tierCounts[k] < MIN_TIER_SIZE) {
                revert TierTooSmall(uniqueTiers[k], tierCounts[k], MIN_TIER_SIZE);
            }
        }

        agreementId = ++nextAgreementId;
        Agreement storage ag = _agreements[agreementId];
        ag.creator = msg.sender;
        ag.treasury = treasury;
        ag.publicCapBps = publicCapBps;

        euint64 sum = FHE.asEuint64(0);
        ebool allValid = FHE.asEbool(true);
        euint64 zero = FHE.asEuint64(0);
        euint64 maxSingle = FHE.asEuint64(uint64(TOTAL_BPS));

        for (uint256 i = 0; i < n; ++i) {
            address c = contributors[i];
            euint64 w = FHE.fromExternal(encryptedWeights[i], inputProof);
            FHE.allowThis(w);
            FHE.allow(w, c);
            FHE.allow(w, msg.sender);

            // Prevent 0-weight dummy padding (which would bypass minTierSize >= 3) and uint64 overflow.
            ebool validSingle = FHE.and(FHE.gt(w, zero), FHE.le(w, maxSingle));
            allValid = FHE.and(allValid, validSingle);
            sum = FHE.add(sum, w);

            ag.contributors.push(c);
            ag.tiers.push(tiers[i]);
            ag.weights.push(w);
            isAgreementContributor[agreementId][c] = true;
            _agreementWeightOf[agreementId][c] = w;
        }

        ebool withinCap = FHE.le(sum, FHE.asEuint64(uint64(publicCapBps)));
        ebool capPass = FHE.and(allValid, withinCap);

        ag.encryptedTotalWeight = sum;
        ag.capPassHandle = capPass;

        FHE.allowThis(sum);
        FHE.allowThis(capPass);
        FHE.makePubliclyDecryptable(capPass);

        emit AgreementCreated(agreementId, msg.sender, treasury, publicCapBps, n, ebool.unwrap(capPass));
    }

    /// @notice Contributor accepts their encrypted revenue-share allocation after privately decrypting it.
    function acceptTerms(uint256 agreementId) external {
        Agreement storage ag = _agreements[agreementId];
        if (ag.creator == address(0)) revert AgreementNotFound(agreementId);
        if (ag.boundToToken) revert AgreementAlreadyBound(agreementId);
        if (!isAgreementContributor[agreementId][msg.sender]) {
            revert NotAgreementContributor(agreementId, msg.sender);
        }
        if (hasAcceptedTerms[agreementId][msg.sender]) revert AlreadyAccepted(agreementId, msg.sender);

        hasAcceptedTerms[agreementId][msg.sender] = true;
        ag.acceptedCount += 1;

        emit TermsAccepted(agreementId, msg.sender, ag.acceptedCount, ag.contributors.length);
    }

    /// @notice Verify the Zama KMS-signed public decryption proof for an agreement's Insider Cap Gate.
    /// @dev Reverts `InsiderCapExceeded` if the KMS decryption proves `capPass == false`.
    function verifyCapProof(uint256 agreementId, bool clearCapPass, bytes calldata decryptionProof) external {
        Agreement storage ag = _agreements[agreementId];
        if (ag.creator == address(0)) revert AgreementNotFound(agreementId);
        if (ag.capVerified) revert AgreementCapAlreadyVerified(agreementId);

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = ebool.unwrap(ag.capPassHandle);
        bytes memory cleartexts = abi.encode(clearCapPass);

        FHE.checkSignatures(handles, cleartexts, decryptionProof);

        if (!clearCapPass) revert InsiderCapExceeded(agreementId, ag.publicCapBps);

        ag.capVerified = true;
        emit InsiderCapVerified(agreementId, ag.publicCapBps, handles[0]);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // IDirectLaunchVaultFactory (Flap pl-v1)
    // ─────────────────────────────────────────────────────────────────────────

    /// @inheritdoc DirectLaunchVaultFactoryBase
    /// @dev `vaultData` MUST be exact 32-byte `abi.encode(uint256 agreementId)`.
    function newVault(address token, address creator, uint8 launchKind, bytes calldata launchParams)
        external
        override
        onlyHub
        returns (address vault)
    {
        (IPortalTypes.CreateTaxTokenParams memory p, Distribution memory d, bytes memory vaultData) =
            _validateLaunch(token, creator, launchKind, launchParams);
        _requireNoReserveDistribution(d);

        if (vaultData.length != 32) revert InvalidVaultData();
        uint256 agreementId = abi.decode(vaultData, (uint256));

        Agreement storage ag = _agreements[agreementId];
        if (ag.creator == address(0)) revert AgreementNotFound(agreementId);
        if (ag.creator != creator) revert AgreementCreatorMismatch(ag.creator, creator);
        if (!ag.capVerified) revert AgreementCapNotVerified(agreementId);
        if (ag.acceptedCount != ag.contributors.length) {
            revert AgreementNotFullyAccepted(agreementId, ag.acceptedCount, ag.contributors.length);
        }
        if (ag.boundToToken) revert AgreementAlreadyBound(agreementId);

        address wrapper = confidentialWrapperFor(p.quoteToken);
        if (wrapper == address(0)) revert UnsupportedQuoteToken(p.quoteToken);
        address normalizedQuote = p.quoteToken == address(0) ? weth : p.quoteToken;

        ag.boundToToken = true;
        ag.token = token;

        bytes32 salt = bytes32(uint256(uint160(token)));
        vault = LibClone.deployDeterministicERC1967BeaconProxy(beacon, salt);
        ag.vault = vault;

        // Hand off persistent FHE ACL permissions from factory to the newly deployed vault proxy.
        FHE.allow(ag.encryptedTotalWeight, vault);
        uint256 n = ag.contributors.length;
        for (uint256 i = 0; i < n; ++i) {
            FHE.allow(ag.weights[i], vault);
        }

        PariPassuVault(payable(vault)).initialize(
            token,
            normalizedQuote,
            weth,
            wrapper,
            creator,
            ag.treasury,
            ag.publicCapBps,
            agreementId,
            ag.contributors,
            ag.tiers,
            ag.weights,
            ag.encryptedTotalWeight
        );

        emit PariPassuVaultDeployed(agreementId, token, vault, p.quoteToken, wrapper, ag.publicCapBps);
    }

    /// @inheritdoc DirectLaunchVaultFactoryBase
    function isQuoteTokenSupported(address quoteToken) public view override returns (bool) {
        return confidentialWrapperFor(quoteToken) != address(0);
    }

    /// @notice Resolve the ERC-7984 confidential wrapper corresponding to a raw Flap quote token.
    function confidentialWrapperFor(address rawQuoteToken) public view returns (address) {
        if (rawQuoteToken == address(0)) return cWbnb;
        if (flapUsd != address(0) && rawQuoteToken == flapUsd) return cFlapUsd;
        if (usdcMock != address(0) && rawQuoteToken == usdcMock) return cUsdcMock;
        return address(0);
    }

    /// @inheritdoc DirectLaunchVaultFactoryBase
    function vaultDataSchema() public pure override returns (VaultDataSchema memory schema) {
        schema.description =
            "Pari Passu vault: bind a pre-verified FHE confidential revenue-share agreement (by agreementId) to this Flap Pool Launch.";
        schema.fields = new FieldDescriptor[](1);
        schema.fields[0] = FieldDescriptor(
            "agreementId",
            "uint256",
            "Agreement ID created via createAgreement, accepted by all contributors, and KMS-verified <= publicCapBps",
            0
        );
        schema.isArray = false;
    }

    /// @inheritdoc DirectLaunchVaultFactoryBase
    function factorySpecVersion() public pure override returns (string memory) {
        return "pl-v1";
    }

    /// @inheritdoc DirectLaunchVaultFactoryBase
    function tokenCreationPolicies() public pure override returns (FactoryPolicy[] memory policies) {
        policies = new FactoryPolicy[](1);
        policies[0] = FactoryPolicy({
            target: "vaultData",
            operator: "neq",
            value: abi.encode(uint256(0)),
            description: "Requires a KMS-verified and contributor-accepted Pari Passu agreementId."
        });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Read Helpers
    // ─────────────────────────────────────────────────────────────────────────

    function getAgreementSummary(uint256 agreementId)
        external
        view
        returns (
            address creator,
            address treasury,
            uint16 publicCapBps,
            bool capVerified,
            bool boundToToken,
            address token,
            address vault,
            uint256 contributorCount,
            uint256 acceptedCount,
            bytes32 capPassHandle
        )
    {
        Agreement storage ag = _agreements[agreementId];
        return (
            ag.creator,
            ag.treasury,
            ag.publicCapBps,
            ag.capVerified,
            ag.boundToToken,
            ag.token,
            ag.vault,
            ag.contributors.length,
            ag.acceptedCount,
            ebool.unwrap(ag.capPassHandle)
        );
    }

    function getAgreementContributors(uint256 agreementId)
        external
        view
        returns (address[] memory contributors, uint8[] memory tiers)
    {
        Agreement storage ag = _agreements[agreementId];
        return (ag.contributors, ag.tiers);
    }

    function agreementWeightOf(uint256 agreementId, address contributor) external view returns (euint64) {
        return _agreementWeightOf[agreementId][contributor];
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Beacon Administration (Flap Guardian ONLY)
    // ─────────────────────────────────────────────────────────────────────────

    function upgradeVaultImplementation(address newImplementation) external override onlyGuardian {
        if (newImplementation == address(0)) revert ZeroAddress();
        UpgradeableBeacon(beacon).upgradeTo(newImplementation);
        emit FlapVaultImplementationUpgraded(newImplementation);
    }

    function beaconImplementation() external view returns (address) {
        return UpgradeableBeacon(beacon).implementation();
    }
}
