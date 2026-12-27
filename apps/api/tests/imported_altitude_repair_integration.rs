//! Migrations 0066 and 0068 convert altitude that Home Assistant imports stored
//! in feet or miles, and leave alone every import that was right or cannot be
//! judged.
//! Needs the local TimescaleDB.

mod support;

use sqlx::{postgres::PgPoolOptions, PgPool};
use support::TestDatabase;
use uuid::Uuid;

const REPAIRS: [&str; 2] = [
    include_str!("../migrations/0066_imported_altitude_units.sql"),
    include_str!("../migrations/0068_imported_altitude_feet.sql"),
];

/// Both repairs, in order, as an upgrade runs them.
async fn repair(pool: &PgPool) {
    for sql in REPAIRS {
        sqlx::raw_sql(sql).execute(pool).await.expect("repair");
    }
}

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

    /// The import was run by the vehicle's owner, who chose metric units.
    async fn made_by_a_metric_account(&self, import: Uuid) {
        sqlx::query(
            "INSERT INTO riviamigo.user_preferences (user_id, unit_mode)
             SELECT user_id, 'metric' FROM riviamigo.vehicles WHERE id = $1",
        )
        .bind(self.id)
        .execute(self.pool)
        .await
        .unwrap();
        sqlx::query(
            "UPDATE riviamigo.history_imports
             SET created_by = (SELECT user_id FROM riviamigo.vehicles WHERE id = $1) WHERE id = $2",
        )
        .bind(self.id)
        .bind(import)
        .execute(self.pool)
        .await
        .unwrap();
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
    repair(&pool).await;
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
    metric.made_by_a_metric_account(driven_down).await;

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

    repair(&pool).await;
    assert_eq!(metric.altitudes(driven_down).await, [1128; 4]);
    assert_eq!(coast.altitudes(detailed).await, [3, 3]);
}

/// One reading an hour from `minute` after midnight on `day`.
fn hours(day: i32, minute: i32, heights: &[f64]) -> Vec<Reading> {
    (0i32..)
        .zip(heights)
        .map(|(hour, height)| (day, hour * 60 + minute, Some(*height)))
        .collect()
}

/// Two days at home with an outing each day, as one height an hour. The
/// height changes three times.
fn two_days(home: f64, out: f64) -> Vec<f64> {
    (0..48)
        .map(|hour| if hour % 24 < 20 { home } else { out })
        .collect()
}

const FEET: f64 = 1.0 / 0.3048;

/// An import from midnight on day 1, and what Riviamigo collected.
struct Case {
    source: &'static str,
    metrics: &'static [&'static str],
    /// The true heights, one an hour.
    truth: Vec<f64>,
    /// What the import stored them times.
    stored: f64,
    /// Minutes of each hour at which it has other sensors in detail.
    detail: &'static [i32],
    /// Detailed altitude a minute apart, which was only accepted in meters.
    detailed_altitude: &'static [f64],
    collected: Vec<Reading>,
    /// Whoever imported it chose metric units.
    metric: bool,
}

impl Default for Case {
    /// In feet, high up, with everything needed to know it.
    fn default() -> Self {
        Self {
            source: HA,
            metrics: &["altitude_m", "speed_mph"],
            truth: two_days(1280.0, 1400.0),
            stored: FEET,
            detail: &[5, 40],
            detailed_altitude: &[],
            collected: hours(20, 5, &two_days(1282.0, 1500.0)),
            metric: false,
        }
    }
}

