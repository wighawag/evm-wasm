/**
 * Small contracts whose variables are easy to read from the wrong place. Reviewers wrote
 * most of them, to break the proof of `origin.rs`.
 *
 * `// @x=1,y=2` says what the variables hold at each stop on its line; `1|2` allows both.
 */
export interface Case {
	source: string;
	/** What the constructor is given. */
	given?: bigint[];
	calls?: `0x${string}`[];
	value?: bigint;
}

export const CASES: Record<string, Case> = {
	baseCtorModifier: {
		source: `pragma solidity >=0.8.20;
contract B { uint public s; modifier m(uint w) { s = w; _; }
  constructor(uint a) m(9) {
    s = a; // @a=11
  } }
contract T is B(11) { fallback() external {} }`,
	},
	bareModifierBefore: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s; uint lock;
  modifier guard { lock = 1; _; lock = 0; }
  modifier only(uint role) {
    require(role < 100); // @role=5|6
    _; }
  function f() internal guard only(5) { s = 1; }
  function g(uint a, uint b) internal guard only(6) { s = a + b; }
  fallback() external { f(); g(70, 80); } }`,
	},
	baseCtorModifier2: {
		source: `pragma solidity >=0.8.20;
contract B { uint public s; modifier m(uint w) { uint x = w; _; s = x; }
  constructor(uint a, uint b) m(9) {
    uint l = 5;
    s = a + b + l; // @a=11,b=12,l=5
  } }
contract T is B(11, 12) { fallback() external {} }`,
	},
	baseCtorModifier3: {
		source: `pragma solidity >=0.8.20;
contract B { uint public s; modifier m() { uint x = 9; _; s = x; }
  constructor(uint a) m {
    s = a; // @a=11
  } }
contract T is B { constructor(uint z) B(z + 1) { s = z; // @z=10
  } fallback() external {} }`,
		given: [10n],
	},
	c1: {
		source: `pragma solidity >=0.8.20;
contract A { uint public s; modifier m(uint w) { uint x = w; s = x; _; } }
contract C is A { constructor(uint a, uint b) m(9) {
    s = a; // @a=11,b=12
  } }
contract T is C(11, 12) { fallback() external {} }`,
	},
	baseCtorModifier4: {
		source: `pragma solidity >=0.8.20;
contract A { uint public q; constructor(uint k) { q = k; // @k=22
 } }
contract B is A { uint public s; modifier m() { uint x = 9; _; s = x; }
  constructor(uint a) A(a * 2) m {
    s = a; // @a=11
  } }
contract T is B { constructor(uint z) B(z + 1) { s = z; // @z=10
  } fallback() external {} }`,
		given: [10n],
	},
	qualifiedBefore: {
		source: `pragma solidity >=0.8.20;
contract B { uint public s; uint lock; modifier guard() { lock = 1; _; lock = 0; } }
contract T is B {
  modifier only(uint role) {
    require(role < 100); // @role=5|6
    _; }
  function f() internal B.guard only(5) { s = 1; }
  function g(uint a, uint b) internal B.guard only(6) { s = a + b; }
  fallback() external { f(); g(70, 80); } }`,
	},
	overcountConstFirst: {
		source: `pragma solidity >=0.8.20;
