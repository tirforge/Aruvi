//! Aruvi stream admission sidecar.
//!
//! The queue itself is library code: `tokio::sync::Semaphore` is documented
//! fair — permits are granted in the order they were requested (FIFO).
//! This binary only wraps it in a tiny localhost HTTP API plus the
//! per-file sharing the stream path needs:
//!
//!   POST /join     {key} -> {state:"granted", ticket, shared}
//!                  | {state:"waiting", waiter_id, position} | 429 full
//!   POST /acquire  {key, timeout_ms, waiter_id?} -> {ticket, shared, waited_ms}
//!                  | 409 {error:"timeout", waited_ms, waiting}
//!                  | 429 {error:"full", waiting, max_waiting}
//!   POST /leave    {waiter_id} -> {left: bool}
//!   GET  /position/:id | /position-by-key?key=... -> queue position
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

use axum::{extract::{Path, Query, State}, http::StatusCode, routing::{get, post}, Json, Router};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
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

/// Tracking-only entry for queue-position display. The tokio semaphore
/// remains the actual queue; this deque simply mirrors join order so a
/// waiter can be told its position. Entries are pruned once stale
/// (default timeout + grace) so abandoned joins cannot pile up.
struct WaiterEntry {
    id: u64,
    key: String,
    enqueued_at: Instant,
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
    waiters: Arc<Mutex<VecDeque<WaiterEntry>>>,
    next_waiter: Arc<AtomicU64>,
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
    /// Set when the caller registered via /join first (position tracking).
    #[serde(default)]
    waiter_id: Option<u64>,
}

#[derive(Deserialize)]
struct ReleaseReq {
    ticket: u64,
}

#[derive(Deserialize)]
struct JoinReq {
    key: String,
}

#[derive(Deserialize)]
struct LeaveReq {
    waiter_id: u64,
}

