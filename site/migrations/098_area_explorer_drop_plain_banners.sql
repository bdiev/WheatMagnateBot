-- A banner with no pattern on it ("White Banner: plain") has nothing to see: the ones in are dropped,
-- and the site and the mod no longer keep new ones.
DELETE FROM area_explorer_finds
WHERE kind = 'MARKER' AND name = 'Banner' AND details ~* ':[[:space:]]*plain[[:space:]]*$';