uint constant C = 100; uint constant K = 5; uint constant J = 6;
contract T { uint public s;
  modifier first(bool c) { if (c) { uint z = 9; _; s = z; } else { _; } }
  modifier only(uint role) {
    require(role < C); // @role=5
    _; }
  function f(uint a) internal first(false) only(K) { s = a; }
  fallback() external { f(77); } }`,
	},
	twoWordResult: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  modifier only(uint role) {
    require(role < 100); // @role=5
    _; }
  function f(uint a) internal only(5) returns (bytes calldata r) { s = a; r = msg.data; }
  fallback() external { f(77); } }`,
	},
	topCtorModifier: {
		source: `pragma solidity >=0.8.20;
contract A { uint public q; constructor(uint k) { q = k; // @k=22
 } }
contract T is A { uint public s; modifier m(uint w) { uint x = w; 
    s = x; // @x=9,w=9
    _; s = x; }
  constructor(uint a, uint b) A(a * 2) m(9) {
    s = a; // @a=11,b=12
    uint l = a;
    s = b; // @a=11,b=12,l=11
  } fallback() external {} }`,
		given: [11n, 12n],
	},
	twoWordResultTwo: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  modifier only(uint role, uint other) {
    require(role < 100 && other < 100); // @role=5,other=6
    _; }
  function f(uint a) internal only(5, 6) returns (bytes calldata r) { s = a; r = msg.data; }
  fallback() external { f(77); } }`,
	},
	functionResult: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s; function h() external {}
  modifier only(uint role, uint other) {
    require(role < 100 && other < 100); // @role=5,other=6
    _; }
  function f(uint a) internal only(5, 6) returns (function() external r) { s = a; r = this.h; }
  fallback() external { f(77); } }`,
	},
	sliceInModifier: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  modifier first() { bytes calldata d = msg.data[1:]; _; s = d.length; }
  modifier only(uint role, uint other) {
    require(role < 100 && other < 100); // @role=5,other=6
    _; }
  function f(uint a) internal first only(5, 6) { s = a; }
  fallback() external { f(77); } }`,
	},
	twoAroundIf: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  modifier k(uint v) { uint x = v; if (v == 1) { uint y = 8; _; s = y; } else { _; } 
    s = x; // @v=1|2
    for (uint i = 0; i < 2; i++) { uint y = i; _; 
      s = y; // @v=1|2
    } }
  function f(uint a) internal k(a) returns (uint r) { uint l = a; r = l * 3;
    s = l; // @a=1|2
    if (a == 1) s = r; 
  }
  fallback() external { f(1); f(2); } }`,
	},
	mappingInModifier: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s; mapping(uint => uint) mm;
  modifier first() { mapping(uint => uint) storage d = mm; _; d[1] = 2; }
  modifier only(uint role, uint other) {
    require(role < 100 && other < 100); // @role=5,other=6
    _; }
  function f(uint a) internal first() only(5, 6) { s = a; }
  fallback() external { f(77); } }`,
	},
	c2: {
		source: `pragma solidity >=0.8.20;
contract A { uint public s; modifier m(uint w) { uint x = w; s = x; _; } }
contract C is A { constructor(uint a, uint b) m(9) { uint l = b;
    s = a; // @a=11,b=12,l=12
  } }
contract T is C(11, 12) { fallback() external {} }`,
	},
	bodyAfterPlaceholders: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  modifier k(uint v) { uint x = v; if (v == 1) { uint y = 8; _; s = y; } else { _; } }
  function f(uint a) internal k(a) returns (uint r) { uint l = a + 10; uint n = a + 20;
    if (a == 1) 
      s = l; // @a=1,l=11,n=21,r=0
    if (a == 2) 
      s = l; // @a=2,l=12,n=22,r=0
  }
  fallback() external { f(1); f(2); } }`,
	},
	twoPlaceholders: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  modifier first(bool c) { if (c) { _; } else { uint z = 9; _; s = z; } }
  modifier only(uint role, uint other) {
    require(role < 100 && other < 100); // @role=5,other=6
    _; }
  function f(uint a) internal first(false) only(5, 6) { s = a; }
  fallback() external { f(77); } }`,
	},
	constFirst: {
		source: `pragma solidity >=0.8.20;
uint constant C = 100; uint constant K = 5; uint constant J = 6;
contract T { uint public s;
  modifier only(uint role, uint other) {
    require(role < C && other < C); // @role=5,other=6
    _; }
  function f(uint a) internal only(K, J) returns (uint r) { s = a; r = 1; }
  function g(uint a) internal only(5, J) { s = a; }
  function h() internal only(K, 6) { s = 1; }
  fallback() external { f(77); g(78); h(); } }`,
	},
	c3: {
		source: `pragma solidity >=0.8.20;
