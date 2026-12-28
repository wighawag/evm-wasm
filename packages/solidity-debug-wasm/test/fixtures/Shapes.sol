// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Side as Way, Parses} from "./Other.sol";

/// Fails before its constructor, after a function that returned.
contract Early {
    uint256 public ratio = 10 / zero(); // ratio
    uint256 public other = 4;

    function zero() internal pure returns (uint256 z) {
        z = 0;
    }
}

contract Owned {
    address public owner = who();

    constructor(uint256 size) {
        require(size > 3, "small"); // owned
    }

    function who() internal view returns (address) {
        return msg.sender;
    }
}

contract Token is Owned {
    constructor(uint256 size) Owned(size) {}
}

uint256 constant ONE = 1;

contract Sized {
    uint256 public size;

    constructor(uint256 of_) {
        size = of_;
    }
}

/// Starts with a constant, before any of its variables.
contract Constants is Sized {
    uint256 public last;

    constructor(uint256 many) Sized(ONE) {
        require(many != ONE, "one"); // many alone
        for (uint256 i = ONE; i < 4; i++) {
            last = (i ^ type(uint256).max); // the largest
        }
    }
}

/// Has a function that nothing but the dispatch leads to.
contract Router {
    uint256 public last;

    fallback() external payable {
        bytes32 at = keccak256(abi.encode("route", msg.sig));
        address to;
        assembly {
            to := sload(at)
        }
        require(to != address(0), "no route"); // no route
        last = 1;
    }
}

contract Shapes {
    struct Bid { uint256 price; uint256 size; }

    uint256 constant MAX = 100;
    uint256 public fee = 30;
    uint256 public cap = 500;
    Bid internal best = Bid(9, 1);

    function pick() external returns (uint256 got) {
        Bid storage bid;
        uint256 extra = 1;
        got = extra; // no bid
        bid = best;
        got = bid.price; // a bid
    }

    function put(uint256 amount) external {
        uint256 next = cap + amount;
        require(next <= MAX, "too much"); // constant first
        cap = next;
    }

    function other() external returns (uint256 r) {
        Way way = Way.Right;
        uint256 y = 7;
        r = uint256(way) + y; // under another name
    }

    error Closed();

    function closed() external pure {
        revert Closed();
    }

    function again() external {
        (bool ok, ) = address(this).call(abi.encodeCall(this.closed, ()));
        cap = 1;
        if (!ok) revert Closed(); // its own
    }

    function parse() external pure {
        Parses.parse(0);
    }

    uint256 constant ROLE = 7;

    modifier only(uint256 role) {
        require(role > 8, "no role"); // role
        _;
    }

    function guarded() external only(ROLE) {
        cap = 1;
    }

    Bid[] internal bids;

    function first(Bid[] storage all) internal view returns (uint256 price) {
        price = all[0].price; // first
    }

    function bidding() external returns (uint256 r) {
        bids.push(Bid(21, 2));
        r = first(bids);
        cap = r;
    }

    function say(string calldata what) external returns (uint256 r) {
        r = bytes(what).length; // what
        cap = r;
    }
}
