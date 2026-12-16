-- Until now the background worker noted every refused role read under the
-- `account_role` key, and Settings and the Charging page then asked whether
-- the vehicle's Rivian account is an Authorized Driver's. An owner's
-- long-running Rivian session can drift into the same refusal, so owners were
-- asked too. From now on only a refusal at sign-in, on a session that was just
-- created, is noted. Sign-in used to clear the key, so every note stored so
-- far came from the worker: forget them all, so existing vehicles stop being
-- asked without signing in again. A keyless driver account is asked again at
-- its next sign-in, and a driver declaration already made is kept.

UPDATE riviamigo.vehicle_runtime_state
SET rivian_unavailable_operations = rivian_unavailable_operations - 'account_role'
WHERE rivian_unavailable_operations ? 'account_role';