contract A { uint public s; constructor(uint p) { s = p; } modifier m(uint w) { uint x = w; s = x; _; } }
contract C is A { constructor(uint a, uint b) m(9) A(a) { uint l = b;
    s = a; // @a=11,b=12,l=12
  } }
contract T is C(11, 12) { fallback() external {} }`,
	},
	overriddenBare: {
		source: `pragma solidity >=0.8.20;
contract B { uint public s; modifier first() virtual { uint z = 9; _; s = z; } }
contract T is B {
  modifier first override { s = 3; _; }
  modifier only(uint role, uint other) {
    require(role < 100 && other < 100); // @role=5,other=6
    _; }
  function f(uint a) internal first only(5, 6) { s = a; }
  fallback() external { f(77); } }`,
	},
	sameTwiceLocal: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  modifier m(uint v) { uint x = v * 2;
    s = x + v; // @x=2|4,v=1|2
    _; }
  modifier n(uint v) { uint x = v * 2;
    if (v == 1) s = x; // @x=2|4
    else s = 
      x + v; // @x=4,v=2
    _; }
  function f(uint a) internal m(1) m(2) { s = a; }
  function g(uint a) internal n(1) n(2) { s = a; }
  fallback() external { f(77); g(78); } }`,
	},
	bareThenRole: {
		source: `pragma solidity >=0.8.20;
uint constant C = 100; uint constant K = 5; uint constant J = 6;
contract T { uint public s; uint lock;
  modifier guard { require(lock < C); lock = 1; _; lock = 0; }
  modifier only(uint role) {
    require(role < C); // @role=5
    _; }
  function f(uint a) external guard only(K) returns (uint r) { s = a; r = 1; }
  function g(uint a, uint b) external guard only(K) { s = a + b; }
  fallback() external { this.f(4); this.g(70, 80); } }`,
	},
	c4: {
		source: `pragma solidity >=0.8.20;
contract A { uint public s; constructor(uint p) { s = p; } modifier m(uint w) { uint x = w; s = x; _; } }
contract C is A { constructor(uint a, uint b) A(a) m(9) { uint l = b;
    s = a; // @a=11,b=12,l=12
  } }
contract T is C(11, 12) { fallback() external {} }`,
	},
	inlinedModifier: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  modifier m(uint v) { uint x = v;
    if (v == 0) s = x; 
    s = x + v;
    _; }
  modifier k(uint v) { uint x = v + 1;
    s = x; // @x=2|21,v=1|20
    _; }
  function g() internal k(20) { s = 7; }
  function f(uint a) internal k(1) { s = a; g(); }
  fallback() external { f(77); } }`,
	},
	recursionModifier: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  modifier k(uint v) { uint x = v + 1; s = x; _; }
  function f(uint a) internal k(a) returns (uint r) { 
    r = a * 10;
    if (a > 0) {
      uint q = f(a - 1);
      s = q; // @a=1|2|3,r=10|20|30
      if (a == 1)
        s = r + q; // @a=1,r=10,q=0
      if (a == 2)
        s = r + q; // @a=2,r=20,q=10
    }
    if (a == 0)
      s = r; // @a=0,r=0
  }
  fallback() external { f(3); } }`,
	},
	mappingParam: {
		source: `pragma solidity >=0.8.20;
uint constant C = 100; uint constant K = 5; uint constant J = 6;
contract T { uint public s; mapping(uint => uint) mm;
  function f(uint a, mapping(uint => uint) storage m, uint b) internal {
    m[1] = a + b; // @a=11,b=22
  }
  function g(uint a, function(uint, uint) internal h, uint b) internal {
    s = a + b; // @a=11,b=22
  }
  function q(uint, uint) internal {}
  fallback() external { f(11, mm, 22); g(11, q, 22); } }`,
	},
	nestedFunctionParam: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  function h(function() external) internal pure {}
  function f(uint a, function(function() external) internal pure g, uint b) internal {
    s = a + b; // @a=11,b=22
  }
  fallback() external { f(11, h, 22); } }`,
	},
	c5: {
		source: `pragma solidity >=0.8.20;
