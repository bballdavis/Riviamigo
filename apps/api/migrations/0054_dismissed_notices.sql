-- Notices a user chose not to see again, such as the Charging page's
-- Authorized Driver note for one vehicle. Keys are `<notice>:<vehicle id>`;
-- each value is when the notice was hidden. Kept per user, so hiding a notice
-- on one device hides it on every device, and never for the vehicle's other
-- members. The API accepts only the notices it lists, for vehicles the user
-- can see.

ALTER TABLE riviamigo.user_preferences
    ADD COLUMN dismissed_notices jsonb DEFAULT '{}'::jsonb NOT NULL
        CONSTRAINT user_preferences_dismissed_notices_object
        CHECK (jsonb_typeof(dismissed_notices) = 'object');
