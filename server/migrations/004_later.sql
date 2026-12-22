-- The season you'd fit a listing you're too early for, such as "Summer 2029". Empty when time isn't what's in the way.
ALTER TABLE discoveries ADD COLUMN fits TEXT NOT NULL DEFAULT '';
