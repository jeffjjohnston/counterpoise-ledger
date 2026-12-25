use crate::platform;
use crate::platform::Instant;
use ledger_db::store::{self, Sql, params};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::OnceCell;

const CACHE_TTL: Duration = Duration::from_secs(5 * 60);
const STAMP_INTERVAL: Duration = Duration::from_secs(5 * 60);
const MAX_CACHE_ENTRIES: usize = 1_000;

pub(crate) type KeyDigest = [u8; 32];
type Flight = Arc<OnceCell<Option<ApiKeyPrincipal>>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ApiKeyPrincipal {
    pub(crate) key_id: i32,
    pub(crate) user_id: i32,
}

#[derive(Clone, Copy)]
struct Cached {
    principal: ApiKeyPrincipal,
    verified_at: Instant,
    stamped_at: Option<Instant>,
}

#[derive(Default)]
struct CacheState {
    verified: HashMap<KeyDigest, Cached>,
    in_flight: HashMap<KeyDigest, Flight>,
}

#[derive(Default)]
pub(crate) struct ApiKeyCache {
    state: Mutex<CacheState>,
    #[cfg(test)]
    pub(crate) scrypt_runs: std::sync::atomic::AtomicUsize,
}

impl ApiKeyCache {
    pub(crate) fn flight(&self, digest: KeyDigest) -> Flight {
        self.state
            .lock()
            .expect("API key cache mutex poisoned")
            .in_flight
            .entry(digest)
            .or_insert_with(|| Arc::new(OnceCell::new()))
            .clone()
    }

    pub(crate) fn finish_flight(&self, digest: KeyDigest, flight: &Flight) {
        let mut state = self.state.lock().expect("API key cache mutex poisoned");
        if state
            .in_flight
            .get(&digest)
            .is_some_and(|current| Arc::ptr_eq(current, flight))
        {
            state.in_flight.remove(&digest);
        }
    }

    /// A cached digest still needs a database select on every hit. Revocation
    /// must take effect on the next request, just as it does in Node.
    pub(crate) fn verified(
        &self,
        digest: KeyDigest,
        sql: &impl Sql,
    ) -> Result<Option<ApiKeyPrincipal>, store::Error> {
        self.verified_as_of(digest, sql, platform::instant())
    }

    /// `verified` at the time `now`, so that a test can move the clock.
    fn verified_as_of(
        &self,
        digest: KeyDigest,
        sql: &impl Sql,
        now: Instant,
    ) -> Result<Option<ApiKeyPrincipal>, store::Error> {
        let cached = {
            let mut state = self.state.lock().expect("API key cache mutex poisoned");
            match state.verified.get(&digest).copied() {
                Some(entry) if now.saturating_duration_since(entry.verified_at) < CACHE_TTL => {
                    Some(entry)
                }
                Some(_) => {
                    state.verified.remove(&digest);
                    None
                }
                None => None,
            }
        };
        let Some(cached) = cached else {
            return Ok(None);
        };
        // A key that was deleted, or whose expiry passed, signs in no more.
        let still_exists: Option<i32> = sql.query_optional(
            "SELECT id FROM api_keys WHERE id = ?1 AND (expires_at IS NULL OR expires_at > ?2)",
            &params![cached.principal.key_id, platform::timestamp()],
        )?;
        if still_exists.is_none() {
            let mut state = self.state.lock().expect("API key cache mutex poisoned");
            if state
                .verified
                .get(&digest)
                .is_some_and(|entry| entry.principal.key_id == cached.principal.key_id)
            {
                state.verified.remove(&digest);
            }
            return Ok(None);
        }
        Ok(Some(cached.principal))
    }

    pub(crate) fn remember(&self, digest: KeyDigest, principal: ApiKeyPrincipal) {
        self.remember_as_of(digest, principal, platform::instant());
    }

    fn remember_as_of(&self, digest: KeyDigest, principal: ApiKeyPrincipal, now: Instant) {
        let mut state = self.state.lock().expect("API key cache mutex poisoned");
        if state.verified.len() >= MAX_CACHE_ENTRIES {
            state.verified.clear();
        }
        state.verified.insert(
            digest,
            Cached {
                principal,
                verified_at: now,
                stamped_at: None,
            },
        );
    }

    /// Mark before the UPDATE so a failed informational stamp is not retried
    /// on every request. The database query runs only when this returns true.
    pub(crate) fn stamp_due(&self, digest: KeyDigest) -> bool {
        self.stamp_due_as_of(digest, platform::instant())
    }

    fn stamp_due_as_of(&self, digest: KeyDigest, now: Instant) -> bool {
        let mut state = self.state.lock().expect("API key cache mutex poisoned");
        let Some(entry) = state.verified.get_mut(&digest) else {
            return false;
        };
        if entry
            .stamped_at
            .is_some_and(|at| now.saturating_duration_since(at) < STAMP_INTERVAL)
        {
            return false;
        }
        entry.stamped_at = Some(now);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::AppState;

    const DIGEST: KeyDigest = [3; 32];
    const PRINCIPAL: ApiKeyPrincipal = ApiKeyPrincipal {
        key_id: 11,
        user_id: 7,
    };

    /// A database that holds key 11 with no expiry, so only the cache's own
    /// clock can make an entry stale.
    fn database_with_key() -> AppState {
        let state = AppState::in_memory();
        state
            .database
            .execute(
                "INSERT INTO users (id, username, password_hash, created_at)
                 VALUES (7, 'clock-test', 'unused', '2026-10-21 00:00:00')",
                &[],
            )
            .unwrap();
        state
            .database
            .execute(
                "INSERT INTO api_keys (id, user_id, name, key_hash, key_prefix, created_at)
                 VALUES (11, 7, 'clock test', 'unused', 'cpk_aaaa', '2026-10-21 00:00:00')",
                &[],
            )
            .unwrap();
        state
    }

    #[test]
    fn a_verified_key_is_cached_until_the_ttl_and_then_dropped() {
        let state = database_with_key();
        let cache = ApiKeyCache::default();
        let start = platform::instant();
        cache.remember_as_of(DIGEST, PRINCIPAL, start);
        let at = |offset: Duration| {
            cache
                .verified_as_of(DIGEST, &*state.database, start + offset)
                .unwrap()
        };
        assert_eq!(at(Duration::ZERO), Some(PRINCIPAL));
        assert_eq!(at(CACHE_TTL - Duration::from_millis(1)), Some(PRINCIPAL));
        // At the TTL the entry is stale, and the read removes it: an earlier
        // time cannot bring it back.
        assert_eq!(at(CACHE_TTL), None);
        assert_eq!(at(Duration::ZERO), None);
    }

    #[test]
    fn a_stamp_is_due_once_per_interval() {
        let cache = ApiKeyCache::default();
        let start = platform::instant();
        // No cached key: nothing to stamp.
        assert!(!cache.stamp_due_as_of(DIGEST, start));
        cache.remember_as_of(DIGEST, PRINCIPAL, start);
        assert!(cache.stamp_due_as_of(DIGEST, start));
        assert!(!cache.stamp_due_as_of(DIGEST, start + STAMP_INTERVAL - Duration::from_millis(1)));
        assert!(cache.stamp_due_as_of(DIGEST, start + STAMP_INTERVAL));
        assert!(!cache.stamp_due_as_of(DIGEST, start + STAMP_INTERVAL));
    }
}
