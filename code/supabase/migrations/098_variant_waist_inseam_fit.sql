-- Separate waist, inseam and fit on each size, so the register can show pants
-- as a grid (waist across, inseam down).
--
-- size_label stays the full size as people read it ("32x30", "L Tall"), so
-- labels, reports and sales channels keep working unchanged. These columns
-- hold the parts. Text, not numbers: sizes such as "33.5" and "Unhemmed" are
-- both real. src/lib/catalog/variant-size.ts keeps the two in step.
--
-- No backfill: rows written before this read their parts from size_label.
ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS waist TEXT;
ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS inseam TEXT;
ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS fit TEXT;
