-- A register sale is recorded even when the stock count says there is none
-- left: the customer is holding the item, so the count is what's wrong.
--
-- The count goes below zero instead of stopping at zero, so that receiving the
-- late delivery later lands on the right number. Transfers, supplier returns,
-- layaways and manual adjustments still refuse to go below zero in their own
-- code.
ALTER TABLE inventory_levels DROP CONSTRAINT IF EXISTS inventory_levels_on_hand_nonneg;
