# webauthn-rs-core 0.6.3, patched

This is the source of `webauthn-rs-core` 0.6.3 from crates.io, with one change.
The root `Cargo.toml` puts it in place of the published crate with
`[patch.crates-io]`.

The license is MPL-2.0, as for the published crate
(<https://www.mozilla.org/MPL/2.0/>). The source is
<https://github.com/kanidm/webauthn-rs>.

## The change

`register_credential` (`src/core.rs`) and `Credential::verify_attestation`
(`src/interface.rs`) called `std::time::SystemTime::now()`. On
`wasm32-unknown-unknown`, which is the target of the Worker, that call traps,
so a passkey registration stopped the Durable Object. The two calls now use
`crate::time::now()` (`src/time.rs`), which reads `Date.now()` of the
JavaScript host on that target and `SystemTime::now()` on others. The
`Cargo.toml` adds `js-sys` for that target. The other `SystemTime::now()`
calls are in tests.

This is the change of the upstream pull request
<https://github.com/kanidm/webauthn-rs/pull/606>. Upstream closed it in
favour of <https://github.com/kanidm/webauthn-rs/pull/607>, which makes the
crate work on wasm32 in more places.

## Remove the patch

When a release of `webauthn-rs` has the fix, raise the version in
`server/Cargo.toml`, delete this directory, and delete the
`[patch.crates-io]` entry and the `exclude` entry in the root `Cargo.toml`.
Then run the HTTP suite against the Worker (`npm run test:http:worker`): the
passkey registration test fails there if the release still traps.