#[derive(Deserialize)]
struct KeyQuery {
    key: String,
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
    waiters_tracked: usize,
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

async fn prune_waiters(st: &AppState) {
    let cutoff = Duration::from_millis(st.default_timeout_ms + 120_000);
    let mut w = st.waiters.lock().await;
    while let Some(front) = w.front() {
        if front.enqueued_at.elapsed() > cutoff {
            w.pop_front();
        } else {
            break;
        }
    }
}

async fn remove_waiter(st: &AppState, id: u64) {
    st.waiters.lock().await.retain(|e| e.id != id);
}

async fn join(State(st): State<AppState>, Json(req): Json<JoinReq>) -> (StatusCode, Json<serde_json::Value>) {
    prune_waiters(&st).await;
    // Shared join: file already streaming -> granted ticket, no wait entry.
    {
        let keys = st.active_keys.lock().await;
        if keys.contains_key(&req.key) {
            drop(keys);
            let ok = issue_ticket(&st, req.key, true, None, 0).await;
            return (StatusCode::OK, Json(serde_json::json!({
                "state": "granted", "ticket": ok.ticket, "shared": true, "waited_ms": 0,
            })));
        }
    }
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
    let id = st.next_waiter.fetch_add(1, Ordering::SeqCst);
    let position = {
        let mut w = st.waiters.lock().await;
        w.push_back(WaiterEntry { id, key: req.key, enqueued_at: Instant::now() });
        w.len()
    };
    (StatusCode::OK, Json(serde_json::json!({
        "state": "waiting", "waiter_id": id, "position": position, "waiting": position,
    })))
}

async fn leave(State(st): State<AppState>, Json(req): Json<LeaveReq>) -> Json<serde_json::Value> {
    let before = st.waiters.lock().await.len();
    remove_waiter(&st, req.waiter_id).await;
    let after = st.waiters.lock().await.len();
    Json(serde_json::json!({"left": before != after}))
}

async fn position_by_id(State(st): State<AppState>, Path(id): Path<u64>) -> (StatusCode, Json<serde_json::Value>) {
    prune_waiters(&st).await;
    let w = st.waiters.lock().await;
    match w.iter().position(|e| e.id == id) {
        Some(idx) => (StatusCode::OK, Json(serde_json::json!({
            "waiter_id": id, "position": idx + 1, "waiting": w.len(),
        }))),
        None => (StatusCode::NOT_FOUND, Json(serde_json::json!({"error": "not_waiting"}))),
    }
}

async fn position_by_key(State(st): State<AppState>, Query(q): Query<KeyQuery>) -> Json<serde_json::Value> {
    prune_waiters(&st).await;
    let (active_now, active_files) = {
        let keys = st.active_keys.lock().await;
        (keys.contains_key(&q.key), keys.len())
    };
    let w = st.waiters.lock().await;
    let tracked = w.iter().position(|e| e.key == q.key).map(|i| i + 1);
    let waiting_tracked = w.len();
    drop(w);
    let (state, position) = if active_now {
        ("active", 0)
    } else if let Some(p) = tracked {
        ("waiting", p)
    } else if st.sem.available_permits() > 0 && st.waiting.load(Ordering::SeqCst) == 0 {
        ("idle", 0)
    } else {
        // Would-be position if this key joined the line right now.
        ("waiting", waiting_tracked + 1)
    };
    Json(serde_json::json!({
        "state": state,
        "position": position,
        "waiting": waiting_tracked,
        "active_files": active_files,
        "max_active": st.max_active,
        "available_permits": st.sem.available_permits(),
    }))
}

async fn acquire(State(st): State<AppState>, Json(req): Json<AcquireReq>) -> (StatusCode, Json<serde_json::Value>) {
    let waiter_id = req.waiter_id;
    // Shared join: file already streaming -> no permit, no wait.
    {
        let keys = st.active_keys.lock().await;
        if keys.contains_key(&req.key) {
            drop(keys);
            if let Some(wid) = waiter_id {
                remove_waiter(&st, wid).await;
            }
            let ok = issue_ticket(&st, req.key, true, None, 0).await;
            return (StatusCode::OK, Json(serde_json::json!(ok)));
        }
    }
    // Bound the line itself: reject fast instead of queueing unbounded.
    if st.waiting.load(Ordering::SeqCst) >= st.max_waiting {
        if let Some(wid) = waiter_id {
            remove_waiter(&st, wid).await;
        }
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
                if let Some(wid) = waiter_id {
                    remove_waiter(&st, wid).await;
                }
                let ok = issue_ticket(&st, req.key, true, None, waited).await;
                return (StatusCode::OK, Json(serde_json::json!(ok)));
            }
            if let Some(wid) = waiter_id {
                remove_waiter(&st, wid).await;
            }
            let ok = issue_ticket(&st, req.key, false, Some(permit), waited).await;
            (StatusCode::OK, Json(serde_json::json!(ok)))
        }
        Ok(Err(_)) => {
            // Semaphore closed (shutdown): be permissive rather than wedge.
            if let Some(wid) = waiter_id {
                remove_waiter(&st, wid).await;
            }
            let ok = issue_ticket(&st, req.key, true, None, started.elapsed().as_millis() as u64).await;
            (StatusCode::OK, Json(serde_json::json!(ok)))
        }
        Err(_elapsed) => {
            if let Some(wid) = waiter_id {
                remove_waiter(&st, wid).await;
            }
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
    let waiters_tracked = st.waiters.lock().await.len();
    Json(Status {
        status: "ok",
        active_files: keys.len(),
        active_refs,
        waiting: st.waiting.load(Ordering::SeqCst),
        waiters_tracked,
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
        waiters: Arc::new(Mutex::new(VecDeque::new())),
        next_waiter: Arc::new(AtomicU64::new(1)),
        admitted: Arc::new(AtomicU64::new(0)),
        shared_grants: Arc::new(AtomicU64::new(0)),
        timeouts: Arc::new(AtomicU64::new(0)),
        rejected: Arc::new(AtomicU64::new(0)),
        longest_wait_ms: Arc::new(AtomicU64::new(0)),
    };
    let app = Router::new()
        .route("/join", post(join))
        .route("/leave", post(leave))
        .route("/position/{id}", get(position_by_id))
        .route("/position-by-key", get(position_by_key))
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
