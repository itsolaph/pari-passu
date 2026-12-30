// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {PariPassuVault} from "../PariPassuVault.sol";
import {PariPassuVaultFactory} from "../PariPassuVaultFactory.sol";

/// @notice Minimal mintable ERC-20 fixture for local Hardhat FHEVM tests.
contract MockQuoteToken is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory name_, string memory symbol_, uint8 dec_) ERC20(name_, symbol_) {
        _dec = dec_;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice Minimal WBNB fixture supporting deposit() for native-quote Hardhat tests.
contract MockWBNB is ERC20 {
    constructor() ERC20("Wrapped BNB", "WBNB") {}

    function deposit() external payable {
        _mint(msg.sender, msg.value);
    }

    receive() external payable {
        _mint(msg.sender, msg.value);
    }
}

/// @notice Test harness overriding Flap's per-chain Hub & Guardian lookups on local chainId 31337.
///         Production `PariPassuVaultFactory` uses immutable `LaunchVaultAddresses` directly.
contract TestablePariPassuVaultFactory is PariPassuVaultFactory {
    address private immutable _testHub;
    address private immutable _testGuardian;

    constructor(
        address hub_,
        address guardian_,
        address weth_,
        address cWbnb_,
        address flapUsd_,
        address cFlapUsd_,
        address usdcMock_,
        address cUsdcMock_
    ) PariPassuVaultFactory(weth_, cWbnb_, flapUsd_, cFlapUsd_, usdcMock_, cUsdcMock_) {
        _testHub = hub_;
        _testGuardian = guardian_;
    }

    function _getHub() internal view override returns (address) {
        return _testHub;
    }

    function _getGuardian() internal view override returns (address) {
        return _testGuardian;
    }
}

/// @notice Minimal V2 vault implementation used to verify Guardian-only beacon upgrades preserve state.
contract PariPassuVaultV2Mock is PariPassuVault {
    function version() public pure override returns (string memory) {
        return "v2.0.0";
    }
}
