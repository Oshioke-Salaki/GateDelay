// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "../src/CircuitBreaker.sol";

/// @notice Deploy CircuitBreaker, optionally delegate roles and tune configuration
///         parameters, then write a JSON artifact.
///
/// # Minimal deploy (deployer holds all three roles, default config)
///   forge script script/DeployCircuitBreaker.s.sol:DeployCircuitBreaker \
///     --rpc-url $RPC_URL --broadcast --sig "run()"
///
/// # Deploy + delegate roles + tune config in one broadcast
///   forge script script/DeployCircuitBreaker.s.sol:DeployCircuitBreakerWithSetup \
///     --rpc-url $RPC_URL --broadcast
///
/// # Read-only verification
///   forge script script/DeployCircuitBreaker.s.sol:VerifyCircuitBreaker \
///     --rpc-url $RPC_URL --sig "run()"
///
/// # Required env vars
///   PRIVATE_KEY                     – deployer private key (hex, 0x-prefixed)
///
/// # Optional env vars (DeployCircuitBreakerWithSetup)
///   CB_BREAKER_ADDRESS              – address to grant BREAKER_ROLE (besides deployer)
///   CB_MONITOR_ADDRESS              – address to grant MONITOR_ROLE (besides deployer)
///   CB_REVOKE_DEPLOYER_BREAKER      – "true" to revoke BREAKER_ROLE from deployer after grant
///   CB_REVOKE_DEPLOYER_MONITOR      – "true" to revoke MONITOR_ROLE from deployer after grant
///   CB_FAILURE_THRESHOLD            – absolute failure count before tripping (default: 5)
///   CB_FAILURE_RATE_THRESHOLD       – failure-rate % before tripping, 1-100 (default: 50)
///   CB_RECOVERY_TIMEOUT             – seconds before a recovery attempt is allowed (default: 3600)
///   CB_HEALTH_CHECK_WINDOW          – health-check window in seconds (default: 86400)
///
/// # Verification env vars
///   CIRCUIT_BREAKER_ADDRESS         – deployed CircuitBreaker to verify
contract DeployCircuitBreaker is Script {
    function run() external returns (CircuitBreaker circuitBreaker) {
        uint256 deployerPrivateKey = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(deployerPrivateKey);

        vm.startBroadcast(deployerPrivateKey);
        circuitBreaker = new CircuitBreaker();
        vm.stopBroadcast();

        console.log("--- CircuitBreaker Deployment ---");
        console.log("Address                  :", address(circuitBreaker));
        console.log("Admin / Breaker / Monitor:", deployer);
        console.log("Chain ID                 :", block.chainid);
        console.log("Failure threshold        :", circuitBreaker.failureThreshold());
        console.log("Failure rate threshold % :", circuitBreaker.failureRateThreshold());
        console.log("Recovery timeout (s)     :", circuitBreaker.recoveryTimeout());
        console.log("Health check window (s)  :", circuitBreaker.healthCheckWindow());

        _writeArtifact(circuitBreaker, deployer);
    }

    function _writeArtifact(CircuitBreaker cb, address admin) internal {
        string memory json = '{"contractName":"CircuitBreaker"';
        json = string.concat(json, ',"address":"',              vm.toString(address(cb)), '"');
        json = string.concat(json, ',"admin":"',                vm.toString(admin),       '"');
        json = string.concat(json, ',"chainId":',               vm.toString(block.chainid));
        json = string.concat(json, ',"failureThreshold":',      vm.toString(cb.failureThreshold()));
        json = string.concat(json, ',"failureRateThreshold":', vm.toString(cb.failureRateThreshold()));
        json = string.concat(json, ',"recoveryTimeout":',       vm.toString(cb.recoveryTimeout()));
        json = string.concat(json, ',"healthCheckWindow":',     vm.toString(cb.healthCheckWindow()));
        json = string.concat(json, '}');
        string memory path = string.concat(
            "deployments/",
            vm.toString(block.chainid),
            "/CircuitBreaker.json"
        );
        vm.writeFile(path, json);
        console.log("Artifact                 :", path);
    }
}

