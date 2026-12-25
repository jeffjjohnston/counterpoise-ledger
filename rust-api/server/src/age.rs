//! Encryption to one age recipient (<https://age-encryption.org/v1>), for the
//! exported dump.
//!
//! The dump holds the whole ledger. The export bucket and the S3 copy are in
//! two cloud accounts; with `BACKUP_AGE_RECIPIENT` set, each copy is
//! encrypted to that public key, and only the holder of the private key (the
//! owner, in a password manager) can read it. The server never has the
//! private key. `age -d -i <identity file> <dump>.json.age` decrypts it.
//!
//! Only the X25519 recipient type and the parts of the format that encryption
//! needs are here; decryption is the `age` CLI's. The module is written to the
//! specification, not taken from the `age` crate, which brings about 150
//! crates. A test decrypts a file that the age CLI encrypted, with the code of
//! the specification, and an ignored test checks that the age CLI decrypts
//! the output of [`encrypt`].

use base64::{Engine, engine::general_purpose::STANDARD_NO_PAD};
use bech32::Hrp;
use chacha20poly1305::{
    ChaCha20Poly1305, KeyInit, Nonce,
    aead::{Aead, AeadInOut, Payload},
};
use hmac::{Hmac, Mac};
use sha2::Sha256;
use x25519_dalek::{PublicKey, StaticSecret};

const VERSION_LINE: &str = "age-encryption.org/v1";
const X25519_INFO: &[u8] = b"age-encryption.org/v1/X25519";
/// The plaintext of each STREAM chunk but the last.
const CHUNK: usize = 64 * 1024;
/// The Poly1305 tag at the end of each sealed chunk.
const TAG: usize = 16;
/// The header of a file to one X25519 recipient: the version line (22), the
/// stanza line (10 + 43 + 1), the wrapped file key (43, one line), and the
/// MAC line (4 + 1 + 43 + 1). Every value in it has a fixed size.
const HEADER: usize = 168;
/// The payload nonce, between the header and the chunks.
const PAYLOAD_NONCE: usize = 16;

/// The size of the age file of a plaintext of `length` bytes, for
/// [`encrypt_in_place`]: a buffer with this capacity never moves.
pub(crate) fn sealed_len(length: usize) -> usize {
    HEADER + PAYLOAD_NONCE + length + TAG * chunk_count(length)
}

/// The STREAM chunks of a plaintext of `length` bytes. An empty plaintext
/// is one empty chunk.
fn chunk_count(length: usize) -> usize {
    length.div_ceil(CHUNK).max(1)
}

/// An `age1...` X25519 public key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Recipient([u8; 32]);

impl Recipient {
    /// Reads the bech32 text of a public key, as `age-keygen` prints it.
    #[cfg_attr(all(feature = "native", not(test)), allow(dead_code))]
    pub(crate) fn parse(text: &str) -> Result<Self, String> {
        let invalid = || "BACKUP_AGE_RECIPIENT is not an age public key (age1...)".to_owned();
        let (hrp, data) = bech32::decode(text.trim()).map_err(|_| invalid())?;
        if hrp != Hrp::parse("age").expect("a valid prefix") {
            return Err(invalid());
        }
        let key: [u8; 32] = data.try_into().map_err(|_| invalid())?;
        Ok(Self(key))
    }

    /// The bech32 text, for a test and for the key of a test identity.
    #[cfg(test)]
    fn to_text(self) -> String {
        bech32::encode::<bech32::Bech32>(Hrp::parse("age").unwrap(), &self.0).unwrap()
    }
}

/// HKDF-SHA256 (RFC 5869) for an output of 32 bytes or fewer: one block.
fn hkdf(salt: &[u8], ikm: &[u8], info: &[u8], length: usize) -> Vec<u8> {
    debug_assert!(length <= 32);
    let mut extract =
        <Hmac<Sha256> as hmac::KeyInit>::new_from_slice(salt).expect("any key length");
    extract.update(ikm);
    let prk = extract.finalize().into_bytes();
    let mut expand = <Hmac<Sha256> as hmac::KeyInit>::new_from_slice(&prk).expect("any key length");
    expand.update(info);
    expand.update(&[1]);
    expand.finalize().into_bytes()[..length].to_vec()
}

fn aead(key: &[u8], nonce: &[u8; 12], plaintext: &[u8]) -> Vec<u8> {
    ChaCha20Poly1305::new_from_slice(key)
        .expect("a 32-byte key")
        .encrypt(
            &Nonce::from(*nonce),
            Payload {
                msg: plaintext,
                aad: &[],
            },
        )
        .expect("ChaCha20-Poly1305 encryption does not fail")
}

