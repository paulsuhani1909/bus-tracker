//! End-to-end tests: real HTTP requests through the real router, against a real Redis.
//!
//! They are marked `#[ignore]` so a plain `cargo test` works without Redis.
//! Run them with Redis up (`docker compose up -d`):
//!
//!     cargo test -- --include-ignored
//!
//! CI starts a Redis service and runs them on every push.

use std::time::{SystemTime, UNIX_EPOCH};

use axum::{
    body::{to_bytes, Body},
    http::{Request, StatusCode},
    Router,
};
use bus_tracker::{app, AppState};
use redis::aio::ConnectionManager;
use serde_json::{json, Value};
use tower::ServiceExt;

const SYDNEY: (f64, f64) = (-33.8688, 151.2093);
const MELBOURNE: (f64, f64) = (-37.8136, 144.9631);

async fn redis_conn() -> ConnectionManager {
    let url = std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6380".into());
    let client = redis::Client::open(url).expect("REDIS_URL is not valid");
    ConnectionManager::new(client)
        .await
        .expect("Redis is not running. Start it with: docker compose up -d")
}

async fn test_app(api_key: Option<&str>) -> Router {
    let state = AppState::new(redis_conn().await, api_key.map(String::from));
    app(state)
}

/// A bus id nobody else is using, so tests do not trip over each other.
fn unique_id(name: &str) -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    format!("it-{name}-{nanos}")
}

async fn send(app: &Router, req: Request<Body>) -> (StatusCode, String) {
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
    (status, String::from_utf8_lossy(&bytes).into_owned())
}

fn report(id: &str, at: (f64, f64), key: Option<&str>) -> Request<Body> {
    let body = json!({ "bus_id": id, "route": "IT", "lat": at.0, "lon": at.1, "speed_kmh": 20.0 });
    let mut req = Request::builder()
        .method("POST")
        .uri("/api/location")
        .header("content-type", "application/json");
    if let Some(k) = key {
        req = req.header("x-api-key", k);
    }
    req.body(Body::from(body.to_string())).unwrap()
}

fn nearby(at: (f64, f64), radius_m: u32) -> Request<Body> {
    Request::builder()
        .uri(format!(
            "/api/buses/nearby?lat={}&lon={}&radius_m={}",
            at.0, at.1, radius_m
        ))
        .body(Body::empty())
        .unwrap()
}

async fn nearby_list(app: &Router, at: (f64, f64), radius_m: u32) -> Vec<Value> {
    let (status, body) = send(app, nearby(at, radius_m)).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    serde_json::from_str::<Vec<Value>>(&body).unwrap()
}

fn find<'a>(list: &'a [Value], id: &str) -> Option<&'a Value> {
    list.iter().find(|b| b["bus_id"] == id)
}

#[tokio::test]
#[ignore = "needs Redis"]
async fn health_is_ok() {
    let app = test_app(None).await;
    let req = Request::builder().uri("/health").body(Body::empty()).unwrap();
    let (status, body) = send(&app, req).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, "ok");
}

#[tokio::test]
#[ignore = "needs Redis"]
async fn reported_bus_shows_up_nearby_with_distance() {
    let app = test_app(None).await;
    let id = unique_id("near");

    let (status, _) = send(&app, report(&id, SYDNEY, None)).await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let list = nearby_list(&app, SYDNEY, 1000).await;
    let bus = find(&list, &id).expect("the bus should be listed");
    assert_eq!(bus["route"], "IT");
    assert_eq!(bus["speed_kmh"], 20.0);
    assert!(bus["distance_m"].as_f64().unwrap() < 1.0);
}

#[tokio::test]
#[ignore = "needs Redis"]
async fn far_away_bus_is_not_listed() {
    let app = test_app(None).await;
    let id = unique_id("far");
    send(&app, report(&id, SYDNEY, None)).await;

    // Melbourne is about 700 km from Sydney.
    let list = nearby_list(&app, MELBOURNE, 5000).await;
    assert!(find(&list, &id).is_none());
}

#[tokio::test]
#[ignore = "needs Redis"]
async fn bad_reports_are_rejected() {
    let app = test_app(None).await;
    let (status, _) = send(&app, report("bad id", SYDNEY, None)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send(&app, report(&unique_id("lat"), (95.0, 10.0), None)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
#[ignore = "needs Redis"]
async fn bad_nearby_query_is_rejected() {
    let app = test_app(None).await;
    let req = Request::builder()
        .uri("/api/buses/nearby?lat=18.5&lon=73.8&radius_m=999999")
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&app, req).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
#[ignore = "needs Redis"]
async fn a_bus_that_stopped_reporting_is_dropped() {
    let app = test_app(None).await;
    let mut conn = redis_conn().await;
    let id = unique_id("gone");
    send(&app, report(&id, SYDNEY, None)).await;
    assert!(find(&nearby_list(&app, SYDNEY, 1000).await, &id).is_some());

    // Redis deletes the bus's details after 30 seconds. Do that right now.
    let _: () = redis::cmd("DEL")
        .arg(format!("bus:{id}"))
        .query_async(&mut conn)
        .await
        .unwrap();

    assert!(find(&nearby_list(&app, SYDNEY, 1000).await, &id).is_none());

    // The nearby query also removed it from the GEO set.
    let score: Option<f64> = redis::cmd("ZSCORE")
        .arg("buses:geo")
        .arg(&id)
        .query_async(&mut conn)
        .await
        .unwrap();
    assert!(score.is_none());
}

#[tokio::test]
#[ignore = "needs Redis"]
async fn reports_need_the_key_when_one_is_set() {
    let app = test_app(Some("s3cret")).await;
    let id = unique_id("auth");

    let (status, _) = send(&app, report(&id, SYDNEY, None)).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = send(&app, report(&id, SYDNEY, Some("wrong"))).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = send(&app, report(&id, SYDNEY, Some("s3cret"))).await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    // Only the right key got through.
    assert!(find(&nearby_list(&app, SYDNEY, 1000).await, &id).is_some());
}

#[tokio::test]
#[ignore = "needs Redis"]
async fn reading_buses_stays_public_when_a_key_is_set() {
    let app = test_app(Some("s3cret")).await;
    let (status, _) = send(&app, nearby(SYDNEY, 1000)).await;
    assert_eq!(status, StatusCode::OK);
}
