//! Aruvi stream admission sidecar.
//!
//! The queue itself is library code: `tokio::sync::Semaphore` is documented
//! fair — permits are granted in the order they were requested (FIFO).
//! This binary only wraps it in a tiny localhost HTTP API plus the
//! per-file sharing the stream path needs:
//!
//!   POST /acquire  {key, timeout_ms} -> {ticket, shared, waited_ms}
//!                  | 409 {error:"timeout", waited_ms, waiting}
//!                  | 429 {error:"full", waiting, max_waiting}
//!   POST /release  {ticket}          -> {released: bool}
//!   GET  /status                     -> counters snapshot
//!   GET  /healthz                    -> {status:"ok"}
//!
//! A second request for a key that already holds a permit joins it
//! immediately (shared ticket, no extra permit) — parallel ranges and
//! second viewers of the same film never wait. All other requests queue
//! on the tokio semaphore in FIFO order; a timed-out wait drops out of
//! the line without consuming a permit.
//!
//! Env: ADMISSION_MAX_ACTIVE (5), ADMISSION_MAX_WAITING (64),
//      ADMISSION_WAIT_TIMEOUT_S (90), ADMISSION_PORT (7799, localhost).

use axum::{extract::State, http::StatusCode, routing::{get, post}, Json, Router};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    env,
    sync::{
        atomic::{AtomicU64, AtomicUsize, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::sync::{Mutex, OwnedSemaphorePermit, Semaphore};

struct Ticket {
    key: String,
    shared: bool,
    permit: Option<OwnedSemaphorePermit>,
}

#[derive(Clone)]
struct AppState {
    sem: Arc<Semaphore>,
    max_active: usize,
    max_waiting: usize,
    default_timeout_ms: u64,
    waiting: Arc<AtomicUsize>,
    tickets: Arc<Mutex<HashMap<u64, Ticket>>>,
    active_keys: Arc<Mutex<HashMap<String, u32>>>, // key -> live ticket refs
    next_ticket: Arc<AtomicU64>,
    admitted: Arc<AtomicU64>,
    shared_grants: Arc<AtomicU64>,
    timeouts: Arc<AtomicU64>,
    rejected: Arc<AtomicU64>,
    longest_wait_ms: Arc<AtomicU64>,
}

#[derive(Deserialize)]
struct AcquireReq {
    key: String,
    #[serde(default)]
    timeout_ms: Option<u64>,
}

#[derive(Deserialize)]
struct ReleaseReq {
    ticket: u64,
}

#[derive(Serialize)]
struct AcquireOk {
    ticket: u64,
    shared: bool,
    waited_ms: u64,
}

#[derive(Serialize)]
struct Status {
    status: &'static str,
    active_files: usize,
    active_refs: u64,
    waiting: usize,
    available_permits: usize,
    max_active: usize,
    max_waiting: usize,
    admitted_total: u64,
    shared_grants_total: u64,
    timeouts_total: u64,
    rejected_total: u64,
    longest_wait_ms: u64,
}

fn env_usize(name: &str, default: usize) -> usize {
    env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

fn env_secs_ms(name: &str, default_s: f64) -> u64 {
    let s: f64 = env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default_s);
    (s.max(0.1) * 1000.0) as u64
}

async fn issue_ticket(st: &AppState, key: String, shared: bool, permit: Option<OwnedSemaphorePermit>, waited_ms: u64) -> AcquireOk {
    let id = st.next_ticket.fetch_add(1, Ordering::SeqCst);
    st.tickets.lock().await.insert(id, Ticket { key: key.clone(), shared, permit });
    let mut keys = st.active_keys.lock().await;
    *keys.entry(key).or_insert(0) += 1;
    if shared {
        st.shared_grants.fetch_add(1, Ordering::SeqCst);
    } else {
        st.admitted.fetch_add(1, Ordering::SeqCst);
    }
    st.longest_wait_ms.fetch_max(waited_ms, Ordering::SeqCst);
    AcquireOk { ticket: id, shared, waited_ms }
}

async fn acquire(State(st): State<AppState>, Json(req): Json<AcquireReq>) -> (StatusCode, Json<serde_json::Value>) {
    // Shared join: file already streaming -> no permit, no wait.
    {
        let keys = st.active_keys.lock().await;
        if keys.contains_key(&req.key) {
            drop(keys);
            let ok = issue_ticket(&st, req.key, true, None, 0).await;
            return (StatusCode::OK, Json(serde_json::json!(ok)));
        }
    }
    // Bound the line itself: reject fast instead of queueing unbounded.
    if st.waiting.load(Ordering::SeqCst) >= st.max_waiting {
        st.rejected.fetch_add(1, Ordering::SeqCst);
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(serde_json::json!({
                "error": "full",
                "waiting": st.waiting.load(Ordering::SeqCst),
                "max_waiting": st.max_waiting,
            })),
        );
    }
    let timeout_ms = req.timeout_ms.unwrap_or(st.default_timeout_ms);
    let started = Instant::now();
    st.waiting.fetch_add(1, Ordering::SeqCst);
    let acquired = tokio::time::timeout(
        Duration::from_millis(timeout_ms),
        st.sem.clone().acquire_owned(),
    )
    .await;
    st.waiting.fetch_sub(1, Ordering::SeqCst);
    match acquired {
        Ok(Ok(permit)) => {
            let waited = started.elapsed().as_millis() as u64;
            // The same key may have been admitted while we queued (a twin
            // request won the permit first): hand ours back, join shared.
            let twin_active = st.active_keys.lock().await.contains_key(&req.key);
            if twin_active {
                drop(permit);
                let ok = issue_ticket(&st, req.key, true, None, waited).await;
                return (StatusCode::OK, Json(serde_json::json!(ok)));
            }
            let ok = issue_ticket(&st, req.key, false, Some(permit), waited).await;
            (StatusCode::OK, Json(serde_json::json!(ok)))
        }
        Ok(Err(_)) => {
            // Semaphore closed (shutdown): be permissive rather than wedge.
            let ok = issue_ticket(&st, req.key, true, None, started.elapsed().as_millis() as u64).await;
            (StatusCode::OK, Json(serde_json::json!(ok)))
        }
        Err(_elapsed) => {
            st.timeouts.fetch_add(1, Ordering::SeqCst);
            (
                StatusCode::CONFLICT,
                Json(serde_json::json!({
                    "error": "timeout",
                    "waited_ms": timeout_ms,
                    "waiting": st.waiting.load(Ordering::SeqCst),
                })),
            )
        }
    }
}

async fn release(State(st): State<AppState>, Json(req): Json<ReleaseReq>) -> Json<serde_json::Value> {
    let ticket = st.tickets.lock().await.remove(&req.ticket);
    match ticket {
        None => Json(serde_json::json!({"released": false})),
        Some(t) => {
            let mut keys = st.active_keys.lock().await;
            if let Some(refs) = keys.get_mut(&t.key) {
                *refs -= 1;
                if *refs == 0 {
                    keys.remove(&t.key);
                }
            }
            drop(keys);
            // Dropping the permit here wakes the oldest waiter (fair FIFO).
            drop(t.permit);
            Json(serde_json::json!({"released": true}))
        }
    }
}

async fn status(State(st): State<AppState>) -> Json<Status> {
    let keys = st.active_keys.lock().await;
    let active_refs: u64 = keys.values().map(|v| *v as u64).sum();
    Json(Status {
        status: "ok",
        active_files: keys.len(),
        active_refs,
        waiting: st.waiting.load(Ordering::SeqCst),
        available_permits: st.sem.available_permits(),
        max_active: st.max_active,
        max_waiting: st.max_waiting,
        admitted_total: st.admitted.load(Ordering::SeqCst),
        shared_grants_total: st.shared_grants.load(Ordering::SeqCst),
        timeouts_total: st.timeouts.load(Ordering::SeqCst),
        rejected_total: st.rejected.load(Ordering::SeqCst),
        longest_wait_ms: st.longest_wait_ms.load(Ordering::SeqCst),
    })
}

#[tokio::main]
async fn main() {
    let max_active = env_usize("ADMISSION_MAX_ACTIVE", 5).max(1);
    let st = AppState {
        sem: Arc::new(Semaphore::new(max_active)),
        max_active,
        max_waiting: env_usize("ADMISSION_MAX_WAITING", 64),
        default_timeout_ms: env_secs_ms("ADMISSION_WAIT_TIMEOUT_S", 90.0),
        waiting: Arc::new(AtomicUsize::new(0)),
        tickets: Arc::new(Mutex::new(HashMap::new())),
        active_keys: Arc::new(Mutex::new(HashMap::new())),
        next_ticket: Arc::new(AtomicU64::new(1)),
        admitted: Arc::new(AtomicU64::new(0)),
        shared_grants: Arc::new(AtomicU64::new(0)),
        timeouts: Arc::new(AtomicU64::new(0)),
        rejected: Arc::new(AtomicU64::new(0)),
        longest_wait_ms: Arc::new(AtomicU64::new(0)),
    };
    let app = Router::new()
        .route("/acquire", post(acquire))
        .route("/release", post(release))
        .route("/status", get(status))
        .route("/healthz", get(status))
        .with_state(st);
    let port: u16 = env_usize("ADMISSION_PORT", 7799) as u16;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.expect("bind admission sidecar");
    eprintln!("aruvi-admission listening on 127.0.0.1:{port} max_active={max_active}");
    axum::serve(listener, app).await.expect("serve admission sidecar");
}