/// @notice Extended deploy: deploys CircuitBreaker, delegates BREAKER_ROLE and
///         MONITOR_ROLE to specified addresses, optionally strips those roles from
///         the deployer, and tunes all four configuration parameters — all inside
///         a single broadcast.
///
///         Role-separation model:
///           • BREAKER_ROLE  – accounts that can call triggerBreak() / attemptRecovery()
///           • MONITOR_ROLE  – accounts (backend health monitors) that call recordSuccess()
///                             / recordFailure()
///           • DEFAULT_ADMIN_ROLE – accounts that can grant/revoke roles and change config
///
///         By default, the deployer holds all three after construction. Set
///         CB_REVOKE_DEPLOYER_BREAKER / CB_REVOKE_DEPLOYER_MONITOR to "true" to
///         hand those operational roles exclusively to the specified service accounts.
contract DeployCircuitBreakerWithSetup is Script {
    struct Setup {
        address breakerAccount;
        address monitorAccount;
        bool revokeDeployerBreaker;
        bool revokeDeployerMonitor;
        uint256 failureThreshold;
        uint256 failureRateThreshold;
        uint256 recoveryTimeout;
        uint256 healthCheckWindow;
    }
    function run() external returns (CircuitBreaker circuitBreaker) {
        uint256 deployerPrivateKey = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(deployerPrivateKey);

        Setup memory setup;

        // ── Role delegation config ────────────────────────────────────────────
        setup.breakerAccount = vm.envOr("CB_BREAKER_ADDRESS", address(0));
        setup.monitorAccount = vm.envOr("CB_MONITOR_ADDRESS", address(0));
        setup.revokeDeployerBreaker = vm.envOr("CB_REVOKE_DEPLOYER_BREAKER", false);
        setup.revokeDeployerMonitor = vm.envOr("CB_REVOKE_DEPLOYER_MONITOR", false);

        // ── Configuration tuning ─────────────────────────────────────────────
        // Defaults mirror the CircuitBreaker constructor defaults.
        setup.failureThreshold = vm.envOr("CB_FAILURE_THRESHOLD",      uint256(5));
        setup.failureRateThreshold = vm.envOr("CB_FAILURE_RATE_THRESHOLD",  uint256(50));
        setup.recoveryTimeout = vm.envOr("CB_RECOVERY_TIMEOUT",        uint256(1 hours));
        setup.healthCheckWindow = vm.envOr("CB_HEALTH_CHECK_WINDOW",     uint256(24 hours));

        // ── Input validation (pre-flight) ────────────────────────────────────
        require(setup.failureThreshold > 0,
            "DeployCircuitBreaker: CB_FAILURE_THRESHOLD must be > 0");
        require(setup.failureRateThreshold > 0 && setup.failureRateThreshold <= 100,
            "DeployCircuitBreaker: CB_FAILURE_RATE_THRESHOLD must be 1-100");
        require(setup.recoveryTimeout > 0,
            "DeployCircuitBreaker: CB_RECOVERY_TIMEOUT must be > 0");
        require(setup.healthCheckWindow > 0,
            "DeployCircuitBreaker: CB_HEALTH_CHECK_WINDOW must be > 0");

        // Revoking the deployer's operational role only makes sense when a
        // dedicated account is also being granted that role.
        require(
            !setup.revokeDeployerBreaker || setup.breakerAccount != address(0),
            "DeployCircuitBreaker: cannot revoke deployer BREAKER_ROLE without CB_BREAKER_ADDRESS"
        );
        require(
            !setup.revokeDeployerMonitor || setup.monitorAccount != address(0),
            "DeployCircuitBreaker: cannot revoke deployer MONITOR_ROLE without CB_MONITOR_ADDRESS"
        );

        // ── Broadcast ─────────────────────────────────────────────────────────
        vm.startBroadcast(deployerPrivateKey);

        circuitBreaker = new CircuitBreaker();

        // Delegate BREAKER_ROLE
        if (setup.breakerAccount != address(0)) {
            circuitBreaker.grantBreakerRole(setup.breakerAccount);
        }
        if (setup.revokeDeployerBreaker) {
            circuitBreaker.revokeBreakerRole(deployer);
        }

        // Delegate MONITOR_ROLE
        if (setup.monitorAccount != address(0)) {
            circuitBreaker.grantMonitorRole(setup.monitorAccount);
        }
        if (setup.revokeDeployerMonitor) {
            circuitBreaker.revokeMonitorRole(deployer);
        }

        // Tune configuration — only call setters when the value differs from
        // the constructor default to avoid unnecessary gas + events.
        if (setup.failureThreshold != 5) {
            circuitBreaker.setFailureThreshold(setup.failureThreshold);
        }
        if (setup.failureRateThreshold != 50) {
            circuitBreaker.setFailureRateThreshold(setup.failureRateThreshold);
        }
        if (setup.recoveryTimeout != 1 hours) {
            circuitBreaker.setRecoveryTimeout(setup.recoveryTimeout);
        }
        if (setup.healthCheckWindow != 24 hours) {
            circuitBreaker.setHealthCheckWindow(setup.healthCheckWindow);
        }

        vm.stopBroadcast();

        // ── Logging ───────────────────────────────────────────────────────────
        console.log("--- CircuitBreaker Deployment (with setup) ---");
        console.log("Address                  :", address(circuitBreaker));
        console.log("Admin                    :", deployer);
        console.log("Chain ID                 :", block.chainid);

        if (setup.breakerAccount != address(0)) {
            console.log("Breaker account          :", setup.breakerAccount);
        }
        console.log("Deployer keeps BREAKER   :", !setup.revokeDeployerBreaker);

        if (setup.monitorAccount != address(0)) {
            console.log("Monitor account          :", setup.monitorAccount);
        }
        console.log("Deployer keeps MONITOR   :", !setup.revokeDeployerMonitor);

        console.log("Failure threshold        :", circuitBreaker.failureThreshold());
        console.log("Failure rate threshold % :", circuitBreaker.failureRateThreshold());
        console.log("Recovery timeout (s)     :", circuitBreaker.recoveryTimeout());
        console.log("Health check window (s)  :", circuitBreaker.healthCheckWindow());

        // ── Artifact ──────────────────────────────────────────────────────────
        string memory breakerJson = setup.breakerAccount == address(0)
            ? "null"
            : string.concat('"', vm.toString(setup.breakerAccount), '"');
        string memory monitorJson = setup.monitorAccount == address(0)
            ? "null"
            : string.concat('"', vm.toString(setup.monitorAccount), '"');

        string memory json = '{"contractName":"CircuitBreaker"';
        json = string.concat(json, ',"address":"',               vm.toString(address(circuitBreaker)), '"');
        json = string.concat(json, ',"admin":"',                 vm.toString(deployer),                '"');
        json = string.concat(json, ',"chainId":',                vm.toString(block.chainid));
        json = string.concat(json, ',"breakerAccount":',         breakerJson);
        json = string.concat(json, ',"monitorAccount":',         monitorJson);
        json = string.concat(json, ',"deployerKeepsBreaker":',   setup.revokeDeployerBreaker ? "false" : "true");
        json = string.concat(json, ',"deployerKeepsMonitor":',   setup.revokeDeployerMonitor ? "false" : "true");
        json = string.concat(json, ',"failureThreshold":',       vm.toString(circuitBreaker.failureThreshold()));
        json = string.concat(json, ',"failureRateThreshold":',  vm.toString(circuitBreaker.failureRateThreshold()));
        json = string.concat(json, ',"recoveryTimeout":',        vm.toString(circuitBreaker.recoveryTimeout()));
        json = string.concat(json, ',"healthCheckWindow":',      vm.toString(circuitBreaker.healthCheckWindow()));
        json = string.concat(json, '}');
        string memory path = string.concat(
            "deployments/",
            vm.toString(block.chainid),
            "/CircuitBreaker.json"
        );
        vm.writeFile(path, json);
        console.log("Artifact                 :", path);
    }
}

