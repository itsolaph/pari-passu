// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import {FHE, ebool, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig, ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

import {DirectLaunchVaultBase} from "src/flap/DirectLaunchVaultBase.sol";
import {VaultUISchema, VaultMethodSchema, FieldDescriptor} from "src/flap/IVaultSchemas.sol";

interface IWBNB {
    function deposit() external payable;
}

/// @title PariPassuVault
/// @notice Flap Pool Launch (`pl-v1`) DirectLaunchVault with Zama FHEVM confidential revenue shares,
///         ERC-7984 encrypted payouts, and confidential Most-Favored-Nation (`Pari Passu`) tier checks.
/// @dev Deployed per launch as a deterministic solady `UpgradeableBeacon` ERC-1967 beacon proxy by
///      `PariPassuVaultFactory`. Because beacon proxies skip implementation constructors, `initialize`
///      explicitly binds the Zama BSC coprocessor configuration into proxy storage via `FHE.setCoprocessor`.
contract PariPassuVault is DirectLaunchVaultBase, ZamaBscConfig, Initializable {
    using SafeERC20 for IERC20;
    using Strings for uint256;

    uint16 public constant TOTAL_BPS = 10_000;

    // ─────────────────────────────────────────────────────────────────────────
    // Immutable-after-init launch & agreement state
    // ─────────────────────────────────────────────────────────────────────────

    address public taxToken;
    /// @notice Normalized quote token (`quoteToken == weth` indicates native BNB launch).
    address public quoteToken;
    address public weth;
    /// @notice ERC-7984 wrapper token used for confidential revenue claims.
    address public confidentialToken;
    uint256 public wrapperRate;

    address public creator;
    address public treasury;
    uint256 public agreementId;
    uint16 public publicCapBps;
    bool public termsFrozen;

    address[] public contributors;
    mapping(address => bool) public isContributor;
    mapping(address => uint8) public tierOf;
    mapping(address => euint64) private _weightOf;
    euint64 private _totalContributorWeight;
    euint64 private _treasuryWeight;

    // ─────────────────────────────────────────────────────────────────────────
    // Flap pl-v1 balance-delta revenue accounting
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Unshielded quote balance currently held by this vault and already recognized.
    uint256 public accountedQuote;
    /// @notice Lifetime raw quote token revenue recognized from Flap TaxProcessor / direct transfers.
    uint256 public totalQuoteReceived;
    /// @notice Lifetime raw quote token amount wrapped into `confidentialToken`.
    uint256 public totalQuoteShielded;
    /// @notice Lifetime confidential token units wrapped (in ERC-7984 6-decimal units).
    uint64 public cumulativeShieldedUnits;

    // ─────────────────────────────────────────────────────────────────────────
    // Confidential claims & MFN (`Pari Passu`) state
    // ─────────────────────────────────────────────────────────────────────────

    mapping(address => euint64) private _claimedAmount;
    mapping(address => bool) public hasClaimed;
    mapping(address => euint64) private _lastPayoutHandle;

    euint64 private _treasuryClaimedAmount;
    bool public treasuryHasClaimed;
    euint64 private _treasuryLastPayoutHandle;

    bool public equalTermsComputed;
    mapping(address => ebool) private _equalTermsHandle;

    uint256 private _reentrancyLock;
    uint256[50] private __gap;

    // ─────────────────────────────────────────────────────────────────────────
    // Events & Errors
    // ─────────────────────────────────────────────────────────────────────────

    event RevenueRecognized(uint256 delta, uint256 totalQuoteReceived);
    event RevenueShielded(uint256 underlyingAmount, uint64 confidentialUnits, uint64 cumulativeShieldedUnits);
    event ConfidentialRevenueClaimed(address indexed recipient, bytes32 encryptedAmountHandle, uint64 cumulativeUnits);
    event TreasuryRevenueClaimed(address indexed treasury, bytes32 encryptedAmountHandle, uint64 cumulativeUnits);
    event EqualTermsComputed(uint256 contributorCount, uint256 tierCount);

    error ZeroAddress();
    error InvalidSetup();
    error NotContributor(address caller);
    error NotTreasuryOrGuardian(address caller);
    error NoRevenueYet();
    error EqualTermsAlreadyComputed();
    error EqualTermsNotComputed();
    error ShieldCapacityExceeded();
    error Reentrancy();

    modifier nonReentrant() {
        if (_reentrancyLock == 1) revert Reentrancy();
        _reentrancyLock = 1;
        _;
        _reentrancyLock = 0;
    }

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Initialize a per-launch beacon proxy. Called atomically by `PariPassuVaultFactory.newVault`.
    function initialize(
        address taxToken_,
        address quoteToken_,
        address weth_,
        address confidentialToken_,
        address creator_,
        address treasury_,
        uint16 publicCapBps_,
        uint256 agreementId_,
        address[] calldata contributors_,
        uint8[] calldata tiers_,
        euint64[] calldata weights_,
        euint64 totalContributorWeight_
    ) external initializer {
        if (
            taxToken_ == address(0) || quoteToken_ == address(0) || weth_ == address(0)
                || confidentialToken_ == address(0) || creator_ == address(0) || treasury_ == address(0)
        ) revert ZeroAddress();
        if (contributors_.length == 0 || contributors_.length != tiers_.length || contributors_.length != weights_.length) {
            revert InvalidSetup();
        }

        // Bind Zama FHEVM coprocessor addresses into this beacon proxy's ERC-7201 storage slot.
        FHE.setCoprocessor(ZamaConfig.getBscCoprocessorConfig());

        uint256 r = IERC7984ERC20Wrapper(confidentialToken_).rate();
        if (r == 0) revert InvalidSetup();

        taxToken = taxToken_;
        quoteToken = quoteToken_;
        weth = weth_;
        confidentialToken = confidentialToken_;
        wrapperRate = r;
        creator = creator_;
        treasury = treasury_;
        publicCapBps = publicCapBps_;
        agreementId = agreementId_;

        _totalContributorWeight = totalContributorWeight_;
        FHE.allowThis(totalContributorWeight_);

        euint64 tWeight = FHE.sub(FHE.asEuint64(uint64(TOTAL_BPS)), totalContributorWeight_);
        _treasuryWeight = tWeight;
        FHE.allowThis(tWeight);
        FHE.allow(tWeight, treasury_);

        for (uint256 i = 0; i < contributors_.length; ++i) {
            address c = contributors_[i];
            if (c == address(0) || isContributor[c]) revert InvalidSetup();
            contributors.push(c);
            isContributor[c] = true;
            tierOf[c] = tiers_[i];
            _weightOf[c] = weights_[i];
            FHE.allowThis(weights_[i]);
            FHE.allow(weights_[i], c);
        }

        termsFrozen = true;
    }

    function version() public pure virtual returns (string memory) {
        return "v1.0.0";
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Flap pl-v1 Revenue Wake & ERC-7984 Shielding
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Lightweight wake for both native BNB transfers and Flap TaxProcessor ERC-20 zero-value pings.
    receive() external payable {
        _syncRevenue();
    }

    /// @notice Permissionlessly recognize any direct quote transfers that arrived without a ping.
    function sync() external {
        _syncRevenue();
    }

    /// @notice Recognize new Flap revenue and wrap whole ERC-7984 units into the confidential token.
    function syncAndShield() public nonReentrant returns (uint64 newlyShieldedUnits) {
        return _syncAndShieldInternal();
    }

    function _syncRevenue() internal {
        uint256 bal = _quoteBalance();
        if (bal <= accountedQuote) return;
        uint256 delta = bal - accountedQuote;
        accountedQuote = bal;
        totalQuoteReceived += delta;
        emit RevenueRecognized(delta, totalQuoteReceived);
    }

    function _quoteBalance() internal view returns (uint256) {
        return _isNative() ? address(this).balance : IERC20(quoteToken).balanceOf(address(this));
    }

    function _isNative() internal view returns (bool) {
        return quoteToken == weth;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Confidential Revenue Claims (ERC-7984)
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Claim the caller's accrued confidential revenue share in ERC-7984 tokens.
    function claim() external nonReentrant returns (euint64 transferred) {
        if (!isContributor[msg.sender]) revert NotContributor(msg.sender);
        _syncAndShieldInternal();
        if (cumulativeShieldedUnits == 0) revert NoRevenueYet();

        euint64 entitled = FHE.div(
            FHE.mul(_weightOf[msg.sender], cumulativeShieldedUnits),
            uint64(TOTAL_BPS)
        );
        euint64 prevClaimed = hasClaimed[msg.sender] ? _claimedAmount[msg.sender] : FHE.asEuint64(0);
        ebool hasDelta = FHE.gt(entitled, prevClaimed);
        euint64 payout = FHE.select(hasDelta, FHE.sub(entitled, prevClaimed), FHE.asEuint64(0));
        euint64 nextClaimed = FHE.select(hasDelta, entitled, prevClaimed);

        _claimedAmount[msg.sender] = nextClaimed;
        hasClaimed[msg.sender] = true;
        FHE.allowThis(nextClaimed);
        FHE.allow(nextClaimed, msg.sender);

        FHE.allowThis(payout);
        FHE.allow(payout, msg.sender);
        FHE.allowTransient(payout, confidentialToken);

        transferred = IERC7984(confidentialToken).confidentialTransfer(msg.sender, payout);
        _lastPayoutHandle[msg.sender] = transferred;
        FHE.allowThis(transferred);
        FHE.allow(transferred, msg.sender);

        emit ConfidentialRevenueClaimed(msg.sender, euint64.unwrap(transferred), cumulativeShieldedUnits);
    }

    /// @notice Claim the non-contributor treasury remainder (`10000 - sum(weights)` bps) confidentially.
    /// @dev Callable by `treasury` or the Flap Guardian (low-risk badge rule). Funds always go to `treasury`.
    function claimTreasury() external nonReentrant returns (euint64 transferred) {
        if (msg.sender != treasury && msg.sender != _getGuardian()) {
            revert NotTreasuryOrGuardian(msg.sender);
        }
        _syncAndShieldInternal();
        if (cumulativeShieldedUnits == 0) revert NoRevenueYet();

        euint64 entitled = FHE.div(
            FHE.mul(_treasuryWeight, cumulativeShieldedUnits),
            uint64(TOTAL_BPS)
        );
        euint64 prevClaimed = treasuryHasClaimed ? _treasuryClaimedAmount : FHE.asEuint64(0);
        ebool hasDelta = FHE.gt(entitled, prevClaimed);
        euint64 payout = FHE.select(hasDelta, FHE.sub(entitled, prevClaimed), FHE.asEuint64(0));
        euint64 nextClaimed = FHE.select(hasDelta, entitled, prevClaimed);

        _treasuryClaimedAmount = nextClaimed;
        treasuryHasClaimed = true;
        FHE.allowThis(nextClaimed);
        FHE.allow(nextClaimed, treasury);

        FHE.allowThis(payout);
        FHE.allow(payout, treasury);
        FHE.allowTransient(payout, confidentialToken);

        transferred = IERC7984(confidentialToken).confidentialTransfer(treasury, payout);
        _treasuryLastPayoutHandle = transferred;
        FHE.allowThis(transferred);
        FHE.allow(transferred, treasury);

        emit TreasuryRevenueClaimed(treasury, euint64.unwrap(transferred), cumulativeShieldedUnits);
    }

    function _syncAndShieldInternal() internal returns (uint64 newlyShieldedUnits) {
        _syncRevenue();
        uint256 unshielded = totalQuoteReceived - totalQuoteShielded;
        uint256 units = unshielded / wrapperRate;
        if (units == 0) return 0;

        uint256 maxCumulative = uint256(type(uint64).max) / uint256(TOTAL_BPS);
        if (uint256(cumulativeShieldedUnits) >= maxCumulative) return 0;
        uint256 remaining = maxCumulative - uint256(cumulativeShieldedUnits);
        if (units > remaining) units = remaining;

        uint256 exactUnderlying = units * wrapperRate;
        totalQuoteShielded += exactUnderlying;
        cumulativeShieldedUnits += uint64(units);
        accountedQuote -= exactUnderlying;

        if (_isNative()) {
            IWBNB(weth).deposit{value: exactUnderlying}();
            IERC20(weth).forceApprove(confidentialToken, exactUnderlying);
        } else {
            IERC20(quoteToken).forceApprove(confidentialToken, exactUnderlying);
        }

        IERC7984ERC20Wrapper(confidentialToken).wrap(address(this), exactUnderlying);

        newlyShieldedUnits = uint64(units);
        emit RevenueShielded(exactUnderlying, newlyShieldedUnits, cumulativeShieldedUnits);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Confidential Most-Favored-Nation (`Pari Passu`) Equal-Terms Check
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Homomorphically compute per-tier maximum weights and each contributor's `equalTerms` bit.
    /// @dev Permissionless and idempotent (runs once; weights are permanently frozen at launch).
    ///      `tierMax` is NEVER disclosed to any user; each contributor receives ACL strictly on their own
    ///      `ebool (myWeight >= tierMax)` handle so they learn only whether anyone in their tier got better terms.
    function computeEqualTerms() external {
        if (equalTermsComputed) revert EqualTermsAlreadyComputed();

        uint256 n = contributors.length;
        uint8[] memory seenTiers = new uint8[](n);
        uint256 uniqueTierCount = 0;

        for (uint256 i = 0; i < n; ++i) {
            uint8 t = tierOf[contributors[i]];
            bool seen = false;
            for (uint256 j = 0; j < uniqueTierCount; ++j) {
                if (seenTiers[j] == t) {
                    seen = true;
                    break;
                }
            }
            if (!seen) {
                seenTiers[uniqueTierCount++] = t;
            }
        }

        for (uint256 ti = 0; ti < uniqueTierCount; ++ti) {
            uint8 targetTier = seenTiers[ti];
            euint64 tierMax = FHE.asEuint64(0);
            bool initializedMax = false;

            for (uint256 i = 0; i < n; ++i) {
                address c = contributors[i];
                if (tierOf[c] != targetTier) continue;
                if (!initializedMax) {
                    tierMax = _weightOf[c];
                    initializedMax = true;
                } else {
                    tierMax = FHE.max(tierMax, _weightOf[c]);
                }
            }

            // tierMax stays private inside the contract forever — never allowed to external accounts.
            FHE.allowThis(tierMax);

            for (uint256 i = 0; i < n; ++i) {
                address c = contributors[i];
                if (tierOf[c] != targetTier) continue;
                ebool eqTop = FHE.ge(_weightOf[c], tierMax);
                _equalTermsHandle[c] = eqTop;
                FHE.allowThis(eqTop);
                FHE.allow(eqTop, c);
            }
        }

        equalTermsComputed = true;
        emit EqualTermsComputed(n, uniqueTierCount);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Encrypted Handle Views (ACL-enforced by Zama Coprocessor / KMS)
    // ─────────────────────────────────────────────────────────────────────────

    function contributorCount() external view returns (uint256) {
        return contributors.length;
    }

    function getContributors() external view returns (address[] memory) {
        return contributors;
    }

    function encryptedWeightOf(address contributor) external view returns (euint64) {
        return _weightOf[contributor];
    }

    function encryptedClaimedOf(address contributor) external view returns (euint64) {
        return _claimedAmount[contributor];
    }

    function lastPayoutHandleOf(address contributor) external view returns (euint64) {
        return _lastPayoutHandle[contributor];
    }

    function equalTermsHandleOf(address contributor) external view returns (ebool) {
        if (!equalTermsComputed) revert EqualTermsNotComputed();
        return _equalTermsHandle[contributor];
    }

    function treasuryLastPayoutHandle() external view returns (euint64) {
        return _treasuryLastPayoutHandle;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // IDirectLaunchVault (Mandatory Flap pl-v1 Disclosure & UI Schema)
    // ─────────────────────────────────────────────────────────────────────────

    /// @inheritdoc DirectLaunchVaultBase
    function description() public view override returns (string memory) {
        uint256 minTreasuryBps = uint256(TOTAL_BPS) - uint256(publicCapBps);
        return string.concat(
            "PariPassuVault (no protocol fee): FHE-encrypted revenue split across ",
            contributors.length.toString(),
            " contributors with KMS-verified insider cap <= ",
            uint256(publicCapBps).toString(),
            "bps (frozen), remainder >= ",
            minTreasuryBps.toString(),
            "bps to treasury ",
            Strings.toHexString(treasury),
            ". Payouts wrap into ERC-7984 ",
            Strings.toHexString(confidentialToken),
            "; recognized=",
            totalQuoteReceived.toString(),
            ", shielded=",
            totalQuoteShielded.toString(),
            "."
        );
    }

    /// @inheritdoc DirectLaunchVaultBase
    function vaultUISchema() public pure override returns (VaultUISchema memory schema) {
        schema.vaultType = "PariPassuVault";
        schema.description =
            "Confidential Flap Pool Launch revenue vault: insider shares are FHE-encrypted under a KMS-proven public cap, payouts settle in ERC-7984, and contributors privately verify tier parity.";
        schema.methods = new VaultMethodSchema[](6);

        schema.methods[0].name = "publicCapBps";
        schema.methods[0].description = "Public KMS-verified ceiling on total contributor revenue share (bps).";
        schema.methods[0].outputs = new FieldDescriptor[](1);
        schema.methods[0].outputs[0] = FieldDescriptor("capBps", "uint16", "Insider cap in bps", 0);

        schema.methods[1].name = "totalQuoteReceived";
        schema.methods[1].description =
            "Total recognized quote receipts (Flap tax dispatch plus any direct transfers) in raw quote-token units (18 decimals for Flap USD/BNB; check quoteToken.decimals() for 6-decimal quote tokens).";
        schema.methods[1].outputs = new FieldDescriptor[](1);
        schema.methods[1].outputs[0] = FieldDescriptor("amount", "uint256", "Recognized quote receipts", 18);

        schema.methods[2].name = "syncAndShield";
        schema.methods[2].description = "Recognize new Flap tax revenue and wrap it into ERC-7984 confidential units.";
        schema.methods[2].isWriteMethod = true;

        schema.methods[3].name = "claim";
        schema.methods[3].description = "Claim the caller's accrued encrypted revenue share in ERC-7984 tokens.";
        schema.methods[3].isWriteMethod = true;

        schema.methods[4].name = "claimTreasury";
        schema.methods[4].description = "Claim the treasury remainder share confidentially in ERC-7984 tokens.";
        schema.methods[4].isWriteMethod = true;

        schema.methods[5].name = "computeEqualTerms";
        schema.methods[5].description = "Compute per-tier FHE maximum and ACL-gated Pari Passu equal-terms bits.";
        schema.methods[5].isWriteMethod = true;
    }
}