/// Migration 0068 judges a whole import by the detailed history it lacks and
/// the heights the vehicle keeps going back to.
#[tokio::test]
#[ignore = "requires a disposable TimescaleDB DATABASE_URL with CREATEDB permission"]
async fn feet_are_known_by_refused_detail_and_familiar_heights() {
    let (_database, pool) = test_pool().await;
    let two_days_and_a_morning = |home: f64, out: f64| {
        let mut heights = two_days(home, out);
        heights.extend([home; 6]);
        heights
    };
    // Three readings near where the import ended, 4 to 6 hours later, then a
    // home at a third of the height.
    let moved_down = || {
        let mut collected = hours(3, 545, &[208.0; 3]);
        collected.extend(hours(20, 5, &[61.0; 48]));
        collected
    };
    let fixed = [
        ("feet, high up", Case::default()),
        (
            "feet, near sea level",
            Case {
                truth: two_days(12.0, 60.0),
                collected: hours(20, 5, &two_days(10.0, 55.0)),
                ..Case::default()
            },
        ),
        (
            "feet, below sea level",
            Case {
                truth: two_days(-10.0, 20.0),
                collected: hours(20, 5, &two_days(-12.0, 25.0)),
                ..Case::default()
            },
        ),
        (
            "feet, that 0066 converts, then a move to a third of the height",
            Case {
                truth: two_days_and_a_morning(200.0, 260.0),
                collected: moved_down(),
                ..Case::default()
            },
        ),
    ];
    let left_alone = [
        (
            "no detailed history",
            Case {
                detail: &[],
                ..Case::default()
            },
        ),
        (
            "one detailed row an hour, beside the odometer's statistics",
            Case {
                detail: &[5, 59],
                ..Case::default()
            },
        ),
        (
            "an altitude that hardly changed",
            Case {
                truth: vec![1280.0; 48],
                ..Case::default()
            },
        ),
        (
            "detailed altitude, on a climb",
            Case {
                detailed_altitude: &[1000.0, 1600.0],
                ..Case::default()
            },
        ),
        (
            "meters, from a sensor switched to them",
            Case {
                stored: 1.0,
                ..Case::default()
            },
        ),
        (
            "meters, with outings to where feet would put home",
            Case {
                truth: two_days(10.0, 33.0),
                stored: 1.0,
                collected: hours(20, 5, &two_days(10.0, 33.0)),
                ..Case::default()
            },
        ),
        (
            "meters, then a move to a third of the height",
            Case {
                truth: two_days_and_a_morning(200.0, 260.0),
                stored: 1.0,
                collected: moved_down(),
                ..Case::default()
            },
        ),
        (
            "meters on a metric account, then a move to a third of the height",
            Case {
                truth: two_days(1128.0, 1200.0),
                stored: 1.0,
                collected: hours(20, 5, &[344.0; 48]),
                metric: true,
                ..Case::default()
            },
        ),
        (
            "too low to tell feet from meters",
            Case {
                truth: two_days(1.0, 2.0),
                collected: hours(20, 5, &two_days(1.0, 40.0)),
                ..Case::default()
            },
        ),
        (
            "somewhere it hardly went back to",
            Case {
                collected: hours(20, 5, &[&[1280.0][..], &[20.0; 47]].concat()),
                ..Case::default()
            },
        ),
        (
            "hardly anything collected",
            Case {
                collected: hours(20, 5, &[1280.0; 5]),
                ..Case::default()
            },
        ),
        (
            "nothing collected for months",
            Case {
                collected: hours(100, 5, &two_days(1282.0, 1500.0)),
                ..Case::default()
            },
        ),
        (
            "hardly anything imported",
            Case {
                truth: [1280.0, 1400.0].repeat(5),
                ..Case::default()
            },
        ),
        (
            "the odometer was asked for",
            Case {
                metrics: &["altitude_m", "odometer_miles"],
                ..Case::default()
            },
        ),
        (
            "a file",
            Case {
                source: "file",
                ..Case::default()
            },
        ),
    ];

    let mut imports = Vec::new();
    for (name, case, is_fixed) in fixed
        .into_iter()
        .map(|(name, case)| (name, case, true))
        .chain(
            left_alone
                .into_iter()
                .map(|(name, case)| (name, case, false)),
        )
    {
        let vehicle = Vehicle {
            pool: &pool,
            id: insert_vehicle(&pool).await,
        };
        vehicle.write(None, &case.collected).await;
        let raw: Vec<f64> = case
            .truth
            .iter()
            .map(|height| height * case.stored)
            .collect();
        let mut readings = hours(1, 30, &raw);
        for hour in (0i32..).take(raw.len()) {
            readings.extend(
                case.detail
                    .iter()
                    .map(|minute| (1, hour * 60 + minute, None)),
            );
        }
        readings.extend(
            (12i32..)
                .zip(case.detailed_altitude)
                .map(|(minute, height)| (5, minute, Some(*height))),
        );
        let import = vehicle.import(case.source, case.metrics, &readings).await;
        if case.metric {
            vehicle.made_by_a_metric_account(import).await;
        }
        let mut expected = if is_fixed { case.truth } else { raw };
        expected.extend_from_slice(case.detailed_altitude);
        imports.push((name, vehicle, import, expected));
    }

    // Feet further back than an import in miles.
    let both = Vehicle {
        pool: &pool,
        id: insert_vehicle(&pool).await,
    };
    let truth = two_days(1280.0, 1400.0);
    both.write(None, &hours(20, 5, &truth)).await;
    let feet: Vec<f64> = truth.iter().map(|height| height * FEET).collect();
    let mut readings = hours(1, 30, &feet);
    readings.extend((0..96).map(|half_hour| (1, half_hour * 30 + 5, None)));
    let older = both.import(HA, &["altitude_m"], &readings).await;
    let miles: Vec<f64> = truth.iter().map(|height| height / 1609.344).collect();
    let newer = both
        .import(HA, &["altitude_m", "odometer_miles"], &hours(3, 30, &miles))
        .await;
    for (name, import) in [("feet behind miles", older), ("miles", newer)] {
        let vehicle = Vehicle { ..both };
        imports.push((name, vehicle, import, truth.clone()));
    }

    // Running again must not convert anything twice.
    for run in ["first", "second"] {
        repair(&pool).await;
        for (name, vehicle, import, expected) in &imports {
            let expected: Vec<i64> = expected
                .iter()
                .map(|height| height.round() as i64)
                .collect();
            assert_eq!(
                vehicle.altitudes(*import).await,
                expected,
                "{name}, {run} run"
            );
        }
    }
}