contract A { uint public s; modifier m(uint w) { uint x = w; s = x; _; } }
contract C is A { constructor(uint8 a, uint b) m(9) { 
    s = a; // @a=11,b=12
  } }
contract T is C(11, 12) { constructor(uint n) { s = n; } fallback() external {} }`,
		given: [3n],
	},
	functionArrayParam: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  function f(uint a, function() external[] memory g, uint b) internal {
    s = a + b + g.length; // @a=11,b=22
  }
  fallback() external { f(11, new function() external[](3), 22); } }`,
	},
	c6: {
		source: `pragma solidity >=0.8.20;
contract A { uint public s; modifier m(uint w) { uint x = w; s = x; _; } }
contract C is A { constructor(uint a, uint b) m(9) { 
    s = a; // @a=11,b=12
  } }
contract T is C { constructor(uint n) C(n, n + 1) { s = n; } fallback() external {} }`,
		given: [11n],
	},
	c7: {
		source: `pragma solidity >=0.8.20;
contract A { uint public s; modifier m(uint w) { s = w; _; } }
contract C is A { constructor(uint a) m(9) { 
    s = a; // @a=11
  } }
contract T is C { constructor(uint n) C(n) { s = n; } fallback() external {} }`,
		given: [11n],
	},
	c8: {
		source: `pragma solidity >=0.8.20;
contract A { uint public s; constructor(uint p) { s = p; } modifier m(uint w) { s = w; _; } }
contract C is A { constructor(uint a) A(a) m(9) { 
    s = a; // @a=11
  } }
contract T is C(11) { fallback() external {} }`,
	},
	c9: {
		source: `pragma solidity >=0.8.20;
contract A { uint public s; constructor(uint p) { s = p; } }
abstract contract B is A { constructor(uint t) A(t) { s = t; } }
contract C is B { modifier m(uint w) { s = w; _; } constructor(uint a) m(9) B(a) { 
    s = a; // @a=11
  } }
contract T is C(11) { fallback() external {} }`,
	},
	c10: {
		source: `pragma solidity >=0.8.20;
abstract contract A { uint public s; constructor(uint k, uint j) { uint l = k; { uint l2 = 4; s = l2; }
    s = l; // @k=1,j=2,l=1
    if (l == 1) { s = 7; }
    s = j; // @k=1,j=2,l=1
 } }
abstract contract B is A { constructor(uint a, uint b) { uint l = a; { uint l2 = 4; s = l2; } for (uint i; i < 2; i++) s = i;
    s = l; // @a=3,b=4,l=3
 } }
contract T is B { constructor(uint z) A(1, 2) B(3, 4) { s = z; // @z=10
  } fallback() external {} }`,
		given: [10n],
	},
	c11: {
		source: `pragma solidity >=0.8.20;
abstract contract A { uint public s; 
  constructor(uint a, function(function() external) internal g, uint b) {
    s = a + b; // @a=11,b=12
  } }
function h(function() external) {}
contract T is A { constructor(uint z) A(11, h, 12) { s = z; } fallback() external {} }`,
		given: [10n],
	},
	c12: {
		source: `pragma solidity >=0.8.20;
contract A { uint public s; 
  constructor(uint a, function() external[] memory g, uint b) {
    s = a + b; // @a=11,b=12
  } }
contract T is A { constructor(uint z) A(11, new function() external[](2), 12) { s = z; } fallback() external {} }`,
		given: [10n],
	},
	c13: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s; 
  constructor(uint a, function() external[] memory g, uint b) {
    s = a + b; // @a=11,b=12
  } fallback() external {} }`,
		given: [11n, [], 12n],
	},
	inlineShadow: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s; uint public x = 77;
  function sh2() private { uint x = 5;
      s = x; // @x=5
  }
  fallback() external { sh2(); } }`,
	},
	inlineTwice: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  modifier j(uint v) { uint x = v; assembly { 
      let k := 1
      sstore(v, x) // @v=1|20,x=1|20
    } _; }
  function h() private j(20) { }
  function i() private j(1) { h(); }
  fallback() external { i(); } }`,
	},
	priorValue: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s; function g(uint a) internal returns (uint) { s = a; return a; }
  function f() internal { 
    uint x = 
      g(5);
    for (uint i = 
      g(3); i < 4; i++) { uint k = 
        g(i); s = k; }
    (uint a, 
      uint b) = (g(1), 
        g(2));
    uint d = a > 0 
       ? g(8) 
       : g(9);
    uint e;
    e = g(4);
    unchecked { uint z = 
       g(3); s = z; }
    s = b + x + d; }
  fallback() external { f(); } }`,
	},
	bareConstFirst: {
		source: `pragma solidity >=0.8.20;
uint constant C = 100;
contract T { uint public s; modifier guard { s = 1; _; }
  modifier only(uint role) { 
    require(role < C); // @role=5
    _; }
  function f() internal guard only(5) { s = 2; } fallback() external { f(); } }`,
	},
	recursionReturnBare: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  modifier guard { s = 1; _; s = 2; }
  modifier k(uint v) { uint x = v + 1; 
    s = x; // @v=0|1|2|3,x=1|2|3|4
    _; 
    s = x; // @v=0|1|2|3,x=1|2|3|4
    }
  function f(uint a) internal guard k(a) returns (uint r) { 
    r = a * 10;
    if (a > 0) {
      uint q = f(a - 1);
      s = q; // @a=1|2|3,r=10|20|30
      if (a == 1)
        s = r + q; // @a=1,r=10,q=0
      if (a == 2)
        s = r + q; // @a=2,r=20,q=10
      if (a == 3)
        s = r + q; // @a=3,r=30,q=20
    }
    if (a == 0)
      s = r; // @a=0,r=0
  }
  fallback() external { f(3); } }`,
	},
	returnRecursion: {
		source: `pragma solidity >=0.8.20;