/// @notice Read-only verification — no broadcast.
///         Prints the full role and configuration state of a deployed CircuitBreaker.
contract VerifyCircuitBreaker is Script {
    function run() external view {
        address addr = vm.envAddress("CIRCUIT_BREAKER_ADDRESS");
        CircuitBreaker cb = CircuitBreaker(addr);

        (
            CircuitBreaker.State state,
            uint256 failures,
            uint256 successes,
            uint256 totalOps,
            uint256 healthPct,
            bool isHealthy
        ) = cb.getStatus();

        console.log("--- CircuitBreaker Verification ---");
        console.log("Address                  :", addr);
        console.log("Chain ID                 :", block.chainid);

        // State
        if (state == CircuitBreaker.State.Closed)   console.log("State                    : Closed");
        if (state == CircuitBreaker.State.Open)      console.log("State                    : Open");
        if (state == CircuitBreaker.State.HalfOpen)  console.log("State                    : HalfOpen");

        console.log("Is healthy               :", isHealthy);
        console.log("Health %                 :", healthPct);
        console.log("Total operations         :", totalOps);
        console.log("Failures                 :", failures);
        console.log("Successes                :", successes);

        // Config
        console.log("Failure threshold        :", cb.failureThreshold());
        console.log("Failure rate threshold % :", cb.failureRateThreshold());
        console.log("Recovery timeout (s)     :", cb.recoveryTimeout());
        // console.log("Health check window (s)  :", cb.healthCheckWindow());

        // // Role holders
        // bytes32 adminRole   = cb.DEFAULT_ADMIN_ROLE();
        // bytes32 breakerRole = cb.BREAKER_ROLE();
        // bytes32 monitorRole = cb.MONITOR_ROLE();

        // uint256 adminCount   = cb.getRoleMemberCount(adminRole);
        // uint256 breakerCount = cb.getRoleMemberCount(breakerRole);
        // uint256 monitorCount = cb.getRoleMemberCount(monitorRole);

        // console.log("DEFAULT_ADMIN_ROLE members:", adminCount);
        // for (uint256 i; i < adminCount; ++i) {
        //     console.log("  admin[", i, "]  :", cb.getRoleMember(adminRole, i));
        // }
        // console.log("BREAKER_ROLE members      :", breakerCount);
        // for (uint256 i; i < breakerCount; ++i) {
        //     console.log("  breaker[", i, "]:", cb.getRoleMember(breakerRole, i));
        // }
        // console.log("MONITOR_ROLE members      :", monitorCount);
        // for (uint256 i; i < monitorCount; ++i) {
        //     console.log("  monitor[", i, "]:", cb.getRoleMember(monitorRole, i));
        // }
                // Role holders — CircuitBreaker uses plain AccessControl (not
        // AccessControlEnumerable), so membership can't be listed. Instead we
        // report whether the deployer/admin still holds each role.
        
        bytes32 adminRole   = cb.DEFAULT_ADMIN_ROLE();
        bytes32 breakerRole = cb.BREAKER_ROLE();
        bytes32 monitorRole = cb.MONITOR_ROLE();

        console.log("Caller has DEFAULT_ADMIN_ROLE:", cb.hasRole(adminRole, msg.sender));
        console.log("Caller has BREAKER_ROLE      :", cb.hasRole(breakerRole, msg.sender));
        console.log("Caller has MONITOR_ROLE      :", cb.hasRole(monitorRole, msg.sender));
    }
}
