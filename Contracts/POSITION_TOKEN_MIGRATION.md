# Migrate legacy position balances

Use a fresh replacement `PositionToken` contract. Some legacy IDs collide with
each other or with valid replacement IDs, so the same token contract cannot
safely hold both formats during the conversion.

1. Quiesce legacy trading, settlement, transfers, and minting for the cutover.
   Record the chain, legacy address, replacement address, and finalized
   snapshot block. Export the legacy token's `TransferSingle` and
   `TransferBatch` logs from deployment through that block. Deduplicate by
   transaction hash and log index, then sort by block, transaction, and log index.
2. Create a JSON input with `markets` containing **every** legacy market
   address and `transfers` containing the normalized logs. Normalize both
   event types to `{"from":"0x…","to":"0x…","ids":["6"],"values":["10"]}`
   with full addresses and decimal strings. Use the zero address as the
   sender on mints and recipient on burns. Reconcile the inventory against
   legacy `balanceOf` and `totalSupply` at the recorded snapshot.
3. Run `python3 Contracts/script/plan_position_migration.py snapshot.json > plan.json`
   from the repository root. Exit status 1 means some balances still lack an
   allocation. A legacy NO ID of 6, for example, can represent market address
   2 or 3. Resolve those holdings from independently reviewed market and
   settlement records, or leave the migration paused if allocation cannot be
   established. Supply one allocation per ambiguous holder and legacy ID:

   ```json
   {
     "holder": "0x0000000000000000000000000000000000000004",
     "legacyId": "6",
     "positions": [{"id": "9", "amount": "4"}, {"id": "13", "amount": "6"}]
   }
   ```

   Put these rows in the input's optional `allocations` array. Regenerate the
   plan and review every row before proceeding.
4. Deploy `PositionTokenMigration` with the legacy and replacement tokens and
   a trusted migration operator. Have the respective factories authorize the
   migrator as a legacy burner and a replacement global settlement minter.
   The operator submits each reviewed call with its `holder`, `legacyId`,
   `ids`, and `amounts`. Each successful transaction burns the full legacy
   holding and mints the replacement positions atomically. To resume after
   interruption, check `migrated(holder, legacyId)` and receipts before resubmitting.
   If a recipient contract rejects the ERC-1155 batch callback, the old balance
   remains intact and that row needs resolution before cutover.
5. Reconcile the resulting replacement balances and supplies and confirm the
   legacy balances were consumed. Revoke migration privileges wherever the
   token exposes revocation, then switch application and settlement routing.
