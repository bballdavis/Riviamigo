//! Import vehicle history that Riviamigo did not collect itself, from the Home
//! Assistant Rivian integration or from a `riviamigo.history.v1` file.
//!
//! See `docs/architecture/history-import.md`.

pub mod catalog;
pub mod file_format;
pub mod file_import;
pub mod heartbeat;
pub mod home_assistant;
pub mod job;
pub mod normalize;
pub mod odometer;
pub mod rollups;
pub mod rows;
pub mod store;
pub mod telemetry_write;
pub mod writer;