uint constant C = 100;
contract T { uint public s; modifier g { s = 1; _; s = 2; }
  function f(uint n) internal g returns (uint r) { uint l = n; if (n == 2) r = 50; if (n > 0) { f(n - 1); }
    if (n == 0)
      s = r; // @n=0,r=0,l=0
    if (n == 2)
      s = r; // @n=2,r=50,l=2
    r = n; }
  fallback() external { f(2); } }`,
	},
	nameless: {
		source: `pragma solidity >=0.8.20;
uint constant C = 100;
contract T { uint public s;
  function f(uint a, uint) internal { uint l = a;
    s = l; // @a=1,l=1
  }
  function g(function() external, uint a, bytes calldata, function(uint) external returns (uint) cb, uint b) internal { uint l = a;
    s = l; // @a=1,b=2,l=1
  }
  function e(uint) external returns (uint) { return 1; } function e2() external {}
  fallback() external { f(1, 2); g(this.e2, 1, msg.data, this.e, 2); } }`,
	},
	asmStop: {
		source: `pragma solidity >=0.8.20;
uint constant C = 100;
contract T { uint public s;
  function f(uint a) internal returns (uint r) { uint l = a + 1; assembly { let q := 8 for { let i := 0 } lt(i, 2) { i := add(i, 1) } { let w := i
        sstore(i, w) // @a=1,l=2,r=0
        if eq(i, 1) { l := 44 
          sstore(i, w) // @a=1,l=44,r=0
          stop() } } }
    s = l; }
  fallback() external { f(1); } }`,
	},
	selfDelegate: {
		source: `pragma solidity >=0.8.20;
