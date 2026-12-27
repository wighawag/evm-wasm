// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// The same name as the type of Hard.sol, and another meaning.
type Id is uint64;

contract Other {
    Id public id;

    function room(uint256 a) external pure returns (uint256) {
        return type(uint256).max - a + type(uint8).max;
    }
}
