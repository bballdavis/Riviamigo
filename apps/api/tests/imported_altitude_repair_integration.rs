//! Migration 0066 converts altitude that Home Assistant imports stored in feet
//! or miles, and leaves alone every import that was right or cannot be judged.
//! Needs the local TimescaleDB.

mod support;

use sqlx::{postgres::PgPoolOptions, PgPool};
use support::TestDatabase;
use uuid::Uuid;

const REPAIR_SQL: &str = include_str!("../migrations/0066_imported_altitude_units.sql");

async fn test_pool() -> (TestDatabase, PgPool) {
    let database = TestDatabase::create("riviamigo_altitude_repair_test").await;
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(database.url())
        .await
        .expect("db connect");
    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .expect("migrate schema");
    (database, pool)
}

async fn insert_vehicle(pool: &PgPool) -> Uuid {
    let user_id: Uuid =
        sqlx::query_scalar("INSERT INTO riviamigo.users (email) VALUES ($1) RETURNING id")
            .bind(format!("{}@example.test", Uuid::new_v4().simple()))
            .fetch_one(pool)
            .await
            .expect("insert user");
    sqlx::query_scalar(
        "INSERT INTO riviamigo.vehicles (user_id, rivian_vehicle_id, model, name)
         VALUES ($1, $2, 'R1T', 'Test truck')
         RETURNING id",
    )
    .bind(user_id)
    .bind(Uuid::new_v4().to_string())
    .fetch_one(pool)
    .await
    .expect("insert vehicle")
}

/// A row, minutes after midnight on `day`.
type Reading = (i32, i32, Option<f64>);

struct Vehicle<'a> {
    pool: &'a PgPool,
    id: Uuid,
}

impl Vehicle<'_> {
    async fn write(&self, import: Option<Uuid>, readings: &[Reading]) {
        for (day, minute, altitude) in readings {
            sqlx::query(
                "INSERT INTO timeseries.telemetry (ts, vehicle_id, import_id, altitude_m, battery_level)
                 VALUES (timestamptz '2026-12-01T00:00:00Z' + make_interval(days => $1, mins => $2),
                         $3, $4, $5, 70)",
            )
            .bind(day)
            .bind(minute)
            .bind(self.id)
            .bind(import)
            .bind(altitude)
            .execute(self.pool)
            .await
            .expect("insert telemetry");
        }
    }

    async fn import(&self, source: &str, metrics: &[&str], readings: &[Reading]) -> Uuid {
        let import: Uuid = sqlx::query_scalar(
            "INSERT INTO riviamigo.history_imports
                 (vehicle_id, source, source_label, mode, metrics, status, range_start, range_end)
             VALUES ($1, $2, 'test', 'before_native', $3, 'completed',
                     '2026-12-01T00:00:00Z', '2026-12-10T00:00:00Z')
             RETURNING id",
        )
        .bind(self.id)
        .bind(source)
        .bind(metrics)
        .fetch_one(self.pool)
        .await
        .expect("insert import");
        self.write(Some(import), readings).await;
        import
    }

    /// Altitudes the import holds after the repair, whole meters, in order.
    async fn altitudes(&self, import: Uuid) -> Vec<i64> {
        sqlx::query_scalar(
            "SELECT round(altitude_m)::bigint FROM timeseries.telemetry
             WHERE vehicle_id = $1 AND import_id = $2 AND altitude_m IS NOT NULL ORDER BY ts",
        )
        .bind(self.id)
        .bind(import)
        .fetch_all(self.pool)
        .await
        .unwrap()
    }
}

const HA: &str = "home_assistant";
const COLLECTED: &[Reading] = &[(15, 5, Some(1280.0)), (15, 6, Some(1290.0))];

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn only_altitude_in_the_wrong_unit_is_converted() {
    let (_database, pool) = test_pool().await;
    // Each case: what was collected, the import, and what it should hold.
    #[allow(clippy::type_complexity)]
    let cases: &[(&str, &[Reading], &str, &[&str], &[Reading], &[i64])] = &[
        (
            "miles, asked for with the odometer",
            COLLECTED,
            HA,
            &["altitude_m", "odometer_miles"],
            &[(0, 30, Some(0.7954)), (0, 90, Some(0.8))],
            &[1280, 1287],
        ),
        (
            "miles, before anything was collected",
            &[],
            HA,
            &["altitude_m", "distance_to_empty_mi"],
            &[(0, 30, Some(0.7954))],
            &[1280],
        ),
        (
            "feet, with detailed history that refused them",
            &[],
            HA,
            &["altitude_m", "battery_level"],
            &[(0, 30, Some(4200.0)), (1, 12, None)],
            &[1280],
        ),
        (
            "feet, judged by what was collected",
            COLLECTED,
            HA,
            &["altitude_m"],
            &[(0, 30, Some(4200.0))],
            &[1280],
        ),
        (
            "meters, with detailed altitude after them",
            COLLECTED,
            HA,
            &["altitude_m"],
            &[(0, 30, Some(1280.0)), (1, 12, Some(1281.0))],
            &[1280, 1281],
        ),
        (
            "miles, then detailed meters at any minute",
            COLLECTED,
            HA,
            &["altitude_m", "odometer_miles"],
            &[
                (0, 30, Some(0.7954)),
                (1, 12, Some(1281.0)),
                (1, 30, Some(1282.0)),
            ],
            &[1280, 1281, 1282],
        ),
        (
            "meters, though no detailed altitude came",
            COLLECTED,
            HA,
            &["altitude_m"],
            &[(0, 30, Some(1280.0)), (1, 12, None)],
            &[1280],
        ),
        (
            "meters at sea level",
            &[(15, 5, Some(3.0))],
            HA,
            &["altitude_m", "odometer_miles"],
            &[(0, 30, Some(4.0))],
            &[4],
        ),
        (
            "nothing to judge by",
            &[],
            HA,
            &["altitude_m"],
            &[(0, 30, Some(4200.0))],
            &[4200],
        ),
        (
            "a file",
            COLLECTED,
            "file",
            &["altitude_m"],
            &[(0, 30, Some(4200.0))],
            &[4200],
        ),
    ];
    let mut imports = Vec::new();
    for (name, collected, source, metrics, readings, expected) in cases {
        let vehicle = Vehicle {
            pool: &pool,
            id: insert_vehicle(&pool).await,
        };
        vehicle.write(None, collected).await;
        let import = vehicle.import(source, metrics, readings).await;
        imports.push((name, vehicle, import, expected, collected));
    }
    sqlx::raw_sql(REPAIR_SQL)
        .execute(&pool)
        .await
        .expect("repair");
    for (name, vehicle, import, expected, collected) in &imports {
        assert_eq!(&vehicle.altitudes(*import).await, *expected, "{name}");
        let untouched: Vec<f64> = sqlx::query_scalar(
            "SELECT altitude_m FROM timeseries.telemetry
             WHERE vehicle_id = $1 AND import_id IS NULL ORDER BY ts",
        )
        .bind(vehicle.id)
        .fetch_all(&pool)
        .await
        .unwrap();
        let before: Vec<f64> = collected.iter().filter_map(|reading| reading.2).collect();
        assert_eq!(untouched, before, "{name}");
    }
}
