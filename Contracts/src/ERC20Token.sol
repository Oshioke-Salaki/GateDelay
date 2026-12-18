// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title GateDelay ERC20 Token
/// @notice ERC20 with mint/burn, access control, and EIP-2612 permit
contract ERC20Token {
    // ── Metadata ──────────────────────────────────────────────────────────────
    string public name     = "GateDelay Token";
    string public symbol   = "GTD";
    uint8  public constant decimals = 18;

    // ── ERC20 state ───────────────────────────────────────────────────────────
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    // ── Access control ────────────────────────────────────────────────────────
    address public owner;
    mapping(address => bool) public minters;

    // ── EIP-2612 permit ───────────────────────────────────────────────────────
    bytes32 public immutable DOMAIN_SEPARATOR;
    // keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)")
    bytes32 public constant PERMIT_TYPEHASH =
        0x6e71edae12b1b97f4d1f60370fef10105fa2faae0126114a169c64845d6126c9;
    mapping(address => uint256) public nonces;

    // ── Checkpoints ───────────────────────────────────────────────────────────
    struct Checkpoint {
        uint256 fromBlock;
        uint256 balance;
    }
    mapping(address => Checkpoint[]) private checkpoints;

    // ── Events ────────────────────────────────────────────────────────────────
    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    event MinterAdded(address indexed minter);
    event MinterRemoved(address indexed minter);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    // ── Errors ────────────────────────────────────────────────────────────────
    error Unauthorized();
    error InsufficientBalance();
    error AllowanceExceeded();
    error ZeroAddress();
    error PermitExpired();
    error InvalidSignature();

    // ── Constructor ───────────────────────────────────────────────────────────
    constructor(uint256 initialSupply) {
        owner = msg.sender;
        minters[msg.sender] = true;

        DOMAIN_SEPARATOR = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes(name)),
                keccak256(bytes("1")),
                block.chainid,
                address(this)
            )
        );

        if (initialSupply > 0) {
            _mint(msg.sender, initialSupply * 10 ** decimals);
        }
    }

    // ── Modifiers ─────────────────────────────────────────────────────────────
    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier onlyMinter() {
        if (!minters[msg.sender]) revert Unauthorized();
        _;
    }

    // ── ERC20 core ────────────────────────────────────────────────────────────
    /// @notice Transfers.
    /// @param to Destination address for the transfer.
    /// @param value Value to set or process.
    /// @return True when the requested condition is met.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `ZeroAddress` if `to == address(0)` is true.
    function transfer(address to, uint256 value) public returns (bool) {
        if (to == address(0)) revert ZeroAddress();
        _transfer(msg.sender, to, value);
        return true;
    }

    /// @notice Approves.
    /// @param spender Address associated with spender.
    /// @param value Value to set or process.
    /// @return True when the requested condition is met.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `ZeroAddress` if `spender == address(0)` is true.
    function approve(address spender, uint256 value) public returns (bool) {
        if (spender == address(0)) revert ZeroAddress();
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    /// @notice Executes transferFrom.
    /// @param from Source address for the transfer.
    /// @param to Destination address for the transfer.
    /// @param value Value to set or process.
    /// @return True when the requested condition is met.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `ZeroAddress` if `to == address(0)` is true. `AllowanceExceeded` if `allowed !=
    ///     type(uint256).max` is true. `AllowanceExceeded` if `allowed < value` is true.
    function transferFrom(address from, address to, uint256 value) public returns (bool) {
        if (to == address(0)) revert ZeroAddress();
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            if (allowed < value) revert AllowanceExceeded();
            allowance[from][msg.sender] = allowed - value;
        }
        _transfer(from, to, value);
        return true;
    }

    // ── Mint / Burn ───────────────────────────────────────────────────────────
    /// @notice Mints.
    /// @param to Destination address for the transfer.
    /// @param amount Amount to process, in the relevant token units.
    /// @dev Access: Caller must be an authorized minter.
    /// @dev Reverts: `ZeroAddress` if `to == address(0)` is true.
    function mint(address to, uint256 amount) external onlyMinter {
        if (to == address(0)) revert ZeroAddress();
        _mint(to, amount);
    }

    /// @notice Burns.
    /// @param amount Amount to process, in the relevant token units.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    function burn(uint256 amount) external {
        _burn(msg.sender, amount);
    }

    /// @notice Executes burnFrom.
    /// @param from Source address for the transfer.
    /// @param amount Amount to process, in the relevant token units.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `AllowanceExceeded` if `allowed != type(uint256).max` is true.
    ///     `AllowanceExceeded` if `allowed < amount` is true.
    function burnFrom(address from, uint256 amount) external {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            if (allowed < amount) revert AllowanceExceeded();
            allowance[from][msg.sender] = allowed - amount;
        }
        _burn(from, amount);
    }

    // ── EIP-2612 Permit ───────────────────────────────────────────────────────
    /// @notice Executes permit.
    /// @param _owner Address associated with owner.
    /// @param spender Address associated with spender.
    /// @param value Value to set or process.
    /// @param deadline Latest timestamp at which the operation is valid.
    /// @param v Numeric v used by this operation.
    /// @param r Encoded data used for r.
    /// @param s Encoded data used for s.
    /// @dev Access: No caller-specific access restriction is imposed.
    /// @dev Reverts: `PermitExpired` if `block.timestamp > deadline` is true. `InvalidSignature` if
    ///     `recovered == address(0) || recovered != _owner` is true.
    function permit(
        address _owner,
        address spender,
        uint256 value,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        if (block.timestamp > deadline) revert PermitExpired();
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                DOMAIN_SEPARATOR,
                keccak256(abi.encode(PERMIT_TYPEHASH, _owner, spender, value, nonces[_owner]++, deadline))
            )
        );
        address recovered = ecrecover(digest, v, r, s);
        if (recovered == address(0) || recovered != _owner) revert InvalidSignature();
        allowance[_owner][spender] = value;
        emit Approval(_owner, spender, value);
    }

    // ── Access control ────────────────────────────────────────────────────────
    /// @notice Executes addMinter.
    /// @param minter Address associated with minter.
    /// @dev Access: Caller must be the contract owner.
    function addMinter(address minter) external onlyOwner {
        minters[minter] = true;
        emit MinterAdded(minter);
    }

    /// @notice Executes removeMinter.
    /// @param minter Address associated with minter.
    /// @dev Access: Caller must be the contract owner.
    function removeMinter(address minter) external onlyOwner {
        minters[minter] = false;
        emit MinterRemoved(minter);
    }

    /// @notice Executes transferOwnership.
    /// @param newOwner Address of the new owner.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: `ZeroAddress` if `newOwner == address(0)` is true.
    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    // ── Checkpoint queries ────────────────────────────────────────────────────
    /// @notice Returns the number of checkpoints recorded for `account`.
    function numCheckpoints(address account) external view returns (uint256) {
        return checkpoints[account].length;
    }

    /// @notice Returns the balance of `account` effective at or before `blockNumber`.
    /// @dev Returns 0 if no checkpoint exists at or before `blockNumber`.
    function getPriorBalance(address account, uint256 blockNumber) external view returns (uint256) {
        Checkpoint[] storage cps = checkpoints[account];
        uint256 len = cps.length;
        if (len == 0) return 0;
        if (cps[len - 1].fromBlock <= blockNumber) return cps[len - 1].balance;
        if (cps[0].fromBlock > blockNumber) return 0;

        uint256 low = 0;
        uint256 high = len - 1;
        while (low < high) {
            uint256 mid = (low + high + 1) / 2;
            if (cps[mid].fromBlock <= blockNumber) {
                low = mid;
            } else {
                high = mid - 1;
            }
        }
        return cps[low].balance;
    }

    // ── Internal helpers ──────────────────────────────────────────────────────
    function _transfer(address from, address to, uint256 value) internal {
        if (balanceOf[from] < value) revert InsufficientBalance();
        balanceOf[from] -= value;
        balanceOf[to]   += value;
        _writeCheckpoint(from, balanceOf[from]);
        _writeCheckpoint(to, balanceOf[to]);
        emit Transfer(from, to, value);
    }

    function _mint(address to, uint256 amount) internal {
        totalSupply     += amount;
        balanceOf[to]   += amount;
        _writeCheckpoint(to, balanceOf[to]);
        emit Transfer(address(0), to, amount);
    }

    function _burn(address from, uint256 amount) internal {
        if (balanceOf[from] < amount) revert InsufficientBalance();
        balanceOf[from] -= amount;
        totalSupply     -= amount;
        _writeCheckpoint(from, balanceOf[from]);
        emit Transfer(from, address(0), amount);
    }

    function _writeCheckpoint(address account, uint256 newBalance) internal {
        Checkpoint[] storage cps = checkpoints[account];
        uint256 len = cps.length;
        if (len > 0 && cps[len - 1].fromBlock == block.number) {
            cps[len - 1].balance = newBalance;
        } else {
            cps.push(Checkpoint({fromBlock: block.number, balance: newBalance}));
        }
    }
}
