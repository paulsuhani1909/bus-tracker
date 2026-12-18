use std::sync::Arc;

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Query, Request, State,
    },
    http::{header::CONTENT_TYPE, HeaderName, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use redis::aio::ConnectionManager;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::broadcast::{self, error::RecvError};
use tower_http::cors::{Any, CorsLayer};

/// Redis GEO set that holds every bus position.
const GEO_KEY: &str = "buses:geo";
/// A bus that has not reported for this long is treated as offline.
const BUS_TTL_SECS: u64 = 30;
/// Redis GEO only accepts latitudes inside this range.
const MAX_LAT: f64 = 85.05112878;
/// Header that carries the API key on position reports.
const API_KEY_HEADER: &str = "x-api-key";

#[derive(Clone)]
pub struct AppState {
    redis: ConnectionManager,
    /// Every accepted position is sent here as a JSON text message.
    tx: broadcast::Sender<String>,
    /// When set, `POST /api/location` needs this value in the `X-API-Key` header.
    api_key: Option<Arc<str>>,
}

impl AppState {
    /// `api_key`: pass `None` (or an empty string) to leave position reports open.
    pub fn new(redis: ConnectionManager, api_key: Option<String>) -> Self {
        let (tx, _rx) = broadcast::channel(256);
        let api_key = api_key
            .filter(|k| !k.is_empty())
            .map(|k| Arc::<str>::from(k));
        Self { redis, tx, api_key }
    }

    pub fn auth_enabled(&self) -> bool {
        self.api_key.is_some()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BusUpdate {
    bus_id: String,
    route: String,
    lat: f64,
    lon: f64,
    #[serde(default)]
    speed_kmh: f64,
    #[serde(default)]
    heading: f64,
}

#[derive(Debug, Serialize)]
struct NearbyBus {
    #[serde(flatten)]
    bus: BusUpdate,
    distance_m: f64,
}

#[derive(Debug, Deserialize)]
struct NearbyParams {
    lat: f64,
    lon: f64,
    #[serde(default = "default_radius")]
    radius_m: f64,
}

fn default_radius() -> f64 {
    2000.0
}

type ApiError = (StatusCode, String);

fn internal<E: std::fmt::Display>(e: E) -> ApiError {
    (StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
}

fn check_point(lat: f64, lon: f64) -> Result<(), String> {
    if !lat.is_finite() || !lon.is_finite() {
        return Err("lat and lon must be numbers".into());
    }
    if lat.abs() > MAX_LAT {
        return Err(format!("lat must be between -{MAX_LAT} and {MAX_LAT}"));
    }
    if lon.abs() > 180.0 {
        return Err("lon must be between -180 and 180".into());
    }
    Ok(())
}

fn validate(update: &BusUpdate) -> Result<(), String> {
    let id = &update.bus_id;
    if id.is_empty() || id.len() > 64 {
        return Err("bus_id must be 1 to 64 characters".into());
    }
    if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("bus_id may only contain letters, digits, - and _".into());
    }
    if update.route.is_empty() || update.route.len() > 64 {
        return Err("route must be 1 to 64 characters".into());
    }
    check_point(update.lat, update.lon)
}

/// Compare two byte strings without stopping at the first difference,
/// so the time taken does not reveal how much of a guessed key was right.
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Is a request allowed to report a position?
/// With no key configured everything is allowed (handy for local development).
fn is_authorized(expected: Option<&str>, provided: Option<&str>) -> bool {
    match expected {
        None => true,
        Some(key) => provided.is_some_and(|p| constant_time_eq(key.as_bytes(), p.as_bytes())),
    }
}

/// Runs before `POST /api/location` and turns away requests without the right key.
async fn require_key(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let provided = req
        .headers()
        .get(API_KEY_HEADER)
        .and_then(|v| v.to_str().ok());
    if !is_authorized(state.api_key.as_deref(), provided) {
        return Err((
            StatusCode::UNAUTHORIZED,
            "missing or wrong X-API-Key header".into(),
        ));
    }
    Ok(next.run(req).await)
}

/// The message pushed to WebSocket clients when a bus reports.
fn update_message(bus: &BusUpdate) -> String {
    json!({ "type": "update", "bus": bus }).to_string()
}

/// The message sent once when a client connects: every bus that is online now.
fn snapshot_message(buses: &[BusUpdate]) -> String {
    json!({ "type": "snapshot", "buses": buses }).to_string()
}

/// All buses that reported within the last `BUS_TTL_SECS` seconds.
async fn live_buses(conn: &mut ConnectionManager) -> redis::RedisResult<Vec<BusUpdate>> {
    // The GEO set is a sorted set, so ZRANGE lists every member.
    let ids: Vec<String> = redis::cmd("ZRANGE")
        .arg(GEO_KEY)
        .arg(0)
        .arg(-1)
        .query_async(conn)
        .await?;
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let keys: Vec<String> = ids.iter().map(|id| format!("bus:{id}")).collect();
    let details: Vec<Option<String>> = redis::cmd("MGET").arg(&keys).query_async(conn).await?;
    Ok(details
        .into_iter()
        .flatten()
        .filter_map(|json| serde_json::from_str::<BusUpdate>(&json).ok())
        .collect())
}

async fn health() -> &'static str {
    "ok"
}

/// A bus (or the simulator) reports where it is right now.
async fn post_location(
    State(state): State<AppState>,
    Json(update): Json<BusUpdate>,
) -> Result<StatusCode, ApiError> {
    validate(&update).map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    let json = serde_json::to_string(&update).map_err(internal)?;
    let mut conn = state.redis.clone();

    let _: () = redis::pipe()
        .cmd("GEOADD")
        .arg(GEO_KEY)
        .arg(update.lon)
        .arg(update.lat)
        .arg(&update.bus_id)
        .ignore()
        .cmd("SET")
        .arg(format!("bus:{}", update.bus_id))
        .arg(json)
        .arg("EX")
        .arg(BUS_TTL_SECS)
        .ignore()
        .query_async(&mut conn)
        .await
        .map_err(internal)?;

    // Tell every connected client. It is fine if nobody is listening.
    let _ = state.tx.send(update_message(&update));

    Ok(StatusCode::NO_CONTENT)
}

/// WebSocket: one snapshot on connect, then a message for every position update.
async fn ws_handler(ws: WebSocketUpgrade, State(state): State<AppState>) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_socket(socket, state))
}

