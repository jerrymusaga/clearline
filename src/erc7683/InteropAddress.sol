// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @title InteropAddress
/// @notice ERC-7930 interoperable addresses for EVM chains: version 0x0001, chain type 0x0000
///         (eip155), the chain id as big-endian bytes without leading zeros, then the address.
library InteropAddress {
    function evm(uint256 chainId, address account) internal pure returns (bytes memory) {
        uint8 len;
        for (uint256 v = chainId; v != 0; v >>= 8) {
            ++len;
        }
        bytes memory ref = new bytes(len);
        for (uint256 i; i < len; ++i) {
            ref[len - 1 - i] = bytes1(uint8(chainId >> (8 * i)));
        }
        return abi.encodePacked(bytes2(0x0001), bytes2(0x0000), len, ref, uint8(20), account);
    }
}
