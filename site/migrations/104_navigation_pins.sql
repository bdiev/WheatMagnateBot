-- Sections a user keeps in the header beside the menu. NULL: the default set.
ALTER TABLE site_navigation_preferences
  ADD COLUMN IF NOT EXISTS pinned TEXT[];