async fn handle_socket(mut socket: WebSocket, state: AppState) {
    // Subscribe first so no update is missed while the snapshot is loaded.
    let mut rx = state.tx.subscribe();

    let mut conn = state.redis.clone();
    let buses = live_buses(&mut conn).await.unwrap_or_default();
    if socket
        .send(Message::Text(snapshot_message(&buses)))
        .await
        .is_err()
    {
        return;
    }

    loop {
        tokio::select! {
            update = rx.recv() => match update {
                Ok(text) => {
                    if socket.send(Message::Text(text)).await.is_err() {
                        break;
                    }
                }
                // This client was too slow and missed some updates. Keep going.
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => break,
            },
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                _ => {}
            },
        }
    }
}

/// Buses within `radius_m` metres of a point, nearest first.
async fn get_nearby(
    State(state): State<AppState>,
    Query(p): Query<NearbyParams>,
) -> Result<Json<Vec<NearbyBus>>, ApiError> {
    check_point(p.lat, p.lon).map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    if !(p.radius_m > 0.0 && p.radius_m <= 50_000.0) {
        return Err((
            StatusCode::BAD_REQUEST,
            "radius_m must be between 0 and 50000".into(),
        ));
    }
    let mut conn = state.redis.clone();

    // Each hit is [member, distance in metres, [lon, lat]].
    let hits: Vec<(String, String, (f64, f64))> = redis::cmd("GEOSEARCH")
        .arg(GEO_KEY)
        .arg("FROMLONLAT")
        .arg(p.lon)
        .arg(p.lat)
        .arg("BYRADIUS")
        .arg(p.radius_m)
        .arg("m")
        .arg("ASC")
        .arg("WITHCOORD")
        .arg("WITHDIST")
        .query_async(&mut conn)
        .await
        .map_err(internal)?;

    if hits.is_empty() {
        return Ok(Json(Vec::new()));
    }

    let keys: Vec<String> = hits.iter().map(|h| format!("bus:{}", h.0)).collect();
    let details: Vec<Option<String>> = redis::cmd("MGET")
        .arg(&keys)
        .query_async(&mut conn)
        .await
        .map_err(internal)?;

    let mut out = Vec::new();
    for (hit, detail) in hits.iter().zip(details) {
        match detail {
            Some(json) => {
                if let Ok(bus) = serde_json::from_str::<BusUpdate>(&json) {
                    out.push(NearbyBus {
                        bus,
                        distance_m: hit.1.parse().unwrap_or(0.0),
                    });
                }
            }
            None => {
                // The bus stopped reporting. Drop it from the GEO set too.
                let _: () = redis::cmd("ZREM")
                    .arg(GEO_KEY)
                    .arg(&hit.0)
                    .query_async(&mut conn)
                    .await
                    .map_err(internal)?;
            }
        }
    }
    Ok(Json(out))
}

