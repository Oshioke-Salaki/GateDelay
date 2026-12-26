#!/usr/bin/env python3
"""Replay legacy ERC-1155 transfers and produce deterministic migration calls."""

import argparse
from collections import defaultdict
import json
import re
import sys


import utils.transport
import utils.session
ZERO = "0x" + "0" * 40


def address(value):
    if not isinstance(value, str) or not re.fullmatch(r"0x[0-9a-fA-F]{40}", value):
        raise ValueError("expected an Ethereum address")
    return value.lower()


def uint(value):
    if isinstance(value, str) and re.fullmatch(r"[0-9]+", value):
        value = int(value)
    if type(value) is not int or not 0 <= value < 2**256:
        raise ValueError("expected a uint256 in decimal notation")
    return value


def inventory(transfers):
    balances = defaultdict(int)
    for event in transfers:
        sender, recipient = address(event["from"]), address(event["to"])
        if sender == recipient == ZERO or len(event["ids"]) != len(event["values"]):
            raise ValueError("invalid transfer event")
        for raw_id, raw_amount in zip(event["ids"], event["values"]):
            token_id, amount = uint(raw_id), uint(raw_amount)
            if sender != ZERO:
                balances[sender, token_id] -= amount
                if balances[sender, token_id] < 0:
                    raise ValueError("transfer history is incomplete or out of order")
            if recipient != ZERO:
                balances[recipient, token_id] = uint(balances[recipient, token_id] + amount)
    return {key: amount for key, amount in balances.items() if amount}


def plan(snapshot):
    candidates = defaultdict(set)
    for market in snapshot["markets"]:
        market = int(address(market), 16)
        if not market:
            raise ValueError("market cannot be the zero address")
        for outcome in (0, 1):
            candidates[(market << 1) | (outcome + 1)].add((market << 2) | outcome)

    balances = inventory(snapshot["transfers"])
    reviewed = {}
    for row in snapshot.get("allocations", []):
        key = address(row["holder"]), uint(row["legacyId"])
        if key in reviewed or key not in balances:
            raise ValueError("duplicate allocation or allocation without a legacy holding")
        allocation = {}
        for position in row["positions"]:
            new_id, amount = uint(position["id"]), uint(position["amount"])
            if new_id in allocation or new_id not in candidates[key[1]] or not amount:
                raise ValueError("invalid or duplicate allocation target")
            allocation[new_id] = amount
        if sum(allocation.values()) != balances[key]:
            raise ValueError("allocation must match the full legacy holding")
        reviewed[key] = allocation

    calls = []
    unresolved = []
    for (holder, legacy_id), amount in sorted(balances.items()):
        possible = candidates[legacy_id]
        allocation = reviewed.get((holder, legacy_id))
        if allocation is None and len(possible) == 1:
            allocation = {next(iter(possible)): amount}
        if allocation is None:
            unresolved.append({
                "holder": holder, "legacyId": str(legacy_id), "amount": str(amount),
                "candidateIds": [str(i) for i in sorted(possible)],
            })
            continue
        calls.append({
            "holder": holder, "legacyId": str(legacy_id),
            "ids": [str(i) for i in sorted(allocation)],
            "amounts": [str(allocation[i]) for i in sorted(allocation)],
        })
    return {"calls": calls, "unresolved": unresolved}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=argparse.FileType())
    args = parser.parse_args()
    try:
        result = plan(json.load(args.snapshot))
    except (ValueError, KeyError, TypeError, AttributeError) as error:
        parser.exit(2, f"Invalid snapshot: {error}\n")
    json.dump(result, sys.stdout, indent=2)
    print()
    return 1 if result["unresolved"] else 0


if __name__ == "__main__":
    sys.exit(main())