/// Base64 with no padding, in lines of 64 columns. The last line is always
/// shorter than 64, so a body of a multiple of 48 bytes ends with an empty
/// line.
fn wrapped(bytes: &[u8]) -> String {
    let text = STANDARD_NO_PAD.encode(bytes);
    let mut lines: Vec<&str> = text
        .as_bytes()
        .chunks(64)
        .map(|chunk| std::str::from_utf8(chunk).expect("base64 is ASCII"))
        .collect();
    if text.len().is_multiple_of(64) {
        lines.push("");
    }
    lines.join("\n")
}

/// The age file of `plaintext` for `recipient`. `random` fills each buffer
/// with random bytes: the file key, the ephemeral key and the payload nonce.
#[cfg(test)]
pub(crate) fn encrypt(
    recipient: Recipient,
    plaintext: &[u8],
    random: impl FnMut(&mut [u8]),
) -> Result<Vec<u8>, String> {
    let mut buffer = Vec::with_capacity(sealed_len(plaintext.len()));
    buffer.extend_from_slice(plaintext);
    encrypt_in_place(recipient, buffer, random)
}

/// The age file of the plaintext in `buffer` for `recipient`, in the same
/// buffer: the dump is large for the 128 MB of a Durable Object, and the
/// plaintext and a sealed copy would be two of it. Give the buffer a capacity
/// of [`sealed_len`] and it never moves; with less, it grows once to that
/// size. `random` is as for [`encrypt`].
pub(crate) fn encrypt_in_place(
    recipient: Recipient,
    mut buffer: Vec<u8>,
    mut random: impl FnMut(&mut [u8]),
) -> Result<Vec<u8>, String> {
    let mut file_key = [0u8; 16];
    random(&mut file_key);

    // The recipient stanza: the file key wrapped with a key from X25519.
    let mut ephemeral = [0u8; 32];
    random(&mut ephemeral);
    let ephemeral = StaticSecret::from(ephemeral);
    let ephemeral_share = PublicKey::from(&ephemeral);
    let shared = ephemeral.diffie_hellman(&PublicKey::from(recipient.0));
    if shared.as_bytes().iter().all(|byte| *byte == 0) {
        return Err("BACKUP_AGE_RECIPIENT is a low-order point".to_owned());
    }
    let mut salt = ephemeral_share.as_bytes().to_vec();
    salt.extend_from_slice(&recipient.0);
    let wrap_key = hkdf(&salt, shared.as_bytes(), X25519_INFO, 32);
    let body = aead(&wrap_key, &[0; 12], &file_key);

    let mut header = format!(
        "{VERSION_LINE}\n-> X25519 {}\n{}\n---",
        STANDARD_NO_PAD.encode(ephemeral_share.as_bytes()),
        wrapped(&body)
    );
    let mac_key = hkdf(&[], &file_key, b"header", 32);
    let mut mac =
        <Hmac<Sha256> as hmac::KeyInit>::new_from_slice(&mac_key).expect("any key length");
    mac.update(header.as_bytes());
    header.push(' ');
    header.push_str(&STANDARD_NO_PAD.encode(mac.finalize().into_bytes()));
    header.push('\n');

    // The payload: a nonce, then STREAM chunks of ChaCha20-Poly1305.
    let mut nonce = [0u8; 16];
    random(&mut nonce);
    let payload_key = hkdf(&nonce, &file_key, b"payload", 32);
    debug_assert_eq!(header.len(), HEADER);
    let prefix = header.len() + nonce.len();
    let length = buffer.len();
    let chunks = chunk_count(length);
    let total = prefix + length + TAG * chunks;
    buffer.reserve_exact(total - length);
    buffer.resize(total, 0);
    // Each chunk moves right, to make room for the header and the tags
    // before it, and is sealed where it lands. The last chunk goes first, so
    // a move never writes over plaintext that has not moved yet: chunk `i`
    // lands at or after where it was, and the chunks before it end before
    // that.
    let cipher = ChaCha20Poly1305::new_from_slice(&payload_key).expect("a 32-byte key");
    for index in (0..chunks).rev() {
        let start = index * CHUNK;
        let end = (start + CHUNK).min(length);
        let size = end - start;
        let to = prefix + index * (CHUNK + TAG);
        buffer.copy_within(start..end, to);
        let mut chunk_nonce = [0u8; 12];
        chunk_nonce[..11].copy_from_slice(&(index as u128).to_be_bytes()[5..]);
        chunk_nonce[11] = u8::from(index == chunks - 1);
        let tag = cipher
            .encrypt_inout_detached(
                &Nonce::from(chunk_nonce),
                &[],
                (&mut buffer[to..to + size]).into(),
            )
            .expect("ChaCha20-Poly1305 encryption does not fail");
        buffer[to + size..to + size + TAG].copy_from_slice(&tag);
    }
    buffer[..header.len()].copy_from_slice(header.as_bytes());
    buffer[header.len()..prefix].copy_from_slice(&nonce);
    Ok(buffer)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::STANDARD;
    use chacha20poly1305::aead::Aead;

    /// A throwaway identity that `age-keygen` made for these tests. It
    /// protects nothing.
    #[rustfmt::skip]
    const IDENTITY: &str = "AGE-SECRET-KEY-1KEFFRYYJLM8ASDN08VS6TNUZJE75XN24NZZDZKFUWT7ZLNNCS2SQY43K6P"; // gitleaks:allow
    const PUBLIC: &str = "age1qkjc96w7rx8fkxh9f566y8vyfrxdrcndvt5cydzu4pfpsgqtealsm0de7q";
    /// `printf 'a dump from the age CLI\n' | age -r <PUBLIC>`, age v1.3.2.
    const FROM_CLI: &str = "YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IFgyNTUxOSBxTko4L1VJbi9iWTd0M1krdnhzQkdNdFR2dGpvenphem90eU8yTDh1dGhjCkxVbXRpRlBFMWE5amVxajNNWVhNdm1JTHYzSDVDUjl0bWMvTWZhTVlxdzAKLS0tIFdoWVZCbStOOFVNTmdUOFlFcmFhK0plM1lodGduRHlPSU5VT1M2c2JwS3MKBrWyeHNKNNwocLj2HgoNNy5wck8SlL5YnqqMojYSZNoEN3yQS3Xy95E/ee2q/1E6oq/SW2wF850=";

    fn secret() -> [u8; 32] {
        let (_, data) = bech32::decode(&IDENTITY.to_lowercase()).unwrap();
        data.try_into().unwrap()
    }

    /// Decryption with one X25519 identity, from the specification. It
    /// checks the header MAC and each chunk's tag.
    fn decrypt(file: &[u8], identity: [u8; 32]) -> Vec<u8> {
        let end = file
            .windows(4)
            .position(|window| window == b"\n---")
            .expect("a header")
            + 4;
        let header = std::str::from_utf8(&file[..end]).unwrap();
        let rest = &file[end..];
        let newline = rest.iter().position(|byte| *byte == b'\n').unwrap();
        let mac_text = std::str::from_utf8(&rest[..newline]).unwrap().trim();
        let payload = &rest[newline + 1..];

        let mut lines = header.lines();
        assert_eq!(lines.next(), Some(VERSION_LINE));
        let stanza = lines.next().unwrap();
        let share: [u8; 32] = STANDARD_NO_PAD
            .decode(stanza.strip_prefix("-> X25519 ").unwrap())
            .unwrap()
            .try_into()
            .unwrap();
        let mut body = Vec::new();
        for line in lines.by_ref() {
            if line == "---" {
                break;
            }
            body.extend(STANDARD_NO_PAD.decode(line).unwrap());
            if line.len() < 64 {
                break;
            }
        }
        let secret = StaticSecret::from(identity);
        let shared = secret.diffie_hellman(&PublicKey::from(share));
        let mut salt = share.to_vec();
        salt.extend_from_slice(PublicKey::from(&secret).as_bytes());
        let wrap_key = hkdf(&salt, shared.as_bytes(), X25519_INFO, 32);
        let file_key = ChaCha20Poly1305::new_from_slice(&wrap_key)
            .unwrap()
            .decrypt(&Nonce::from([0; 12]), body.as_slice())
            .expect("the file key unwraps");

        let mac_key = hkdf(&[], &file_key, b"header", 32);
        let mut mac = <Hmac<Sha256> as hmac::KeyInit>::new_from_slice(&mac_key).unwrap();
        mac.update(header.as_bytes());
        mac.verify_slice(&STANDARD_NO_PAD.decode(mac_text).unwrap())
            .expect("the header MAC verifies");

        let (nonce, chunks) = payload.split_at(16);
        let key = hkdf(nonce, &file_key, b"payload", 32);
        let cipher = ChaCha20Poly1305::new_from_slice(&key).unwrap();
        let sealed: Vec<&[u8]> = chunks.chunks(CHUNK + 16).collect();
        let mut plaintext = Vec::new();
        for (index, chunk) in sealed.iter().enumerate() {
            let mut chunk_nonce = [0u8; 12];
            chunk_nonce[..11].copy_from_slice(&(index as u128).to_be_bytes()[5..]);
            chunk_nonce[11] = u8::from(index == sealed.len() - 1);
            plaintext.extend(
                cipher
                    .decrypt(&Nonce::from(chunk_nonce), *chunk)
                    .expect("each chunk opens"),
            );
        }
        plaintext
    }

    fn counter() -> impl FnMut(&mut [u8]) {
        let mut next = 1u8;
        move |buffer: &mut [u8]| {
            for byte in buffer {
                *byte = next;
                next = next.wrapping_add(7);
            }
        }
    }

    #[test]
    fn the_spec_decryption_reads_a_file_from_the_age_cli() {
        let file = STANDARD.decode(FROM_CLI).unwrap();
        assert_eq!(decrypt(&file, secret()), b"a dump from the age CLI\n");
    }

    #[test]
    fn a_recipient_reads_from_its_text() {
        let recipient = Recipient::parse(PUBLIC).unwrap();
        assert_eq!(recipient.to_text(), PUBLIC);
        assert_eq!(
            PublicKey::from(&StaticSecret::from(secret())).as_bytes(),
            &recipient.0
        );
        for bad in ["", "age1", "age-secret-key-1qq", IDENTITY, "npub1qqqq"] {
            assert!(Recipient::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn what_it_encrypts_decrypts_at_each_chunk_boundary() {
        let recipient = Recipient::parse(PUBLIC).unwrap();
        for length in [0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 3 * CHUNK + 17] {
            let plaintext: Vec<u8> = (0..length).map(|i| (i % 251) as u8).collect();
            let file = encrypt(recipient, &plaintext, counter()).unwrap();
            assert!(file.starts_with(b"age-encryption.org/v1\n-> X25519 "));
            assert_eq!(decrypt(&file, secret()), plaintext, "length {length}");
            // One allocation of the exact size: the buffer never grew.
            assert_eq!(file.capacity(), file.len(), "length {length}");
        }
    }

    #[test]
    fn a_buffer_of_the_sealed_size_never_moves() {
        let recipient = Recipient::parse(PUBLIC).unwrap();
        for length in [0, 5, CHUNK, 2 * CHUNK + 9] {
            let mut buffer = Vec::with_capacity(sealed_len(length));
            buffer.extend((0..length).map(|i| (i % 241) as u8));
            let plaintext = buffer.clone();
            let before = buffer.as_ptr();
            let file = encrypt_in_place(recipient, buffer, counter()).unwrap();
            assert_eq!(file.as_ptr(), before, "length {length}");
            assert_eq!(file.len(), sealed_len(length), "length {length}");
            assert_eq!(decrypt(&file, secret()), plaintext, "length {length}");
        }
        // A buffer with no room still gives the file, at the exact size.
        let plaintext: Vec<u8> = (0..CHUNK + 3).map(|i| i as u8).collect();
        let file = encrypt_in_place(recipient, plaintext.clone(), counter()).unwrap();
        assert_eq!(decrypt(&file, secret()), plaintext);
        assert_eq!(file.capacity(), file.len());
    }

    #[test]
    fn a_body_of_a_multiple_of_48_bytes_ends_with_an_empty_line() {
        assert_eq!(wrapped(&[0; 48]).lines().count(), 1);
        assert!(wrapped(&[0; 48]).ends_with('\n'));
        assert_eq!(wrapped(&[0; 32]).len(), 43);
    }

    /// `cargo test -p counterpoise-rust-api age_cli -- --ignored` with `age`
    /// on the PATH: the age CLI decrypts what this module encrypts.
    #[test]
    #[ignore = "needs the age CLI"]
    fn the_age_cli_decrypts_the_output() {
        let dir = std::env::temp_dir().join(format!("age-cli-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let identity = dir.join("identity.txt");
        std::fs::write(&identity, format!("{IDENTITY}\n")).unwrap();
        let plaintext: Vec<u8> = (0..3 * CHUNK + 5).map(|i| (i % 253) as u8).collect();
        let mut random = |buffer: &mut [u8]| getrandom::fill(buffer).unwrap();
        let file = encrypt(Recipient::parse(PUBLIC).unwrap(), &plaintext, &mut random).unwrap();
        let encrypted = dir.join("dump.json.age");
        std::fs::write(&encrypted, file).unwrap();
        let output = std::process::Command::new("age")
            .arg("-d")
            .arg("-i")
            .arg(&identity)
            .arg(&encrypted)
            .output()
            .expect("the age CLI runs");
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(output.stdout, plaintext);
    }
}