uint constant C = 100;
contract T { uint public s;
  function go(uint n) public returns (uint r) { uint l = n * 3; if (n > 0) { (bool ok, ) = address(this).delegatecall(abi.encodeCall(this.go, (n - 1))); r = ok ? 9 : 8; }
    if (n == 0) 
      s = l; // @n=0,l=0,r=0
    if (n == 1) 
      s = l; // @n=1,l=3,r=9
  }
  fallback() external { go(1); } }`,
	},
	recursionArg: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  modifier k(uint v) { uint x = v + 1;
    if (v == 100) 
      s = x; // @v=100,x=101
    if (v == 200) 
      s = x; // @v=200,x=201
    _; 
    if (v == 100) 
      s = x; // @v=100,x=101
    if (v == 200) 
      s = x; // @v=200,x=201
    }
  function g(uint n) internal k(100) returns (uint) { s = n; return 200; }
  function f(uint a, uint b) internal k(g(a)) returns (uint r, uint z) { 
    r = a; z = b;
    s = r; // @a=7,b=8,r=7,z=8
  }
  fallback() external { f(7, 8); g(1); f(7, 8); } }`,
	},
	modLoops: {
		source: `pragma solidity >=0.8.20;
uint constant C = 100;
contract T { uint public s;
  modifier m(uint v) { uint p = v; for (uint i = 0; i < 2; i++) { uint q = i + p; if (i == 1) {
        s = q; // @v=5,p=5,i=1,q=6
        _; continue; }
      _;
      s = q; // @v=5,p=5,i=0,q=5
    } }
  modifier n(uint v) { v = v + 1; 
    s = v; // @v=8
    _; 
    s = v; // @v=8
  }
  function f(uint a) internal m(5) n(7) returns (uint r) { uint l = a; a = 60; r += 1; if (l == 3) return r + 1;
    s = 1; }
  function deep(uint a) internal n(7) returns (uint r) { uint l = a; f(l); 
    s = l; // @a=4,l=4,r=0
    r = a; }
  fallback() external { deep(4); deep(4); } }`,
	},
	funcParamMod: {
		source: `pragma solidity >=0.8.20;
uint constant C = 100;
contract T { uint public s;
  modifier only(uint x, function() internal cb, uint y) { 
    s = x + y; // @x=1,y=2
    _; }
  modifier two(uint z) { 
    s = z; // @z=3
    _; }
  function cbk() internal {}
  function f() internal only(1, cbk, 2) two(3) { s = 1; } fallback() external { f(); } }`,
	},
	inlinedNested: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  modifier k(uint v) { uint x = v + 1;
    s = x; // @x=2|21,v=1|20
    _; }
  modifier j(uint v) { uint x = v + 1; assembly { sstore(1, x) 
      sstore(2, x) // @x=2|21,v=1|20
    } _; }
  function g() internal k(20) { }
  function h() internal j(20) { }
  function f() internal k(1) { g(); }
  function i() internal j(1) { h(); }
  fallback() external { f(); i(); } }`,
	},
	inlinedOnce: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  modifier j(uint v) { uint x = v; assembly { 
      sstore(v, x) // @x=1|20,v=1|20
    } _; }
  function h() private j(20) { }
  function i() private j(1) { h(); }
  function i2(uint a, uint b) private j(1) { h(); s = a + b; }
  fallback() external { i(); i2(3,4); } }`,
	},
	ctors: {
		source: `pragma solidity >=0.8.20;
contract A { uint public s; constructor(uint p, uint q) { uint l = p + q;
    s = l; // @p=11,q=22,l=33
  } }
abstract contract B is A { modifier m(uint w) { uint x = w; 
    s = x; // @w=6|9,x=6|9
    _; }
  constructor(uint8 t, uint u) A(u, uint(t) * 2) m(6) { uint l = t;
    s = l + u; // @t=11,u=11,l=11
  } }
contract C is B { uint z = ff(4);
  function ff(uint c) internal returns (uint r) { uint d = c + 1; r = d;
    s = d; // @c=4,d=5,r=5
  }
  constructor(uint8 a, uint b) m(9) B(a, b) { uint l = b;
    s = l; // @a=11,b=11,l=11
    l = ff(4); 
    s = a; // @a=11,b=11,l=5
  } }
contract T is C(11, 11) { constructor(uint n) { uint8 e = 1;
    s = n + e; // @n=3,e=1
  } fallback() external {} }`,
		given: [3n],
	},
	ctorTwice: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  modifier n(uint v) { uint x = v * 2;
    if (v == 1) s = x;
    else s = 
      x + v; // @x=4,v=2
    _; }
  constructor(uint a) n(1) n(2) { 
    s = a; // @a=3
  } fallback() external {} }`,
		given: [3n],
	},
	flow: {
		source: `pragma solidity >=0.8.20;
