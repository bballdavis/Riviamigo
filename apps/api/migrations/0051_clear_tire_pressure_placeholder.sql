-- Rivian sends 6.38 bar (638 kPa, 92.534 psi) on every tire while a tire
-- sensor has not reported. Releases up to 2026.12.4 stored it as a real
-- pressure, both from the live feed and from Home Assistant imports, so tire
-- charts showed 92.5 psi spikes and a parked vehicle could keep showing the
-- placeholder until its sensors woke. Ingestion now records it as no reading;
-- clear the values already stored the same way. The match is the one the code
-- uses: within 0.05 bar (0.725 psi) of the placeholder.
--
-- Only matching rows are written. No continuous aggregate carries tire
-- pressures, so nothing needs refreshing.

UPDATE riviamigo.vehicle_latest_status
SET tire_fl_psi = CASE WHEN abs(tire_fl_psi - 92.534) <= 0.725 THEN NULL ELSE tire_fl_psi END,
    tire_fr_psi = CASE WHEN abs(tire_fr_psi - 92.534) <= 0.725 THEN NULL ELSE tire_fr_psi END,
    tire_rl_psi = CASE WHEN abs(tire_rl_psi - 92.534) <= 0.725 THEN NULL ELSE tire_rl_psi END,
    tire_rr_psi = CASE WHEN abs(tire_rr_psi - 92.534) <= 0.725 THEN NULL ELSE tire_rr_psi END
WHERE abs(tire_fl_psi - 92.534) <= 0.725
   OR abs(tire_fr_psi - 92.534) <= 0.725
   OR abs(tire_rl_psi - 92.534) <= 0.725
   OR abs(tire_rr_psi - 92.534) <= 0.725;

UPDATE timeseries.telemetry
SET tire_fl_psi = CASE WHEN abs(tire_fl_psi - 92.534) <= 0.725 THEN NULL ELSE tire_fl_psi END,
    tire_fr_psi = CASE WHEN abs(tire_fr_psi - 92.534) <= 0.725 THEN NULL ELSE tire_fr_psi END,
    tire_rl_psi = CASE WHEN abs(tire_rl_psi - 92.534) <= 0.725 THEN NULL ELSE tire_rl_psi END,
    tire_rr_psi = CASE WHEN abs(tire_rr_psi - 92.534) <= 0.725 THEN NULL ELSE tire_rr_psi END
WHERE abs(tire_fl_psi - 92.534) <= 0.725
   OR abs(tire_fr_psi - 92.534) <= 0.725
   OR abs(tire_rl_psi - 92.534) <= 0.725
   OR abs(tire_rr_psi - 92.534) <= 0.725;
