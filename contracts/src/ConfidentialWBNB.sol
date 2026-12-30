// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {ERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title ConfidentialWBNB
/// @notice OpenZeppelin ERC-7984 confidential wrapper over canonical Wrapped BNB.
/// @dev Scales 18-decimal WBNB into 6-decimal confidential euint64 balances (rate = 1e12).
contract ConfidentialWBNB is ZamaBscConfig, ERC7984ERC20Wrapper {
    constructor(IERC20 wbnb_)
        ERC7984("Confidential Wrapped BNB", "cWBNB", "")
        ERC7984ERC20Wrapper(wbnb_)
    {}
}