struct P { uint a; uint b; }
type U is uint256; function add(U a, U b) pure returns (U c) { uint t = U.unwrap(a) + U.unwrap(b); 
  c = U.wrap(t); // @a=3,b=4,t=7,c=0
}
using {add as +} for U global;
function free(uint a, uint) pure returns (uint b, uint) { uint c = a + 1; { uint c2 = c; c = c2 + 1; }
  b = c; // @a=1,b=0,c=3
  return (b, 
    c); // @a=1,b=3,c=3
}
contract T { uint public s; uint x = 77;
  function e(uint v) external pure returns (uint, string memory) { require(v < 5, "big"); return (v, "ok"); }
  function sh() internal {
    s = x; // @x=77
    uint x = 1;
    s = x; // @x=1
    { uint x = 2;
      s = x; // @x=2
      { uint y = 3; uint x = 4;
        s = x + y; // @x=4,y=3
      }
      s = x; // @x=2
    }
    s = x; // @x=1
    for (uint x = 10; x < 11; x++) 
      s = x; // @x=10
    s = x; // @x=1
    for (uint x = 20; x < 21; x++) { uint k = x; if (k == 20) continue;
      s = k; }
    s = x; // @x=1
  }
  function sh2() internal {
    { uint x = 5;
      s = x; // @x=5
    }
    s = x; // @x=77
    uint z = x;
    s = z; // @x=77,z=77
  }
  function loops(uint n) internal returns (uint t) {
    for (uint i = 0; i < n; i++) { uint a = i * 2; uint j = 0;
      do { uint b = a + j; j++; if (b == 1) continue; if (b == 3) break;
        if (i == 0) 
         s = b; // @i=0,a=0,b=0|2
      } while (j < 3);
      if (i == 0)
        s = j; // @i=0,a=0,j=3,t=0
      if (i == 1)
        s = j; // @i=1,a=2,j=2,t=3
      t += j; if (i == 2) { uint c = 9; if (j > 0) 
        return t + 
         c; // @i=2,a=4,j=3,c=9
      } }
  }
  function trys() internal {
    uint a = 1;
    try this.e(4) returns (uint v, string memory w) { uint l = 8;
      s = v + l; // @a=1,v=4,w="ok",l=8
    } catch { s = 1; }
    try this.e(9) returns (uint v, string memory w) { s = v; } catch Error(string memory why) { uint l = 8;
      s = l; // @a=1,l=8,why="big"
    } catch (bytes memory low) { s = low.length; }
    uint b = 2;
    s = b; // @a=1,b=2
  }
  function asmb(uint p) internal returns (uint r) { uint q = p; uint keep = 6;
    assembly { function g(a) -> z { if a { z := 5 
         leave } z := 7 } let k := g(p) q := add(k, g(0)) let k2 := 3 p := k2 }
    s = q; // @q=12,p=3,keep=6,r=0
    p = 50; (p, q) = (q, p); 
    s = q; // @q=50,p=12,keep=6
    r = 4; delete keep;
    s = q; // @q=50,p=12,keep=0,r=4
  }
  function slices(bytes calldata d, uint a, function(uint) external pure returns (uint, string memory) fe, uint b) internal { bytes calldata d2 = d[1:]; uint c = d2.length; 
    s = c; // @a=1,b=2,c=3
  }
  function un(uint, uint a, bytes calldata, uint b, uint) internal returns (uint, uint r, uint) { 
    s = a; // @a=2,b=4,r=0
    r = a; uint c = b;
    s = c; // @a=2,b=4,r=2,c=4
  }
  function o1(uint a) internal { s = a; }
  function o(uint a) internal { uint l = a; 
    s = l; // @a=1,l=1
  }
  function o(uint a, uint b) internal { uint l = a; o(1); function(uint) internal[2] memory fs; fs[0] = o1; fs[0](1); uint m = b;
    s = l; // @a=5,b=6,l=5,m=6
  }
  function tup() internal { (uint a, , uint b) = (1, 2, 3); (uint c,) = (7, 8); P memory p = P(1, 2); (uint d, uint e2) = (b, a); 
    s = d; // @a=1,b=3,c=7,d=3,e2=1
  }
  function rec(uint n) internal returns (uint r) { uint l = n * 2; if (n > 0) { uint i = rec(n - 1); r = i + l; } 
    if (n == 0) s = l; // @n=0|1|2,l=0|2|4,r=0|2|6
    if (n == 2)
      s = l; // @n=2,l=4,r=6
  }
  fallback(bytes calldata inp) external returns (bytes memory outp) { uint z = inp.length; 
    s = z; // @z=4
    sh(); sh2(); loops(3); trys(); asmb(1); slices(inp, 1, this.e, 2); un(1, 2, inp, 4, 5); o(5, 6); tup(); rec(2); free(1, 2); U.wrap(3) + U.wrap(4);
    s = z; // @z=4
    outp = "x"; } }`,
	},
	spacedArray: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  function f(uint a, uint[ ] calldata g, uint b) public {
    s = a + b + g.length; // @a=11,b=22
  }
  fallback() external { } }`,
		calls: [
			'0x975af906000000000000000000000000000000000000000000000000000000000000000b00000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000016000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000002',
		],
	},
	unlistedLocal: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s; uint public cb = 42; mapping(uint=>uint) mm; uint public q = 43;
  function h() internal {}
  function f() internal { function() internal cb = h; mapping(uint=>uint) storage q = mm;
    cb(); q[1] = 2; // @cb=LOCALPOINTER,q=LOCALPOINTER
  }
  fallback() external { f(); } }`,
	},
	tryUnnamed: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s; function e() external returns (uint) { return 9; }
  modifier first() { try this.e() returns (uint) { _; } catch { } }
  modifier only(uint role, uint other) {
    require(role < 100 && other < 100); // @role=5,other=6
    _; }
  function f(uint a) internal first only(5, 6) { s = a; }
  fallback() external { f(77); } }`,
	},
	callGivenTwice: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  function q() internal pure returns (uint) { return 20; }
  modifier m(uint v) {
    s = v;
    if (v == 20)
      s = 3; // @v=20
    _; }
  function f() internal m(1) m(q()) { s = 5; }
  fallback() external { f(); } }`,
	},
	readTwoKinds: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s; uint public q = 43; function h() internal {}
  function f() internal { { uint q = 1; s = q; }
    function() internal q = h;
    q(); // @q=unlisted
  }
  fallback() external { f(); } }`,
	},
	textGiven: {
		source: `pragma solidity >=0.8.20;
contract T { uint public s;
  modifier m(uint u, string memory v) {
    s = 1; // @u=9,v="hey"
    _; }
  function f(uint a) internal m(9, "hey") returns (bytes calldata r) { s = a; r = msg.data; }
  fallback() external { f(4); } }`,
	},
	textGivenToBase: {
		source: `pragma solidity >=0.8.20;
function h() {}
contract B { uint public s; modifier m(function() internal g) { g(); _; }
  constructor(string memory a, uint b) m(h) {
    s = b; // @a="hey",b=2
  } }
contract T is B("hey", 2) { constructor(uint z) { s = z; } fallback() external {} }`,
		given: [3n],
	},
	baseReadsConstant: {
		source: `pragma solidity >=0.8.20;
uint constant K = 100;
contract A { uint public s; modifier m(uint w) { uint x = w; s = x; _; }
  constructor(uint k, uint j) m(7) { s = k + j; } }
contract B is A { constructor(uint p) A(4, 5) { s = p; } }
contract C is B { constructor(uint a) m(8) B(6) {
    if (a < K) s = 1; // @a=11
  } }
contract T is C { constructor(uint z) C(z) { s = z; } fallback() external {} }`,
		given: [11n],
	},
};
