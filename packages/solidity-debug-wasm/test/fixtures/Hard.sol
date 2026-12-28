// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

type Id is int8;

enum Way { North, South }

library Words {
    function from(uint256 a) internal pure returns (uint256) {
        return a + 1; // from
    }
}

/// What is hard to show: see `hard.test.ts`.
contract Hard {
    struct Piece { uint64 square; uint8 kind; }

    uint256 public total = 9;
    mapping(address => uint256) public balances;
    uint256[] public list;
    Piece[] public items;
    mapping(uint256 => Piece) public pieces;

    constructor() {
        list.push(100);
        list.push(200);
    }

    function _twice(uint256 x) internal pure returns (uint256) {
        return x * 2;
    }

    function mappingPointer() external {
        mapping(address => uint256) storage m = balances;
        uint256 y = 3;
        m[msg.sender] = y; // mapping
    }

    function slice(bytes calldata data) external {
        bytes calldata tail = data[4:];
        uint256 x = 7;
        total = x + tail.length; // slice
    }

    function sliceReturned(bytes calldata data) external {
        uint256 before = 5;
        (bytes calldata tail, uint256 x) = _cut(data);
        total = x + tail.length + before; // cut
    }

    function _cut(bytes calldata data) internal pure returns (bytes calldata tail, uint256 x) {
        tail = data[4:];
        x = 7;
        uint256 z = 8;
        x = z; // in cut
    }

    function functionLocal() external {
        function(uint256) internal pure returns (uint256) f = _twice;
        uint256 y = 3;
        total = f(y); // function local
    }

    function functionParameter() external {
        total = _apply(_twice, 4);
    }

    function _apply(function(uint256) internal pure returns (uint256) f, uint256 n) internal pure returns (uint256 r) {
        uint256 k = 6;
        r = f(n) + k; // apply
    }

    function initializer(uint256 i) external {
        uint256 first = 1;
        Piece memory p = items[i]; // initializer
        total = p.square + first;
    }

    function _piece(uint256 i) internal view returns (Piece storage) {
        require(i > 5, "no piece"); // piece
        return pieces[i];
    }

    function storageInitializer(uint256 i) external {
        Piece storage s = _piece(i); // storage initializer
        s.kind = 1;
    }

    function setAndFail() external {
        total = 5;
        revert("undone");
    }

    function caught() external {
        try this.setAndFail() {} catch {}
        total = 5;
        balances[msg.sender] = 1; // after caught
    }

    function pay() external payable {
        require(msg.value == 1 ether); // pay
    }

    function noCode(bool ok) external view {
        require(msg.sender.code.length == 0);
        require(ok); // no code
    }

    function braces() external {
        string memory open = "{";
        uint256 y = 3;
        total = y + bytes(open).length; // braces
    }

    function afterBraces(uint256 q) external {
        uint256 w = q + 1;
        total = w; // after braces
    }

    function payable_(address payable to) external {
        address payable other = to;
        total = uint160(address(other)); // payable
    }

    function _sum(
        uint256 a, // 1) the first
        uint256 b // 2) the second {
    ) internal pure returns (uint256 r) {
        uint256 c = 602;
        r = a + b + c; // sum
    }

    /// Same as the function transfer(address who) of a token
    function comments() external {
        total = _sum(600, 601);
        /* it's } here */
        string memory s = "}";
        require(total == bytes(s).length, "not one"); // comments
    }

    function names() external returns (uint256 from) {
        uint256 error = 71;
        uint256 y = 34;
        from = error + y;
        total = from; // names
    }

    function ifFor(uint256 n) external {
        if (n > 0) for (uint256 i = 10; i < 11; i++) {
            uint256 y = 35;
            total = y + i; // if for
        }
    }

    function two() external pure returns (uint256, uint256) {
        return (901, 902);
    }

    function tryUnnamed(bool c) external {
        if (c) try this.two() returns (uint256, uint256 b) {
            uint256 y = 36;
            total = y + b; // try
        } catch (bytes memory) {
            uint256 y = 37;
            total = y;
        }
        uint256 z = 38;
        total = z; // after try
    }

    modifier around() {
        _;
        uint256 fee = 700;
        total = fee;
        _;
    }

    function aroundTwice() external around {
        uint256 y = 39;
        total = y; // around
    }

    modifier onlyRole(uint256 role) {
        require(role != 2, "role 2"); // role
        _;
    }

    function roles() external onlyRole(1) onlyRole(2) {
        total = 1;
    }

    function shadow(uint256 total) external {
        mapping(address => uint256) storage m = balances;
        m[msg.sender] = total;
        m[msg.sender] = 2; // shadow
    }

    function noAnswer(address to, int256 d) external {
        (bool ok, ) = to.call("");
        require(ok);
        require(d < 0); // no answer
    }

    function _left(uint256 a, uint256 b) internal pure returns (uint256 r, uint256 s) {
        uint256 c = 703;
        r = 704;
        s = c + a + b;
    }

    function leaves() external {
        (uint256 g, uint256 h) = _left(701, 702);
        for (uint256 i = 0; i < 3; i++) {
            uint256 k = 990;
            if (i == 1) continue;
            total = k + g + h;
        }
    }

    function next(uint256 i) external {
        Piece memory p = items[i + 1];
        total = p.square;
    }

    enum Result { ok, error, from }

    mapping(string => uint256) public byName;
    mapping(uint256 => mapping(uint256 => uint256)) public scores;

    function chance(uint256[] calldata ids) external {
        mapping(uint256 => uint256) storage mine = scores[1];
        uint256 length = ids.length;
        for (uint256 i = 0; i < length; i++) if (ids[i] > 1) {
            mine[ids[i]] = 1;
        }
        total = length; // chance
    }

    function led() external {
        total = _led(3, _twice, 4);
    }

    function _led(uint256 lead, function(uint256) internal pure returns (uint256) f, uint256 n) internal pure returns (uint256 r) {
        r = f(n) + lead; // led
    }

    function words() external {
        Result last = Result.error;
        byName["a[b"] = 66;
        total = Words.from(uint256(last)); // words
    }

    function mostOf(uint256 a) external {
        uint256 most = type(uint256).max;
        uint8 small = type(uint8).max;
        uint256 half = type(uint256).max / 2;
        total = a + most - small - half; // most
    }

    function wrapped() external {
        Id id = Id.wrap(-7);
        total = Id.unwrap(id) < 0 ? 1 : 2; // wrapped
    }

    struct Dollars { uint256 amount; uint256 $fee; }

    Dollars internal _dollars;

    function _at() internal pure returns (Dollars storage $) {
        assembly { $.slot := _dollars.slot }
    }

    function take$(uint256 a$) external {
        Dollars storage $ = _at();
        uint256 y = a$ + 1;
        $.amount = y;
        require(y == 1, "not one$"); // dollars
    }

    function refuses() external pure {
        revert("deep"); // deep
    }

    /// Hands a failure on, after some work.
    function handsOn() external {
        try this.refuses() {} catch (bytes memory reason) {
            uint256 sum;
            for (uint256 i = 0; i < 12; i++) sum += i;
            assembly { revert(add(reason, 32), mload(reason)) }
        }
    }
}
