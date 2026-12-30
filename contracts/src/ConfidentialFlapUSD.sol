// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {ERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title ConfidentialFlapUSD
/// @notice OpenZeppelin ERC-7984 confidential wrapper over Flap's enabled BSC Testnet USD quote token.
/// @dev Scales 18-decimal underlying USD into 6-decimal confidential euint64 balances (rate = 1e12).
contract ConfidentialFlapUSD is ZamaBscConfig, ERC7984ERC20Wrapper {
    constructor(IERC20 underlying_)
        ERC7984("Confidential Flap USD", "cFUSD", "")
        ERC7984ERC20Wrapper(underlying_)
    {}
}
