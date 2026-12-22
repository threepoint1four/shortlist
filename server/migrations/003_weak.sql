-- Why a found listing isn't realistic for you, such as "Usually for PhD students". Empty when it's worth a look.
ALTER TABLE discoveries ADD COLUMN weak TEXT NOT NULL DEFAULT '';
