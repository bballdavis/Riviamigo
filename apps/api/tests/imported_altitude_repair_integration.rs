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
const SOON: &[Reading] = &[(0, 245, Some(1280.0)), (0, 246, Some(1284.0))];

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn only_altitude_in_the_wrong_unit_is_converted() {
    let (_database, pool) = test_pool().await;
    // Each case: what was collected, the import, and what it should hold.
    #[allow(clippy::type_complexity)]
    let cases: &[(&str, &[Reading], &str, &[&str], &[Reading], &[i64])] = &[
        (
            "miles, with live readings hours later",
            SOON,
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
            "miles, with live readings only from a later trip to the coast",
            &[(15, 5, Some(5.0))],
            HA,
            &["altitude_m", "odometer_miles"],
            &[(0, 30, Some(0.62)), (0, 90, Some(0.62))],
            &[998, 998],
        ),
        (
            "miles, then detailed meters",
            &[],
            HA,
            &["altitude_m", "odometer_miles"],
            &[
                (0, 30, Some(0.7954)),
                (0, 90, Some(0.7954)),
                (1, 12, Some(1281.0)),
                (1, 30, Some(1282.0)),
            ],
            &[1280, 1280, 1281, 1282],
        ),
        (
            "miles, then detailed meters from half past",
            &[],
            HA,
            &["altitude_m", "odometer_miles"],
            &[
                (0, 30, Some(0.7954)),
                (0, 90, Some(0.7954)),
                (0, 150, Some(1281.0)),
                (0, 151, Some(1282.0)),
            ],
            &[1280, 1280, 1281, 1282],
        ),
        (
            "miles, and one detailed reading, at half past",
            &[],
            HA,
            &["altitude_m", "odometer_miles"],
            &[
                (0, 30, Some(0.7954)),
                (0, 90, Some(0.7954)),
                (0, 150, Some(1281.0)),
            ],
            &[1280, 1280, 1281],
        ),
        (
            "miles at sea level, then detailed meters from half past",
            &[],
            HA,
            &["altitude_m", "odometer_miles"],
            &[
                (0, 30, Some(0.002)),
                (0, 90, Some(0.002)),
                (0, 150, Some(3.0)),
                (0, 151, Some(3.0)),
            ],
            &[3, 3, 3, 3],
        ),
        (
            "feet, with live readings hours later",
            SOON,
            HA,
            &["altitude_m"],
            &[
                (0, 30, Some(4200.0)),
                (0, 90, Some(4200.0)),
                (0, 150, Some(4210.0)),
                (0, 210, Some(4200.0)),
            ],
            &[1280, 1280, 1283, 1280],
        ),
        (
            "meters, with live readings hours later",
            SOON,
            HA,
            &["altitude_m"],
            &[
                (0, 30, Some(1280.0)),
                (0, 90, Some(1280.0)),
                (0, 150, Some(1280.0)),
                (0, 210, Some(1280.0)),
            ],
            &[1280, 1280, 1280, 1280],
        ),
        (
            "meters, from a second run that got no detailed altitude",
            &[],
            HA,
            &["altitude_m"],
            &[
                (0, 30, Some(1280.0)),
                (0, 90, Some(1280.0)),
                (0, 150, Some(1280.0)),
                (0, 210, Some(1280.0)),
                (1, 12, None),
            ],
            &[1280, 1280, 1280, 1280],
        ),
        (
            "meters, low down, with no detailed altitude",
            &[(0, 245, Some(20.0))],
            HA,
            &["altitude_m"],
            &[
                (0, 30, Some(20.0)),
                (0, 90, Some(20.0)),
                (0, 150, Some(20.0)),
                (0, 210, Some(20.0)),
                (1, 12, None),
            ],
            &[20, 20, 20, 20],
        ),
        (
            "meters, with a drive to a third of the height weeks later",
            &[(15, 5, Some(344.0))],
            HA,
            &["altitude_m"],
            &[
                (0, 30, Some(1128.0)),
                (0, 90, Some(1128.0)),
                (0, 150, Some(1128.0)),
                (0, 210, Some(1128.0)),
            ],
            &[1128, 1128, 1128, 1128],
        ),
        (
            "meters, with a drive down that same day, and detailed altitude",
            &[(0, 245, Some(305.0))],
            HA,
            &["altitude_m"],
            &[
                (0, 30, Some(1000.0)),
                (0, 90, Some(1000.0)),
                (0, 150, Some(1000.0)),
                (0, 210, Some(1000.0)),
                (0, 215, Some(1000.0)),
            ],
            &[1000, 1000, 1000, 1000, 1000],
        ),
        (
            "meters at sea level",
            &[(0, 245, Some(3.0))],
            HA,
            &["altitude_m", "odometer_miles"],
            &[(0, 30, Some(4.0)), (0, 90, Some(4.0))],
            &[4, 4],
        ),
        (
            "feet, with nothing to judge by",
            &[],
            HA,
            &["altitude_m"],
            &[
                (0, 30, Some(4200.0)),
                (0, 90, Some(4200.0)),
                (0, 150, Some(4210.0)),
                (0, 210, Some(4200.0)),
            ],
            &[4200, 4200, 4210, 4200],
        ),
        (
            "a file",
            SOON,
            "file",
            &["altitude_m"],
            &[
                (0, 30, Some(4200.0)),
                (0, 90, Some(4200.0)),
                (0, 150, Some(4210.0)),
                (0, 210, Some(4200.0)),
            ],
            &[4200, 4200, 4210, 4200],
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

#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn metric_accounts_and_imports_without_statistics_are_left_alone() {
    let (_database, pool) = test_pool().await;
    // A drive down to a third of the height looks like feet, but not to
    // someone who uses metric units.
    let metric = Vehicle {
        pool: &pool,
        id: insert_vehicle(&pool).await,
    };
    metric.write(None, &[(0, 245, Some(344.0))]).await;
    let high = [30, 90, 150, 210].map(|minute| (0, minute, Some(1128.0)));
    let driven_down = metric.import(HA, &["altitude_m"], &high).await;
    sqlx::query(
        "INSERT INTO riviamigo.user_preferences (user_id, unit_mode)
         SELECT user_id, 'metric' FROM riviamigo.vehicles WHERE id = $1",
    )
    .bind(metric.id)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE riviamigo.history_imports
         SET created_by = (SELECT user_id FROM riviamigo.vehicles WHERE id = $1) WHERE id = $2",
    )
    .bind(metric.id)
    .bind(driven_down)
    .execute(&pool)
    .await
    .unwrap();

    // Only detailed history, so a small altitude is meters at sea level.
    let coast = Vehicle {
        pool: &pool,
        id: insert_vehicle(&pool).await,
    };
    let detailed = coast
        .import(
            HA,
            &["altitude_m", "odometer_miles"],
            &[(0, 30, Some(3.0)), (0, 31, Some(3.0))],
        )
        .await;
    sqlx::query(
        r#"UPDATE riviamigo.history_imports SET options = '{"use_statistics": false}' WHERE id = $1"#,
    )
    .bind(detailed)
    .execute(&pool)
    .await
    .unwrap();

    sqlx::raw_sql(REPAIR_SQL)
        .execute(&pool)
        .await
        .expect("repair");
    assert_eq!(metric.altitudes(driven_down).await, [1128; 4]);
    assert_eq!(coast.altitudes(detailed).await, [3, 3]);
}
