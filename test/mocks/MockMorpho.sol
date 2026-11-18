// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {MarketParams} from "../../src/rescue/IMorphoBlue.sol";

interface IMorphoOracle {
    function price() external view returns (uint256);
}

/// @notice Stand-in for Morpho Blue in tests. It keeps Morpho's accounting where Rescue depends
///         on it: virtual shares, rounding directions, the health check, the liquidation
///         incentive and bad debt, and the same events (morpho-blue src/Morpho.sol). It leaves
///         out what Rescue never touches: fees, authorizations, callbacks and flash loans.
///         Interest is added by a test hook instead of an interest-rate model.
contract MockMorpho {
    using SafeERC20 for IERC20;

    struct Market {
        uint128 totalSupplyAssets;
        uint128 totalSupplyShares;
        uint128 totalBorrowAssets;
        uint128 totalBorrowShares;
        uint128 lastUpdate;
        uint128 fee;
    }

    struct Position {
        uint256 supplyShares;
        uint128 borrowShares;
        uint128 collateral;
    }

    uint256 internal constant WAD = 1e18;
    uint256 internal constant ORACLE_PRICE_SCALE = 1e36;
    uint256 internal constant LIQUIDATION_CURSOR = 0.3e18;
    uint256 internal constant MAX_LIQUIDATION_INCENTIVE_FACTOR = 1.15e18;
    uint256 internal constant VIRTUAL_SHARES = 1e6;
    uint256 internal constant VIRTUAL_ASSETS = 1;

    mapping(bytes32 => Market) public market;
    mapping(bytes32 => mapping(address => Position)) public position;
    mapping(bytes32 => MarketParams) internal _params;
    mapping(bytes32 => uint256) public pendingInterest;

    event CreateMarket(bytes32 indexed id, MarketParams marketParams);
    event Supply(
        bytes32 indexed id, address indexed caller, address indexed onBehalf, uint256 assets, uint256 shares
    );
    event Borrow(
        bytes32 indexed id,
        address caller,
        address indexed onBehalf,
        address indexed receiver,
        uint256 assets,
        uint256 shares
    );
    event Repay(
        bytes32 indexed id, address indexed caller, address indexed onBehalf, uint256 assets, uint256 shares
    );
    event SupplyCollateral(
        bytes32 indexed id, address indexed caller, address indexed onBehalf, uint256 assets
    );
    event WithdrawCollateral(
        bytes32 indexed id, address caller, address indexed onBehalf, address indexed receiver, uint256 assets
    );
    event Liquidate(
        bytes32 indexed id,
        address indexed caller,
        address indexed borrower,
        uint256 repaidAssets,
        uint256 repaidShares,
        uint256 seizedAssets,
        uint256 badDebtAssets,
        uint256 badDebtShares
    );
    event AccrueInterest(bytes32 indexed id, uint256 prevBorrowRate, uint256 interest, uint256 feeShares);

    function idOf(MarketParams memory p) public pure returns (bytes32) {
        return keccak256(abi.encode(p));
    }

    function createMarket(MarketParams memory p) external {
        bytes32 id = idOf(p);
        require(market[id].lastUpdate == 0, "market exists");
        market[id].lastUpdate = uint128(block.timestamp);
        _params[id] = p;
        emit CreateMarket(id, p);
    }

    // ------------------------------------------------------------------- lenders

    function supply(MarketParams memory p, uint256 assets, uint256, address onBehalf, bytes memory)
        external
        returns (uint256, uint256)
    {
        bytes32 id = idOf(p);
        _accrue(id);
        Market storage m = market[id];
        uint256 shares =
            _mulDivDown(assets, m.totalSupplyShares + VIRTUAL_SHARES, m.totalSupplyAssets + VIRTUAL_ASSETS);
        position[id][onBehalf].supplyShares += shares;
        m.totalSupplyShares += uint128(shares);
        m.totalSupplyAssets += uint128(assets);
        emit Supply(id, msg.sender, onBehalf, assets, shares);
        IERC20(p.loanToken).safeTransferFrom(msg.sender, address(this), assets);
        return (assets, shares);
    }

    // ----------------------------------------------------------------- borrowers

    function supplyCollateral(MarketParams memory p, uint256 assets, address onBehalf, bytes memory)
        external
    {
        bytes32 id = idOf(p);
        position[id][onBehalf].collateral += uint128(assets);
        emit SupplyCollateral(id, msg.sender, onBehalf, assets);
        IERC20(p.collateralToken).safeTransferFrom(msg.sender, address(this), assets);
    }

    function borrow(MarketParams memory p, uint256 assets, uint256, address onBehalf, address receiver)
        external
        returns (uint256, uint256)
    {
        require(msg.sender == onBehalf, "unauthorized");
        bytes32 id = idOf(p);
        _accrue(id);
        Market storage m = market[id];
        uint256 shares =
            _mulDivUp(assets, m.totalBorrowShares + VIRTUAL_SHARES, m.totalBorrowAssets + VIRTUAL_ASSETS);
        position[id][onBehalf].borrowShares += uint128(shares);
        m.totalBorrowShares += uint128(shares);
        m.totalBorrowAssets += uint128(assets);
        require(isHealthy(p, onBehalf), "insufficient collateral");
        require(m.totalBorrowAssets <= m.totalSupplyAssets, "insufficient liquidity");
        emit Borrow(id, msg.sender, onBehalf, receiver, assets, shares);
        IERC20(p.loanToken).safeTransfer(receiver, assets);
        return (assets, shares);
    }

    function repay(MarketParams memory p, uint256 assets, uint256 shares, address onBehalf, bytes memory)
        external
        returns (uint256, uint256)
    {
        require((assets == 0) != (shares == 0), "inconsistent input");
        bytes32 id = idOf(p);
        _accrue(id);
        Market storage m = market[id];
        if (assets > 0) {
            shares = _mulDivDown(
                assets, m.totalBorrowShares + VIRTUAL_SHARES, m.totalBorrowAssets + VIRTUAL_ASSETS
            );
        } else {
            assets =
                _mulDivUp(shares, m.totalBorrowAssets + VIRTUAL_ASSETS, m.totalBorrowShares + VIRTUAL_SHARES);
        }
        position[id][onBehalf].borrowShares -= uint128(shares); // reverts when repaying more than owed
        m.totalBorrowShares -= uint128(shares);
        m.totalBorrowAssets = uint128(_zeroFloorSub(m.totalBorrowAssets, assets));
        emit Repay(id, msg.sender, onBehalf, assets, shares);
        IERC20(p.loanToken).safeTransferFrom(msg.sender, address(this), assets);
        return (assets, shares);
    }

    function withdrawCollateral(MarketParams memory p, uint256 assets, address onBehalf, address receiver)
        external
    {
        require(msg.sender == onBehalf, "unauthorized");
        bytes32 id = idOf(p);
        _accrue(id);
        position[id][onBehalf].collateral -= uint128(assets);
        require(isHealthy(p, onBehalf), "insufficient collateral");
        emit WithdrawCollateral(id, msg.sender, onBehalf, receiver, assets);
        IERC20(p.collateralToken).safeTransfer(receiver, assets);
    }

    // --------------------------------------------------------------- liquidators

    /// @notice Morpho's liquidation, by repaid shares (seizedAssets must be 0 here).
    function liquidate(
        MarketParams memory p,
        address borrower,
        uint256 seizedAssets,
        uint256 repaidShares,
        bytes memory
    ) external returns (uint256, uint256) {
        require(seizedAssets == 0 && repaidShares > 0, "repaidShares only");
        Liquidation memory l;
        l.id = idOf(p);
        l.borrower = borrower;
        l.repaidShares = repaidShares;
        _accrue(l.id);
        _seize(p, l);
        _realizeBadDebt(l);
        IERC20(p.collateralToken).safeTransfer(msg.sender, l.seized);
        emit Liquidate(
            l.id,
            msg.sender,
            borrower,
            l.repaidAssets,
            repaidShares,
            l.seized,
            l.badDebtAssets,
            l.badDebtShares
        );
        IERC20(p.loanToken).safeTransferFrom(msg.sender, address(this), l.repaidAssets);
        return (l.seized, l.repaidAssets);
    }

    struct Liquidation {
        bytes32 id;
        address borrower;
        uint256 repaidShares;
        uint256 repaidAssets;
        uint256 seized;
        uint256 badDebtAssets;
        uint256 badDebtShares;
    }

    function _seize(MarketParams memory p, Liquidation memory l) internal {
        uint256 price = IMorphoOracle(p.oracle).price();
        require(!_healthy(p, l.id, l.borrower, price), "position is healthy");
        Market storage m = market[l.id];
        Position storage pos = position[l.id][l.borrower];
        uint256 lif = liquidationIncentiveFactor(p.lltv);
        uint256 repaidDown = _mulDivDown(
            l.repaidShares, m.totalBorrowAssets + VIRTUAL_ASSETS, m.totalBorrowShares + VIRTUAL_SHARES
        );
        l.seized = _mulDivDown((repaidDown * lif) / WAD, ORACLE_PRICE_SCALE, price);
        l.repaidAssets = _mulDivUp(
            l.repaidShares, m.totalBorrowAssets + VIRTUAL_ASSETS, m.totalBorrowShares + VIRTUAL_SHARES
        );
        pos.borrowShares -= uint128(l.repaidShares);
        m.totalBorrowShares -= uint128(l.repaidShares);
        m.totalBorrowAssets = uint128(_zeroFloorSub(m.totalBorrowAssets, l.repaidAssets));
        pos.collateral -= uint128(l.seized);
    }

    /// @dev With no collateral left, the remaining debt is written off against lenders.
    function _realizeBadDebt(Liquidation memory l) internal {
        Market storage m = market[l.id];
        Position storage pos = position[l.id][l.borrower];
        if (pos.collateral != 0) return;
        l.badDebtShares = pos.borrowShares;
        l.badDebtAssets = _mulDivUp(
            l.badDebtShares, m.totalBorrowAssets + VIRTUAL_ASSETS, m.totalBorrowShares + VIRTUAL_SHARES
        );
        if (l.badDebtAssets > m.totalBorrowAssets) l.badDebtAssets = m.totalBorrowAssets;
        m.totalBorrowAssets -= uint128(l.badDebtAssets);
        m.totalSupplyAssets -= uint128(l.badDebtAssets);
        m.totalBorrowShares -= uint128(l.badDebtShares);
        pos.borrowShares = 0;
    }

    // ----------------------------------------------------------------- interest

    function accrueInterest(MarketParams memory p) external {
        _accrue(idOf(p));
    }

    /// @dev Test hook: interest the next accrual books, as an interest-rate model would.
    function setPendingInterest(MarketParams memory p, uint256 interest) external {
        pendingInterest[idOf(p)] = interest;
    }

    function _accrue(bytes32 id) internal {
        uint256 interest = pendingInterest[id];
        if (interest == 0) return;
        delete pendingInterest[id];
        Market storage m = market[id];
        m.totalBorrowAssets += uint128(interest);
        m.totalSupplyAssets += uint128(interest);
        m.lastUpdate = uint128(block.timestamp);
        emit AccrueInterest(id, 0, interest, 0);
    }

    // ---------------------------------------------------------------------- views

    function liquidationIncentiveFactor(uint256 lltv) public pure returns (uint256) {
        uint256 lif = (WAD * WAD) / (WAD - (LIQUIDATION_CURSOR * (WAD - lltv)) / WAD);
        return lif < MAX_LIQUIDATION_INCENTIVE_FACTOR ? lif : MAX_LIQUIDATION_INCENTIVE_FACTOR;
    }

    function isHealthy(MarketParams memory p, address borrower) public view returns (bool) {
        return _healthy(p, idOf(p), borrower, IMorphoOracle(p.oracle).price());
    }

    function debtOf(MarketParams memory p, address borrower) external view returns (uint256) {
        bytes32 id = idOf(p);
        Market storage m = market[id];
        return _mulDivUp(
            position[id][borrower].borrowShares,
            m.totalBorrowAssets + VIRTUAL_ASSETS,
            m.totalBorrowShares + VIRTUAL_SHARES
        );
    }

    function _healthy(MarketParams memory p, bytes32 id, address borrower, uint256 price)
        internal
        view
        returns (bool)
    {
        Position storage pos = position[id][borrower];
        if (pos.borrowShares == 0) return true;
        Market storage m = market[id];
        uint256 borrowed = _mulDivUp(
            pos.borrowShares, m.totalBorrowAssets + VIRTUAL_ASSETS, m.totalBorrowShares + VIRTUAL_SHARES
        );
        uint256 maxBorrow = (_mulDivDown(pos.collateral, price, ORACLE_PRICE_SCALE) * p.lltv) / WAD;
        return maxBorrow >= borrowed;
    }

    function _mulDivDown(uint256 x, uint256 y, uint256 d) internal pure returns (uint256) {
        return (x * y) / d;
    }

    function _mulDivUp(uint256 x, uint256 y, uint256 d) internal pure returns (uint256) {
        return (x * y + (d - 1)) / d;
    }

    function _zeroFloorSub(uint256 x, uint256 y) internal pure returns (uint256) {
        return x > y ? x - y : 0;
    }
}