/// The whole HTTP and WebSocket API.
pub fn app(state: AppState) -> Router {
    // Only reporting a position needs the key. Reading buses stays public.
    let protected = Router::new()
        .route("/api/location", post(post_location))
        .route_layer(middleware::from_fn_with_state(state.clone(), require_key));

    // The map page may be served from a different address while developing.
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::GET, Method::POST])
        .allow_headers([CONTENT_TYPE, HeaderName::from_static(API_KEY_HEADER)]);

    Router::new()
        .route("/health", get(health))
        .route("/api/buses/nearby", get(get_nearby))
        .route("/ws", get(ws_handler))
        .merge(protected)
        .layer(cors)
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bus(id: &str, lat: f64, lon: f64) -> BusUpdate {
        BusUpdate {
            bus_id: id.into(),
            route: "R1".into(),
            lat,
            lon,
            speed_kmh: 0.0,
            heading: 0.0,
        }
    }

    #[test]
    fn accepts_a_normal_update() {
        assert!(validate(&bus("bus-12", 18.52, 73.85)).is_ok());
    }

    #[test]
    fn rejects_bad_ids() {
        assert!(validate(&bus("", 18.5, 73.8)).is_err());
        assert!(validate(&bus("bad id", 18.5, 73.8)).is_err());
        assert!(validate(&bus("a/b", 18.5, 73.8)).is_err());
        assert!(validate(&bus(&"x".repeat(65), 18.5, 73.8)).is_err());
    }

    #[test]
    fn rejects_out_of_range_points() {
        assert!(validate(&bus("b", 90.0, 73.8)).is_err());
        assert!(validate(&bus("b", 18.5, 181.0)).is_err());
        assert!(validate(&bus("b", f64::NAN, 73.8)).is_err());
    }

    #[test]
    fn update_message_has_type_and_bus() {
        let v: serde_json::Value =
            serde_json::from_str(&update_message(&bus("b1", 18.5, 73.8))).unwrap();
        assert_eq!(v["type"], "update");
        assert_eq!(v["bus"]["bus_id"], "b1");
    }

    #[test]
    fn snapshot_message_lists_buses() {
        let buses = vec![bus("a", 18.5, 73.8), bus("b", 18.6, 73.9)];
        let v: serde_json::Value = serde_json::from_str(&snapshot_message(&buses)).unwrap();
        assert_eq!(v["type"], "snapshot");
        assert_eq!(v["buses"].as_array().unwrap().len(), 2);
        let empty: serde_json::Value = serde_json::from_str(&snapshot_message(&[])).unwrap();
        assert_eq!(empty["buses"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn rejects_empty_route() {
        let mut b = bus("b", 18.5, 73.8);
        b.route = String::new();
        assert!(validate(&b).is_err());
    }

    #[test]
    fn bus_update_defaults_speed_and_heading() {
        let b: BusUpdate =
            serde_json::from_str(r#"{"bus_id":"b1","route":"R1","lat":18.5,"lon":73.8}"#).unwrap();
        assert_eq!(b.speed_kmh, 0.0);
        assert_eq!(b.heading, 0.0);
    }

    #[test]
    fn no_key_configured_allows_everyone() {
        assert!(is_authorized(None, None));
        assert!(is_authorized(None, Some("anything")));
    }

    #[test]
    fn key_must_match_exactly() {
        assert!(is_authorized(Some("s3cret"), Some("s3cret")));
        assert!(!is_authorized(Some("s3cret"), None));
        assert!(!is_authorized(Some("s3cret"), Some("")));
        assert!(!is_authorized(Some("s3cret"), Some("s3cre")));
        assert!(!is_authorized(Some("s3cret"), Some("s3cretX")));
        assert!(!is_authorized(Some("s3cret"), Some("S3CRET")));
    }

    #[test]
    fn constant_time_eq_compares_bytes() {
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"ab"));
        assert!(constant_time_eq(b"", b""));
    }
}
