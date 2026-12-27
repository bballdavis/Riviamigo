use std::collections::HashSet;

use serde::Deserialize;
use serde_json::Value;

use crate::routes::metrics::is_series_metric;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartDefinitionV1 {
    pub schema_version: u8,
    pub placements: Vec<ChartPlacement>,
    pub timeframe: ChartTimeframePolicy,
    pub sources: Vec<ChartSourceBinding>,
    pub x: ChartFieldEncoding,
    pub series: Vec<ChartSeriesDefinition>,
    pub axes: ChartAxesDefinition,
    pub display: ChartDisplayDefaults,
    pub interaction: ChartInteractionDefaults,
    pub annotations: Option<Vec<ChartAnnotationDefinition>>,
    pub renderer_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartPlacement {
    pub dashboard_slug: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
pub enum ChartTimeframePolicy {
    #[serde(rename = "dashboard")]
    Dashboard,
    #[serde(rename = "relative")]
    Relative { preset: String },
    #[serde(rename = "lifetime")]
    Lifetime,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartSourceBinding {
    pub id: String,
    pub source_id: String,
    #[serde(default)]
    pub params: serde_json::Map<String, Value>,
    #[serde(default)]
    pub filters: Vec<ChartSourceFilter>,
    pub inherit: ChartInheritance,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartInheritance {
    pub vehicle: bool,
    pub timeframe: bool,
    pub trip_tags: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartSourceFilter {
    pub field: String,
    pub operator: String,
    pub value: Option<Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartFieldEncoding {
    pub field: ChartFieldRef,
    pub kind: String,
    pub label: Option<String>,
    pub unit: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartFieldRef {
    pub source_binding_id: String,
    pub field: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartSeriesDefinition {
    pub id: String,
    pub label: String,
    pub y: ChartFieldRef,
    pub x: Option<ChartFieldRef>,
    pub mark: String,
    pub fill: Option<bool>,
    pub y_axis: String,
    pub color: ChartColorDefinition,
    pub alternate_color: Option<ChartColorDefinition>,
    pub stroke_width: Option<f64>,
    pub point_size: Option<f64>,
    pub stack_id: Option<String>,
    pub connect_gaps: Option<bool>,
    pub visible_in_legend: Option<bool>,
    #[serde(default)]
    pub transforms: Vec<ChartTransformDefinition>,
    pub value_format: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
pub enum ChartColorDefinition {
    #[serde(rename = "token")]
    Token { token: String },
    #[serde(rename = "custom")]
    Custom { light: String, dark: String },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum ChartTransformDefinition {
    #[serde(rename = "none")]
    None,
    #[serde(rename = "scale")]
    Scale { factor: f64 },
    #[serde(rename = "offset")]
    Offset { amount: f64 },
    #[serde(rename = "delta")]
    Delta,
    #[serde(rename = "cumulative")]
    Cumulative,
    #[serde(rename = "rolling_average")]
    RollingAverage { window: u32 },
    #[serde(rename = "rolling_median")]
    RollingMedian { window: u32 },
    #[serde(rename = "fixed_time_bin")]
    FixedTimeBin { milliseconds: u64 },
    #[serde(rename = "histogram_bin")]
    HistogramBin { size: f64 },
    #[serde(rename = "expression")]
    Expression { formula: String },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartAxesDefinition {
    pub x: ChartAxisDefinition,
    pub y: ChartAxisDefinition,
    pub y2: Option<ChartAxisDefinition>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartAxisDefinition {
    pub label: Option<String>,
    pub unit: Option<String>,
    pub scale: String,
    pub domain: ChartAxisDomain,
    pub tick_format: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
pub enum ChartAxisDomain {
    #[serde(rename = "auto")]
    Auto {
        #[serde(rename = "includeZero")]
        include_zero: Option<bool>,
        padding: Option<f64>,
    },
    #[serde(rename = "fixed")]
    Fixed { min: f64, max: f64 },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartDisplayDefaults {
    pub legend: String,
    pub grid: bool,
    pub tooltip: bool,
    pub time_filter: String,
    pub curve_smoothness: String,
    pub data_smoothing: Option<ChartSmoothing>,
    pub show_points: Option<bool>,
    pub empty_title: Option<String>,
    pub empty_description: Option<String>,
}
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartSmoothing {
    pub kind: String,
    pub window: u32,
}
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartInteractionDefaults {
    pub pan_zoom: bool,
    pub touch_explore: bool,
    pub connect_gaps: bool,
}
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChartAnnotationDefinition {
    pub kind: String,
    pub value: f64,
    pub label: Option<String>,
    pub color: ChartColorDefinition,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ChartValidationError {
    pub path: String,
    pub message: String,
}

const SOURCE_IDS: &[&str] = &[
    "metrics.series",
    "battery.mileage",
    "battery.degradation",
    "battery.idle-drain",
    "charging.sessions",
    "charging.charge-curve",
    "charging.curve-analysis",
    "efficiency.trend",
    "efficiency.temperature",
    "efficiency.drive-mode",
    "efficiency.trip-tags",
    "efficiency.speed",
    "efficiency.trip-length",
    "trips.tire-pressure-timeline",
    "trips.daily",
    "trips.cost-per-mile",
];
const FORBIDDEN_KEYS: &[&str] = &[
    "url",
    "remoteurl",
    "sql",
    "javascript",
    "script",
    "templatehtml",
    "css",
];
const BUNDLED_RENDERER_CAPABILITIES: &str = include_str!("../../charts/bundled-renderers.json");
const BUNDLED_CHART_DEFAULTS: &str = include_str!("../../charts/defaults.json");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BundledRendererCapability {
    slug: String,
    renderer: String,
    editing: String,
    #[serde(default)]
    alternate_color: bool,
    /// The chart can add its days up into weeks or months.
    #[serde(default)]
    period_grouping: bool,
    /// The chart has more than one view, with an editable default.
    #[serde(default)]
    view_switch: bool,
    x: BundledRendererX,
    curves: Vec<BundledRendererCurve>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BundledRendererX {
    source_id: String,
    field: String,
    kind: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BundledRendererCurve {
    source_id: String,
    field: String,
}

fn id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && value.bytes().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-')
        })
}
fn finite(value: f64) -> bool {
    value.is_finite()
}

fn valid_chart_color_token(token: &str) -> bool {
    matches!(
        token,
        "accent"
            | "emerald"
            | "amber"
            | "sky"
            | "violet"
            | "rose"
            | "teal"
            | "indigo"
            | "success"
            | "warning"
            | "danger"
            | "muted"
    ) || token
        .strip_prefix("series-")
        .and_then(|slot| slot.parse::<u8>().ok())
        .is_some_and(|slot| token.len() == 9 && (1..=16).contains(&slot))
}

fn valid_custom_color(color: &str) -> bool {
    let color = color.trim();
    let lowercase = color.to_ascii_lowercase();
    let hex = color.strip_prefix('#').is_some_and(|value| {
        [3, 4, 6, 8].contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
    });
    let functional = ["rgb(", "rgba(", "hsl(", "hsla("]
        .iter()
        .any(|prefix| lowercase.starts_with(prefix) && color.ends_with(')') && color.len() <= 86);
    hex || functional
}

pub fn parse_and_validate(value: &Value) -> Result<ChartDefinitionV1, Vec<ChartValidationError>> {
    let mut errors = Vec::new();
    find_forbidden(value, "config", &mut errors);
    if value.get("schemaVersion").and_then(Value::as_u64) != Some(1) {
        errors.push(error(
            "config.schemaVersion",
            "Only schemaVersion 1 is supported",
        ));
    }
    let definition = match serde_json::from_value::<ChartDefinitionV1>(value.clone()) {
        Ok(definition) => definition,
        Err(error) => {
            errors.push(ChartValidationError {
                path: "config".into(),
                message: error.to_string(),
            });
            return Err(errors);
        }
    };
    if definition.schema_version != 1 {
        errors.push(error(
            "config.schemaVersion",
            "Only schemaVersion 1 is supported",
        ));
    }
    if definition.placements.len() > 20 {
        errors.push(error(
            "config.placements",
            "At most 20 placements are allowed",
        ));
    }
    if definition.sources.is_empty() || definition.sources.len() > 4 {
        errors.push(error(
            "config.sources",
            "Between 1 and 4 source bindings are required",
        ));
    }
    if definition.series.is_empty() || definition.series.len() > 32 {
        errors.push(error(
            "config.series",
            "Between 1 and 32 series are required",
        ));
    }
    if let ChartTimeframePolicy::Relative { preset } = &definition.timeframe {
        if !["1h", "6h", "24h", "7d", "30d", "90d", "1y"].contains(&preset.as_str()) {
            errors.push(error(
                "config.timeframe.preset",
                "Unsupported relative timeframe",
            ));
        }
    }
    let source_ids: HashSet<_> = definition
        .sources
        .iter()
        .map(|source| source.id.as_str())
        .collect();
    if source_ids.len() != definition.sources.len() {
        errors.push(error("config.sources", "Source binding IDs must be unique"));
    }
    let series_ids: HashSet<_> = definition
        .series
        .iter()
        .map(|series| series.id.as_str())
        .collect();
    if series_ids.len() != definition.series.len() {
        errors.push(error("config.series", "Series IDs must be unique"));
    }
    for placement in &definition.placements {
        if !id(&placement.dashboard_slug) {
            errors.push(error(
                "config.placements",
                "Invalid dashboard placement slug",
            ));
        }
    }
    for source in &definition.sources {
        if !id(&source.id) || !id(&source.source_id) {
            errors.push(error("config.sources", "Invalid source binding identifier"));
        }
        if !SOURCE_IDS.contains(&source.source_id.as_str()) {
            errors.push(error(
                &format!("config.sources.{}.sourceId", source.id),
                "Unknown chart source ID",
            ));
        }
        if source.source_id == "metrics.series" {
            match source.params.get("metric").and_then(Value::as_str) {
                Some(metric) if is_series_metric(metric) => {}
                _ => errors.push(error(
                    &format!("config.sources.{}.params.metric", source.id),
                    "Metric series requires a known series-capable metric parameter",
                )),
            }
        }
        if source.source_id == "efficiency.trend" {
            if let Some(window) = source.params.get("window") {
                if !matches!(window.as_str(), Some("24h" | "7d" | "30d")) {
                    errors.push(error(
                        &format!("config.sources.{}.params.window", source.id),
                        "Efficiency trend window must be 24h, 7d, or 30d",
                    ));
                }
            }
        }
        if matches!(
            source.source_id.as_str(),
            "charging.sessions" | "trips.daily" | "trips.cost-per-mile"
        ) {
            if let Some(grouping) = source.params.get("grouping") {
                if !matches!(grouping.as_str(), Some("day" | "week" | "month")) {
                    errors.push(error(
                        &format!("config.sources.{}.params.grouping", source.id),
                        "Period grouping must be day, week, or month",
                    ));
                }
            }
        }
        if source.source_id == "efficiency.temperature" {
            if let Some(view) = source.params.get("view") {
                if !matches!(view.as_str(), Some("bar" | "bar-line")) {
                    errors.push(error(
                        &format!("config.sources.{}.params.view", source.id),
                        "Chart view must be bar or bar-line",
                    ));
                }
            }
        }
        for filter in &source.filters {
            if !id(&filter.field)
                || ![
                    "eq",
                    "neq",
                    "gt",
                    "gte",
                    "lt",
                    "lte",
                    "in",
                    "not_in",
                    "is_null",
                    "is_not_null",
                ]
                .contains(&filter.operator.as_str())
            {
                errors.push(error(
                    "config.sources.filters",
                    "Invalid filter field or operator",
                ));
            }
            if !filter_fields(&source.source_id).contains(&filter.field.as_str()) {
                errors.push(error(
                    "config.sources.filters.field",
                    "Filter field is not supported by this source",
                ));
            }
            let no_value = matches!(filter.operator.as_str(), "is_null" | "is_not_null");
            if no_value != filter.value.is_none() {
                errors.push(error(
                    "config.sources.filters.value",
                    "Null checks require no value; other operators require one",
                ));
            }
            if let Some(value) = &filter.value {
                if !valid_filter_value(value) {
                    errors.push(error(
                        "config.sources.filters.value",
                        "Filter values must be scalar or a string/number array",
                    ));
                }
            }
        }
    }
    validate_ref(
        &definition.x.field,
        &source_ids,
        "config.x.field",
        &mut errors,
    );
    validate_source_field(
        &definition.x.field,
        &definition.sources,
        "config.x.field",
        &mut errors,
    );
    for (index, series) in definition.series.iter().enumerate() {
        validate_chart_color(
            &series.color,
            &format!("config.series.{index}.color"),
            &mut errors,
        );
        if let Some(alternate) = &series.alternate_color {
            validate_chart_color(
                alternate,
                &format!("config.series.{index}.alternateColor"),
                &mut errors,
            );
        }
        validate_ref(
            &series.y,
            &source_ids,
            &format!("config.series.{index}.y"),
            &mut errors,
        );
        validate_source_field(
            &series.y,
            &definition.sources,
            &format!("config.series.{index}.y"),
            &mut errors,
        );
        if let Some(x) = &series.x {
            validate_ref(
                x,
                &source_ids,
                &format!("config.series.{index}.x"),
                &mut errors,
            );
            validate_source_field(
                x,
                &definition.sources,
                &format!("config.series.{index}.x"),
                &mut errors,
            );
        }
        if let Some(binding) = definition
            .sources
            .iter()
            .find(|binding| binding.id == series.y.source_binding_id)
        {
            let mark = match series.mark.as_str() {
                "step" => "line",
                "histogram" => "bar",
                other => other,
            };
            if !marks_for_source(&binding.source_id).contains(&mark) {
                errors.push(error(
                    &format!("config.series.{index}.mark"),
                    "Mark is not supported by the selected source",
                ));
            }
        }
        if !finite_options(series.stroke_width, 0.5, 12.0)
            || !finite_options(series.point_size, 1.0, 24.0)
        {
            errors.push(error(
                "config.series",
                "Series dimensions must be finite and within bounds",
            ));
        }
        if series.y_axis == "y2" && definition.axes.y2.is_none() {
            errors.push(error("config.axes.y2", "A right-axis series requires y2"));
        }
        for transform in &series.transforms {
            validate_transform(transform, &mut errors);
        }
    }
    let transform_count: usize = definition
        .series
        .iter()
        .map(|series| series.transforms.len())
        .sum();
    if transform_count > 12 {
        errors.push(error(
            "config.series.transforms",
            "At most 12 transforms are allowed",
        ));
    }
    for axis in [&definition.axes.x, &definition.axes.y] {
        validate_axis(axis, &mut errors);
    }
    if let Some(axis) = definition.axes.y2.as_ref() {
        validate_axis(axis, &mut errors);
    }
    if let Some(smoothing) = &definition.display.data_smoothing {
        if !["rolling_average", "rolling_median"].contains(&smoothing.kind.as_str())
            || !(2..=1000).contains(&smoothing.window)
        {
            errors.push(error(
                "config.display.dataSmoothing",
                "Invalid smoothing definition",
            ));
        }
    }
    if errors.is_empty() {
        Ok(definition)
    } else {
        Err(errors)
    }
}

pub fn parse_and_validate_for_slug(
    slug: &str,
    value: &Value,
) -> Result<ChartDefinitionV1, Vec<ChartValidationError>> {
    let definition = parse_and_validate(value)?;
    let mut errors = validate_bundled_renderer_definition(slug, value, &definition);
    if errors.is_empty() {
        Ok(definition)
    } else {
        Err(std::mem::take(&mut errors))
    }
}

fn validate_bundled_renderer_definition(
    slug: &str,
    value: &Value,
    definition: &ChartDefinitionV1,
) -> Vec<ChartValidationError> {
    let capabilities: Vec<BundledRendererCapability> =
        serde_json::from_str(BUNDLED_RENDERER_CAPABILITIES)
            .expect("bundled renderer capability manifest must be valid");
    let Some(capability) = capabilities.iter().find(|candidate| candidate.slug == slug) else {
        return Vec::new();
    };
    let mut errors = Vec::new();
    let x_binding = definition
        .sources
        .iter()
        .find(|source| source.id == definition.x.field.source_binding_id);
    if !x_binding.is_some_and(|source| {
        source.source_id == capability.x.source_id
            && definition.x.field.field == capability.x.field
            && definition.x.kind == capability.x.kind
    }) {
        errors.push(error(
            "config.x",
            &format!(
                "The {slug} production renderer requires {} X data from {}.{}.",
                capability.x.kind, capability.x.source_id, capability.x.field
            ),
        ));
    }
    let defaults: Vec<Value> =
        serde_json::from_str(BUNDLED_CHART_DEFAULTS).expect("bundled chart defaults must be valid");
    let canonical = defaults
        .iter()
        .find(|chart| chart["slug"] == slug)
        .and_then(|chart| chart.get("definition"))
        .expect("every bundled renderer capability must have a default definition");
    if value.get("timeframe") != canonical.get("timeframe") {
        errors.push(error(
            "config.timeframe",
            "Bundled charts inherit the active dashboard timeframe so preview and dashboard data stay identical.",
        ));
    }
    for axis_id in ["x", "y", "y2"] {
        let pointer = format!("/axes/{axis_id}/unit");
        if value.pointer(&pointer) != canonical.pointer(&pointer) {
            errors.push(error(
                &format!("config.axes.{axis_id}.unit"),
                "Bundled renderer units are owned by the production data adapter.",
            ));
        }
    }
    if value.pointer("/display/emptyTitle") != canonical.pointer("/display/emptyTitle")
        || value.pointer("/display/emptyDescription")
            != canonical.pointer("/display/emptyDescription")
    {
        errors.push(error(
            "config.display.emptyTitle",
            "Bundled empty-state copy is owned by the production renderer.",
        ));
    }
    if value.get("rendererId") != canonical.get("rendererId") {
        errors.push(error(
            "config.rendererId",
            "Bundled renderer selection cannot be changed.",
        ));
    }
    if capability.editing != "rich" {
        if fixed_sources(value, capability) != fixed_sources(canonical, capability) {
            errors.push(error(
                "config.sources",
                "This bundled renderer owns its data bindings; duplicate the chart to build a custom source configuration.",
            ));
        }
        if series_without_colors(value) != series_without_colors(canonical) {
            errors.push(error(
                "config.series",
                "This bundled renderer supports curve color edits only; its curve order, labels, marks, and axes are fixed.",
            ));
        }
        if value.get("x") != canonical.get("x") {
            errors.push(error(
                "config.x",
                "This bundled renderer owns its X-axis encoding.",
            ));
        }
        let mut comparable_axes = value.get("axes").cloned().unwrap_or(Value::Null);
        let canonical_axes = canonical.get("axes").cloned().unwrap_or(Value::Null);
        if matches!(
            capability.renderer.as_str(),
            "daily-charge-sessions"
                | "daily-energy-bars"
                | "charging-cost-bars"
                | "daily-driving-bars"
                | "cost-per-mile-bars"
                | "phantom-drain"
                | "tire-pressure-timeline"
        ) {
            comparable_axes["y"]["domain"] = canonical_axes["y"]["domain"].clone();
        }
        if comparable_axes != canonical_axes {
            errors.push(error(
                "config.axes",
                "This bundled renderer supports only its production axis contract; use dashboard chart settings for a temporary range.",
            ));
        }
        if value.get("display") != canonical.get("display") {
            errors.push(error(
                "config.display",
                "This bundled renderer owns its legend, grid, tooltip, and smoothing presentation.",
            ));
        }
        if value.get("interaction") != canonical.get("interaction") {
            errors.push(error(
                "config.interaction",
                "This bundled renderer owns its interaction behavior.",
            ));
        }
    }
    for (index, series) in definition.series.iter().enumerate() {
        let binding = definition
            .sources
            .iter()
            .find(|source| source.id == series.y.source_binding_id);
        if !binding.is_some_and(|source| {
            capability
                .curves
                .iter()
                .any(|curve| curve.source_id == source.source_id && curve.field == series.y.field)
        }) {
            errors.push(error(
                &format!("config.series.{index}.y"),
                &format!("The {slug} production renderer does not support this curve."),
            ));
        }
        if series.alternate_color.is_some() && !capability.alternate_color {
            errors.push(error(
                &format!("config.series.{index}.alternateColor"),
                "This bundled renderer does not use a second curve color.",
            ));
        }
        if series.x.is_some() {
            errors.push(error(
                &format!("config.series.{index}.x"),
                "Per-series X fields are supported only by independent custom charts.",
            ));
        }
        if series
            .transforms
            .iter()
            .any(|transform| !matches!(transform, ChartTransformDefinition::None))
        {
            errors.push(error(
                &format!("config.series.{index}.transforms"),
                "Transforms are not supported by bundled production renderers.",
            ));
        }
        if series.stack_id.is_some() && !matches!(series.mark.as_str(), "bar" | "histogram") {
            errors.push(error(
                &format!("config.series.{index}.stackId"),
                "Stacking is supported only for bar or histogram curves.",
            ));
        }
        if series.connect_gaps.is_some() {
            errors.push(error(
                &format!("config.series.{index}.connectGaps"),
                "Use the chart-level connectGaps setting for bundled charts.",
            ));
        }
        if series.value_format.is_some() {
            errors.push(error(
                &format!("config.series.{index}.valueFormat"),
                "Per-curve value formatting is not supported by bundled production renderers.",
            ));
        }
    }
    if definition
        .annotations
        .as_ref()
        .is_some_and(|annotations| !annotations.is_empty())
    {
        errors.push(error(
            "config.annotations",
            "Annotations are supported only by independent custom charts.",
        ));
    }
    if definition.display.data_smoothing.is_some() {
        errors.push(error(
            "config.display.dataSmoothing",
            "Use curve smoothness for bundled production renderers.",
        ));
    }
    if !definition.interaction.pan_zoom {
        errors.push(error(
            "config.interaction.panZoom",
            "Bundled production charts require pan and zoom.",
        ));
    }
    if !definition.interaction.touch_explore {
        errors.push(error(
            "config.interaction.touchExplore",
            "Bundled production charts require touch exploration.",
        ));
    }
    for (axis_id, axis) in [
        ("x", Some(&definition.axes.x)),
        ("y", Some(&definition.axes.y)),
        ("y2", definition.axes.y2.as_ref()),
    ] {
        let Some(axis) = axis else { continue };
        if axis.scale == "log" {
            errors.push(error(
                &format!("config.axes.{axis_id}.scale"),
                "Logarithmic axes are not supported by bundled production renderers.",
            ));
        }
        if axis.tick_format.is_some() {
            errors.push(error(
                &format!("config.axes.{axis_id}.tickFormat"),
                "Custom tick formats are not supported by bundled production renderers.",
            ));
        }
    }
    errors
}

fn validate_chart_color(
    color: &ChartColorDefinition,
    path: &str,
    errors: &mut Vec<ChartValidationError>,
) {
    match color {
        ChartColorDefinition::Token { token } if !valid_chart_color_token(token) => {
            errors.push(error(&format!("{path}.token"), "Unknown chart color token"))
        }
        ChartColorDefinition::Custom { light, dark }
            if !valid_custom_color(light) || !valid_custom_color(dark) =>
        {
            errors.push(error(
                path,
                "Custom chart colors must be hex, rgb, rgba, hsl, or hsla values",
            ))
        }
        _ => {}
    }
}

/// The sources without the settings an owner may edit: the default period and
/// the default view, on the charts that have one.
fn fixed_sources(value: &Value, capability: &BundledRendererCapability) -> Value {
    let mut sources = value.get("sources").cloned().unwrap_or(Value::Null);
    for source in sources.as_array_mut().into_iter().flatten() {
        if let Some(params) = source.get_mut("params").and_then(Value::as_object_mut) {
            if capability.period_grouping {
                params.remove("grouping");
            }
            if capability.view_switch {
                params.remove("view");
            }
        }
    }
    sources
}

fn series_without_colors(value: &Value) -> Value {
    let mut series = value.get("series").cloned().unwrap_or(Value::Null);
    if let Some(items) = series.as_array_mut() {
        for item in items {
            if let Some(object) = item.as_object_mut() {
                object.remove("color");
                object.remove("alternateColor");
            }
        }
    }
    series
}

fn error(path: &str, message: &str) -> ChartValidationError {
    ChartValidationError {
        path: path.into(),
        message: message.into(),
    }
}
fn validate_ref(
    reference: &ChartFieldRef,
    ids: &HashSet<&str>,
    path: &str,
    errors: &mut Vec<ChartValidationError>,
) {
    if !ids.contains(reference.source_binding_id.as_str()) || !id(&reference.field) {
        errors.push(error(
            path,
            "Unknown source binding or invalid field identifier",
        ));
    }
}

fn validate_source_field(
    reference: &ChartFieldRef,
    sources: &[ChartSourceBinding],
    path: &str,
    errors: &mut Vec<ChartValidationError>,
) {
    if let Some(source) = sources
        .iter()
        .find(|source| source.id == reference.source_binding_id)
    {
        let valid = if source.source_id == "metrics.series" {
            reference.field == "timestamp"
                || source
                    .params
                    .get("metric")
                    .and_then(Value::as_str)
                    .is_some_and(|metric| metric == reference.field && is_series_metric(metric))
        } else {
            source_fields(&source.source_id).contains(&reference.field.as_str())
        };
        if !valid {
            errors.push(error(
                path,
                "Field is not available from the selected source or does not match its metric parameter",
            ));
        }
    }
}

fn source_fields(source_id: &str) -> &'static [&'static str] {
    match source_id {
        "metrics.series" => &["timestamp"],
        "battery.mileage" => &[
            "timestamp",
            "odometer_miles",
            "usable_kwh",
            "range_mi",
            "projected_max_range_mi",
            "degradation_pct",
        ],
        "battery.degradation" => &["timestamp", "capacity_pct", "degradation_pct"],
        "battery.idle-drain" => &[
            "day_start",
            "soc_lost_pct",
            "parked_hours",
            "drain_rate_pct_per_hour",
        ],
        "charging.sessions" => &[
            "day_start",
            "total_energy_kwh",
            "session_count",
            "ac_energy_kwh",
            "dc_energy_kwh",
            "home_cost_usd",
            "away_ac_cost_usd",
            "dc_cost_usd",
            "unknown_cost_usd",
        ],
        "trips.daily" => &[
            "day_start",
            "distance_miles",
            "trip_count",
            "duration_seconds",
            "max_speed_mph",
        ],
        "trips.cost-per-mile" => &[
            "day_start",
            "driving_cost_per_mi",
            "parked_cost_per_mi",
            "price_per_kwh",
            "distance_miles",
            "drive_energy_kwh",
            "parked_energy_kwh",
        ],
        "charging.charge-curve" => &[
            "timestamp",
            "elapsed_minutes",
            "soc_pct",
            "power_kw",
            "energy_kwh",
        ],
        "charging.curve-analysis" => &["soc_pct", "power_kw", "trend_kw"],
        "efficiency.trend" => &["timestamp", "trip_efficiency_wh_mi", "rolling_24h_wh_mi"],
        "efficiency.temperature" => &[
            "temp_c_low",
            "temp_c_high",
            "avg_efficiency_wh_mi",
            "total_miles",
            "avg_speed_mph",
        ],
        "efficiency.drive-mode" => &["drive_mode", "avg_efficiency_wh_mi", "trip_count"],
        "efficiency.trip-tags" => &[
            "tag_name",
            "tag_id",
            "avg_efficiency_wh_mi",
            "trip_count",
            "total_miles",
            "coverage",
        ],
        "efficiency.speed" | "efficiency.trip-length" => &[
            "band_low",
            "band_high",
            "avg_efficiency_wh_mi",
            "trip_count",
            "total_miles",
        ],
        "trips.tire-pressure-timeline" => &[
            "timestamp",
            "front_left_psi",
            "front_right_psi",
            "rear_left_psi",
            "rear_right_psi",
        ],
        _ => &[],
    }
}

fn filter_fields(source_id: &str) -> &'static [&'static str] {
    match source_id {
        "metrics.series" => &["metric"],
        "efficiency.trend"
        | "efficiency.temperature"
        | "efficiency.speed"
        | "efficiency.trip-length" => &["trip_tag_id"],
        "efficiency.drive-mode" => &["drive_mode"],
        "efficiency.trip-tags" | "trips.tire-pressure-timeline" => &["tag_id", "trip_tag_id"],
        _ => &[],
    }
}

fn marks_for_source(source_id: &str) -> &'static [&'static str] {
    match source_id {
        "metrics.series" => &["line", "area", "step", "bar", "scatter", "histogram"],
        "battery.mileage" | "battery.degradation" => &["line", "area", "step", "scatter"],
        "battery.idle-drain" => &["line", "area", "bar", "scatter"],
        "charging.sessions" => &["bar", "line", "area", "scatter"],
        "charging.charge-curve" => &["line", "area", "step", "scatter"],
        "charging.curve-analysis" => &["scatter", "line", "area"],
        "efficiency.trend" => &["line", "area", "step", "scatter"],
        "efficiency.temperature" => &["scatter", "bar", "line"],
        "efficiency.drive-mode" | "efficiency.trip-tags" => &["bar"],
        "efficiency.speed" | "efficiency.trip-length" => &["bar", "line", "scatter"],
        "trips.tire-pressure-timeline" => &["line", "area", "step", "scatter"],
        "trips.daily" | "trips.cost-per-mile" => &["bar", "line", "area", "scatter"],
        _ => &[],
    }
}
fn finite_options(value: Option<f64>, min: f64, max: f64) -> bool {
    value
        .map(|v| finite(v) && v >= min && v <= max)
        .unwrap_or(true)
}
fn valid_filter_value(value: &Value) -> bool {
    match value {
        Value::String(s) => s.len() <= 160,
        Value::Number(n) => n.as_f64().is_some_and(f64::is_finite),
        Value::Bool(_) | Value::Null => true,
        Value::Array(items) => {
            items.len() <= 100
                && items.iter().all(|item| match item {
                    Value::String(s) => s.len() <= 160,
                    Value::Number(n) => n.as_f64().is_some_and(f64::is_finite),
                    _ => false,
                })
        }
        _ => false,
    }
}
fn validate_transform(
    transform: &ChartTransformDefinition,
    errors: &mut Vec<ChartValidationError>,
) {
    match transform {
        ChartTransformDefinition::Scale { factor }
        | ChartTransformDefinition::HistogramBin { size: factor }
            if !finite(*factor) || *factor <= 0.0 =>
        {
            errors.push(error(
                "config.series.transforms",
                "Transform numeric values must be finite and positive",
            ))
        }
        ChartTransformDefinition::Offset { amount } if !finite(*amount) => errors.push(error(
            "config.series.transforms",
            "Transform numeric values must be finite",
        )),
        ChartTransformDefinition::RollingAverage { window }
        | ChartTransformDefinition::RollingMedian { window }
            if !(2..=1000).contains(window) =>
        {
            errors.push(error(
                "config.series.transforms",
                "Transform windows must be between 2 and 1000",
            ))
        }
        ChartTransformDefinition::FixedTimeBin { milliseconds }
            if *milliseconds == 0 || *milliseconds > 31_536_000_000 =>
        {
            errors.push(error(
                "config.series.transforms",
                "Transform bin is out of bounds",
            ))
        }
        ChartTransformDefinition::Expression { formula }
            if formula.trim().is_empty() || formula.len() > 512 =>
        {
            errors.push(error(
                "config.series.transforms.formula",
                "Expression is empty or too long",
            ))
        }
        _ => {}
    }
}
fn validate_axis(axis: &ChartAxisDefinition, errors: &mut Vec<ChartValidationError>) {
    if !["linear", "log"].contains(&axis.scale.as_str()) {
        errors.push(error("config.axes", "Unsupported axis scale"));
    }
    if let ChartAxisDomain::Fixed { min, max } = axis.domain {
        if !finite(min)
            || !finite(max)
            || min >= max
            || (axis.scale == "log" && (min <= 0.0 || max <= 0.0))
        {
            errors.push(error("config.axes.domain", "Invalid fixed axis range"));
        }
    }
}
fn find_forbidden(value: &Value, path: &str, errors: &mut Vec<ChartValidationError>) {
    match value {
        Value::Array(items) => items
            .iter()
            .enumerate()
            .for_each(|(i, v)| find_forbidden(v, &format!("{path}.{i}"), errors)),
        Value::Object(object) => {
            for (key, child) in object {
                if FORBIDDEN_KEYS.contains(&key.replace('_', "").to_ascii_lowercase().as_str()) {
                    errors.push(error(
                        &format!("{path}.{key}"),
                        "Executable, remote, SQL, HTML, or CSS fields are not allowed",
                    ));
                }
                find_forbidden(child, &format!("{path}.{key}"), errors);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn valid() -> Value {
        serde_json::json!({"schemaVersion":1,"placements":[{"dashboardSlug":"overview"}],"timeframe":{"mode":"dashboard"},"sources":[{"id":"main","sourceId":"metrics.series","params":{"metric":"battery_level"},"filters":[],"inherit":{"vehicle":true,"timeframe":true}}],"x":{"field":{"sourceBindingId":"main","field":"timestamp"},"kind":"time"},"series":[{"id":"soc","label":"SoC","y":{"sourceBindingId":"main","field":"battery_level"},"mark":"line","yAxis":"y","color":{"mode":"token","token":"accent"},"transforms":[]}],"axes":{"x":{"scale":"linear","domain":{"mode":"auto"}},"y":{"scale":"linear","domain":{"mode":"auto"}}},"display":{"legend":"auto","grid":true,"tooltip":true,"timeFilter":"raw","curveSmoothness":"straight"},"interaction":{"panZoom":true,"touchExplore":true,"connectGaps":true}})
    }
    #[test]
    fn accepts_valid_definition() {
        assert!(parse_and_validate(&valid()).is_ok());
    }
    #[test]
    fn accepts_optional_series_fill_metadata() {
        let mut value = valid();
        value["series"][0]["fill"] = true.into();
        let parsed = parse_and_validate(&value).expect("fill is backward-compatible metadata");
        assert_eq!(parsed.series[0].fill, Some(true));
    }
    #[test]
    fn rejects_unknown_schema_and_forbidden_keys() {
        let mut value = valid();
        value["schemaVersion"] = 2.into();
        value["url"] = "https://example.invalid".into();
        let errors = parse_and_validate(&value).expect_err("invalid");
        assert!(errors.iter().any(|e| e.path.contains("schemaVersion")));
        assert!(errors.iter().any(|e| e.path.contains("url")));
    }
    #[test]
    fn efficiency_trend_window_accepts_only_known_windows() {
        let mut value = valid();
        value["sources"][0] = serde_json::json!({"id":"main","sourceId":"efficiency.trend","params":{},"filters":[],"inherit":{"vehicle":true,"timeframe":true}});
        value["series"][0]["y"]["field"] = "rolling_24h_wh_mi".into();
        assert!(parse_and_validate(&value).is_ok(), "the window is optional");
        for window in ["24h", "7d", "30d"] {
            value["sources"][0]["params"]["window"] = window.into();
            assert!(
                parse_and_validate(&value).is_ok(),
                "{window} is a known window"
            );
        }
        value["sources"][0]["params"]["window"] = "90d".into();
        let errors = parse_and_validate(&value).expect_err("unknown window");
        assert!(errors
            .iter()
            .any(|e| e.path == "config.sources.main.params.window"));
    }
    #[test]
    fn rejects_unknown_source_and_bad_axis() {
        let mut value = valid();
        value["sources"][0]["sourceId"] = "unknown.source".into();
        value["axes"]["y"]["domain"] = serde_json::json!({"mode":"fixed","min":2,"max":1});
        assert!(parse_and_validate(&value).is_err());
    }
    #[test]
    fn validates_legacy_and_series_color_tokens_and_custom_literals() {
        let mut slot = valid();
        slot["series"][0]["color"] = serde_json::json!({"mode":"token","token":"series-16"});
        assert!(parse_and_validate(&slot).is_ok());

        let mut unknown = valid();
        unknown["series"][0]["color"] = serde_json::json!({"mode":"token","token":"series-17"});
        assert!(parse_and_validate(&unknown).is_err());

        let mut legacy_custom = valid();
        legacy_custom["series"][0]["color"] =
            serde_json::json!({"mode":"custom","light":"rgb(1, 2, 3)","dark":"hsl(10, 20%, 30%)"});
        assert!(parse_and_validate(&legacy_custom).is_ok());

        let mut unsafe_custom = valid();
        unsafe_custom["series"][0]["color"] = serde_json::json!({"mode":"custom","light":"url(https://example.test)","dark":"#123456"});
        assert!(parse_and_validate(&unsafe_custom).is_err());
    }
    #[test]
    fn validates_alternate_park_colors_for_the_phantom_drain_renderer_only() {
        let defaults: Vec<Value> =
            serde_json::from_str(include_str!("../../charts/defaults.json")).unwrap();
        let definition_of = |slug: &str| {
            defaults.iter().find(|chart| chart["slug"] == slug).unwrap()["definition"].clone()
        };

        let mut phantom = definition_of("phantom-drain");
        phantom["series"][0]["alternateColor"] =
            serde_json::json!({"mode":"token","token":"series-04"});
        assert!(parse_and_validate_for_slug("phantom-drain", &phantom).is_ok());
        phantom["series"][0]["color"] =
            serde_json::json!({"mode":"custom","light":"#112233","dark":"rgb(1, 2, 3)"});
        phantom["series"][0]["alternateColor"] =
            serde_json::json!({"mode":"custom","light":"#445566","dark":"hsl(10, 20%, 30%)"});
        assert!(parse_and_validate_for_slug("phantom-drain", &phantom).is_ok());

        phantom["series"][0]["alternateColor"] =
            serde_json::json!({"mode":"token","token":"series-17"});
        let errors = parse_and_validate_for_slug("phantom-drain", &phantom).expect_err("bad token");
        assert!(errors
            .iter()
            .any(|error| error.path == "config.series.0.alternateColor.token"));
        phantom["series"][0]["alternateColor"] = serde_json::json!(
            {"mode":"custom","light":"url(https://example.test)","dark":"#123456"}
        );
        let errors = parse_and_validate_for_slug("phantom-drain", &phantom).expect_err("unsafe");
        assert!(errors
            .iter()
            .any(|error| error.path == "config.series.0.alternateColor"));

        // Another bundled renderer has no second color to apply.
        let mut other = definition_of("charging-sessions-energy");
        other["series"][0]["alternateColor"] = serde_json::json!({"mode":"token","token":"sky"});
        let errors = parse_and_validate_for_slug("charging-sessions-energy", &other)
            .expect_err("unsupported");
        assert!(errors
            .iter()
            .any(|error| error.path == "config.series.0.alternateColor"));
    }

    #[test]
    fn rejects_unknown_or_mismatched_metric_series_bindings() {
        let mut unknown = valid();
        unknown["sources"][0]["params"]["metric"] = "not_a_metric".into();
        let errors = parse_and_validate(&unknown).expect_err("unknown metric");
        assert!(errors
            .iter()
            .any(|error| error.path.contains("params.metric")));

        let mut mismatched = valid();
        mismatched["series"][0]["y"]["field"] = "range_miles".into();
        let errors = parse_and_validate(&mismatched).expect_err("mismatched field");
        assert!(errors.iter().any(|error| error.path.contains("series.0.y")));
    }

    #[test]
    fn bundled_renderer_rejects_configuration_it_cannot_apply() {
        let defaults: Vec<Value> =
            serde_json::from_str(include_str!("../../charts/defaults.json")).unwrap();
        let mut config = defaults
            .iter()
            .find(|chart| chart["slug"] == "battery-capacity-mileage")
            .unwrap()["definition"]
            .clone();
        assert!(parse_and_validate_for_slug("battery-capacity-mileage", &config).is_ok());

        config["timeframe"] = serde_json::json!({ "mode": "relative", "preset": "7d" });
        config["x"]["kind"] = "number".into();
        config["axes"]["y"]["unit"] = "percent".into();
        config["display"]["emptyTitle"] = "Edited empty state".into();
        config["rendererId"] = "other-renderer".into();
        config["series"][0]["transforms"] = serde_json::json!([{ "kind": "scale", "factor": 2.0 }]);
        let errors = parse_and_validate_for_slug("battery-capacity-mileage", &config)
            .expect_err("unsupported bundled geometry must not be silently accepted");
        assert!(errors.iter().any(|error| error.path == "config.x"));
        assert!(errors.iter().any(|error| error.path == "config.timeframe"));
        assert!(errors
            .iter()
            .any(|error| error.path == "config.axes.y.unit"));
        assert!(errors
            .iter()
            .any(|error| error.path == "config.display.emptyTitle"));
        assert!(errors.iter().any(|error| error.path == "config.rendererId"));
        assert!(errors
            .iter()
            .any(|error| error.path == "config.series.0.transforms"));

        assert!(parse_and_validate_for_slug("independent-custom-chart", &config).is_ok());
    }

    #[test]
    fn a_period_chart_can_change_only_its_default_period() {
        let defaults: Vec<Value> = serde_json::from_str(BUNDLED_CHART_DEFAULTS).unwrap();
        let definition_of = |slug: &str| {
            defaults.iter().find(|chart| chart["slug"] == slug).unwrap()["definition"].clone()
        };
        for slug in [
            "charging-weekly-energy",
            "charging-cost",
            "daily-driving",
            "cost-per-mile",
        ] {
            let mut config = definition_of(slug);
            for grouping in ["day", "week", "month"] {
                config["sources"][0]["params"]["grouping"] = grouping.into();
                assert!(
                    parse_and_validate_for_slug(slug, &config).is_ok(),
                    "{slug} {grouping}"
                );
            }
            config["sources"][0]["params"]["grouping"] = "fortnight".into();
            assert!(parse_and_validate_for_slug(slug, &config).is_err());
            config["sources"][0]["params"] = serde_json::json!({ "other": 1 });
            assert!(parse_and_validate_for_slug(slug, &config).is_err());
        }
        let mut other = definition_of("charging-sessions-energy");
        other["sources"][0]["params"]["grouping"] = "week".into();
        assert!(parse_and_validate_for_slug("charging-sessions-energy", &other).is_err());
    }

    #[test]
    fn the_temperature_chart_can_change_only_its_default_view() {
        let defaults: Vec<Value> = serde_json::from_str(BUNDLED_CHART_DEFAULTS).unwrap();
        let definition_of = |slug: &str| {
            defaults.iter().find(|chart| chart["slug"] == slug).unwrap()["definition"].clone()
        };
        let slug = "efficiency-temperature";
        let mut config = definition_of(slug);
        // The app default, and every copy saved before the setting, has none.
        assert_eq!(config["sources"][0]["params"], serde_json::json!({}));
        assert!(parse_and_validate_for_slug(slug, &config).is_ok());
        for view in ["bar", "bar-line"] {
            config["sources"][0]["params"]["view"] = view.into();
            assert!(parse_and_validate_for_slug(slug, &config).is_ok(), "{view}");
        }
        config["sources"][0]["params"]["view"] = "pie".into();
        assert!(parse_and_validate_for_slug(slug, &config).is_err());
        config["sources"][0]["params"] = serde_json::json!({ "grouping": "week" });
        assert!(parse_and_validate_for_slug(slug, &config).is_err());

        let mut speed = definition_of("efficiency-trip-avg-speed");
        speed["sources"][0]["params"]["view"] = "bar".into();
        assert!(parse_and_validate_for_slug("efficiency-trip-avg-speed", &speed).is_err());
    }

    #[test]
    fn aggregate_bundled_renderer_rejects_no_op_visual_edits() {
        let defaults: Vec<Value> = serde_json::from_str(BUNDLED_CHART_DEFAULTS).unwrap();
        let mut config = defaults
            .iter()
            .find(|chart| chart["slug"] == "charging-weekly-energy")
            .unwrap()["definition"]
            .clone();
        config["series"][0]["label"] = "Edited label".into();
        config["display"]["grid"] = (!config["display"]["grid"].as_bool().unwrap()).into();
        let errors = parse_and_validate_for_slug("charging-weekly-energy", &config)
            .expect_err("ignored aggregate visual edits must be rejected");
        assert!(
            errors.iter().any(|error| error.path == "config.series"),
            "unexpected errors: {errors:?}"
        );
        assert!(
            errors.iter().any(|error| error.path == "config.display"),
            "unexpected errors: {errors:?}"
        );
    }

    #[test]
    fn charging_curve_analysis_rejects_fixed_geometry_edits() {
        let defaults: Vec<Value> = serde_json::from_str(BUNDLED_CHART_DEFAULTS).unwrap();
        let mut config = defaults
            .iter()
            .find(|chart| chart["slug"] == "charging-curve-analysis")
            .unwrap()["definition"]
            .clone();
        config["series"][0]["mark"] = "line".into();
        config["series"][0]["fill"] = true.into();
        let errors = parse_and_validate_for_slug("charging-curve-analysis", &config)
            .expect_err("constructed charge-curve geometry must remain fixed");
        assert!(
            errors.iter().any(|error| error.path == "config.series"),
            "unexpected errors: {errors:?}"
        );
    }

    #[test]
    fn bundled_renderer_manifest_matches_seed_inventory() {
        let defaults: Vec<Value> =
            serde_json::from_str(include_str!("../../charts/defaults.json")).unwrap();
        let capabilities: Vec<BundledRendererCapability> =
            serde_json::from_str(BUNDLED_RENDERER_CAPABILITIES).unwrap();
        let default_slugs = defaults
            .iter()
            .map(|chart| chart["slug"].as_str().unwrap())
            .collect::<HashSet<_>>();
        let capability_slugs = capabilities
            .iter()
            .map(|capability| capability.slug.as_str())
            .collect::<HashSet<_>>();
        assert_eq!(default_slugs, capability_slugs);
        assert_eq!(capability_slugs.len(), capabilities.len());
        for chart in &defaults {
            let slug = chart["slug"].as_str().unwrap();
            parse_and_validate_for_slug(slug, &chart["definition"])
                .unwrap_or_else(|errors| panic!("invalid bundled default {slug}: {errors:?}"));
        }
    }
}
