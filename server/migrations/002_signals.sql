-- What the ranking looks at beyond topic and dates. See server/signals.ts.
ALTER TABLE opportunities ADD COLUMN audience TEXT NOT NULL DEFAULT '';
ALTER TABLE opportunities ADD COLUMN traits TEXT NOT NULL DEFAULT '[]';
ALTER TABLE opportunities ADD COLUMN standing INTEGER NOT NULL DEFAULT 0;
ALTER TABLE discoveries ADD COLUMN audience TEXT NOT NULL DEFAULT '';
ALTER TABLE discoveries ADD COLUMN traits TEXT NOT NULL DEFAULT '[]';
ALTER TABLE discoveries ADD COLUMN standing INTEGER NOT NULL DEFAULT 0;
