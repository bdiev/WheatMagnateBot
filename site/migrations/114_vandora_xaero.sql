-- The private scans as Xaero's World Map keeps them, apart from the Area
-- Explorer's own: only the PCs an administrator picked may fetch them
CREATE TABLE IF NOT EXISTS vandora_xaero_regions (LIKE area_explorer_xaero_regions INCLUDING ALL);
ALTER TABLE area_explorer_tokens ADD COLUMN IF NOT EXISTS private_map BOOLEAN NOT NULL DEFAULT FALSE;
