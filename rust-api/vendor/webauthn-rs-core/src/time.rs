//! Counterpoise patch (see VENDORED.md): `SystemTime::now()` traps on
//! wasm32-unknown-unknown, so read the clock of the JavaScript host there.
//! The same change as https://github.com/kanidm/webauthn-rs/pull/606.

use std::time::SystemTime;

#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
pub fn now() -> SystemTime {
    SystemTime::now()
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub fn now() -> SystemTime {
    SystemTime::UNIX_EPOCH + std::time::Duration::from_millis(js_sys::Date::now() as u64)
}
