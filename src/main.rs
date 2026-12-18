use std::env;

use bus_tracker::{app, AppState};
use redis::aio::ConnectionManager;
use tower_http::services::ServeDir;

#[tokio::main]
async fn main() {
    let redis_url =
        env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6380".to_string());
    // Hosting services (Render and similar) tell us the port through PORT.
    let bind = env::var("BIND").unwrap_or_else(|_| match env::var("PORT") {
        Ok(port) => format!("0.0.0.0:{port}"),
        Err(_) => "127.0.0.1:3000".to_string(),
    });
    let api_key = env::var("API_KEY").ok().filter(|k| !k.is_empty());

    let client = redis::Client::open(redis_url.as_str()).expect("REDIS_URL is not valid");
    let redis = ConnectionManager::new(client)
        .await
        .expect("could not connect to Redis (is it running?)");

    let state = AppState::new(redis, api_key);
    let auth_enabled = state.auth_enabled();
    let mut router = app(state);

    // In production the server also hands out the built map page.
    if let Ok(dir) = env::var("STATIC_DIR") {
        println!("serving the map page from {dir}");
        router = router.fallback_service(ServeDir::new(dir));
    }

    let listener = tokio::net::TcpListener::bind(&bind)
        .await
        .expect("could not bind to BIND address");
    println!("bus-tracker listening on http://{bind}, Redis at {redis_url}");
    if auth_enabled {
        println!("position reports need the X-API-Key header");
    } else if !bind.starts_with("127.0.0.1") && !bind.starts_with("localhost") {
        println!("WARNING: API_KEY is not set, so anyone can report bus positions");
    } else {
        println!("API_KEY is not set, position reports are open (fine for local use)");
    }
    axum::serve(listener, router).await.expect("server error");
}
